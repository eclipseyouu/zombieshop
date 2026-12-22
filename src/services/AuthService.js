import { hashPassword, verifyPassword, randomToken, randomBase64Url, hmacSha256Hex, safeEqual } from '../utils/crypto.js';
import { isValidEmail, sanitizeText, validatePassword } from '../utils/validation.js';
import { AppError } from '../utils/errors.js';

export class AuthService {
  constructor({ db, users, sessions, cartService, favoriteService, config }) {
    this.db = db;
    this.users = users;
    this.sessions = sessions;
    this.cartService = cartService;
    this.favoriteService = favoriteService;
    this.config = config;
    this.supportService = null;
    this.orderService = null;
  }

  signSessionId(id) {
    return `${id}.${hmacSha256Hex(this.config.sessionSecret || 'zombieshop-dev', id)}`;
  }

  verifySessionCookie(value) {
    const raw = String(value || '');
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const id = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!safeEqual(sig, hmacSha256Hex(this.config.sessionSecret || 'zombieshop-dev', id))) return null;
    return id;
  }

  createSession({ userId = null, ttlHours = this.config.sessionTtlHours } = {}) {
    const id = randomBase64Url(32);
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
    this.sessions.create({ id, userId, csrfToken, expiresAt });
    return { id, csrfToken, expiresAt };
  }

  // Replaces the guest session with a fresh authenticated session (fixation protection).
  async authenticate(req, res, user, { remember = false } = {}) {
    const oldSessionId = req.sessionId;
    if (oldSessionId) {
      this.sessions.delete(oldSessionId);
      try {
        this.cartService.mergeGuestCart(oldSessionId, user.id);
        this.favoriteService.mergeSessionToUser(oldSessionId, user.id);
        if (this.supportService) this.supportService.mergeSession(oldSessionId, user.id);
        if (this.orderService) this.orderService.claimGuestOrders(oldSessionId, user.id);
      } catch {
        // merging should never block login
      }
    }
    const ttlHours = remember ? 24 * 30 : this.config.sessionTtlHours;
    const session = this.createSession({ userId: user.id, ttlHours });
    this.setSessionCookie(res, session.id, ttlHours);
    req.sessionId = session.id;
    req.csrfToken = session.csrfToken;
    req.user = user;
    return session;
  }

  setSessionCookie(res, id, ttlHours) {
    res.cookie('zmb_sid', this.signSessionId(id), {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction && this.config.appUrl.startsWith('https://'),
      maxAge: ttlHours * 3600 * 1000,
      path: '/'
    });
  }

  clearSessionCookie(res) {
    res.clearCookie('zmb_sid', { path: '/' });
  }

  async register({ name, email, password, confirmPassword, acceptTerms }) {
    const cleanName = sanitizeText(name, 60);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (cleanName.length < 2) throw new AppError('INVALID_NAME', 'Укажите имя (не менее 2 символов)', 400, { field: 'name' });
    if (!isValidEmail(cleanEmail)) throw new AppError('INVALID_EMAIL', 'Укажите корректный email', 400, { field: 'email' });
    const pwdError = validatePassword(password);
    if (pwdError) throw new AppError('INVALID_PASSWORD', pwdError, 400, { field: 'password' });
    if (String(password) !== String(confirmPassword)) {
      throw new AppError('PASSWORD_MISMATCH', 'Пароли не совпадают', 400, { field: 'confirmPassword' });
    }
    if (!acceptTerms) throw new AppError('TERMS_REQUIRED', 'Необходимо принять условия магазина', 400, { field: 'acceptTerms' });
    if (this.users.findByEmail(cleanEmail)) {
      throw new AppError('EMAIL_TAKEN', 'Пользователь с таким email уже зарегистрирован', 409, { field: 'email' });
    }
    const user = this.users.create({ name: cleanName, email: cleanEmail, passwordHash: hashPassword(password) });
    return user;
  }

  async login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const user = this.users.findByEmail(cleanEmail);
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new AppError('INVALID_CREDENTIALS', 'Неверный email или пароль', 401);
    }
    if (user.is_blocked) throw new AppError('USER_BLOCKED', 'Учётная запись заблокирована администратором', 403);
    return user;
  }

  async changePassword(userId, { currentPassword, newPassword, confirmPassword }) {
    const user = this.users.findById(userId);
    if (!user) throw new AppError('USER_NOT_FOUND', 'Пользователь не найден', 404);
    if (!verifyPassword(currentPassword, user.password_hash)) {
      throw new AppError('INVALID_CURRENT_PASSWORD', 'Текущий пароль указан неверно', 400, { field: 'currentPassword' });
    }
    const pwdError = validatePassword(newPassword);
    if (pwdError) throw new AppError('INVALID_PASSWORD', pwdError, 400, { field: 'newPassword' });
    if (String(newPassword) !== String(confirmPassword)) {
      throw new AppError('PASSWORD_MISMATCH', 'Новые пароли не совпадают', 400, { field: 'confirmPassword' });
    }
    this.users.updatePassword(userId, hashPassword(newPassword));
  }

  updateProfile(userId, { name }) {
    const cleanName = sanitizeText(name, 60);
    if (cleanName.length < 2) throw new AppError('INVALID_NAME', 'Укажите имя (не менее 2 символов)', 400, { field: 'name' });
    this.users.updateName(userId, cleanName);
    return this.users.findById(userId);
  }
}
