import crypto from 'node:crypto';

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomChars(alphabet, length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function generateKeyCode() {
  return `ZMB-${randomChars(KEY_ALPHABET, 4)}-${randomChars(KEY_ALPHABET, 4)}-${randomChars(KEY_ALPHABET, 4)}`;
}

export function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateOrderPublicId() {
  return `ZM-${randomChars(KEY_ALPHABET, 6)}`;
}

export function generatePublicId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}
