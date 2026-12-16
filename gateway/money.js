const AMOUNT_RE = /^\d{1,9}(\.\d{1,2})?$/;
const MAX_KOPECKS = 1_000_000_000;

export function formatAmount(kopecks) {
  return (Number(kopecks) / 100).toFixed(2);
}

export function amountObject(kopecks, currency = 'RUB') {
  return { value: formatAmount(kopecks), currency };
}

export function parseAmount(amount) {
  if (!amount || typeof amount !== 'object') return null;
  const raw = typeof amount.value === 'number' ? String(amount.value) : amount.value;
  if (typeof raw !== 'string' || !AMOUNT_RE.test(raw)) return null;
  if (amount.currency !== 'RUB') return null;
  const [whole, frac = ''] = raw.split('.');
  const kopecks = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(kopecks) || kopecks <= 0 || kopecks > MAX_KOPECKS) return null;
  return { kopecks, currency: 'RUB', value: formatAmount(kopecks) };
}

export function toKopecks(amountObjectValue) {
  if (!amountObjectValue || typeof amountObjectValue !== 'object') return null;
  const parsed = parseAmount(amountObjectValue);
  return parsed ? parsed.kopecks : null;
}
