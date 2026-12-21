import { AppError } from '../errors.js';

/**
 * Validates req.body using a Zod schema. Because Zod string fields reject plain
 * objects, NoSQL operator payloads such as { "$ne": null } are rejected with 400.
 */
export function validateBody(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message
      }));
      next(new AppError(400, 'Validation failed', { code: 'VALIDATION_ERROR', details }));
      return;
    }
    req.body = result.data;
    next();
  };
}

export function validateQuery(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message
      }));
      next(new AppError(400, 'Invalid query parameters', { code: 'VALIDATION_ERROR', details }));
      return;
    }
    req.query = result.data;
    next();
  };
}
