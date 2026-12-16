import { nowIso, isUniqueError } from '../db.js';
import { hashPassword, verifyPassword } from '../lib/passwords.js';
import { ValidationError } from '../lib/errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createUsersStore(db) {
  const byEmail = db.prepare('SELECT * FROM users WHERE email = :email');
  const byId = db.prepare('SELECT * FROM users WHERE id = :id');
  const insert = db.prepare('INSERT INTO users (email, password_hash, password_salt, name, created_at) VALUES (:email, :hash, :salt, :name, :createdAt)');

  function findById(id) {
    return byId.get({ id }) || null;
  }

  return {
    findById,
    findByEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      return byEmail.get({ email: clean }) || null;
    },
    register({ email, password, name }) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(cleanEmail)) throw new ValidationError('Введите корректный e-mail', 'email');
      if (String(password || '').length < 6) throw new ValidationError('Пароль должен содержать минимум 6 символов', 'password');
      if (String(password || '').length > 100) throw new ValidationError('Пароль слишком длинный', 'password');
      const { hash, salt } = hashPassword(String(password));
      try {
        const info = insert.run({
          email: cleanEmail, hash, salt,
          name: name ? String(name).trim().slice(0, 60) : null,
          createdAt: nowIso(),
        });
        return findById(Number(info.lastInsertRowid));
      } catch (error) {
        if (isUniqueError(error)) throw new ValidationError('Пользователь с таким e-mail уже зарегистрирован', 'email');
        throw error;
      }
    },
    authenticate({ email, password }) {
      const user = this.findByEmail(email);
      if (!user) {
        verifyPassword(String(password || ''), '00'.repeat(32), '00'.repeat(16));
        return null;
      }
      return verifyPassword(String(password || ''), user.password_hash, user.password_salt) ? user : null;
    },
  };
}
