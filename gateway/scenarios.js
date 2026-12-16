export const TEST_CARDS = [
  {
    number: '4242424242424242', key: 'success', label: 'Успешная оплата',
    hint: 'Платёж проходит, вебхук payment.succeeded приходит через пару секунд',
    outcome: 'succeeded', webhook: 'immediate',
  },
  {
    number: '4000000000000002', key: 'insufficient_funds', label: 'Недостаточно средств',
    hint: 'Платёж отклоняется банком: недостаточно средств',
    outcome: 'canceled', errorCode: 'insufficient_funds', errorMessage: 'Недостаточно средств на карте', webhook: 'immediate',
  },
  {
    number: '4000000000000069', key: 'expired_card', label: 'Просроченная карта',
    hint: 'Платёж отклоняется: истёк срок действия карты',
    outcome: 'canceled', errorCode: 'expired_card', errorMessage: 'Срок действия карты истёк', webhook: 'immediate',
  },
  {
    number: '4000000000000119', key: 'gateway_error', label: 'Сбой шлюза (вебхук потерян)',
    hint: 'Платёж отменяется, вебхук не отправляется — статус подтянется сверкой по API',
    outcome: 'canceled', errorCode: 'internal_error', errorMessage: 'Внутренняя ошибка шлюза', webhook: 'none',
  },
  {
    number: '4000000000000127', key: 'delayed_webhook', label: 'Успех, вебхук с задержкой',
    hint: 'Оплата проходит, вебхук приходит с задержкой — магазин успевает сверить статус опросом',
    outcome: 'succeeded', webhook: 'delayed',
  },
  {
    number: '4000000000000101', key: 'duplicate_webhook', label: 'Успех, дубль вебхука',
    hint: 'Оплата проходит, вебхук доставляется дважды с одинаковым event_id',
    outcome: 'succeeded', webhook: 'duplicate',
  },
];

export function digitsOnly(value) {
  return String(value || '').replace(/\D+/g, '');
}

export function findScenario(cardNumber) {
  const digits = digitsOnly(cardNumber);
  return TEST_CARDS.find((card) => card.number === digits) || null;
}

export function formatCardNumber(number) {
  return digitsOnly(number).replace(/(.{4})/g, '$1 ').trim();
}
