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
  const coll = (path) => path.split('/')[0];
  const snapDoc = (path, data) => ({ id: path.split('/')[1], exists: data !== undefined, data: () => (data === undefined ? undefined : clone(data)) });

  function emit(path, type, data) {
    for (const fn of listeners.get(coll(path)) || []) {
      fn({ docChanges: () => [{ type, doc: snapDoc(path, data) }], metadata: { fromCache: false, hasPendingWrites: false } });
    }
  }
  async function apply(path, data, broadcast = true) {
    const existed = docs.has(path);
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
  }
  // Otra pestaña cambió algo: se relee de IndexedDB.
  if (bc) bc.onmessage = async ({ data }) => {
    const fresh = await LocalStore.all('docs');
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
      await LocalStore.put('blobs', id, blob);
      urls.set(id, URL.createObjectURL(blob));
      return { id, url: urls.get(id) };
    },
    async delete(id) { await LocalStore.del('blobs', id); URL.revokeObjectURL(urls.get(id) || ''); urls.delete(id); },
    url: (id) => urls.get(id) || '',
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
  return { db, assets, exportAll, importAll };
}
