// Cesta – cliente sin dependencias ni paso de build.
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');

const state = {
  categories: [],
  catById: new Map(),
  list: null,          // lista abierta (con items y totales)
  route: { name: 'lists' },
  editingItem: null,
  editingListId: null,
};

const ASK_PRICE_KEY = 'cesta.askPrice';
const askPrice = () => localStorage.getItem(ASK_PRICE_KEY) !== '0';

// Icono por producto (estilo baldosa); si no hay coincidencia se usa el de la sección.
const ITEM_EMOJI = [
  [/aceite|oil/, '🫒'], [/sal\b|salt|especia|spice|sazonador|seasoning|pimenton|oregano/, '🧂'],
  [/tomate|tomato/, '🍅'], [/patata|potato/, '🥔'], [/boniato|sweet potato/, '🍠'],
  [/cebolla|onion/, '🧅'], [/ajo|garlic/, '🧄'], [/pimiento|pepper/, '🫑'],
  [/lechuga|lettuce|rucula|rocket|espinaca|spinach|salad/, '🥬'], [/brocoli|broccoli/, '🥦'],
  [/pepino|cucumber/, '🥒'], [/zanahoria|carrot/, '🥕'], [/champi|mushroom/, '🍄'],
  [/aguacate|avocado/, '🥑'], [/limon|lemon/, '🍋'], [/mandarina|naranja|orange|easy peeler/, '🍊'],
  [/platano|banana/, '🍌'], [/manzana|apple/, '🍎'], [/pera\b|pear/, '🍐'], [/kiwi/, '🥝'],
  [/fresa|strawberr/, '🍓'], [/uva|grape/, '🍇'],
  [/huevo|egg/, '🥚'], [/leche|milk/, '🥛'], [/queso|cheese|mozzarella|cottage|requeson/, '🧀'],
  [/yogur/, '🥣'], [/mantequilla|butter/, '🧈'],
  [/wrap|tortilla integral|fajita/, '🌯'], [/pan\b|bread|bagel|baguette/, '🍞'], [/ryvita|wasa|crispbread|tortita/, '🍘'],
  [/salmon|merluza|cod|pescado|fish|atun|tuna/, '🐟'], [/gamba|prawn|shrimp/, '🦐'],
  [/pollo|chicken/, '🍗'], [/pavo|turkey/, '🦃'], [/jamon|ham\b|bacon/, '🥓'],
  [/ternera|beef|carne picada|mince|burger|hamburguesa|cerdo|pork|lomo/, '🥩'],
  [/arroz|rice/, '🍚'], [/pasta|macarron|espagueti|spaghetti|fideo/, '🍝'],
  [/miel|honey/, '🍯'], [/cafe|coffee/, '☕'], [/agua|water/, '💧'], [/cerveza|beer/, '🍺'], [/vino|wine/, '🍷'],
  [/chocolate|cacao/, '🍫'], [/galleta|biscuit|cookie/, '🍪'], [/cacahuete|peanut|nuez|nueces|nut/, '🥜'],
  [/papel higienico|toilet/, '🧻'], [/jabon|soap|gel/, '🧼'], [/detergente|lejia|bleach|fairy/, '🧴'],
];
const itemEmoji = (item) =>
  ITEM_EMOJI.find(([re]) => re.test(item.name_key))?.[1] ?? state.catById.get(item.category)?.emoji ?? '🛒';

// ---------- Utilidades ----------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const eur = new Intl.NumberFormat('es-IE', { style: 'currency', currency: 'EUR' });
const money = (n) => (n === null || n === undefined ? '—' : eur.format(n));

