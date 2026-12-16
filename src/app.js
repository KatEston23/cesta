import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameKey } from './db.js';
import { CATEGORIES, guessCategory, isValidCategory } from './categories.js';
import { createAuth } from './auth.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Validación de entrada ----------
const str = (v, field, { max = 200, required = false } = {}) => {
  if (v === undefined || v === null) {
    if (required) throw new HttpError(400, `"${field}" es obligatorio`);
    return undefined;
  }
  if (typeof v !== 'string') throw new HttpError(400, `"${field}" debe ser texto`);
  const t = v.trim();
  if (required && !t) throw new HttpError(400, `"${field}" no puede estar vacío`);
  if (t.length > max) throw new HttpError(400, `"${field}" supera ${max} caracteres`);
  return t;
};

const num = (v, field, { min = 0, max = 100_000, nullable = false } = {}) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') {
    if (nullable) return null;
    throw new HttpError(400, `"${field}" es obligatorio`);
  }
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `"${field}" debe ser un número entre ${min} y ${max}`);
  }
  return Math.round(n * 100) / 100;
};

const bool = (v, field) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new HttpError(400, `"${field}" debe ser true/false`);
  return v ? 1 : 0;
};

const category = (v) => {
  if (v === undefined) return undefined;
  if (!isValidCategory(v)) throw new HttpError(400, 'Categoría no válida');
  return v;
};

const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Id no válido');
  return n;
};

