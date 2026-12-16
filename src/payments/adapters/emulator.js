import { PaymentGatewayError, WebhookVerificationError } from '../errors.js';
import { formatGatewayAmount, parseGatewayAmount } from '../money.js';
import { verifyWebhookSignature } from '../signing.js';

function lowerHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    out[String(key).toLowerCase()] = value;
  }
  return out;
}

export function createEmulatorAdapter({
  baseUrl,
  apiKey,
  webhookSecret,
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = 8000,
  clockToleranceSec = 300,
}) {
  const root = String(baseUrl).replace(/\/$/, '');
  const name = 'emulator';

  async function request(method, path, { body, headers = {} } = {}) {
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new PaymentGatewayError(
        timeout ? 'Платёжный шлюз не ответил вовремя' : 'Не удалось соединиться с платёжным шлюзом',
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
      const err = data && data.error ? data.error : {};
      throw new PaymentGatewayError(err.message || `Платёжный шлюз вернул ошибку ${response.status}`, {
        code: err.code || 'gateway_error',
        retryable: response.status >= 500 || response.status === 429,
        httpStatus: response.status,
      });
    }
    return data;
  }

  function normalizePayment(data) {
    return {
      id: data.id,
      status: data.status,
      paid: Boolean(data.paid),
      amountKopecks: parseGatewayAmount(data?.amount?.value),
      currency: data?.amount?.currency || null,
      metadata: data.metadata || {},
      confirmationUrl: data?.confirmation?.confirmation_url || null,
      errorCode: data.error_code || null,
      errorMessage: data.error_message || null,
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
      reason: data.reason || null,
      raw: data,
    };
  }

  return {
    name,

    async createPayment({ amountKopecks, currency = 'RUB', description, returnUrl, metadata, idempotenceKey }) {
      const data = await request('POST', '/api/payments', {
        headers: { 'Idempotence-Key': idempotenceKey },
        body: {
          amount: { value: formatGatewayAmount(amountKopecks), currency },
          capture: true,
          description,
          return_url: returnUrl,
          metadata,
        },
      });
      return normalizePayment(data);
    },

    async getPayment(gatewayPaymentId) {
      const data = await request('GET', `/api/payments/${encodeURIComponent(gatewayPaymentId)}`);
      return normalizePayment(data);
    },

    async createRefund({ gatewayPaymentId, amountKopecks, currency = 'RUB', reason, idempotenceKey }) {
      const data = await request('POST', '/api/refunds', {
        headers: { 'Idempotence-Key': idempotenceKey },
        body: {
          payment_id: gatewayPaymentId,
          amount: { value: formatGatewayAmount(amountKopecks), currency },
          reason: reason || undefined,
        },
      });
      return normalizeRefund(data);
    },

    async getRefund(gatewayRefundId) {
      const data = await request('GET', `/api/refunds/${encodeURIComponent(gatewayRefundId)}`);
      return normalizeRefund(data);
    },

    async verifyWebhook({ headers, rawBody }) {
      const h = lowerHeaders(headers);
      const timestamp = h['x-timestamp'];
      const signature = h['x-signature'];
      const eventIdHeader = h['x-event-id'];
      if (!timestamp || !signature) {
        throw new WebhookVerificationError('Отсутствуют заголовки подписи X-Timestamp / X-Signature', 'missing_signature_headers');
      }
      const check = verifyWebhookSignature({
        secret: webhookSecret,
        timestamp: String(timestamp),
        rawBody,
        signature: String(signature),
        toleranceSec: clockToleranceSec,
      });
      if (!check.ok) {
        throw new WebhookVerificationError(`Подпись вебхука не прошла проверку (${check.reason})`, check.reason);
      }
      let event;
      try {
        event = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError('Тело вебхука не является корректным JSON', 'invalid_payload');
      }
      if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !event.object) {
        throw new WebhookVerificationError('Некорректная структура события вебхука', 'invalid_payload');
      }
      const eventId = eventIdHeader ? String(eventIdHeader) : event.event_id;
      if (!eventId) throw new WebhookVerificationError('В событии отсутствует event_id', 'invalid_payload');
      if (event.event_id && eventIdHeader && String(event.event_id) !== String(eventIdHeader)) {
        throw new WebhookVerificationError('Заголовок X-Event-Id не совпадает с event_id в теле', 'event_id_mismatch');
      }
      const normalized = { eventId, type: event.type, raw: event };
      if (event.type === 'payment.succeeded' || event.type === 'payment.canceled' || event.type === 'payment.updated') {
        normalized.payment = normalizePayment(event.object);
      } else if (event.type === 'refund.succeeded' || event.type === 'refund.canceled' || event.type === 'refund.updated') {
        normalized.refund = normalizeRefund(event.object);
      }
      return normalized;
    },
  };
}
