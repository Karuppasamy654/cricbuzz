import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // Explicit trusted reverse-proxy hop count (0 = direct access, ignore X-Forwarded-For;
  // 1 = single trusted proxy such as Fly.io).
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('24h'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.local'),
  ADMIN_PASSWORD: z.string().min(8).default('ChangeMeAdmin123!'),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(200).default(3000),
  SIMULATOR_AUTOSTART: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.0-flash'),
  LLM_TIMEOUT_COMMENTARY_MS: z.coerce.number().int().min(500).default(3000),
  LLM_TIMEOUT_ASK_MS: z.coerce.number().int().min(500).default(6000),
  LLM_TIMEOUT_MODERATION_MS: z.coerce.number().int().min(500).default(3000)
});

let cachedConfig = null;

export function getConfig() {
  if (cachedConfig) return cachedConfig;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  cachedConfig = parsed.data;
  return cachedConfig;
}

export function resetConfigCache() {
  cachedConfig = null;
}
