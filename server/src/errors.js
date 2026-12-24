export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} message
   * @param {{ code?: string, reason?: string, details?: unknown, headers?: Record<string, string> }} [options]
   */
  constructor(statusCode, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code;
    this.reason = options.reason;
    this.details = options.details;
    this.headers = options.headers;
  }
}

export function isDuplicateKeyError(err) {
  return Boolean(err && typeof err === 'object' && err.code === 11000);
}
