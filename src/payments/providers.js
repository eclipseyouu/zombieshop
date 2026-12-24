import { AppError } from '../utils/errors.js';

export class ZombiePayProvider {
  constructor({ baseUrl, apiKey, webhookSecret, timeoutMs = 8000 }) {
    this.name = 'zombiepay';
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.apiKey = apiKey || '';
    this.webhookSecret = webhookSecret || '';
    this.timeoutMs = timeoutMs;
  }

  async request(method, path, { body, headers = {} } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      let data = null;
      const text = await response.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!response.ok) {
        const message = data?.error?.message || data?.message || `Платёжный сервис ответил ошибкой ${response.status}`;
        const error = new AppError('PAYMENT_PROVIDER_ERROR', message, 502, {
          providerStatus: response.status,
          providerCode: data?.error?.code || null,
          providerBody: data
        });
        error.providerResponse = data;
        throw error;
      }
      return data;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const isAbort = error.name === 'AbortError';
      throw new AppError(
        isAbort ? 'PAYMENT_PROVIDER_TIMEOUT' : 'PAYMENT_PROVIDER_UNAVAILABLE',
        isAbort ? 'Платёжный сервис не ответил вовремя' : 'Не удалось связаться с платёжным сервисом',
        502,
        { cause: String(error.message || error) }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async createPayment({ order, idempotencyKey, returnUrl }) {
    const data = await this.request('POST', '/api/v1/payments', {
      headers: { 'Idempotency-Key': idempotencyKey },
      body: {
        amount: order.total,
        currency: 'RUB',
        order_number: order.order_number,
        description: `Заказ ${order.order_number}${order.is_test ? ' (тестовый)' : ''} в ZombieShop`,
        return_url: returnUrl,
        metadata: { order_public_id: order.public_id, order_id: order.id }
      }
    });
    return data;
  }

  async getPayment(providerPaymentId) {
    return this.request('GET', `/api/v1/payments/${encodeURIComponent(providerPaymentId)}`);
  }

  async cancelPayment(providerPaymentId) {
    return this.request('POST', `/api/v1/payments/${encodeURIComponent(providerPaymentId)}/cancel`, { body: {} });
  }

  async refundPayment(providerPaymentId, { amount, idempotencyKey, reason, simulateFailure = false }) {
    return this.request('POST', `/api/v1/payments/${encodeURIComponent(providerPaymentId)}/refunds`, {
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { amount, reason, simulate_failure: Boolean(simulateFailure) }
    });
  }
}

export class YooKassaProvider {
  constructor({ shopId, secretKey, timeoutMs = 8000, apiUrl = 'https://api.yookassa.ru/v3' }) {
    this.name = 'yookassa';
    this.shopId = shopId || '';
    this.secretKey = secretKey || '';
    this.timeoutMs = timeoutMs;
    this.baseUrl = String(apiUrl || 'https://api.yookassa.ru/v3').replace(/\/+$/, '');
  }

  assertConfigured() {
    if (!this.shopId || !this.secretKey) {
      throw new AppError('PAYMENT_PROVIDER_NOT_CONFIGURED', 'YooKassa не настроена: заполните YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY', 503);
    }
  }

  async request(method, path, { body, idempotencyKey } = {}) {
    this.assertConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Basic ${Buffer.from(`${this.shopId}:${this.secretKey}`).toString('base64')}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!response.ok) {
        const message = data?.description || data?.message || `YooKassa ответила ошибкой ${response.status}`;
        const error = new AppError('PAYMENT_PROVIDER_ERROR', message, 502, {
          providerStatus: response.status, providerCode: data?.code || null, providerBody: data
        });
        error.providerResponse = data;
        throw error;
      }
      return data;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE', 'Не удалось связаться с YooKassa', 502, { cause: String(error.message || error) });
    } finally {
      clearTimeout(timer);
    }
  }

  mapStatus(status) {
    switch (status) {
      case 'succeeded': return 'succeeded';
      case 'canceled': return 'cancelled';
      case 'waiting_for_capture': return 'processing';
      case 'pending': return 'pending';
      default: return 'pending';
    }
  }

  async createPayment({ order, idempotencyKey, returnUrl }) {
    const data = await this.request('POST', '/payments', {
      idempotencyKey: idempotencyKey || order.idempotency_key,
      body: {
        amount: { value: (order.total / 100).toFixed(2), currency: 'RUB' },
        capture: true,
        confirmation: { type: 'redirect', return_url: returnUrl },
        description: `Заказ ${order.order_number}${order.is_test ? ' (тестовый)' : ''} в ZombieShop`,
        metadata: {
          order_public_id: order.public_id,
          order_number: order.order_number,
          is_test: order.is_test ? '1' : '0'
        }
      }
    });
    return {
      id: data.id,
      status: this.mapStatus(data.status),
      confirmation_url: data.confirmation?.confirmation_url || null,
      raw: data
    };
  }

  async getPayment(providerPaymentId) {
    const data = await this.request('GET', `/payments/${encodeURIComponent(providerPaymentId)}`);
    if (data?.id && String(data.id) !== String(providerPaymentId)) {
      throw new AppError('PAYMENT_ID_MISMATCH', 'Идентификатор платежа ЮKassa не совпадает с запрошенным', 502);
    }
    const recipientAccount = data?.recipient?.account_id ?? data?.recipient?.gateway_id;
    if (this.shopId && recipientAccount && String(recipientAccount) !== String(this.shopId)) {
      throw new AppError('PAYMENT_RECIPIENT_MISMATCH', 'Платёж оформлен на другой магазин ЮKassa', 502);
    }
    return {
      id: data.id,
      status: this.mapStatus(data.status),
      amount: Math.round(Number(data.amount?.value || 0) * 100),
      currency: data.amount?.currency || 'RUB',
      order_number: data.metadata?.order_number || null,
      error_code: data.cancellation_details?.reason || null,
      error_message: data.cancellation_details?.party || null,
      raw: data
    };
  }

  async cancelPayment(providerPaymentId) {
    const data = await this.request('POST', `/payments/${encodeURIComponent(providerPaymentId)}/cancel`, { body: {} });
    return { id: data.id, status: this.mapStatus(data.status), raw: data };
  }

  async refundPayment(providerPaymentId, { amount, idempotencyKey, reason }) {
    const data = await this.request('POST', '/refunds', {
      idempotencyKey,
      body: {
        payment_id: providerPaymentId,
        amount: { value: (amount / 100).toFixed(2), currency: 'RUB' },
        description: reason || 'Возврат средств ZombieShop'
      }
    });
    return {
      id: data.id,
      status: data.status === 'succeeded' ? 'succeeded' : data.status === 'canceled' ? 'failed' : 'pending',
      error_message: data.cancellation_details?.reason || null,
      raw: data
    };
  }
}

export function createProvider(name, config) {
  if (name === 'yookassa') {
    return new YooKassaProvider({
      shopId: config.yookassa?.shopId,
      secretKey: config.yookassa?.secretKey,
      apiUrl: config.yookassa?.apiUrl,
      timeoutMs: config.paymentTimeoutMs
    });
  }
  return new ZombiePayProvider({
    baseUrl: config.zombiePay?.url,
    apiKey: config.zombiePay?.apiSecret,
    webhookSecret: config.zombiePay?.webhookSecret,
    timeoutMs: config.paymentTimeoutMs
  });
}
