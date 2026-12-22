import { nowIso } from '../database/connection.js';

export class UserRepository {
  constructor(db) {
    this.db = db;
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  findByEmail(email) {
    return this.db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(String(email || '').trim()) || null;
  }

  create({ name, email, passwordHash, role = 'user' }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_blocked, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `).run(name, email, passwordHash, role, now, now);
    return this.findById(Number(info.lastInsertRowid));
  }

  updateName(id, name) {
    this.db.prepare('UPDATE users SET name = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), id);
  }

  updatePassword(id, passwordHash) {
    this.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, nowIso(), id);
  }

  setBlocked(id, blocked) {
    this.db.prepare('UPDATE users SET is_blocked = ?, updated_at = ? WHERE id = ?').run(blocked ? 1 : 0, nowIso(), id);
  }

  setRole(id, role) {
    this.db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, nowIso(), id);
  }

  list({ q = '' } = {}) {
    const like = `%${String(q || '').trim()}%`;
    return this.db.prepare(`
      SELECT u.id, u.name, u.email, u.role, u.is_blocked, u.created_at, u.updated_at,
        (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS orders_count,
        (SELECT COALESCE(SUM(o.total), 0) FROM orders o WHERE o.user_id = u.id AND o.status IN ('paid','fulfilled','refund_pending','refunded')) AS total_spent
      FROM users u
      WHERE (? = '' OR u.email LIKE ? OR u.name LIKE ?)
      ORDER BY u.id DESC LIMIT 200
    `).all(String(q || '').trim(), like, like);
  }

  count() {
    return this.db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  }

  countAdmins() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count;
  }

  getStats(userId) {
    return {
      ordersCount: this.db.prepare('SELECT COUNT(*) AS count FROM orders WHERE user_id = ?').get(userId).count,
      paidOrders: this.db.prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id = ? AND status IN ('paid','fulfilled','refund_pending','refunded')").get(userId).count,
      keysCount: this.db.prepare(`
        SELECT COUNT(*) AS count FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE o.user_id = ?
      `).get(userId).count,
      favoritesCount: this.db.prepare('SELECT COUNT(*) AS count FROM favorites WHERE user_id = ?').get(userId).count,
      activeRefunds: this.db.prepare("SELECT COUNT(*) AS count FROM refund_requests WHERE user_id = ? AND status = 'pending'").get(userId).count
    };
  }
}

export class SessionRepository {
  constructor(db) {
    this.db = db;
  }

  find(id) {
    return this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) || null;
  }

  create({ id, userId = null, csrfToken, expiresAt }) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, userId, csrfToken, now, expiresAt, now);
    return this.find(id);
  }

  updateUser(id, userId) {
    this.db.prepare('UPDATE sessions SET user_id = ?, last_seen_at = ? WHERE id = ?').run(userId, nowIso(), id);
  }

  touch(id) {
    this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
  }

  setExpiry(id, expiresAt) {
    this.db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(expiresAt, id);
  }

  delete(id) {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  deleteByUser(userId) {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  deleteExpired() {
    const info = this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
    return Number(info.changes);
  }

  count() {
    return this.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE expires_at > ?').get(nowIso()).count;
  }
}
