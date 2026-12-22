import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRub, formatRubPlain, parseRubToKopecks, percentOf, pluralRu, slugifyRu,
  STATUS_LABELS, ORDER_STATUS_HINTS, PAYMENT_SCENARIOS
} from '../src/utils/money.js';
import {
  isValidEmail, validatePassword, sanitizeText, isValidHexColor, parsePositiveInt,
  parseNonNegativeInt, normalizeSearch
} from '../src/utils/validation.js';
import {
  hashPassword, verifyPassword, hmacSha256Hex, safeEqual, generateDeliveryCode,
  generatePassword, maskSecret, randomToken
} from '../src/utils/crypto.js';
import { AppError, errorPayload } from '../src/utils/errors.js';
import { REFUND_REASONS } from '../src/services/RefundService.js';

test('parseRubToKopecks: integer rubles', () => {
  assert.equal(parseRubToKopecks('2190'), 219000);
  assert.equal(parseRubToKopecks(2190), 219000);
});

test('parseRubToKopecks: decimals, comma and spaces', () => {
  assert.equal(parseRubToKopecks('1 299,90'), 129990);
  assert.equal(parseRubToKopecks('0.5'), 50);
  assert.equal(parseRubToKopecks('10.999'), null);
  assert.equal(parseRubToKopecks('abc'), null);
  assert.equal(parseRubToKopecks('-100'), null);
});

test('formatRub and formatRubPlain format rubles', () => {
  assert.match(formatRub(129990), /1\s?299,9\s?₽/);
  assert.equal(formatRub(0), '0 ₽');
  assert.match(formatRubPlain(197100), /^1\s?971$/);
});

test('percentOf rounds to integer kopecks', () => {
  assert.equal(percentOf(219000, 10), 21900);
  assert.equal(percentOf(199, 15), 30);
  assert.equal(percentOf(0, 50), 0);
});

test('pluralRu picks correct Russian form', () => {
  assert.equal(pluralRu(1, 'товар', 'товара', 'товаров'), 'товар');
  assert.equal(pluralRu(2, 'товар', 'товара', 'товаров'), 'товара');
  assert.equal(pluralRu(5, 'товар', 'товара', 'товаров'), 'товаров');
  assert.equal(pluralRu(11, 'товар', 'товара', 'товаров'), 'товаров');
  assert.equal(pluralRu(21, 'товар', 'товара', 'товаров'), 'товар');
});

test('slugifyRu transliterates and normalizes', () => {
  assert.equal(slugifyRu('Подписка на ИИ! 2026'), 'podpiska-na-ii-2026');
  assert.equal(slugifyRu('  ---Тест---  '), 'test');
  assert.equal(slugifyRu(''), '');
});

