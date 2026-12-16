import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, seedIfEmpty } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';

let server;
let base;
let cookie = '';
let db;

const call = async (path, { method = 'GET', body, auth = true } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
};

before(async () => {
  db = openDatabase(':memory:');
  seedIfEmpty(db, fileURLToPath(new URL('../seed/tesco-douglas.json', import.meta.url)));
  const app = createApp({ db, password: 'secreta' });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
  db.close();
});

test('sin sesión la API devuelve 401', async () => {
  const r = await call('/api/lists', { auth: false });
  assert.equal(r.status, 401);
});

test('login con contraseña incorrecta falla', async () => {
  const r = await call('/api/login', { method: 'POST', body: { password: 'mal' } });
  assert.equal(r.status, 401);
});

test('login correcto emite cookie HttpOnly', async () => {
  const r = await call('/api/login', { method: 'POST', body: { password: 'secreta' } });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  cookie = setCookie.split(';')[0];
});

test('la lista de ejemplo se carga con totales', async () => {
  const lists = await call('/api/lists');
  assert.equal(lists.data.length, 1);
  const list = await call(`/api/lists/${lists.data[0].id}`);
  assert.equal(list.data.items.length, 22);
  // 2×4.15 + 4.69 + 2×2.29
  assert.equal(list.data.totals.estimated, 17.57);
  assert.equal(list.data.totals.spent, 0);
});

test('flujo completo: añadir, marcar con precio, historial, deshacer', async () => {
  const { data: list } = await call('/api/lists', { method: 'POST', body: { name: 'Test', store: 'Tesco Douglas', budget: '20' } });
  assert.equal(list.budget, 20);

  const { data: item, status } = await call(`/api/lists/${list.id}/items`, { method: 'POST', body: { name: 'Leche desnatada', count: 2 } });
  assert.equal(status, 201);
  assert.equal(item.category, 'lacteos-huevos', 'categoría adivinada');
  assert.equal(item.unit_price, null);

  // Marcar comprado con precio en formato europeo
  const checked = await call(`/api/items/${item.id}`, { method: 'PATCH', body: { checked: true, unit_price: '1,29' } });
  assert.equal(checked.data.checked, 1);
  assert.equal(checked.data.unit_price, 1.29);

  let full = await call(`/api/lists/${list.id}`);
  assert.equal(full.data.totals.spent, 2.58);

  let prices = await call(`/api/prices?name=${encodeURIComponent('LECHE desnatada')}`);
  assert.equal(prices.data.history.length, 1);
  assert.equal(prices.data.stats.last, 1.29);

  // Deshacer elimina la entrada del historial
  await call(`/api/items/${item.id}`, { method: 'PATCH', body: { checked: false } });
  prices = await call(`/api/prices?name=leche%20desnatada`);
  assert.equal(prices.data.history.length, 0);

  // Volver a añadirla en otra lista propone el último precio del catálogo
  await call(`/api/items/${item.id}`, { method: 'PATCH', body: { checked: true } });
  const { data: again } = await call(`/api/lists/${list.id}/items`, { method: 'POST', body: { name: 'leche desnatada' } });
  assert.equal(again.unit_price, 1.29);

  const cat = await call('/api/catalog?q=lech');
  assert.ok(cat.data.some((c) => c.name_key === 'leche desnatada'));

  // Vaciar comprados conserva el historial
  await call(`/api/lists/${list.id}/clear-checked`, { method: 'POST' });
  full = await call(`/api/lists/${list.id}`);
  assert.equal(full.data.items.filter((i) => i.checked).length, 0);
  prices = await call(`/api/prices?name=leche%20desnatada`);
  assert.equal(prices.data.history.length, 1);
});

test('validación de entrada', async () => {
  const { data: lists } = await call('/api/lists');
  const id = lists[0].id;
  assert.equal((await call(`/api/lists/${id}/items`, { method: 'POST', body: { name: '  ' } })).status, 400);
  assert.equal((await call(`/api/lists/${id}/items`, { method: 'POST', body: { name: 'x', unit_price: -1 } })).status, 400);
  assert.equal((await call(`/api/lists/${id}/items`, { method: 'POST', body: { name: 'x', category: 'nope' } })).status, 400);
  assert.equal((await call('/api/lists/abc')).status, 400);
  assert.equal((await call('/api/lists/9999')).status, 404);
});

test('borrar una lista borra sus artículos en cascada', async () => {
  const { data: list } = await call('/api/lists', { method: 'POST', body: { name: 'Temporal' } });
  await call(`/api/lists/${list.id}/items`, { method: 'POST', body: { name: 'Pan' } });
  assert.equal((await call(`/api/lists/${list.id}`, { method: 'DELETE' })).status, 204);
  const { n } = db.prepare('SELECT COUNT(*) n FROM items WHERE list_id = ?').get(list.id);
  assert.equal(n, 0);
});

test('healthz y estáticos', async () => {
  assert.equal((await call('/healthz', { auth: false })).status, 200);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
});
