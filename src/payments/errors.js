export class PaymentGatewayError extends Error {
  constructor(message, { code = 'gateway_error', retryable = false, httpStatus = null, cause } = {}) {
    super(message);
    this.name = 'PaymentGatewayError';
    this.code = code;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    if (cause) this.cause = cause;
  }
}

export class WebhookVerificationError extends Error {
  constructor(message, code = 'invalid_signature') {
    super(message);
    this.name = 'WebhookVerificationError';
    this.code = code;
  }
}

export class PaymentStateError extends Error {
  constructor(message, code = 'invalid_state') {
    super(message);
    this.name = 'PaymentStateError';
    this.code = code;
  }
}
