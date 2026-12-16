// ---------- mis productos: la «cara» de cada alimento de la lista ----------
// Escanear = decir qué producto concreto compras para un alimento de la dieta («Es mi producto para…»).
// Todo ocurre en el móvil: el código se lee con la cámara (ZXing), los datos salen de Open Food Facts
// y, si el producto no está, la etiqueta nutricional se lee con OCR local (Tesseract).
const NUT = [
  ['kcal', 'Energía (kcal)'], ['protein', 'Proteína (g)'], ['carbs', 'Hidratos (g)'], ['sugars', 'Azúcares (g)'],
  ['fat', 'Grasa (g)'], ['satFat', 'Saturadas (g)'], ['fibre', 'Fibra (g)'], ['salt', 'Sal (g)'],
];
$('s-cat').innerHTML = $('i-cat').innerHTML;
$('s-nut').innerHTML = NUT.map(([k, l]) => `<label>${l}<input id="n-${k}" inputmode="decimal"></label>`).join('');

const SC = { productId: null, forItem: null, links: [], files: [], urls: [], imageUrl: '', reader: null };
const getAssets = async () => window.cestaRuntime?.assets || null;
const loadScript = (src, global) => new Promise((resolve, reject) => {
  if (window[global]) return resolve(window[global]);
  const sc = document.createElement('script');
  sc.src = src;
  sc.onload = () => (window[global] ? resolve(window[global]) : reject(new Error(global)));
  sc.onerror = () => reject(new Error(global));
  document.head.append(sc);
});
let zxingP, tessP;
const loadZXing = () => (zxingP ??= loadScript('https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js', 'ZXing').catch((e) => { zxingP = null; throw e; }));
const loadTesseract = () => (tessP ??= loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', 'Tesseract').catch((e) => { tessP = null; throw e; }));

/** Reduce la foto a JPEG para guardarla y leerla sin gastar de más. */
async function shrink(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.85));
  } catch { return file; }
}
function barcodeHints(Z) {
  const hints = new Map();
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
  return hints;
}
async function readBarcodeFromImage(blob) {
  const Z = await loadZXing();
  const reader = new Z.BrowserMultiFormatReader(barcodeHints(Z));
  const url = URL.createObjectURL(blob);
  try { return (await reader.decodeFromImageUrl(url)).getText(); } catch { return ''; } finally { URL.revokeObjectURL(url); }
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const STOP = new Set(['with', 'from', 'tesco', 'pack', 'para', 'tipo', 'bote', 'sobre', 'unidades', 'carne']);
const sig = (k) => [...new Set(String(k).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d/.test(w)))];
/** Parecido entre dos nombres (0–1): igual, uno contiene al otro, o comparten la mayoría de palabras clave. */
function matchScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const short = a.length < b.length ? a : b;
  if (short.length >= 5 && (a.includes(b) || b.includes(a))) return 0.9;
  const A = sig(a), B = new Set(sig(b));
  const shared = A.filter((w) => B.has(w)).length;
  const min = Math.min(A.length, B.size);
  if (!min || (shared < 2 && min > 1)) return 0;
  return shared / min;
}
const relates = (forKey, itemKey) => matchScore(forKey, itemKey) >= 0.6;
const linksOf = (p) => (p.substitutes || []).filter((x) => x.keep !== false);
/** Tu producto para alguno de estos nombres (o null). */
function bestProductFor(keys, preferId, min = 0.6) {
  if (preferId && S.products.get(preferId)) return S.products.get(preferId);
  let best = null, bestScore = 0;
  for (const p of S.products.values()) {
    const names = [nameKey(prodTitle(p)), nameKey(p.name || ''), ...linksOf(p).map((x) => x.forKey || nameKey(x.for))];
    let sc = 0;
    for (const k of keys) for (const n of names) sc = Math.max(sc, matchScore(n, k));
    if (sc < min) continue;
    sc += (p.updatedAt || 0) / 1e15;
    if (sc > bestScore) { best = p; bestScore = sc; }
  }
  return best;
}
/** Copia los artículos de una lista a otra nueva, usando tu producto si lo tienes. */
async function copyItems(fromId, toId, useProds) {
  const src = itemsOf(fromId);
  let swapped = 0;
  const now = Date.now();
  await Promise.all(src.map((it, n) => {
    const ingredient = it.ingredient || it.name;
    const p = useProds && bestProductFor([nameKey(ingredient), it.nameKey], it.productId);
    const title = p ? prodTitle(p).slice(0, 120) : it.name;
    const key = nameKey(title);
    if (p && key !== it.nameKey) swapped++;
    const item = {
      listId: toId, name: title, nameKey: key, ingredient, productId: p ? p.id : (it.productId || null),
      amount: it.amount || (p?.size ?? ''), count: it.count || 1,
      unitPrice: S.catalog.get(docId(key))?.lastPrice ?? (p ? null : it.unitPrice ?? null),
      category: p && CAT.has(p.category) ? p.category : it.category,
      note: p && key !== it.nameKey ? linkNote(p, ingredient) : (it.note || ''),
      onOffer: false, checked: false, checkedAt: null, createdAt: now + n,
    };
    return write(`items/${newId('i')}`, (ref) => ref.set(item)).catch(() => {});
  }));
  touchList(toId);
  toast(src.length ? `${src.length} artículos copiados${swapped ? `, ${swapped} con tus productos` : ''}` : 'La lista de origen estaba vacía');
}
const prodTitle = (p) => [p.brand, p.name].filter(Boolean).join(' ');
const nutLine = (p) => {
  const n = p.per100 || {};
  const parts = [n.kcal != null && `${n.kcal} kcal`, n.protein != null && `${n.protein} g prot.`,
    n.carbs != null && `${n.carbs} g hidr.`, n.fat != null && `${n.fat} g grasa`].filter(Boolean);
  return parts.length ? `${parts.join(' · ')} /100 g` : 'Sin datos nutricionales';
};
const photoUrl = (p) => (p.photos?.[0] && window.cestaRuntime?.assets.url(p.photos[0])) || p.imageUrl || '';
function setStatus(t, busy = false) { $('s-status').textContent = t || ''; $('s-status').classList.toggle('busy', busy); }

