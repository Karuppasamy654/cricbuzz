import { AppError } from '../errors.js';
import { findUserById, verifyAuthToken } from '../services/auth.js';

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  return parts[1];
}

export async function requireAuth(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(401, 'Authentication required', { code: 'UNAUTHORIZED' });
    }

    const payload = verifyAuthToken(token);
    // Load the user from DB so deleted accounts or role updates take effect immediately.
    const user = await findUserById(payload.sub);
    if (!user) {
      throw new AppError(401, 'Invalid authentication token', { code: 'UNAUTHORIZED' });
    }

    req.user = user;
    next();
  } catch (err) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(new AppError(401, 'Invalid or expired authentication token', { code: 'UNAUTHORIZED' }));
  }
}

export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      next(new AppError(401, 'Authentication required', { code: 'UNAUTHORIZED' }));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError(403, 'Forbidden: insufficient permissions', { code: 'FORBIDDEN' }));
      return;
    }
    next();
  };
}
