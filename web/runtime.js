// ---------- almacén local (IndexedDB) con la misma forma que usaba el artifact ----------
// Documentos «coleccion/id» en un almacén y fotos (blobs) en otro. Todo vive en este dispositivo.
const LocalStore = (() => {
  const DB_NAME = 'cesta', VERSION = 1;
  let dbp;
  const open = () => (dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs');
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => resolve(r?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  const all = async (store) => {
    const d = await open();
    return new Promise((resolve, reject) => {
      const out = new Map();
      const req = d.transaction(store).objectStore(store).openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return resolve(out); out.set(c.key, c.value); c.continue(); };
      req.onerror = () => reject(req.error);
    });
  };
  return {
    all,
    put: (store, key, val) => tx(store, 'readwrite', (s) => s.put(val, key)),
    del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
    clear: (store) => tx(store, 'readwrite', (s) => s.clear()),
  };
})();

async function createLocalRuntime() {
  const docs = await LocalStore.all('docs');      // path → data
  const blobs = await LocalStore.all('blobs');    // id → Blob
  const urls = new Map([...blobs].map(([id, b]) => [id, URL.createObjectURL(b)]));
  const listeners = new Map();                    // colección → Set(fn)
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('cesta') : null;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  // Marcas de tiempo por documento (para sincronizar entre dispositivos): u = última escritura, t = borrado.
  const META_KEY = 'cesta.meta';
  const loadMeta = () => { try { const m = JSON.parse(localStorage.getItem(META_KEY) || '{}'); return { u: m.u || {}, t: m.t || {} }; } catch { return { u: {}, t: {} }; } };
  let meta = loadMeta();
  const saveMeta = () => { try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* sin espacio */ } };
  const hooks = { onLocal: null, onAsset: null };
  const coll = (path) => path.split('/')[0];
  const snapDoc = (path, data) => ({ id: path.split('/')[1], exists: data !== undefined, data: () => (data === undefined ? undefined : clone(data)) });

  function emit(path, type, data) {
    for (const fn of listeners.get(coll(path)) || []) {
      fn({ docChanges: () => [{ type, doc: snapDoc(path, data) }], metadata: { fromCache: false, hasPendingWrites: false } });
    }
  }
  async function apply(path, data, broadcast = true, ts = null) {
    const existed = docs.has(path);
    const remote = ts != null;
    const at = remote ? ts : Math.max(Date.now(), (meta.u[path] || meta.t[path] || 0) + 1);
    if (data === undefined) { delete meta.u[path]; if (existed || remote) meta.t[path] = at; }
    else { meta.u[path] = at; delete meta.t[path]; }
    saveMeta();
    if (data === undefined) {
      docs.delete(path);
      await LocalStore.del('docs', path);
      if (existed) emit(path, 'removed', undefined);
    } else {
      docs.set(path, data);
      await LocalStore.put('docs', path, data);
      emit(path, existed ? 'modified' : 'added', data);
    }
    if (broadcast) bc?.postMessage({ path });
    if (!remote) hooks.onLocal?.(path);
  }
  // Otra pestaña cambió algo: se relee de IndexedDB.
  if (bc) bc.onmessage = async ({ data }) => {
    const fresh = await LocalStore.all('docs');
    meta = loadMeta();
    if (data?.asset) {
      const b = (await LocalStore.all('blobs')).get(data.asset);
      if (b && !blobs.has(data.asset)) { blobs.set(data.asset, b); urls.set(data.asset, URL.createObjectURL(b)); }
      return;
    }
    const path = data?.path;
    if (!path) return;
    const v = fresh.get(path);
    const existed = docs.has(path);
    if (v === undefined) { if (existed) { docs.delete(path); emit(path, 'removed', undefined); } }
    else { docs.set(path, v); emit(path, existed ? 'modified' : 'added', v); }
  };

  const docRef = (path) => ({
    path, id: path.split('/')[1],
    get: async () => snapDoc(path, docs.get(path)),
    set: async (data) => apply(path, clone(data)),
    update: async (patch) => {
      if (!docs.has(path)) throw Object.assign(new Error('not_found'), { code: 'not_found' });
      await apply(path, { ...docs.get(path), ...clone(patch) });
    },
    delete: async () => apply(path, undefined),
  });
  const db = {
    doc: docRef,
    collection: (name) => ({
      doc: (id) => docRef(`${name}/${id}`),
      onSnapshot(next) {
        const set = listeners.get(name) || new Set();
        set.add(next);
        listeners.set(name, set);
        // Primera foto: todo lo que hay en la colección.
        queueMicrotask(() => {
          const changes = [...docs].filter(([p]) => coll(p) === name).map(([p, d]) => ({ type: 'added', doc: snapDoc(p, d) }));
          next({ docChanges: () => changes, metadata: { fromCache: false, hasPendingWrites: false } });
        });
        return () => set.delete(next);
      },
    }),
  };
  const assets = {
    async upload(blob) {
      const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      await assets.put(id, blob);
      hooks.onAsset?.(id);
      return { id, url: urls.get(id) };
    },
    /** Guarda una foto con id conocido (la que llega de otro dispositivo). */
    async put(id, blob) {
      await LocalStore.put('blobs', id, blob);
      blobs.set(id, blob);
      URL.revokeObjectURL(urls.get(id) || '');
      urls.set(id, URL.createObjectURL(blob));
      bc?.postMessage({ asset: id });
    },
    async delete(id) { await LocalStore.del('blobs', id); blobs.delete(id); URL.revokeObjectURL(urls.get(id) || ''); urls.delete(id); },
    url: (id) => urls.get(id) || '',
    has: (id) => blobs.has(id),
    get: (id) => blobs.get(id),
    ids: () => [...blobs.keys()],
  };
  /** Copia de seguridad: todos los documentos (sin fotos). */
  const exportAll = () => ({ app: 'cesta', version: 1, exportedAt: new Date().toISOString(),
    docs: Object.fromEntries([...docs].map(([p, d]) => [p, d])) });
  async function importAll(data, { replace = false } = {}) {
    const src = data?.docs && typeof data.docs === 'object' ? data.docs : null;
    if (!src) throw new Error('formato');
    if (replace) for (const p of [...docs.keys()]) await apply(p, undefined);
    let n = 0;
    for (const [p, d] of Object.entries(src)) {
      if (!/^[a-z]+\/[A-Za-z0-9_.~:@+-]+$/.test(p) || !d || typeof d !== 'object') continue;
      await apply(p, clone(d));
      n++;
    }
    return n;
  }
  navigator.storage?.persist?.().catch(() => {});
  /** Lo que necesita la sincronización: estado con marcas de tiempo y aplicar cambios que llegan de fuera. */
  const syncApi = {
    hooks,
    snapshot() {
      const out = { docs: {}, tombs: { ...meta.t } };
      for (const [p, d] of docs) out.docs[p] = { u: meta.u[p] || 1, d: clone(d) };
      return out;
    },
    applyRemote: (path, data, ts) => apply(path, data === undefined ? undefined : clone(data), true, ts),
    forgetTombs(before) { for (const [p, t] of Object.entries(meta.t)) if (t < before) delete meta.t[p]; saveMeta(); },
  };
  return { db, assets, exportAll, importAll, sync: syncApi };
}
