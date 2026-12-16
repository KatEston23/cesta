#!/usr/bin/env python3
"""Genera la versión web (GitHub Pages) en docs/ a partir de la página del artifact.

La lógica de listas, precios y menú es la misma; cambian:
  - los datos: IndexedDB del dispositivo (web/runtime.js) en vez del almacén del artifact;
  - el escáner: cámara + Open Food Facts + OCR local (web/scan.js) en vez de Claude;
  - la cabecera: PWA (manifest, iconos, service worker) y pantalla «Tus datos» (copia/importar).
Uso: python3 tools/build_web.py
"""
import pathlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "artifact" / "index.html"
OUT = ROOT / "docs"

s = SRC.read_text(encoding="utf-8")
runtime = (ROOT / "web" / "runtime.js").read_text(encoding="utf-8")
scan = (ROOT / "web" / "scan.js").read_text(encoding="utf-8")


def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        raise SystemExit(f"esperaba {count} coincidencia(s) y hay {n}: {old[:80]!r}")
    s = s.replace(old, new)


def cut(start, end, new, end_inclusive=True):
    """Sustituye desde `start` hasta `end` (incluido)."""
    global s
    i = s.index(start)
    j = s.index(end, i) + (len(end) if end_inclusive else 0)
    s = s[:i] + new + s[j:]


# --- cabecera: PWA ---
s = re.sub(r'<meta name="claude:search"[^>]*>\n', "", s)
rep('<title>Cesta</title>', '''<title>Cesta</title>
<meta name="theme-color" content="#0f766e">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Cesta">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icon-180.png">''')

# --- sin elementos de Claude ---
rep("claude-share,claude-people{--claude-color:var(--brand-ink);--claude-background:transparent}\n", "")
rep('''    <claude-people></claude-people>
    <claude-share></claude-share>
''', '''    <button class="ib" type="button" id="data-open" aria-label="Tus datos" title="Tus datos">⚙︎</button>
''')

# --- diálogo de producto nuevo ---
cut('<dialog id="d-scan">', '</dialog>', '''<dialog id="d-scan">
  <form id="f-scan" method="dialog">
    <div class="dh"><h2 id="s-title" tabindex="-1" autofocus>Añadir producto</h2><button class="ib" type="button" data-close aria-label="Cerrar">✕</button></div>
    <p class="for" id="s-for" hidden></p>
    <div class="scanbar">
      <button class="btn pri" type="button" id="s-cam-btn">📷 Escanear código</button>
      <label class="btn filebtn2">🖼️ Foto del código<input id="s-code-photo" type="file" accept="image/*" hidden></label>
    </div>
    <div id="s-cam" class="cam" hidden><video id="s-video" playsinline muted autoplay></video><div class="aim"></div></div>
    <p class="mut" id="s-status" role="status"></p>
    <div class="stk">
      <div class="prodhead">
        <div id="s-photo" class="ph" hidden></div>
        <div class="stk">
          <label>Nombre <input id="s-name" maxlength="120" required></label>
          <div class="row">
            <label>Marca <input id="s-brand" maxlength="80"></label>
            <label class="nw">Envase <input id="s-size" maxlength="30" placeholder="300 g"></label>
          </div>
        </div>
      </div>
      <div class="linkbox">
        <p class="lb">Es mi producto para…</p>
        <div class="chips" id="s-links"></div>
        <div class="row">
          <label>Alimento de la dieta o de la lista <input id="s-link" list="s-link-opts" maxlength="120" placeholder="Pechuga de pollo"></label>
          <button class="btn" type="button" id="s-link-add">Añadir</button>
        </div>
        <datalist id="s-link-opts"></datalist>
      </div>
      <div>
        <div class="nuthead"><span class="mut">Valores por 100 g / 100 ml</span>
          <label class="btn sm filebtn2">📄 Leer etiqueta<input id="s-label-photo" type="file" accept="image/*" hidden></label></div>
        <div class="nut" id="s-nut"></div>
      </div>
      <div class="row">
        <label>Código de barras <input id="s-barcode" inputmode="numeric" maxlength="20"></label>
        <label class="nw">Sección <select id="s-cat"></select></label>
      </div>
      <label class="btn filebtn2">🖼️ Foto del producto (opcional)<input id="s-front-photo" type="file" accept="image/*" hidden></label>
      <label>Nota <input id="s-note" maxlength="300"></label>
    </div>
    <div class="acts">
      <button class="btn dan" type="button" id="s-delete" hidden>Eliminar</button>
      <button class="btn" type="button" id="s-save" hidden>Guardar</button>
      <button class="btn pri" type="submit" id="s-save-add">Guardar</button>
    </div>
  </form>
</dialog>

<dialog id="d-data">
  <form id="f-data" method="dialog">
    <div class="dh"><h2 tabindex="-1" autofocus>Tus datos</h2><button class="ib" type="button" data-close aria-label="Cerrar">✕</button></div>
    <p class="mut">Las listas, precios, productos y la dieta se guardan <b>solo en este dispositivo</b>, en este navegador.
      Añade Cesta a la pantalla de inicio (Compartir › Añadir a pantalla de inicio) para que el iPhone no los borre, y descarga una copia de vez en cuando.</p>
    <div class="planbar">
      <button class="btn pri" type="button" id="data-export">⬇️ Descargar copia</button>
      <label class="btn filebtn2">⬆️ Importar copia<input id="data-file" type="file" accept="application/json,.json" hidden></label>
    </div>
    <label>O pega aquí los datos copiados desde la Cesta de Claude <textarea id="data-paste" rows="4" placeholder='{"app":"cesta",…}'></textarea></label>
    <div class="acts"><button class="btn pri" type="submit">Importar lo pegado</button></div>
  </form>
</dialog>''')
s = s.replace(".thumbs{", """.scanbar{display:flex;gap:.5rem;flex-wrap:wrap}
.filebtn2{display:inline-flex;align-items:center;justify-content:center;gap:.4rem}
.cam{position:relative;border-radius:14px;overflow:hidden;background:#000}
.cam video{display:block;width:100%;max-height:38vh;object-fit:cover}
.cam .aim{position:absolute;left:12%;right:12%;top:40%;height:20%;border:3px solid rgb(255 255 255/.85);border-radius:10px;box-shadow:0 0 0 999px rgb(0 0 0/.25)}
#s-status.busy::before{content:"⏳ "}
.for{margin:0;font-weight:650;color:var(--brand)}
.prodhead{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.8rem;align-items:start}
.prodhead .ph{width:84px;height:84px;border-radius:12px;overflow:hidden;background:var(--bg)}
.prodhead .ph img,.mini{width:100%;height:100%;object-fit:cover}
.mini{width:40px;height:40px;border-radius:8px;flex:none}
.linkbox{border:1px solid var(--line);border-radius:12px;padding:.6rem .7rem;display:grid;gap:.5rem}
.lb{margin:0;font-weight:650}
.chip button{border:0;background:none;color:inherit;cursor:pointer;padding:0 .1rem;font-size:.9rem}
.nuthead{display:flex;align-items:center;justify-content:space-between;gap:.5rem;margin-bottom:.4rem}
.thumbs{""", 1)

