export function formatPrice(kopecks) {
  const rubles = Math.round(Number(kopecks) / 100);
  return `${String(rubles).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')}\u00a0₽`;
}

export function formatPriceFromKopecksExact(kopecks) {
  const value = Number(kopecks) / 100;
  const rubles = Math.floor(value);
  const cents = Math.round((value - rubles) * 100);
  const rub = String(rubles).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return cents ? `${rub},${String(cents).padStart(2, '0')}\u00a0₽` : `${rub}\u00a0₽`;
}

export function discountPercent(priceKopecks, oldPriceKopecks) {
  if (!oldPriceKopecks || oldPriceKopecks <= priceKopecks) return null;
  return Math.round((1 - priceKopecks / oldPriceKopecks) * 100);
}

export function formatDate(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

export function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function plural(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

export const BADGE_LABELS = {
  hit: 'ХИТ',
  new: 'НОВИНКА',
  sale: 'ВЫГОДА',
};

export const ORDER_STATUS_LABELS = {
  awaiting_payment: { label: 'Ожидает оплаты', tone: 'warn' },
  paid: { label: 'Оплачен', tone: 'ok' },
  payment_failed: { label: 'Оплата не прошла', tone: 'bad' },
  refund_pending: { label: 'Возврат на рассмотрении', tone: 'warn' },
  refunded: { label: 'Возврат выполнен', tone: 'muted' },
};

export const PAYMENT_STATUS_LABELS = {
  pending: { label: 'Ожидает подтверждения', tone: 'warn' },
  waiting_for_capture: { label: 'Ожидает списания', tone: 'warn' },
  succeeded: { label: 'Успешно', tone: 'ok' },
  canceled: { label: 'Отменён', tone: 'bad' },
  failed: { label: 'Ошибка', tone: 'bad' },
};

export const RETURN_STATUS_LABELS = {
  pending: { label: 'На рассмотрении', tone: 'warn' },
  approved: { label: 'Одобрен', tone: 'ok' },
  rejected: { label: 'Отклонён', tone: 'bad' },
};

export const REFUND_STATUS_LABELS = {
  pending: { label: 'В обработке', tone: 'warn' },
  succeeded: { label: 'Выполнен', tone: 'ok' },
  canceled: { label: 'Отменён', tone: 'bad' },
  failed: { label: 'Ошибка', tone: 'bad' },
};
