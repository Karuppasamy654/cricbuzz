import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { getConfig } from '../config.js';
import { AppError, isDuplicateKeyError } from '../errors.js';
import { logger } from '../logger.js';
import { User } from '../models/index.js';

const BCRYPT_SALT_ROUNDS = 10;

export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export function toPublicUser(doc) {
  return {
    id: String(doc._id),
    email: doc.email,
    name: doc.name,
    role: doc.role
  };
}

export function signAuthToken(user) {
  const config = getConfig();
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role
    },
    config.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: config.JWT_EXPIRES_IN
    }
  );
}

export function verifyAuthToken(token) {
  const config = getConfig();
  const decoded = jwt.verify(token, config.JWT_SECRET, {
    algorithms: ['HS256']
  });

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.sub !== 'string' ||
    typeof decoded.email !== 'string' ||
    (decoded.role !== 'fan' && decoded.role !== 'admin')
  ) {
    throw new Error('Malformed token payload');
  }

  return decoded;
}

export async function findUserById(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const doc = await User.findById(id).select('_id email name role').lean();
  return doc ? toPublicUser(doc) : null;
}

export async function signupUser({ email, password, name }) {
  const normalizedEmail = normalizeEmail(email);
  const trimmedName = name.trim();
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

  try {
    // Role is ALWAYS hardcoded to 'fan' on public signup; client body is never trusted.
    const doc = await User.create({
      email: normalizedEmail,
      name: trimmedName,
      passwordHash,
      role: 'fan'
    });
    const user = toPublicUser(doc);
    return { token: signAuthToken(user), user };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, 'An account with this email already exists', {
        code: 'EMAIL_EXISTS'
      });
    }
    throw err;
  }
}

export async function loginUser({ email, password }) {
  const normalizedEmail = normalizeEmail(email);
  const doc = await User.findOne({ email: normalizedEmail })
    .select('_id email name role passwordHash')
    .lean();

  if (!doc) {
    throw new AppError(401, 'Invalid email or password', { code: 'INVALID_CREDENTIALS' });
  }

  const valid = await bcrypt.compare(password, doc.passwordHash);
  if (!valid) {
    throw new AppError(401, 'Invalid email or password', { code: 'INVALID_CREDENTIALS' });
  }

  const user = toPublicUser(doc);
  return { token: signAuthToken(user), user };
}

export async function seedAdminUser() {
  const config = getConfig();
  const email = normalizeEmail(config.ADMIN_EMAIL);
  const name = config.ADMIN_NAME.trim();
  const passwordHash = await bcrypt.hash(config.ADMIN_PASSWORD, BCRYPT_SALT_ROUNDS);

  const doc = await User.findOneAndUpdate(
    { email },
    {
      $set: { role: 'admin', name },
      $setOnInsert: { email, passwordHash }
    },
    { upsert: true, new: true }
  ).lean();

  const admin = toPublicUser(doc);
  logger.info('Ensured seeded admin user', { email: admin.email, id: admin.id });
  return admin;
}
