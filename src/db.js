import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Migraciones incrementales. Cada entrada se aplica una sola vez y su índice
 * se guarda en PRAGMA user_version. Nunca edites una migración ya publicada:
 * añade una nueva al final.
 */
const MIGRATIONS = [
  `
  CREATE TABLE lists (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    store       TEXT    NOT NULL DEFAULT '',
    budget      REAL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE items (
    id          INTEGER PRIMARY KEY,
    list_id     INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    name_key    TEXT    NOT NULL,
    amount      TEXT    NOT NULL DEFAULT '',   -- texto libre: "291 g", "1 bolsa"
    count       REAL    NOT NULL DEFAULT 1,    -- unidades a pagar
    unit_price  REAL,                          -- € por unidad (NULL = sin precio)
    category    TEXT    NOT NULL DEFAULT 'otros',
    note        TEXT    NOT NULL DEFAULT '',
    on_offer    INTEGER NOT NULL DEFAULT 0,
    checked     INTEGER NOT NULL DEFAULT 0,
    checked_at  TEXT,
    history_id  INTEGER,                       -- fila de price_history creada al marcarlo
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_items_list ON items(list_id, checked);

  -- Catálogo de productos ya usados: autocompletado + último precio conocido.
  CREATE TABLE catalog (
    name_key      TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    category      TEXT NOT NULL DEFAULT 'otros',
    last_price    REAL,
    last_store    TEXT NOT NULL DEFAULT '',
    times_bought  INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Un registro por cada compra marcada con precio.
  CREATE TABLE price_history (
    id           INTEGER PRIMARY KEY,
    name_key     TEXT    NOT NULL,
    store        TEXT    NOT NULL DEFAULT '',
    price        REAL    NOT NULL,
    on_offer     INTEGER NOT NULL DEFAULT 0,
    recorded_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_price_history_key ON price_history(name_key, recorded_at);
  `,
];

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });

  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  return db;
}

/** Clave normalizada para agrupar el mismo producto aunque cambie mayúsculas/acentos. */
export function nameKey(name) {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Carga una lista de ejemplo solo si la base de datos está vacía. */
export function seedIfEmpty(db, seedFile) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM lists').get();
  if (n > 0 || !seedFile || !fs.existsSync(seedFile)) return false;

  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const insertList = db.prepare(
    'INSERT INTO lists (name, store, budget) VALUES (?, ?, ?)',
  );
  const insertItem = db.prepare(`
    INSERT INTO items (list_id, name, name_key, amount, count, unit_price, category, note, on_offer)
    VALUES (@list_id, @name, @name_key, @amount, @count, @unit_price, @category, @note, @on_offer)
  `);

  db.transaction(() => {
    for (const list of seed.lists) {
      const { lastInsertRowid } = insertList.run(list.name, list.store ?? '', list.budget ?? null);
      for (const it of list.items) {
        insertItem.run({
          list_id: lastInsertRowid,
          name: it.name,
          name_key: nameKey(it.name),
          amount: it.amount ?? '',
          count: it.count ?? 1,
          unit_price: it.unit_price ?? null,
          category: it.category ?? 'otros',
          note: it.note ?? '',
          on_offer: it.on_offer ? 1 : 0,
        });
      }
    }
  })();
  return true;
}
