import express from 'express';
import { setFlash } from '../lib/flash.js';
import { safeNext, wantsJson } from '../lib/http.js';
import { ValidationError, AppError } from '../lib/errors.js';

function regenerateWith(req, patch, done) {
  const keep = { cart: req.session.cart, promoCode: req.session.promoCode, csrfToken: req.session.csrfToken };
  req.session.regenerate((error) => {
    if (error) return done(error);
    Object.assign(req.session, keep, patch);
    return req.session.save((saveError) => done(saveError));
  });
}

export function buildAuthRouter(rt) {
  const router = express.Router();

  router.get('/login', (req, res) => {
    if (req.user) return res.redirect('/account');
    res.render('auth', { title: 'Вход в аккаунт', description: 'Вход в личный кабинет ZombieShop', mode: 'login', values: {}, next: safeNext(req.query.next), error: null });
  });

  router.post('/login', (req, res, next) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const nextUrl = safeNext(req.body.next);
    const user = rt.users.authenticate({ email, password: req.body.password });
    if (!user) {
      return res.status(401).render('auth', { title: 'Вход в аккаунт', description: 'Вход в личный кабинет ZombieShop', mode: 'login', values: { email }, next: nextUrl, error: 'Неверный e-mail или пароль. Проверьте раскладку и попробуйте снова.' });
    }
    return regenerateWith(req, { userId: user.id }, (error) => {
      if (error) return next(error);
      setFlash(req, 'ok', `С возвращением, ${user.name || user.email.split('@')[0]}!`);
      return res.redirect(nextUrl);
    });
  });

  router.get('/register', (req, res) => {
    if (req.user) return res.redirect('/account');
    res.render('auth', { title: 'Регистрация', description: 'Регистрация в ZombieShop', mode: 'register', values: {}, next: safeNext(req.query.next), error: null });
  });

  router.post('/register', (req, res, next) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const name = String(req.body.name || '').trim();
    const nextUrl = safeNext(req.body.next);
    try {
      const user = rt.users.register({ email, password: req.body.password, name });
      return regenerateWith(req, { userId: user.id }, (error) => {
        if (error) return next(error);
        setFlash(req, 'ok', 'Аккаунт создан. Теперь ваши заказы, коды и отзывы всегда под рукой.');
        return res.redirect(nextUrl);
      });
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      return res.status(400).render('auth', { title: 'Регистрация', description: 'Регистрация в ZombieShop', mode: 'register', values: { email, name }, next: nextUrl, error: error.message });
    }
  });

  router.post('/logout', (req, res, next) => {
    regenerateWith(req, {}, (error) => {
      if (error) return next(error);
      setFlash(req, 'ok', 'Вы вышли из аккаунта. Корзина осталась на месте.');
      if (wantsJson(req)) return res.json({ ok: true });
      return res.redirect('/');
    });
  });

  return router;
}

export { regenerateWith, ValidationError };
