export class AppError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function errorPayload(code, message, details = null) {
  return { success: false, error: { code, message, ...(details ? { details } : {}) } };
}