test('isValidEmail accepts valid and rejects invalid addresses', () => {
  assert.equal(isValidEmail('user@example.com'), true);
  assert.equal(isValidEmail('user+tag@sub.example.ru'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail('user@example'), false);
  assert.equal(isValidEmail(''), false);
});

test('validatePassword enforces length and letters+digits', () => {
  assert.equal(validatePassword('Passw0rd123'), null);
  assert.match(validatePassword('short1'), /не менее 8/);
  assert.match(validatePassword('onlyletters'), /буквы и цифры/);
  assert.match(validatePassword('12345678'), /буквы и цифры/);
  assert.match(validatePassword(`${'a'.repeat(129)}1`), /слишком длинный/);
});

test('sanitizeText trims and strips null bytes', () => {
  assert.equal(sanitizeText('  hello\u0000world  '), 'helloworld');
  assert.equal(sanitizeText('abcdef', 3), 'abc');
  assert.equal(sanitizeText(null), '');
});

test('isValidHexColor', () => {
  assert.equal(isValidHexColor('#b5f643'), true);
  assert.equal(isValidHexColor('#B5F643'), true);
  assert.equal(isValidHexColor('b5f643'), false);
  assert.equal(isValidHexColor('#xyzxyz'), false);
});

test('parsePositiveInt and parseNonNegativeInt', () => {
  assert.equal(parsePositiveInt('5'), 5);
  assert.equal(parsePositiveInt(0, 10), 10);
  assert.equal(parsePositiveInt('1.5'), null);
  assert.equal(parseNonNegativeInt('0'), 0);
  assert.equal(parseNonNegativeInt('', 7), 7);
  assert.equal(parseNonNegativeInt(-3), null);
});

test('normalizeSearch lowercases and strips punctuation', () => {
  assert.equal(normalizeSearch('  Ёлка, ИИ-подписка!  '), 'елка ии подписка');
  assert.equal(normalizeSearch(null), '');
});

test('hashPassword produces verifiable scrypt hash', () => {
  const hash = hashPassword('Secret123');
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.equal(verifyPassword('Secret123', hash), true);
  assert.equal(verifyPassword('Secret124', hash), false);
  assert.equal(verifyPassword('Secret123', 'garbage'), false);
  assert.notEqual(hashPassword('Secret123'), hash, 'salt must be random');
});

test('hmacSha256Hex is deterministic and key-dependent', () => {
  const a = hmacSha256Hex('secret', 'payload');
  assert.equal(a, hmacSha256Hex('secret', 'payload'));
  assert.notEqual(a, hmacSha256Hex('other', 'payload'));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('safeEqual compares strings safely', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(safeEqual(null, undefined), true);
});

test('generateDeliveryCode matches demo format', () => {
  for (let i = 0; i < 20; i += 1) {
    assert.match(generateDeliveryCode(), /^ZMB-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  }
  assert.notEqual(generateDeliveryCode(), generateDeliveryCode());
});

test('generatePassword and randomToken are sufficiently random', () => {
  const pwd = generatePassword(16);
  assert.equal(pwd.length, 16);
  assert.match(pwd, /^[A-Za-z0-9!@#$%^&*]+$/);
  assert.equal(randomToken(16).length, 32);
  assert.notEqual(randomToken(16), randomToken(16));
});

test('maskSecret hides middle characters', () => {
  assert.equal(maskSecret('abcdefghijkl', 3), 'abc••••••jkl');
  assert.equal(maskSecret('short', 4), '•••••');
  assert.equal(maskSecret(''), '');
});

test('AppError and errorPayload shape', () => {
  const err = new AppError('TEST_CODE', 'Test message', 418, { field: 'x' });
  assert.equal(err.status, 418);
  assert.equal(err.code, 'TEST_CODE');
  assert.deepEqual(errorPayload(err.code, err.message, err.details), { success: false, error: { code: 'TEST_CODE', message: 'Test message', details: { field: 'x' } } });
  const payload = errorPayload('INTERNAL_ERROR', 'boom');
  assert.equal(payload.success, false);
  assert.equal(payload.error.code, 'INTERNAL_ERROR');
  assert.equal('details' in payload.error, false);
});

test('STATUS_LABELS contains all order and payment statuses', () => {
  for (const status of ['created', 'pending', 'processing', 'paid', 'fulfilled', 'failed', 'cancelled', 'expired', 'refund_pending', 'refunded']) {
    assert.ok(STATUS_LABELS.order[status], `missing order label: ${status}`);
  }
  for (const status of ['created', 'pending', 'processing', 'succeeded', 'failed', 'cancelled', 'expired']) {
    assert.ok(STATUS_LABELS.payment[status], `missing payment label: ${status}`);
  }
  assert.deepEqual(Object.keys(STATUS_LABELS.refundRequest).sort(), ['approved', 'pending', 'rejected']);
  assert.deepEqual(Object.keys(STATUS_LABELS.refund).sort(), ['failed', 'pending', 'succeeded']);
  assert.deepEqual(Object.keys(STATUS_LABELS.chat).sort(), ['closed', 'open']);
});

test('ORDER_STATUS_HINTS covers every order label', () => {
  assert.deepEqual(Object.keys(ORDER_STATUS_HINTS).sort(), Object.keys(STATUS_LABELS.order).sort());
  for (const hint of Object.values(ORDER_STATUS_HINTS)) assert.ok(hint.length > 5);
});

test('PAYMENT_SCENARIOS includes required gateway scenarios', () => {
  const values = PAYMENT_SCENARIOS.map((s) => s.value);
  for (const required of ['success', 'declined', 'insufficient_funds', 'cancelled', 'expired', 'delayed', 'duplicate_webhook', 'retry_webhook']) {
    assert.ok(values.includes(required), `missing scenario: ${required}`);
  }
  assert.equal(values.length, 8);
});

test('REFUND_REASONS includes expected codes', () => {
  for (const code of ['not_activated', 'wrong_item', 'duplicate_purchase', 'changed_mind', 'technical_issue', 'other']) {
    assert.ok(REFUND_REASONS[code], `missing reason: ${code}`);
  }
});