export function createApp({ db, password, sessionSecret, trustProxy = false }) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy);

  const auth = createAuth({ password, secret: sessionSecret });

  // ---------- Sentencias preparadas ----------
  const q = {
    lists: db.prepare(`
      SELECT l.*,
             COUNT(i.id)                                           AS total_items,
             COALESCE(SUM(i.checked = 0), 0)                       AS pending_items,
             ROUND(COALESCE(SUM(i.unit_price * i.count), 0), 2)    AS estimated_total,
             ROUND(COALESCE(SUM(CASE WHEN i.checked = 1 THEN i.unit_price * i.count END), 0), 2) AS spent
      FROM lists l LEFT JOIN items i ON i.list_id = l.id
      GROUP BY l.id ORDER BY l.updated_at DESC`),
    list: db.prepare('SELECT * FROM lists WHERE id = ?'),
    insertList: db.prepare('INSERT INTO lists (name, store, budget) VALUES (?, ?, ?)'),
    touchList: db.prepare("UPDATE lists SET updated_at = datetime('now') WHERE id = ?"),
    deleteList: db.prepare('DELETE FROM lists WHERE id = ?'),

    items: db.prepare(`
      SELECT i.*, c.last_price AS catalog_last_price
      FROM items i LEFT JOIN catalog c ON c.name_key = i.name_key
      WHERE i.list_id = ?
      ORDER BY i.checked, i.created_at, i.id`),
    item: db.prepare('SELECT * FROM items WHERE id = ?'),
    insertItem: db.prepare(`
      INSERT INTO items (list_id, name, name_key, amount, count, unit_price, category, note, on_offer)
      VALUES (@list_id, @name, @name_key, @amount, @count, @unit_price, @category, @note, @on_offer)`),
    deleteItem: db.prepare('DELETE FROM items WHERE id = ?'),
    clearChecked: db.prepare('DELETE FROM items WHERE list_id = ? AND checked = 1'),

    catalogGet: db.prepare('SELECT * FROM catalog WHERE name_key = ?'),
    catalogSearch: db.prepare(`
      SELECT * FROM catalog
      WHERE name_key LIKE ? ESCAPE '\\'
      ORDER BY (name_key LIKE ? ESCAPE '\\') DESC, times_bought DESC, updated_at DESC
      LIMIT 8`),
    catalogFrequent: db.prepare(
      'SELECT * FROM catalog ORDER BY times_bought DESC, updated_at DESC LIMIT 24'),
    catalogUpsert: db.prepare(`
      INSERT INTO catalog (name_key, name, category, last_price, last_store)
      VALUES (@name_key, @name, @category, @price, @store)
      ON CONFLICT(name_key) DO UPDATE SET
        name       = excluded.name,
        category   = excluded.category,
        last_price = COALESCE(excluded.last_price, catalog.last_price),
        last_store = CASE WHEN excluded.last_price IS NOT NULL THEN excluded.last_store ELSE catalog.last_store END,
        updated_at = datetime('now')`),
    catalogBought: db.prepare(
      'UPDATE catalog SET times_bought = MAX(0, times_bought + ?) WHERE name_key = ?'),

    historyInsert: db.prepare(
      'INSERT INTO price_history (name_key, store, price, on_offer) VALUES (?, ?, ?, ?)'),
    historyUpdate: db.prepare('UPDATE price_history SET price = ?, on_offer = ? WHERE id = ?'),
    historyDelete: db.prepare('DELETE FROM price_history WHERE id = ?'),
    historyFor: db.prepare(`
      SELECT store, price, on_offer, recorded_at FROM price_history
      WHERE name_key = ? ORDER BY recorded_at DESC, id DESC LIMIT 50`),
  };

  const listOr404 = (listId) => {
    const list = q.list.get(listId);
    if (!list) throw new HttpError(404, 'Lista no encontrada');
    return list;
  };

  const listPayload = (listId) => {
    const list = listOr404(listId);
    const items = q.items.all(listId).map((i) => ({
      ...i,
      checked: Boolean(i.checked),
      on_offer: Boolean(i.on_offer),
    }));
    const sum = (arr) => Math.round(arr.reduce((s, i) => s + (i.unit_price ?? 0) * i.count, 0) * 100) / 100;
    return {
      ...list,
      items,
      totals: {
        estimated: sum(items),
        spent: sum(items.filter((i) => i.checked)),
        pending: sum(items.filter((i) => !i.checked)),
        unpriced: items.filter((i) => i.unit_price === null && !i.checked).length,
      },
    };
  };

  // ---------- Tiempo real (Server-Sent Events) ----------
  const clients = new Set();
  const broadcast = (event) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) res.write(data);
  };
  const changed = (listId) => {
    if (listId) q.touchList.run(listId);
    broadcast({ type: 'changed', listId: listId ?? null });
  };

  // ---------- Middleware ----------
  app.use(express.json({ limit: '100kb' }));
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'",
    });
    next();
  });

  app.get('/healthz', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });

  app.get('/api/auth', auth.statusHandler);
  app.post('/api/login', auth.loginHandler);
  app.post('/api/logout', auth.logoutHandler);

  const api = express.Router();
  api.use(auth.middleware);

  api.get('/meta', (_req, res) => res.json({ categories: CATEGORIES }));

  api.get('/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // evita que nginx/NPM acumule el stream
    });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
  });

  // --- Listas ---
  api.get('/lists', (_req, res) => res.json(q.lists.all()));

  api.post('/lists', (req, res) => {
    const name = str(req.body?.name, 'name', { required: true, max: 80 });
    const store = str(req.body?.store, 'store', { max: 80 }) ?? '';
    const budget = num(req.body?.budget, 'budget', { nullable: true }) ?? null;
    const { lastInsertRowid } = q.insertList.run(name, store, budget);
    changed(null);
    res.status(201).json(listPayload(lastInsertRowid));
  });

  api.get('/lists/:id', (req, res) => res.json(listPayload(id(req.params.id))));

  api.patch('/lists/:id', (req, res) => {
    const listId = id(req.params.id);
    listOr404(listId);
    const fields = {
      name: str(req.body?.name, 'name', { required: req.body?.name !== undefined, max: 80 }),
      store: str(req.body?.store, 'store', { max: 80 }),
      budget: num(req.body?.budget, 'budget', { nullable: true }),
    };
    const sets = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (sets.length) {
      db.prepare(`UPDATE lists SET ${sets.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...sets.map(([, v]) => v), listId);
    }
    changed(listId);
    res.json(listPayload(listId));
  });

  api.delete('/lists/:id', (req, res) => {
    const listId = id(req.params.id);
    listOr404(listId);
    q.deleteList.run(listId);
    changed(null);
    res.status(204).end();
  });

  api.post('/lists/:id/clear-checked', (req, res) => {
    const listId = id(req.params.id);
    listOr404(listId);
    q.clearChecked.run(listId);
    changed(listId);
    res.json(listPayload(listId));
  });

  // --- Artículos ---
  api.post('/lists/:id/items', (req, res) => {
    const listId = id(req.params.id);
    const list = listOr404(listId);
    const name = str(req.body?.name, 'name', { required: true, max: 120 });
    const key = nameKey(name);
    const known = q.catalogGet.get(key);

    const item = {
      list_id: listId,
      name,
      name_key: key,
      amount: str(req.body?.amount, 'amount', { max: 60 }) ?? '',
      count: num(req.body?.count, 'count', { min: 0.01, max: 999 }) ?? 1,
      // Si no mandan precio, se propone el último pagado.
      unit_price: num(req.body?.unit_price, 'unit_price', { nullable: true }) ?? known?.last_price ?? null,
      category: category(req.body?.category) ?? known?.category ?? guessCategory(key),
      note: str(req.body?.note, 'note', { max: 300 }) ?? '',
      on_offer: bool(req.body?.on_offer, 'on_offer') ?? 0,
    };

    const created = db.transaction(() => {
      const { lastInsertRowid } = q.insertItem.run(item);
      q.catalogUpsert.run({ name_key: key, name, category: item.category, price: null, store: list.store });
      return q.item.get(lastInsertRowid);
    })();
    changed(listId);
    res.status(201).json(created);
  });

  api.patch('/items/:id', (req, res) => {
    const itemId = id(req.params.id);
    const current = q.item.get(itemId);
    if (!current) throw new HttpError(404, 'Artículo no encontrado');
    const list = q.list.get(current.list_id);
    const b = req.body ?? {};

    const next = { ...current };
    const name = str(b.name, 'name', { required: b.name !== undefined, max: 120 });
    if (name !== undefined) Object.assign(next, { name, name_key: nameKey(name) });
    for (const [k, v] of Object.entries({
      amount: str(b.amount, 'amount', { max: 60 }),
      count: num(b.count, 'count', { min: 0.01, max: 999 }),
      unit_price: num(b.unit_price, 'unit_price', { nullable: true }),
      category: category(b.category),
      note: str(b.note, 'note', { max: 300 }),
      on_offer: bool(b.on_offer, 'on_offer'),
      checked: bool(b.checked, 'checked'),
    })) {
      if (v !== undefined) next[k] = v;
    }

    db.transaction(() => {
      // Historial de precios: una fila por artículo comprado, ligada al item para poder deshacer.
      if (!current.checked && next.checked) {
        next.checked_at = new Date().toISOString();
        if (next.unit_price !== null) {
          next.history_id = q.historyInsert.run(next.name_key, list.store, next.unit_price, next.on_offer)
            .lastInsertRowid;
        }
        q.catalogUpsert.run({ name_key: next.name_key, name: next.name, category: next.category, price: next.unit_price, store: list.store });
        q.catalogBought.run(1, next.name_key);
      } else if (current.checked && !next.checked) {
        if (current.history_id) q.historyDelete.run(current.history_id);
        q.catalogBought.run(-1, current.name_key);
        Object.assign(next, { checked_at: null, history_id: null });
      } else if (next.checked) {
        // Edición de un artículo ya comprado: mantener historial y catálogo coherentes.
        if (next.history_id && next.unit_price !== null) {
          q.historyUpdate.run(next.unit_price, next.on_offer, next.history_id);
        } else if (next.history_id && next.unit_price === null) {
          q.historyDelete.run(next.history_id);
          next.history_id = null;
        } else if (!next.history_id && next.unit_price !== null) {
          next.history_id = q.historyInsert.run(next.name_key, list.store, next.unit_price, next.on_offer)
            .lastInsertRowid;
        }
        q.catalogUpsert.run({ name_key: next.name_key, name: next.name, category: next.category, price: next.unit_price, store: list.store });
      } else {
        q.catalogUpsert.run({ name_key: next.name_key, name: next.name, category: next.category, price: null, store: list.store });
      }

      db.prepare(`
        UPDATE items SET name=@name, name_key=@name_key, amount=@amount, count=@count,
          unit_price=@unit_price, category=@category, note=@note, on_offer=@on_offer,
          checked=@checked, checked_at=@checked_at, history_id=@history_id,
          updated_at=datetime('now')
        WHERE id=@id`).run(next);
    })();

    changed(current.list_id);
    res.json(q.item.get(itemId));
  });

  api.delete('/items/:id', (req, res) => {
    const itemId = id(req.params.id);
    const current = q.item.get(itemId);
    if (!current) throw new HttpError(404, 'Artículo no encontrado');
    q.deleteItem.run(itemId); // el historial de precios se conserva a propósito
    changed(current.list_id);
    res.status(204).end();
  });

  // --- Catálogo e historial de precios ---
  api.get('/catalog', (req, res) => {
    const term = str(req.query.q, 'q', { max: 60 }) ?? '';
    if (!term) return res.json(q.catalogFrequent.all());
    const k = nameKey(term).replace(/[\\%_]/g, (c) => `\\${c}`);
    res.json(q.catalogSearch.all(`%${k}%`, `${k}%`));
  });

  api.get('/prices', (req, res) => {
    const name = str(req.query.name, 'name', { required: true, max: 120 });
    const key = nameKey(name);
    const rows = q.historyFor.all(key);
    const prices = rows.map((r) => r.price);
    res.json({
      name_key: key,
      history: rows.map((r) => ({ ...r, on_offer: Boolean(r.on_offer) })),
      stats: prices.length
        ? {
            min: Math.min(...prices),
            max: Math.max(...prices),
            avg: Math.round((prices.reduce((a, b) => a + b, 0) / prices.length) * 100) / 100,
            last: prices[0],
          }
        : null,
    });
  });

  // Copia de seguridad completa en JSON.
  api.get('/export', (_req, res) => {
    res.attachment(`cesta-backup-${new Date().toISOString().slice(0, 10)}.json`);
    res.json({
      exported_at: new Date().toISOString(),
      lists: db.prepare('SELECT * FROM lists').all(),
      items: db.prepare('SELECT * FROM items').all(),
      catalog: db.prepare('SELECT * FROM catalog').all(),
      price_history: db.prepare('SELECT * FROM price_history').all(),
    });
  });

  app.use('/api', api);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ruta no encontrada')));

  // ---------- Frontend estático ----------
  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders: (res, file) => {
        // El service worker y el HTML no deben cachearse para que las actualizaciones lleguen.
        if (file.endsWith('sw.js') || file.endsWith('.html')) res.set('Cache-Control', 'no-cache');
      },
    }),
  );

  // ---------- Errores ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON no válido' });
    console.error(err);
    res.status(500).json({ error: 'Error interno' });
  });

  app.closeEventStreams = () => {
    for (const r of clients) r.end();
    clients.clear();
  };

  return app;
}
