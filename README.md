# 🧺 Cesta

Lista de la compra self-hosted al estilo Bring!, con **precios**, **historial de precios** y **sincronización en tiempo real** entre móviles.

- Baldosas por sección del súper: un toque marca el producto como comprado y otro lo desmarca. Al marcarlo sale un aviso con «Deshacer».
- Al marcar un producto sin precio, la app te lo pide (se puede desactivar por dispositivo).
- Totales: pendiente, en la cesta y total, con barra de presupuesto.
- Historial de precios por producto (mínimo, media y máximo, con tienda y fecha) y autocompletado con el último precio pagado.
- Atajo `2 x pan` para indicar unidades. Las ofertas se marcan con una etiqueta.
- Varias listas, cada una con su tienda y presupuesto.
- Se instala como PWA en iOS o Android («Añadir a pantalla de inicio») y funciona en modo claro u oscuro.
- Copia de seguridad en JSON desde el botón ⤓.

**Stack:** Node 22, Express 5, SQLite (better-sqlite3, en modo WAL) y JS sin framework ni paso de build. Imagen Docker sin usuario root.

## Versión sin servidor (artifact de Claude)

`artifact/index.html` es la misma app en un solo fichero, alojada como artifact de Claude. Usa la base de datos del artifact para guardar los datos y sincronizarlos en tiempo real, así que no necesita servidor. Abre el enlace del artifact en claude.ai (también en la app de Claude del móvil). Para compartir la lista, usa el botón Compartir y da permiso de **Contributor**: con permiso de Viewer solo se puede leer.

## Puesta en marcha (Docker)

```bash
cp .env.example .env        # edita APP_PASSWORD y SESSION_SECRET (openssl rand -hex 32)
docker compose up -d --build
# → http://IP-DEL-SERVIDOR:8080
```

La primera vez se carga la lista «Dieta – 3 días» de ejemplo. Para empezar con la base vacía usa `SEED_FILE=none`.

### Acceso desde el móvil fuera de casa
No expongas el puerto 8080 directamente a Internet. Tienes dos opciones:
- **Tailscale** (la recomendada): entra por la IP o el nombre MagicDNS del servidor. Con `tailscale serve --bg 8080` además tienes HTTPS, que es lo que permite instalarla como PWA con service worker.
- **Proxy inverso** (Nginx Proxy Manager, Caddy, Traefik) con HTTPS y `TRUST_PROXY=1`. Si usas nginx, desactiva el buffering en `/api/events` para que la sincronización sea instantánea (la app ya envía `X-Accel-Buffering: no`).

> El service worker y la instalación como PWA solo funcionan con HTTPS o en `localhost`. Por HTTP en la LAN la app funciona, pero se queda como una web normal.

## Variables de entorno

| Variable | Por defecto | Descripción |
|---|---|---|
| `APP_PASSWORD` | *(vacía: sin login)* | Contraseña compartida |
| `SESSION_SECRET` | derivado de la contraseña | Clave HMAC de las cookies de sesión (duran 90 días) |
| `TRUST_PROXY` | — | `1` si la app está detrás de un proxy inverso |
| `PORT` | `8080` | Puerto |
| `DB_FILE` | `/data/cesta.db` | Ruta de la base de datos SQLite |
| `SEED_FILE` | `seed/tesco-douglas.json` | Datos iniciales, o `none` |

## Copias de seguridad
- **JSON:** botón ⤓, o `GET /api/export`.
- **SQLite en caliente** (consistente aunque el contenedor esté en marcha):
  ```bash
  docker compose exec cesta node -e "require('better-sqlite3')('/data/cesta.db').backup('/data/backup.db').then(()=>console.log('ok'))"
  docker compose cp cesta:/data/backup.db ./cesta-$(date +%F).db
  ```

## Desarrollo
```bash
npm install
APP_PASSWORD=dev npm run dev   # http://localhost:8080
npm test                       # tests de la API (node:test)
```

## API
`GET/POST /api/lists` · `GET/PATCH/DELETE /api/lists/:id` · `POST /api/lists/:id/items` · `POST /api/lists/:id/clear-checked` · `PATCH/DELETE /api/items/:id` · `GET /api/catalog?q=` · `GET /api/prices?name=` · `GET /api/events` (SSE) · `GET /api/export` · `GET /healthz`