/** Acepta "4,15", "4.15", "€4.15"; devuelve null si está vacío y NaN si no es válido. */
const parsePrice = (v) => {
  const t = String(v ?? '').replace(/[€\s]/g, '').replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

const fmtDate = (iso) => new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`)
  .toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: '2-digit' });

let toastTimer;
function toast(message, action) {
  const el = $('#toast');
  el.replaceChildren(document.createTextNode(message));
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.addEventListener('click', () => { el.hidden = true; action.run(); });
    el.append(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 5000 : 2500);
}

class UnauthorizedError extends Error {}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401) {
    showLogin();
    throw new UnauthorizedError();
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

const fail = (err) => {
  if (err instanceof UnauthorizedError) return;
  console.error(err);
  toast(navigator.onLine ? err.message : 'Sin conexión');
};

// ---------- Router ----------
function parseRoute() {
  const m = location.hash.match(/^#\/list\/(\d+)/);
  return m ? { name: 'list', id: Number(m[1]) } : { name: 'lists' };
}

async function render() {
  state.route = parseRoute();
  try {
    if (state.route.name === 'list') await renderList(state.route.id);
    else await renderLists();
  } catch (err) {
    fail(err);
  }
}

// ---------- Vista: todas las listas ----------
async function renderLists() {
  const lists = await api('/lists');
  state.list = null;
  document.title = 'Cesta';
  view.innerHTML = `
    <header class="topbar">
      <h1>🧺 Cesta</h1>
      <a class="icon-btn" href="/api/export" title="Descargar copia de seguridad" aria-label="Copia de seguridad">⤓</a>
      <button class="icon-btn" id="logout" title="Cerrar sesión" aria-label="Cerrar sesión">⎋</button>
    </header>
    <div class="content">
      <div class="cards">
        ${lists.length ? lists.map((l) => `
          <a class="card" href="#/list/${l.id}">
            <h2>${esc(l.name)}</h2>
            <div class="meta">
              ${l.store ? `<span>📍 ${esc(l.store)}</span>` : ''}
              <span>🛒 ${l.pending_items} pendientes de ${l.total_items}</span>
              <span>💶 ${money(l.estimated_total)}${l.budget ? ` / ${money(l.budget)}` : ''}</span>
            </div>
          </a>`).join('') : '<p class="empty">Aún no hay listas. Crea la primera.</p>'}
      </div>
    </div>
    <button class="fab" id="new-list">＋ Nueva lista</button>`;
  $('#new-list').addEventListener('click', () => openListDialog(null));
  $('#logout').addEventListener('click', async () => {
    await api('/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });
}

// ---------- Vista: una lista ----------
async function renderList(id, { keepScroll = false } = {}) {
  const list = await api(`/lists/${id}`);
  state.list = list;
  document.title = `${list.name} · Cesta`;

  const pending = list.items.filter((i) => !i.checked);
  const done = list.items.filter((i) => i.checked);

  const groups = state.categories
    .map((c) => ({ cat: c, items: pending.filter((i) => i.category === c.id) }))
    .filter((g) => g.items.length);

  const y = window.scrollY;
  const hadFocus = document.activeElement?.id === 'add-input';
  const draft = $('#add-input')?.value ?? '';

  view.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="#/" aria-label="Volver">←</a>
      <h1>${esc(list.name)}${list.store ? `<span class="sub">${esc(list.store)}</span>` : ''}</h1>
      <button class="icon-btn" id="edit-list" aria-label="Ajustes de la lista">⚙︎</button>
    </header>
    <div class="add-bar">
      <form id="add-form" autocomplete="off">
        <input id="add-input" name="name" placeholder="Añadir: leche, 2 x pan…" maxlength="120"
               enterkeyhint="done" aria-label="Añadir artículo">
        <button class="btn primary" type="submit">Añadir</button>
      </form>
      <ul class="suggestions" id="suggestions" hidden></ul>
    </div>
    <div class="content">
      ${groups.length ? groups.map((g) => `
        <h3 class="section-title">${g.cat.emoji} ${esc(g.cat.label)}</h3>
        <div class="grid">${g.items.map(tile).join('')}</div>`).join('')
        : '<p class="empty">🎉 ¡Todo comprado!</p>'}
      ${done.length ? `
        <h3 class="section-title">✅ En la cesta (${done.length})<span class="spacer"></span>
          <button class="btn small" id="clear-checked">Vaciar</button></h3>
        <div class="grid">${done.map(tile).join('')}</div>` : ''}
    </div>
    ${totalsBar(list)}`;

  $('#add-input').value = draft;
  if (hadFocus) $('#add-input').focus();
  applyBudgetWidths();
  if (keepScroll) window.scrollTo(0, y);
}

function tile(item) {
  const total = item.unit_price !== null ? item.unit_price * item.count : null;
  return `
    <div class="tile ${item.checked ? 'done' : ''} ${total !== null ? 'has-price' : ''}" role="button" tabindex="0"
         data-id="${item.id}" aria-pressed="${item.checked}"
         title="${esc(item.note || item.name)}">
      ${item.on_offer ? '<span class="offer">OFERTA</span>' : ''}
      <button class="edit" type="button" data-edit="${item.id}" aria-label="Editar ${esc(item.name)}">✎</button>
      <span class="emoji" aria-hidden="true">${itemEmoji(item)}</span>
      <span class="name">${esc(item.name)}</span>
      ${item.amount ? `<span class="amount">${esc(item.amount)}</span>` : ''}
      ${total !== null ? `<span class="price">${money(total)}</span>` : ''}
    </div>`;
}

