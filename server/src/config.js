import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const KNOWN_WEAK_ADMIN_PASSWORDS = new Set([
  'changemeadmin123!',
  'choosea-throwaway-pass1',
  'admin',
  'admin123',
  'admin1234',
  'password',
  'password123',
  '12345678',
  '1234567890',
  'qwerty123'
]);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),
    // Explicit trusted reverse-proxy hop count (0 = direct access, ignore X-Forwarded-For;
    // 1 = single trusted proxy such as Fly.io / Render).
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
    SIMULATOR_LEADER: z.enum(['auto', 'true', 'false']).default('auto'),
    REDIS_URL: z.string().optional(),
    MULTI_INSTANCE: z
      .string()
      .optional()
      .transform((v) => v === 'true'),
    // Default false: preserve every ball for durable sequence-based replay across cycles.
    // Set true only if an external archive holds older deliveries.
    DEMO_PRUNE_OLD_CYCLES: z
      .string()
      .optional()
      .transform((v) => v === 'true'),
    MODERATION_AI_FAIL_MODE: z.enum(['local_fallback', 'closed']).optional(),
    PUSH_ALLOWED_HOSTS: z.string().optional(),
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().default('mailto:admin@krikbuzz.local'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
    GROQ_API_KEY: z.string().optional(),
    GROQ_MODEL: z.string().default('openai/gpt-oss-20b'),
    COMMENTARY_KEY_MOMENTS_ONLY: z
      .string()
      .optional()
      .transform((v) => v === 'true'),
    COMMENTARY_AI_PER_MINUTE: z.coerce.number().int().min(0).max(120).default(12),
    COMMENTARY_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(12),
    COMMENTARY_BATCH_WAIT_MS: z.coerce.number().int().min(0).max(60000).default(0),
    COMMENTARY_PER_OVER: z
      .string()
      .optional()
      .transform((v) => v !== 'false'),
    LLM_TIMEOUT_COMMENTARY_MS: z.coerce.number().int().min(500).default(3000),
    LLM_TIMEOUT_ASK_MS: z.coerce.number().int().min(500).default(6000),
    LLM_TIMEOUT_MODERATION_MS: z.coerce.number().int().min(500).default(3000)
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production') {
      const pw = cfg.ADMIN_PASSWORD.trim();
      if (pw.length < 10 || KNOWN_WEAK_ADMIN_PASSWORDS.has(pw.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_PASSWORD'],
          message:
            'Production ADMIN_PASSWORD must be at least 10 characters and cannot be a known default/weak value'
        });
      }
      if (cfg.MULTI_INSTANCE && !(cfg.REDIS_URL || '').trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required when MULTI_INSTANCE=true in production'
        });
      }
    }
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
