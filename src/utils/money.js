export function formatRub(kopecks) {
  const value = Number(kopecks || 0) / 100;
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)} ₽`;
}

export function formatRubPlain(kopecks) {
  const value = Number(kopecks || 0) / 100;
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
}

export function parseRubToKopecks(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return Math.round(input * 100);
  }
  const raw = String(input ?? '').trim().replace(/\s+/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  const [intPart, frac = ''] = raw.split('.');
  const kopecks = Number(intPart) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(kopecks) ? kopecks : null;
}

export function percentOf(amountKopecks, percent) {
  return Math.round((amountKopecks * percent) / 100);
}

export function pluralRu(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

export const STATUS_LABELS = {
  order: {
    created: 'Заказ создан',
    pending: 'Ожидает оплаты',
    processing: 'Платёж обрабатывается',
    paid: 'Оплата подтверждена',
    fulfilled: 'Товар выдан',
    failed: 'Ошибка оплаты',
    cancelled: 'Заказ отменён',
    expired: 'Срок оплаты истёк',
    refund_pending: 'Возврат обрабатывается',
    refunded: 'Средства возвращены'
  },
  payment: {
    created: 'Создан',
    pending: 'Ожидает оплаты',
    processing: 'Обрабатывается',
    succeeded: 'Успешно',
    failed: 'Отказ',
    cancelled: 'Отменён',
    expired: 'Истёк'
  },
  refundRequest: {
    pending: 'На рассмотрении',
    approved: 'Одобрена',
    rejected: 'Отклонена'
  },
  refund: {
    pending: 'Обрабатывается',
    succeeded: 'Возврат выполнен',
    failed: 'Ошибка возврата'
  },
  chat: {
    open: 'Открыто',
    closed: 'Закрыто'
  }
};

export const ORDER_STATUS_HINTS = {
  created: 'Заказ создан и ожидает перехода к оплате.',
  pending: 'Ожидаем подтверждение оплаты от платёжного шлюза.',
  processing: 'Платёжный шлюз обрабатывает операцию.',
  paid: 'Оплата подтверждена. Товар будет выдан автоматически.',
  fulfilled: 'Оплата подтверждена, цифровые коды выданы.',
  failed: 'Последняя попытка оплаты не удалась. Можно повторить оплату этого же заказа.',
  cancelled: 'Заказ отменён. Резерв товара снят.',
  expired: 'Срок оплаты истёк. Резерв товара снят.',
  refund_pending: 'Возврат средств обрабатывается платёжным шлюзом.',
  refunded: 'Средства возвращены покупателю.'
};

export const PAYMENT_SCENARIOS = [
  { value: 'success', label: 'Успешная оплата' },
  { value: 'declined', label: 'Отказ банка' },
  { value: 'insufficient_funds', label: 'Недостаточно средств' },
  { value: 'cancelled', label: 'Отмена пользователем' },
  { value: 'expired', label: 'Истечение времени оплаты' },
  { value: 'delayed', label: 'Задержка подтверждения' },
  { value: 'duplicate_webhook', label: 'Повторный webhook' },
  { value: 'retry_webhook', label: 'Временная недоступность webhook' }
];

export const FAILURE_MESSAGES = {
  declined: 'Банк отклонил тестовую операцию.',
  insufficient_funds: 'На тестовом счёте недостаточно средств.',
  cancelled: 'Платёж отменён пользователем.',
  expired: 'Время ожидания оплаты истекло.'
};

export function slugifyRu(text) {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
  };
  return String(text).toLowerCase().split('').map((ch) => (map[ch] !== undefined ? map[ch] : ch))
    .join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
