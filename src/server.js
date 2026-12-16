import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, seedIfEmpty } from './db.js';
import { createApp } from './app.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const config = {
  port: Number(process.env.PORT ?? 8080),
  host: process.env.HOST ?? '0.0.0.0',
  dbFile: process.env.DB_FILE ?? path.join(ROOT, 'data', 'cesta.db'),
  password: process.env.APP_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  // Detrás de un proxy inverso (Nginx Proxy Manager, Traefik, Caddy…) pon TRUST_PROXY=1
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false,
  seedFile: process.env.SEED_FILE === 'none' ? null : (process.env.SEED_FILE ?? path.join(ROOT, 'seed', 'tesco-douglas.json')),
};

const db = openDatabase(config.dbFile);
if (seedIfEmpty(db, config.seedFile)) console.log(`Base de datos inicializada con ${config.seedFile}`);

const app = createApp({ ...config, db });
const server = app.listen(config.port, config.host, () => {
  console.log(`Cesta escuchando en http://${config.host}:${config.port}`);
  if (!config.password) console.warn('AVISO: APP_PASSWORD no definida: la app no pide contraseña.');
});

const shutdown = (signal) => {
  console.log(`${signal} recibido, cerrando…`);
  app.closeEventStreams();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
