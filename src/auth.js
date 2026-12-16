import crypto from 'node:crypto';

const COOKIE = 'cesta_session';
const SESSION_DAYS = 90;

/**
 * Autenticación mínima con una contraseña compartida (uso doméstico).
 * La sesión es una cookie firmada con HMAC: "<expira>.<firma>".
 * Si no se configura APP_PASSWORD, la app queda abierta (solo para LAN de confianza).
 */
export function createAuth({ password, secret }) {
  const enabled = Boolean(password);
  // Si no hay SESSION_SECRET, se deriva de la contraseña: cambiarla invalida las sesiones.
  const key = crypto
    .createHash('sha256')
    .update(secret || `cesta:${password ?? ''}`)
    .digest();

  const sign = (payload) => crypto.createHmac('sha256', key).update(payload).digest('base64url');

  const issue = () => {
    const exp = String(Date.now() + SESSION_DAYS * 86_400_000);
    return `${exp}.${sign(exp)}`;
  };

  const verify = (token) => {
    if (typeof token !== 'string') return false;
    const [exp, sig] = token.split('.');
    if (!exp || !sig) return false;
    const expected = Buffer.from(sign(exp));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
    return Number(exp) > Date.now();
  };

  const checkPassword = (candidate) => {
    if (typeof candidate !== 'string') return false;
    // Comparar hashes de igual longitud evita filtrar la longitud de la contraseña.
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(password).digest();
    return crypto.timingSafeEqual(a, b);
  };

  const readCookie = (req) => {
    const header = req.headers.cookie ?? '';
    for (const part of header.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === COOKIE) return decodeURIComponent(v.join('='));
    }
    return null;
  };

  // Limitador sencillo de intentos de login por IP (en memoria).
  const attempts = new Map();
  const tooManyAttempts = (ip) => {
    const now = Date.now();
    const rec = attempts.get(ip);
    if (!rec || now - rec.start > 15 * 60_000) {
      attempts.set(ip, { start: now, count: 1 });
      return false;
    }
    rec.count += 1;
    return rec.count > 10;
  };

  return {
    enabled,

    middleware(req, res, next) {
      if (!enabled || verify(readCookie(req))) return next();
      res.status(401).json({ error: 'unauthorized' });
    },

    loginHandler(req, res) {
      if (!enabled) return res.json({ ok: true });
      if (tooManyAttempts(req.ip)) {
        return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
      }
      if (!checkPassword(req.body?.password)) {
        return res.status(401).json({ error: 'Contraseña incorrecta' });
      }
      attempts.delete(req.ip);
      res.cookie(COOKIE, issue(), {
        httpOnly: true,
        sameSite: 'lax',
        secure: req.secure,
        maxAge: SESSION_DAYS * 86_400_000,
        path: '/',
      });
      res.json({ ok: true });
    },

    logoutHandler(_req, res) {
      res.clearCookie(COOKIE, { path: '/' });
      res.json({ ok: true });
    },

    statusHandler(req, res) {
      res.json({ authRequired: enabled, authenticated: !enabled || verify(readCookie(req)) });
    },
  };
}