# --- lógica del escáner: se sustituye la de Claude ---
cut("// ---------- productos escaneados y sustitutos ----------",
    "\n\n// ---------- menú: leer la dieta", scan + "\n", end_inclusive=False)

# --- textos ---
rep('<button class="btn" type="button" id="i-scan">📷 Escanear un sustituto de este producto</button>',
    '<button class="btn" type="button" id="i-scan">📷 Ponerle cara: escanea el producto que compras</button>')

# --- «Copiar mis datos» sólo tiene sentido en el artifact (para traerlos aquí) ---
rep('      <button class="btn" id="copy-data" type="button">📋 Copiar mis datos</button>\n', "")
s = re.sub(r'\n<dialog id="d-copy">.*?</dialog>\n', "\n", s, count=1, flags=re.S)
s = re.sub(r"// ---------- copiar datos \(para pasarlos a la web de Cesta\) ----------\n.*?\n\}\);\n\n", "", s, count=1, flags=re.S)
for gone in ("copy-data", "d-copy", "copy-text"):
    if gone in s:
        raise SystemExit(f"queda {gone}")

# --- arranque: almacén local + pantalla de datos + service worker ---
rep('''const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ draft: $('add-input').value }));
hot?.ready?.((d) => { if (d?.draft) $('add-input').value = d.draft; });
''', '''$('add-input').value = store.get('cesta.draft', '');
$('add-input').addEventListener('input', () => store.set('cesta.draft', $('add-input').value));
''')
rep("  const db = await window.claude?.use?.('db');",
    "  let db = null;\n  try { window.cestaRuntime = await createLocalRuntime(); db = window.cestaRuntime.db; } catch { /* sin IndexedDB */ }")
rep("'No se puede acceder a los datos. Abre la página con tu sesión de Claude iniciada.'",
    "'Este navegador no deja guardar datos (¿modo privado?). Ábrelo en una pestaña normal.'")
rep("// ---------- arranque ----------", runtime + '''
// ---------- tus datos: copia e importación ----------
$('data-open').addEventListener('click', () => { $('data-paste').value = ''; $('d-data').showModal(); });
$('data-export').addEventListener('click', () => {
  const data = window.cestaRuntime?.exportAll();
  if (!data) return;
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cesta-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});
async function importText(text) {
  let data;
  try { data = JSON.parse(text); } catch { return toast('Eso no es una copia de Cesta'); }
  try {
    const n = await window.cestaRuntime.importAll(data);
    $('d-data').close();
    toast(`Importados ${n} datos`);
    render();
  } catch { toast('Eso no es una copia de Cesta'); }
}
$('data-file').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) importText(await f.text());
});
$('f-data').addEventListener('submit', (e) => { e.preventDefault(); const t = $('data-paste').value.trim(); if (t) importText(t); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- arranque ----------''')

assert "window.claude" not in s, "queda alguna referencia a window.claude"

OUT.mkdir(exist_ok=True)
(OUT / "index.html").write_text(s, encoding="utf-8")
for name in ("icon.svg", "icon-180.png", "icon-192.png", "icon-512.png"):
    shutil.copy(ROOT / "public" / name, OUT / name)
(OUT / ".nojekyll").write_text("")
print(f"docs/index.html: {len(s):,} bytes")