// --- alimentos de la dieta a los que se puede «poner cara» ---
function linkOptions() {
  const set = new Set();
  try { for (const d of dietDishes()) for (const i of d.ingredients) if (!i.pantry) set.add(i.canon); } catch { /* sin dieta */ }
  for (const it of S.items.values()) set.add(it.ingredient || it.name);
  return [...set].sort((a, b) => a.localeCompare(b, 'es'));
}
function renderLinks() {
  $('s-links').innerHTML = SC.links.map((f, n) => `<span class="chip">${esc(f)}<button type="button" data-unlink="${n}" aria-label="Quitar">✕</button></span>`).join('')
    || '<span class="mut">Ninguno todavía: elige abajo para qué alimento compras este producto.</span>';
}
function addLink(v) {
  const f = String(v || '').trim().slice(0, 120);
  if (!f || SC.links.some((x) => nameKey(x) === nameKey(f))) return;
  SC.links.push(f);
  renderLinks();
}
$('s-links').addEventListener('click', (e) => {
  const b = e.target.closest('[data-unlink]');
  if (!b) return;
  SC.links.splice(Number(b.dataset.unlink), 1);
  renderLinks();
});
$('s-link-add').addEventListener('click', () => { addLink($('s-link').value); $('s-link').value = ''; });
$('s-link').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLink($('s-link').value); $('s-link').value = ''; } });

function fillForm(p, { keepFilled = false } = {}) {
  const setv = (id, v) => { if (!keepFilled || !$(id).value) $(id).value = v ?? ''; };
  setv('s-name', p.name);
  setv('s-brand', p.brand);
  setv('s-size', p.size);
  setv('s-barcode', p.barcode);
  if (!keepFilled || !SC.productId) $('s-cat').value = CAT.has(p.category) ? p.category : guessCat(nameKey(p.name || $('s-name').value || ''));
  for (const [k] of NUT) setv(`n-${k}`, p.per100?.[k]);
  if (!keepFilled) $('s-note').value = p.note || '';
  if (p.imageUrl) SC.imageUrl = p.imageUrl;
  renderPhoto();
}
function renderPhoto() {
  const img = SC.urls[0] || SC.imageUrl || (SC.productId && photoUrl(S.products.get(SC.productId) || {}));
  $('s-photo').innerHTML = img ? `<img src="${esc(img)}" alt="">` : '';
  $('s-photo').hidden = !img;
}

