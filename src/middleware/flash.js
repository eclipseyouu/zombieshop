import { parseCookies } from './session.js';

export function setFlash(res, type, message) {
  const payload = encodeURIComponent(JSON.stringify([{ type, message }]));
  res.cookie('zmb_flash', payload, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 1000
  });
}

export function flashMiddleware(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  let flashes = [];
  if (cookies.zmb_flash) {
    try {
      const parsed = JSON.parse(decodeURIComponent(cookies.zmb_flash));
      if (Array.isArray(parsed)) flashes = parsed.filter((f) => f && typeof f.message === 'string').slice(0, 3);
    } catch {
      flashes = [];
    }
    res.clearCookie('zmb_flash', { path: '/' });
  }
  res.locals.flashes = flashes;
  res.locals.flash = flashes[0] || null;
  next();
}