function totalsBar(list) {
  const { totals, budget } = list;
  const pct = budget ? Math.min(100, (totals.estimated / budget) * 100) : 0;
  return `
    <footer class="totals">
      <div class="inner">
        <div><div class="label">Pendiente</div><div class="value">${money(totals.pending)}</div></div>
        <div><div class="label">En la cesta</div><div class="value">${money(totals.spent)}</div></div>
        <div><div class="label">Total</div><div class="value">${money(totals.estimated)}</div></div>
        ${budget ? `<div class="budget ${totals.estimated > budget ? 'over' : ''}" title="Presupuesto ${money(budget)}"><span data-pct="${pct.toFixed(1)}"></span></div>` : ''}
        ${totals.unpriced ? `<div class="note">${totals.unpriced} artículo(s) pendiente(s) sin precio</div>` : ''}
      </div>
    </footer>`;
}

// La CSP no permite atributos style inline: el ancho se aplica vía CSSOM.
const applyBudgetWidths = () => {
  for (const span of view.querySelectorAll('.budget span[data-pct]')) {
    span.style.width = `${span.dataset.pct}%`;
  }
};

// ---------- Acciones sobre artículos ----------
async function toggleItem(itemId) {
  const item = state.list?.items.find((i) => i.id === itemId);
  if (!item) return;

  if (!item.checked && item.unit_price === null && askPrice()) {
    openPriceDialog(item);
    return;
  }
  await setChecked(item, !item.checked);
}

async function setChecked(item, checked, extra = {}) {
  const el = view.querySelector(`.tile[data-id="${item.id}"]`);
  el?.classList.add('busy');
  try {
    await api(`/items/${item.id}`, { method: 'PATCH', body: { checked, ...extra } });
    await refresh();
    if (checked) {
      toast(`${item.name} ✓`, { label: 'Deshacer', run: () => setChecked(item, false).catch(fail) });
    }
  } catch (err) {
    el?.classList.remove('busy');
    fail(err);
  }
}

async function addItem(rawName, fromCatalog) {
  // "2 x pan" o "2x pan" → count = 2
  let name = rawName.trim();
  let count;
  const m = name.match(/^(\d+(?:[.,]\d+)?)\s*x\s+(.+)$/i);
  if (m) {
    count = Number(m[1].replace(',', '.'));
    name = m[2];
  }
  if (!name) return;
  const body = { name };
  if (count) body.count = count;
  if (fromCatalog?.category) body.category = fromCatalog.category;
  await api(`/lists/${state.list.id}/items`, { method: 'POST', body });
  $('#add-input').value = '';
  hideSuggestions();
  await refresh();
}

let refreshing = null;
async function refresh() {
  // Colapsa refrescos simultáneos (acción local + evento SSE).
  if (refreshing) return refreshing;
  refreshing = (state.route.name === 'list'
    ? renderList(state.route.id, { keepScroll: true })
    : renderLists()
  ).finally(() => { refreshing = null; });
  return refreshing;
}

// ---------- Autocompletado ----------
let suggestTimer;
let suggestions = [];
function hideSuggestions() {
  const ul = $('#suggestions');
  if (ul) ul.hidden = true;
}
async function updateSuggestions(term) {
  const ul = $('#suggestions');
  if (!ul) return;
  const clean = term.replace(/^\d+(?:[.,]\d+)?\s*x\s+/i, '').trim();
  if (clean.length < 2) return hideSuggestions();
  suggestions = await api(`/catalog?q=${encodeURIComponent(clean)}`).catch(() => []);
  const inList = new Set(state.list.items.filter((i) => !i.checked).map((i) => i.name_key));
  suggestions = suggestions.filter((s) => !inList.has(s.name_key));
  if (!suggestions.length) return hideSuggestions();
  ul.innerHTML = suggestions.map((s, idx) => `
    <li><button type="button" data-suggest="${idx}">
      <span>${itemEmoji(s)} ${esc(s.name)}</span>
      <span class="muted">${s.last_price !== null ? money(s.last_price) : ''}</span>
    </button></li>`).join('');
  ul.hidden = false;
}

