// ---------- cuenta: sincronizar con un repositorio privado de GitHub ----------
// Todo (listas, precios, productos, dieta) va en «cesta.json» y las fotos en «fotos/<id>».
// Cada dispositivo guarda primero en local y sube los cambios unos segundos después; al abrir
// la app o volver a ella baja lo de los demás. Si dos dispositivos tocan lo mismo, gana lo último.
function createSync(rt, { onStatus = () => {}, onPhotos = () => {} } = {}) {
  const CFG_KEY = 'cesta.sync';
  const FILE = 'cesta.json';
  const TOMB_DAYS = 60;
  const API = 'https://api.github.com';
  let cfg = (() => { try { return JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); } catch { return null; } })();
  let running = null, again = false, timer = null;
  const state = { status: cfg ? 'idle' : 'off', message: '', last: cfg?.last || 0 };

  const setStatus = (status, message = '') => { Object.assign(state, { status, message }); onStatus({ ...state, repo: cfg?.repo || '' }); };
  const saveCfg = () => { if (cfg) localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); else localStorage.removeItem(CFG_KEY); };

  // --- base64 con UTF-8 ---
  const bytesToB64 = (bytes) => {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const b64ToText = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

  class SyncError extends Error {
    constructor(kind, status) { super(kind); this.kind = kind; this.status = status; }
  }
  async function gh(path, { method = 'GET', body, raw = false, auth = cfg } = {}) {
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new SyncError('offline'); }
    if (res.status === 401) throw new SyncError('auth', 401);
    if (res.status === 404) throw new SyncError('notfound', 404);
    if (res.status === 409 || res.status === 422) throw new SyncError('conflict', res.status);
    if (res.status === 403 || res.status === 429) throw new SyncError(res.headers.get('x-ratelimit-remaining') === '0' ? 'ratelimit' : 'forbidden', res.status);
    if (!res.ok) throw new SyncError('server', res.status);
    return raw ? res : res.json();
  }
  const contents = (p) => `/repos/${cfg.repo}/contents/${p.split('/').map(encodeURIComponent).join('/')}`;

  async function readRemote() {
    let meta;
    try { meta = await gh(contents(FILE)); } catch (e) { if (e.kind === 'notfound') return { sha: null, data: null }; throw e; }
    const text = meta.content ? b64ToText(meta.content) : await (await gh(contents(FILE), { raw: true })).text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* fichero estropeado: se reescribe */ }
    return { sha: meta.sha, data: data?.app === 'cesta' ? data : null };
  }

  /** Une lo de aquí con lo de GitHub. Devuelve lo que hay que subir (o null si ya coincide). */
  async function merge(remote) {
    const local = rt.sync.snapshot();
    const R = { docs: remote?.docs || {}, tombs: remote?.tombs || {}, photos: remote?.photos || [] };
    const out = { app: 'cesta', version: 2, docs: {}, tombs: {}, photos: [] };
    const cutoff = Date.now() - TOMB_DAYS * 864e5;
    let dirty = !remote;
    const paths = new Set([...Object.keys(local.docs), ...Object.keys(local.tombs), ...Object.keys(R.docs), ...Object.keys(R.tombs)]);
    for (const p of paths) {
      if (!/^[a-z]+\/[A-Za-z0-9_.~:@+-]+$/.test(p)) continue;
      const L = local.docs[p] ? { u: local.docs[p].u, d: local.docs[p].d } : local.tombs[p] ? { u: local.tombs[p] } : null;
      const Rm = R.docs[p] && typeof R.docs[p].d === 'object' ? { u: Number(R.docs[p].u) || 1, d: R.docs[p].d } : R.tombs[p] ? { u: Number(R.tombs[p]) } : null;
      const win = !Rm || (L && L.u > Rm.u) ? L : Rm;
      if (win === Rm && (!L || L.u !== Rm.u || !!L.d !== !!Rm.d)) await rt.sync.applyRemote(p, Rm.d, Rm.u);
      if (win === L && (!Rm || L.u !== Rm.u || !!L.d !== !!Rm.d)) dirty = true;
      if (win.d) out.docs[p] = { u: win.u, d: win.d };
      else if (win.u >= cutoff) out.tombs[p] = win.u;
      else if (Rm && !Rm.d) dirty = true; // borrado antiguo: se limpia del fichero
    }
    rt.sync.forgetTombs(cutoff);

    // Fotos: bajar las que faltan aquí, subir las que faltan allí.
    const remotePhotos = new Set(R.photos.filter((id) => /^[A-Za-z0-9_-]+$/.test(id)));
    let got = 0;
    for (const id of remotePhotos) {
      if (rt.assets.has(id)) continue;
      try {
        const blob = await (await gh(contents(`fotos/${id}`), { raw: true })).blob();
        await rt.assets.put(id, blob);
        got++;
      } catch (e) { if (e.kind !== 'notfound') throw e; remotePhotos.delete(id); dirty = true; }
    }
    if (got) onPhotos();
    for (const id of rt.assets.ids()) {
      if (remotePhotos.has(id) || !/^[A-Za-z0-9_-]+$/.test(id)) continue;
      const blob = rt.assets.get(id);
      const content = bytesToB64(new Uint8Array(await blob.arrayBuffer()));
      try {
        await gh(contents(`fotos/${id}`), { method: 'PUT', body: { message: 'Cesta: foto', content } });
      } catch (e) { if (e.kind !== 'conflict') throw e; } // ya estaba subida
      remotePhotos.add(id);
      dirty = true;
    }
    out.photos = [...remotePhotos];
    return dirty ? out : null;
  }

  async function cycle() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { sha, data } = await readRemote();
      const next = await merge(data);
      if (!next) return;
      next.savedAt = new Date().toISOString();
      const content = bytesToB64(new TextEncoder().encode(JSON.stringify(next)));
      try {
        await gh(contents(FILE), { method: 'PUT', body: { message: 'Cesta: cambios', content, ...(sha ? { sha } : {}) } });
        return;
      } catch (e) {
        if (e.kind !== 'conflict') throw e; // otro dispositivo escribió a la vez: se vuelve a unir
      }
    }
    throw new SyncError('conflict');
  }

  const MESSAGES = {
    offline: 'Sin conexión. Tus cambios están guardados aquí y se subirán al volver la red.',
    auth: 'La clave no vale o ha caducado. Crea una nueva y vuelve a conectar.',
    notfound: 'No encuentro el repositorio, o la clave no tiene acceso a él.',
    forbidden: 'La clave no tiene permiso para escribir en el repositorio (Contents: Read and write).',
    ratelimit: 'GitHub pide esperar un poco. Se reintentará solo.',
    conflict: 'Otro dispositivo estaba guardando a la vez. Se reintentará solo.',
    server: 'GitHub no responde bien ahora mismo. Se reintentará solo.',
  };

  async function syncNow() {
    if (!cfg) return;
    if (running) { again = true; return running; }
    setStatus('syncing');
    running = (async () => {
      try {
        do { again = false; await cycle(); } while (again);
        cfg.last = Date.now(); saveCfg();
        state.last = cfg.last;
        setStatus('ok');
      } catch (e) {
        setStatus('error', MESSAGES[e.kind] || 'No se pudo sincronizar.');
        if (e.kind !== 'auth' && e.kind !== 'notfound' && e.kind !== 'forbidden') schedule(60000);
      } finally { running = null; }
    })();
    return running;
  }
  function schedule(ms = 2500) {
    if (!cfg) return;
    clearTimeout(timer);
    timer = setTimeout(syncNow, ms);
  }

  /** Comprueba el repositorio y la clave antes de guardarlos en este dispositivo. */
  async function connect(repoRaw, tokenRaw) {
    const repo = String(repoRaw || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$|\/+$/g, '');
    const token = String(tokenRaw || '').trim();
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('Escribe el repositorio como usuario/nombre.');
    if (!token) throw new Error('Falta la clave.');
    let info;
    try { info = await gh(`/repos/${repo}`, { auth: { token } }); } catch (e) { throw new Error(MESSAGES[e.kind] || 'No se pudo comprobar.'); }
    if (!info.private) throw new Error('Ese repositorio es público: tus datos quedarían a la vista de todos. Hazlo privado o usa otro.');
    if (info.permissions && info.permissions.push === false) throw new Error(MESSAGES.forbidden);
    cfg = { repo: info.full_name || repo, token, last: 0 };
    saveCfg();
    await syncNow();
    if (state.status === 'error') { const m = state.message; disconnect(); throw new Error(m); }
  }
  function disconnect() {
    clearTimeout(timer);
    cfg = null; saveCfg();
    setStatus('off');
  }

  rt.sync.hooks.onLocal = () => schedule();
  rt.sync.hooks.onAsset = () => schedule();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(300); });
  window.addEventListener('online', () => schedule(300));
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0); }, 120000);
  if (cfg) schedule(0);
  setTimeout(() => onStatus({ ...state, repo: cfg?.repo || '' }), 0);

  return { connect, disconnect, syncNow, get connected() { return !!cfg; }, get state() { return { ...state, repo: cfg?.repo || '' }; } };
}