function openScan({ product = null, forItem = null } = {}) {
  stopCamera();
  SC.urls.forEach((u) => URL.revokeObjectURL(u));
  const target = forItem ? S.items.get(forItem) : null;
  Object.assign(SC, { productId: product?.id || null, forItem, files: [], urls: [], imageUrl: product?.imageUrl || '',
    links: product ? linksOf(product).map((x) => x.for) : (target ? [target.ingredient || target.name] : []) });
  $('s-title').textContent = product ? 'Mi producto' : 'Añadir producto';
  $('s-for').hidden = !target;
  $('s-for').textContent = target ? `Para: ${target.ingredient || target.name}` : '';
  $('s-link-opts').innerHTML = linkOptions().map((o) => `<option value="${esc(o)}">`).join('');
  fillForm(product || {});
  if (!product) { for (const id of ['s-name', 's-brand', 's-size', 's-barcode', 's-note']) $(id).value = ''; for (const [k] of NUT) $(`n-${k}`).value = ''; }
  renderLinks();
  setStatus(product ? '' : 'Escanea el código de barras: se busca el producto en Open Food Facts.');
  $('s-delete').hidden = !product;
  $('s-save-add').textContent = target ? 'Guardar y usar en la lista' : (S.lastList && S.lists.has(S.lastList) ? 'Guardar y añadir a la lista' : 'Guardar');
  $('s-save').hidden = $('s-save-add').textContent === 'Guardar';
  if ($('d-item').open) $('d-item').close();
  $('d-scan').showModal();
}
$('d-scan').addEventListener('close', stopCamera);

// --- cámara en vivo para el código de barras ---
async function startCamera() {
  try {
    setStatus('Abriendo la cámara…', true);
    const Z = await loadZXing();
    stopCamera();
    const reader = new Z.BrowserMultiFormatReader(barcodeHints(Z), 300);
    SC.reader = reader;
    $('s-cam').hidden = false;
    $('s-cam-btn').textContent = '■ Parar cámara';
    await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, $('s-video'), (res) => {
      if (!res || SC.reader !== reader) return;
      const code = res.getText();
      stopCamera();
      navigator.vibrate?.(60);
      onBarcode(code);
    });
    setStatus('Apunta al código de barras.');
  } catch (e) {
    stopCamera();
    setStatus(e?.name === 'NotAllowedError'
      ? 'No hay permiso para la cámara. Actívalo en Ajustes › Safari › Cámara, o usa «Foto del código».'
      : 'No se pudo abrir la cámara. Usa «Foto del código».');
  }
}
function stopCamera() {
  try { SC.reader?.reset(); } catch { /* ya parada */ }
  SC.reader = null;
  if ($('s-cam')) { $('s-cam').hidden = true; $('s-cam-btn').textContent = '📷 Escanear código'; }
}
$('s-cam-btn').addEventListener('click', () => (SC.reader ? stopCamera() : startCamera()));
$('s-code-photo').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  setStatus('Buscando el código en la foto…', true);
  try {
    const code = await readBarcodeFromImage(await shrink(f, 1600));
    if (code) onBarcode(code); else setStatus('No encuentro un código en esa foto. Acércate más y que salga recto y nítido.');
  } catch { setStatus('No se pudo cargar el lector de códigos. Revisa la conexión.'); }
});

