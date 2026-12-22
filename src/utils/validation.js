export function normalizeSearch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidEmail(value) {
  const email = String(value || '').trim();
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

export function parsePositiveInt(value, fallback = null) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return n;
}

export function parseNonNegativeInt(value, fallback = null) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return n;
}

export function sanitizeText(value, maxLength = 500) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, maxLength);
}

export function validatePassword(password) {
  const pwd = String(password || '');
  if (pwd.length < 8) return 'Пароль должен содержать не менее 8 символов';
  if (pwd.length > 128) return 'Пароль слишком длинный';
  if (!/[a-zA-Zа-яА-Я]/u.test(pwd) || !/\d/.test(pwd)) return 'Пароль должен содержать буквы и цифры';
  return null;
}

export function isValidHexColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || ''));
}