// ---------- Diálogos ----------
const itemDialog = $('#item-dialog');
const itemForm = $('#item-form');

async function openItemDialog(itemId) {
  const item = state.list.items.find((i) => i.id === itemId);
  if (!item) return;
  state.editingItem = item;
  const f = itemForm.elements;
  f.name.value = item.name;
  f.amount.value = item.amount;
  f.count.value = item.count;
  f.unit_price.value = item.unit_price ?? '';
  f.unit_price.placeholder = item.catalog_last_price !== null && item.catalog_last_price !== undefined
    ? `Último: ${money(item.catalog_last_price)}` : '—';
  f.on_offer.checked = item.on_offer;
  f.category.value = item.category;
  f.note.value = item.note;
  $('#price-history').innerHTML = '';
  itemDialog.showModal();

  const h = await api(`/prices?name=${encodeURIComponent(item.name)}`).catch(() => null);
  if (h?.history.length && state.editingItem === item) {
    $('#price-history').innerHTML = `
      <h3>Historial de precios</h3>
      <div class="stats">
        <span>Mín. <b>${money(h.stats.min)}</b></span>
        <span>Media <b>${money(h.stats.avg)}</b></span>
        <span>Máx. <b>${money(h.stats.max)}</b></span>
      </div>
      <table>${h.history.slice(0, 8).map((r) => `
        <tr><td>${fmtDate(r.recorded_at)} · ${esc(r.store || '—')}${r.on_offer ? ' · 🏷️' : ''}</td>
            <td>${money(r.price)}</td></tr>`).join('')}
      </table>`;
  }
}

itemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = itemForm.elements;
  const price = parsePrice(f.unit_price.value);
  if (Number.isNaN(price)) return toast('Precio no válido');
  try {
    await api(`/items/${state.editingItem.id}`, {
      method: 'PATCH',
      body: {
        name: f.name.value,
        amount: f.amount.value,
        count: Number(f.count.value) || 1,
        unit_price: price,
        on_offer: f.on_offer.checked,
        category: f.category.value,
        note: f.note.value,
      },
    });
    itemDialog.close();
    await refresh();
  } catch (err) { fail(err); }
});

$('#item-delete').addEventListener('click', async () => {
  const item = state.editingItem;
  if (!item || !confirm(`¿Eliminar "${item.name}"?`)) return;
  try {
    await api(`/items/${item.id}`, { method: 'DELETE' });
    itemDialog.close();
    await refresh();
  } catch (err) { fail(err); }
});

const priceDialog = $('#price-dialog');
const priceForm = $('#price-form');
let pricingItem = null;

function openPriceDialog(item) {
  pricingItem = item;
  $('#price-title').textContent = item.name;
  const last = item.catalog_last_price;
  $('#price-hint').textContent = [
    item.count !== 1 ? `${item.count} uds.` : '',
    last !== null && last !== undefined ? `Última vez: ${money(last)}` : '',
  ].filter(Boolean).join(' · ') || '¿Cuánto cuesta cada unidad?';
  priceForm.elements.unit_price.value = '';
  priceForm.elements.on_offer.checked = item.on_offer;
  priceDialog.showModal();
  priceForm.elements.unit_price.focus();
}

priceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const price = parsePrice(priceForm.elements.unit_price.value);
  if (Number.isNaN(price)) return toast('Precio no válido');
  priceDialog.close();
  await setChecked(pricingItem, true, { unit_price: price, on_offer: priceForm.elements.on_offer.checked });
});
$('#price-skip').addEventListener('click', async () => {
  priceDialog.close();
  await setChecked(pricingItem, true);
});

const listDialog = $('#list-dialog');
const listForm = $('#list-form');

function openListDialog(list) {
  state.editingListId = list?.id ?? null;
  $('#list-dialog-title').textContent = list ? 'Ajustes de la lista' : 'Nueva lista';
  const f = listForm.elements;
  f.name.value = list?.name ?? '';
  f.store.value = list?.store ?? '';
  f.budget.value = list?.budget ?? '';
  f.ask_price.checked = askPrice();
  $('#list-delete').hidden = !list;
  listDialog.showModal();
}

listForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = listForm.elements;
  const budget = parsePrice(f.budget.value);
  if (Number.isNaN(budget)) return toast('Presupuesto no válido');
  localStorage.setItem(ASK_PRICE_KEY, f.ask_price.checked ? '1' : '0');
  const body = { name: f.name.value, store: f.store.value, budget };
  try {
    if (state.editingListId) {
      await api(`/lists/${state.editingListId}`, { method: 'PATCH', body });
      listDialog.close();
      await refresh();
    } else {
      const created = await api('/lists', { method: 'POST', body });
      listDialog.close();
      location.hash = `#/list/${created.id}`;
    }
  } catch (err) { fail(err); }
});

$('#list-delete').addEventListener('click', async () => {
  if (!confirm('¿Borrar la lista entera? El historial de precios se conserva.')) return;
  try {
    await api(`/lists/${state.editingListId}`, { method: 'DELETE' });
    listDialog.close();
    location.hash = '#/';
  } catch (err) { fail(err); }
});

for (const btn of document.querySelectorAll('[data-close]')) {
  btn.addEventListener('click', () => btn.closest('dialog').close());
}

// ---------- Login ----------
const loginDialog = $('#login-dialog');
function showLogin() {
  if (!loginDialog.open) loginDialog.showModal();
}
loginDialog.addEventListener('cancel', (e) => e.preventDefault()); // no se puede cerrar sin entrar
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#login-error');
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: e.target.elements.password.value }),
  });
  if (!res.ok) {
    err.textContent = (await res.json().catch(() => ({}))).error || 'Error';
    err.hidden = false;
    return;
  }
  err.hidden = true;
  e.target.reset();
  loginDialog.close();
  await boot();
});

// ---------- Delegación de eventos en la vista ----------
view.addEventListener('click', (e) => {
  const edit = e.target.closest('[data-edit]');
  if (edit) return openItemDialog(Number(edit.dataset.edit));

  const t = e.target.closest('.tile');
  if (t) return toggleItem(Number(t.dataset.id)).catch(fail);

  const sug = e.target.closest('[data-suggest]');
  if (sug) {
    const s = suggestions[Number(sug.dataset.suggest)];
    return addItem(s.name, s).catch(fail);
  }

  if (e.target.closest('#clear-checked')) {
    return api(`/lists/${state.list.id}/clear-checked`, { method: 'POST' }).then(refresh).catch(fail);
  }
  if (e.target.closest('#edit-list')) return openListDialog(state.list);
});

view.addEventListener('keydown', (e) => {
  const t = e.target.closest('.tile');
  if (t && (e.key === 'Enter' || e.key === ' ') && e.target === t) {
    e.preventDefault();
    toggleItem(Number(t.dataset.id)).catch(fail);
  }
  if (e.target.id === 'add-input' && e.key === 'Escape') hideSuggestions();
});

view.addEventListener('submit', (e) => {
  if (e.target.id !== 'add-form') return;
  e.preventDefault();
  addItem(e.target.elements.name.value).catch(fail);
});

view.addEventListener('input', (e) => {
  if (e.target.id !== 'add-input') return;
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => updateSuggestions(e.target.value), 150);
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.add-bar')) hideSuggestions();
});

// ---------- Tiempo real ----------
let events;
function connectEvents() {
  events?.close();
  events = new EventSource('/api/events');
  let timer;
  events.onmessage = (msg) => {
    const ev = JSON.parse(msg.data);
    if (ev.type !== 'changed') return;
    // Solo refrescar si afecta a lo que se está viendo; con un pequeño debounce.
    if (state.route.name === 'list' && ev.listId && ev.listId !== state.route.id) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!document.querySelector('dialog[open]')) refresh().catch(fail);
    }, 200);
  };
}

const updateOnline = () => {
  $('#offline').hidden = navigator.onLine;
  if (navigator.onLine && state.categories.length) refresh().catch(fail);
};
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.categories.length) refresh().catch(fail);
});

// ---------- Arranque ----------
async function boot() {
  const { authenticated } = await fetch('/api/auth').then((r) => r.json());
  if (!authenticated) return showLogin();

  const meta = await api('/meta');
  state.categories = meta.categories;
  state.catById = new Map(meta.categories.map((c) => [c.id, c]));
  itemForm.elements.category.innerHTML = meta.categories
    .map((c) => `<option value="${c.id}">${c.emoji} ${esc(c.label)}</option>`).join('');

  connectEvents();
  await render();
}

window.addEventListener('hashchange', render);
updateOnline();
boot().catch(fail);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('SW no registrado', err));
}