// --- Open Food Facts ---
const OFF_FIELDS = 'product_name,product_name_es,product_name_en,brands,quantity,nutriments,image_front_small_url,image_front_url,categories_tags';
async function lookupOFF(code) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`, { signal: ctl.signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    if (j.status !== 1 || !j.product) return null;
    const p = j.product, n = p.nutriments || {};
    const kcal = n['energy-kcal_100g'] ?? (n['energy_100g'] != null ? n['energy_100g'] / 4.184 : null);
    return {
      name: String(p.product_name_es || p.product_name_en || p.product_name || '').trim().slice(0, 120),
      brand: String(p.brands || '').split(',')[0].trim().slice(0, 80),
      size: String(p.quantity || '').trim().slice(0, 30),
      imageUrl: p.image_front_small_url || p.image_front_url || '',
      per100: {
        kcal: num(kcal), protein: num(n.proteins_100g), carbs: num(n.carbohydrates_100g), sugars: num(n.sugars_100g),
        fat: num(n.fat_100g), satFat: num(n['saturated-fat_100g']), fibre: num(n.fiber_100g), salt: num(n.salt_100g),
      },
    };
  } finally { clearTimeout(t); }
}
async function onBarcode(code) {
  code = String(code).replace(/\D/g, '');
  $('s-barcode').value = code;
  const known = [...S.products.values()].find((p) => p.barcode === code && p.id !== SC.productId);
  if (known) {
    toast('Ya tenías este producto guardado');
    const links = SC.links;
    openScan({ product: known, forItem: SC.forItem });
    for (const l of links) addLink(l);
    return;
  }
  setStatus(`Código ${code}. Buscando en Open Food Facts…`, true);
  try {
    const off = await lookupOFF(code);
    if (!off) { setStatus(`Código ${code}: no está en Open Food Facts. Haz una foto de la etiqueta nutricional o rellénalo a mano.`); return; }
    fillForm({ ...off, barcode: code, category: guessCat(nameKey(off.name)) });
    const missing = NUT.filter(([k]) => off.per100[k] == null).length;
    setStatus(`Encontrado en Open Food Facts${missing ? `; faltan ${missing} valores: puedes leer la etiqueta` : ''}. Revisa y guarda.`);
  } catch {
    setStatus(`Código ${code}. No se pudo consultar Open Food Facts (¿sin conexión?). Prueba otra vez o rellénalo a mano.`);
  }
}

// --- etiqueta nutricional con OCR en el móvil ---
const LABEL_RX = [
  ['kcal', /(\d+(?:[.,]\d+)?)\s*k?\s*kcal/i, null],
  ['satFat', /(saturates|saturated|saturadas)/i, null],
  ['fat', /^\s*(fat|grasas?|total fat)\b/i, /saturat/i],
  ['sugars', /(sugars|az[uú]cares)/i, null],
  ['carbs', /(carbohydrate|hidratos)/i, null],
  ['fibre', /(fibre|fiber|fibra)/i, null],
  ['protein', /(protein|prote[ií]nas?)/i, null],
  ['salt', /^\s*(salt|sal)\b/i, null],
];
/**
 * El OCR suele leer la «g» de «0.5g» como un 9 («0.59»). Si el número no lleva «g» detrás y acaba en 9
 * con 2+ decimales, o pasa de 100 g por 100 g, ese 9 final sobra.
 */
function fixOcrGram(raw, hasG) {
  let t = String(raw).replace(',', '.');
  if (!hasG && /9$/.test(t) && (/\.\d{2,}$/.test(t) || Number(t) > 100)) t = t.slice(0, -1);
  return num(t);
}
/** Saca los valores por 100 g del texto de la etiqueta (la 1.ª columna suele ser «per 100g»). */
function parseLabel(text) {
  const out = {};
  const lines = String(text).replace(/[|]/g, ' ').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const fixed = line.replace(/(\d)[oO](?=\d|\s*g)/g, (_, d) => `${d}0`).replace(/(\s)[oO](?=[.,]\d)/g, (_, s) => `${s}0`);
    for (const [k, rx, not] of LABEL_RX) {
      if (out[k] != null || (not && not.test(fixed))) continue;
      if (k === 'kcal') { const m = fixed.match(rx); if (m) out.kcal = num(m[1]); continue; }
      if (!rx.test(fixed)) continue;
      const after = fixed.slice(fixed.search(rx));
      const m = after.match(/<?\s*(\d+(?:[.,]\d+)?)(\s*g)?/);
      if (m) out[k] = fixOcrGram(m[1], !!m[2]);
    }
  }
  return out;
}
$('s-label-photo').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  setStatus('Leyendo la etiqueta en el móvil… la primera vez descarga el lector (unos segundos).', true);
  try {
    const T = await loadTesseract();
    const img = await shrink(f, 2000);
    const { data } = await T.recognize(img, 'eng+spa');
    const vals = parseLabel(data?.text || '');
    const got = Object.keys(vals).length;
    fillForm({ per100: vals }, { keepFilled: true });
    setStatus(got ? `Leídos ${got} de 8 valores de la etiqueta. Revísalos: el lector puede confundir números.` : 'No he podido leer valores. Prueba con la etiqueta recta, bien iluminada y llenando la foto.');
  } catch {
    setStatus('No se pudo cargar el lector de etiquetas. Revisa la conexión.');
  }
});
$('s-front-photo').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  SC.urls.forEach((u) => URL.revokeObjectURL(u));
  SC.files = [f];
  SC.urls = [URL.createObjectURL(f)];
  renderPhoto();
});

function collectProduct() {
  const name = $('s-name').value.trim().slice(0, 120);
  if (!name) { toast('Pon un nombre al producto'); $('s-name').focus(); return null; }
  const per100 = {};
  for (const [k] of NUT) per100[k] = num($(`n-${k}`).value);
  const pending = $('s-link').value.trim();
  if (pending) addLink(pending);
  return {
    name, brand: $('s-brand').value.trim().slice(0, 80), size: $('s-size').value.trim().slice(0, 30),
    barcode: $('s-barcode').value.replace(/\D/g, '').slice(0, 20), category: $('s-cat').value, per100,
    substitutes: SC.links.map((f) => ({ for: f, forKey: nameKey(f), note: '', keep: true })),
    note: $('s-note').value.trim().slice(0, 300), imageUrl: SC.imageUrl || '',
  };
}
async function saveProduct(alsoUse) {
  const data = collectProduct();
  if (!data) return;
  const id = SC.productId || newId('p');
  const prev = S.products.get(id);
  let photos = [...(prev?.photos || [])];
  if (SC.files.length) {
    const assets = await getAssets();
    try {
      const up = await assets.upload(await shrink(SC.files[0], 900));
      for (const old of photos) assets.delete(old).catch(() => {});
      photos = [up.id];
    } catch { /* la ficha se guarda aunque falle la foto */ }
  }
  const doc = { ...data, photos, createdAt: prev?.createdAt || Date.now(), updatedAt: Date.now() };
  try { await write(`products/${id}`, (ref) => ref.set(doc)); } catch { return; }
  const forItem = SC.forItem;
  $('d-scan').close();
  toast('Producto guardado');
  if (!alsoUse) return;
  const target = forItem && S.items.get(forItem);
  if (target) return useSubstitute(target, { ...doc, id });
  if (S.lastList && S.lists.has(S.lastList)) {
    await addProductToList({ ...doc, id }, S.lastList);
    if (location.hash.slice(1) !== S.lastList) location.hash = S.lastList;
  }
}
$('s-save').addEventListener('click', () => saveProduct(false));
$('f-scan').addEventListener('submit', (e) => { e.preventDefault(); saveProduct($('s-save-add').textContent !== 'Guardar'); });
$('s-delete').addEventListener('click', async () => {
  const p = S.products.get(SC.productId);
  if (!p) return;
  $('d-scan').close();
  if (!(await confirmBox(`¿Eliminar «${prodTitle(p)}» de tus productos?`))) return;
  await write(`products/${p.id}`, (ref) => ref.delete()).catch(() => {});
  const assets = await getAssets();
  for (const a of p.photos || []) await assets?.delete(a).catch(() => {});
});

function linkNote(p, forName) {
  return [forName && nameKey(forName) !== nameKey(prodTitle(p)) ? `Tu producto para: ${forName}` : '', p.size ? `Envase ${p.size}` : '']
    .filter(Boolean).join(' · ').slice(0, 300);
}
async function addProductToList(p, listId) {
  const key = nameKey(prodTitle(p));
  const firstFor = linksOf(p)[0]?.for;
  const item = {
    listId, name: prodTitle(p).slice(0, 120), nameKey: key, amount: p.size || '', count: 1,
    unitPrice: S.catalog.get(docId(key))?.lastPrice ?? null, category: CAT.has(p.category) ? p.category : guessCat(key),
    note: linkNote(p, firstFor), onOffer: false, checked: false, checkedAt: null, createdAt: Date.now(), productId: p.id,
    ingredient: firstFor || null,
  };
  await write(`items/${newId('i')}`, (ref) => ref.set(item)).catch(() => {});
  touchList(listId);
  toast(`Añadido: ${item.name}`);
}
/** Pone tu producto en un artículo de la lista, recordando el alimento de la dieta que cubre. */
async function useSubstitute(item, p) {
  const title = prodTitle(p).slice(0, 120);
  const ingredient = item.ingredient || item.name;
  const patch = {
    name: title, nameKey: nameKey(title), unitPrice: S.catalog.get(docId(nameKey(title)))?.lastPrice ?? item.unitPrice ?? null,
    category: CAT.has(p.category) ? p.category : item.category, productId: p.id, ingredient,
    note: [linkNote(p, ingredient), item.note && !/^Tu producto para/.test(item.note) ? item.note : ''].filter(Boolean).join(' · ').slice(0, 300),
  };
  await write(`items/${item.id}`, (ref) => ref.update(patch)).catch(() => {});
  toast(`Ahora es: ${title}`, {
    label: 'Deshacer',
    run: () => write(`items/${item.id}`, (ref) => ref.update({
      name: item.name, nameKey: item.nameKey, unitPrice: item.unitPrice ?? null,
      category: item.category, note: item.note || '', productId: item.productId || null, ingredient: item.ingredient || null,
    })).catch(() => {}),
  });
}

function renderItemSubs() {
  const it = S.items.get(S.editing);
  const el = $('item-subs');
  if (!it) { el.innerHTML = ''; return; }
  const cur = it.productId && S.products.get(it.productId);
  const keys = [it.nameKey, nameKey(it.ingredient || '')].filter(Boolean);
  const matches = [...S.products.values()].filter((p) => p.id !== it.productId &&
    linksOf(p).some((x) => keys.some((k) => relates(x.forKey || nameKey(x.for), k))));
  el.innerHTML = (cur ? `<h3>Su cara</h3><div class="s">${photoUrl(cur) ? `<img class="mini" src="${esc(photoUrl(cur))}" alt="">` : ''}
      <span>${esc(prodTitle(cur))}<br><span class="mut">${esc([cur.size, nutLine(cur)].filter(Boolean).join(' · '))}</span></span>
      <button class="btn sm" type="button" data-see="${esc(cur.id)}">Ver</button></div>` : '') +
    (matches.length ? `<h3>${cur ? 'Otros productos tuyos para esto' : 'Tus productos para esto'}</h3>${matches.map((p) => `<div class="s">
      ${photoUrl(p) ? `<img class="mini" src="${esc(photoUrl(p))}" alt="">` : ''}
      <span>${esc(prodTitle(p))}<br><span class="mut">${esc([p.size, nutLine(p)].filter(Boolean).join(' · '))}</span></span>
      <button class="btn sm" type="button" data-use="${esc(p.id)}">Usar</button></div>`).join('')}` : '');
  $('i-scan').textContent = cur ? '📷 Cambiar su cara (escanear otro producto)' : '📷 Ponerle cara: escanea el producto que compras';
}
$('item-subs').addEventListener('click', (e) => {
  const it = S.items.get(S.editing);
  const see = e.target.closest('[data-see]');
  if (see) { const p = S.products.get(see.dataset.see); if (p) openScan({ product: p, forItem: S.editing }); return; }
  const b = e.target.closest('[data-use]');
  const p = b && S.products.get(b.dataset.use);
  if (!it || !p) return;
  $('d-item').close();
  useSubstitute(it, p);
});
$('i-scan').addEventListener('click', () => openScan({ forItem: S.editing }));
for (const b of document.querySelectorAll('.scan-open')) b.addEventListener('click', () => openScan());

function renderProducts() {
  document.title = 'Mis productos · Cesta';
  const ps = [...S.products.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const target = S.lastList && S.lists.get(S.lastList);
  $('prods-sub').textContent = `${ps.length} guardado(s)`;
  $('prods').innerHTML = ps.length ? ps.map((p) => {
    const links = linksOf(p);
    const img = photoUrl(p);
    return `<article class="card prod">
      <div class="ph">${img ? `<img src="${esc(img)}" alt="">` : emojiFor(nameKey(p.name || ''), p.category)}</div>
      <div>
        <h2>${esc(prodTitle(p))}</h2>
        <div class="nutline">${esc([p.size, nutLine(p)].filter(Boolean).join(' · '))}</div>
        ${links.length ? `<div class="chips">${links.map((x) => `<span class="chip">Para: ${esc(x.for)}</span>`).join('')}</div>` : '<div class="mut">Sin alimento asignado</div>'}
        <div class="row2">
          ${target ? `<button class="btn sm pri" type="button" data-add="${esc(p.id)}">Añadir a «${esc(target.name)}»</button>` : ''}
          <button class="btn sm" type="button" data-open="${esc(p.id)}">Ver / editar</button>
        </div>
      </div></article>`;
  }).join('') : '<p class="empty">Aún no tienes productos. Pulsa 📷 y escanea el código de barras de lo que compras.</p>';
}
$('prods').addEventListener('click', (e) => {
  const add = e.target.closest('[data-add]');
  if (add) { const p = S.products.get(add.dataset.add); if (p && S.lastList) addProductToList(p, S.lastList); return; }
  const op = e.target.closest('[data-open]');
  if (op) { const p = S.products.get(op.dataset.open); if (p) openScan({ product: p }); }
});
