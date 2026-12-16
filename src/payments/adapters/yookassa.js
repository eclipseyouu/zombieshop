import { PaymentGatewayError, WebhookVerificationError } from '../errors.js';
import { formatGatewayAmount, parseGatewayAmount } from '../money.js';

const YOOKASSA_BASE_URL = 'https://api.yookassa.ru/v3';

export function createYooKassaAdapter({
  shopId,
  secretKey,
  baseUrl = YOOKASSA_BASE_URL,
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = 10000,
}) {
  if (!shopId || !secretKey) {
    throw new Error('Для адаптера ЮKassa нужны переменные окружения YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY');
  }
  const root = String(baseUrl).replace(/\/$/, '');
  const authorization = `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString('base64')}`;
  const name = 'yookassa';

  async function request(method, path, { body, idempotenceKey } = {}) {
    const headers = { Authorization: authorization, 'Content-Type': 'application/json' };
    if (idempotenceKey) headers['Idempotence-Key'] = idempotenceKey;
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new PaymentGatewayError(
        timeout ? 'ЮKassa не ответила вовремя' : 'Не удалось соединиться с API ЮKassa',
        { code: timeout ? 'gateway_timeout' : 'gateway_unavailable', retryable: true, cause: error },
      );
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw new PaymentGatewayError(
        (data && (data.description || data.message)) || `ЮKassa вернула ошибку ${response.status}`,
        {
          code: (data && data.code) || 'gateway_error',
          retryable: response.status >= 500 || response.status === 429,
          httpStatus: response.status,
        },
      );
    }
    return data;
  }

  function normalizePayment(data) {
    const reason = data?.cancellation_details?.reason || null;
    return {
      id: data.id,
      status: data.status,
      paid: Boolean(data.paid),
      amountKopecks: parseGatewayAmount(data?.amount?.value),
      currency: data?.amount?.currency || null,
      metadata: data.metadata || {},
      confirmationUrl: data?.confirmation?.confirmation_url || null,
      errorCode: reason,
      errorMessage: reason ? `Платёж отклонён: ${reason}` : null,
      raw: data,
    };
  }

  function normalizeRefund(data) {
    return {
      id: data.id,
      paymentId: data.payment_id,
      status: data.status,
      amountKopecks: parseGatewayAmount(data?.amount?.value),
      currency: data?.amount?.currency || null,
      reason: data.description || null,
      raw: data,
    };
  }

  async function getPayment(gatewayPaymentId) {
    return normalizePayment(await request('GET', `/payments/${encodeURIComponent(gatewayPaymentId)}`));
  }

  async function getRefund(gatewayRefundId) {
    return normalizeRefund(await request('GET', `/refunds/${encodeURIComponent(gatewayRefundId)}`));
  }

  return {
    name,
    getPayment,
    getRefund,

    async createPayment({ amountKopecks, currency = 'RUB', description, returnUrl, metadata, idempotenceKey }) {
      const data = await request('POST', '/payments', {
        idempotenceKey,
        body: {
          amount: { value: formatGatewayAmount(amountKopecks), currency },
          capture: true,
          confirmation: { type: 'redirect', return_url: returnUrl },
          description,
          metadata,
        },
      });
      return normalizePayment(data);
    },

    async createRefund({ gatewayPaymentId, amountKopecks, currency = 'RUB', reason, idempotenceKey }) {
      const data = await request('POST', '/refunds', {
        idempotenceKey,
        body: {
          payment_id: gatewayPaymentId,
          amount: { value: formatGatewayAmount(amountKopecks), currency },
          description: reason || undefined,
        },
      });
      return normalizeRefund(data);
    },

    // ЮKassa не подписывает уведомления, поэтому телу вебхука доверять нельзя:
    // адаптер перезапрашивает объект через API и строит событие по авторитетному ответу.
    async verifyWebhook({ rawBody }) {
      let event;
      try {
        event = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError('Тело уведомления ЮKassa не является корректным JSON', 'invalid_payload');
      }
      if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !event.object || !event.object.id) {
        throw new WebhookVerificationError('Некорректная структура уведомления ЮKassa', 'invalid_payload');
      }
      if (event.type.startsWith('refund.')) {
        const remote = await getRefund(event.object.id);
        let type = 'refund.updated';
        if (remote.status === 'succeeded') type = 'refund.succeeded';
        else if (remote.status === 'canceled') type = 'refund.canceled';
        return {
          eventId: `yk:${event.type}:${remote.id}:${remote.status}`,
          type, refund: remote, verifiedViaApi: true, raw: event,
        };
      }
      if (event.type.startsWith('payment.')) {
        const remote = await getPayment(event.object.id);
        let type = 'payment.updated';
        if (remote.status === 'succeeded') type = 'payment.succeeded';
        else if (remote.status === 'canceled') type = 'payment.canceled';
        return {
          eventId: `yk:${event.type}:${remote.id}:${remote.status}`,
          type, payment: remote, verifiedViaApi: true, raw: event,
        };
      }
      return { eventId: `yk:${event.type}:${event.object.id}`, type: event.type, raw: event };
    },
  };
}
