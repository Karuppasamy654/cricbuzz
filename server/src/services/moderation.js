import { z } from 'zod';
import { callGeminiText, defaultModerationProvider, withTimeout } from '../ai/llm.js';
import { checkLocalModeration, escapeHtml } from '../config/moderation.js';
import { logger } from '../logger.js';

export { escapeHtml };

const aiModerationSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().max(200).optional().default('')
});

/**
 * Three-stage fan chat moderation pipeline:
 *   Stage 1: Basic validation (non-empty string, <= 500 chars)
 *   Stage 2: Fast local deterministic filter (abuse, Hinglish abuse, spam, link flood)
 *   Stage 3: LLM moderation returning strict JSON { allowed, reason } with hard timeout
 *
 * Failure policy (FAIL-OPEN after Stage 2):
 * If the AI provider is unconfigured, times out, errors, or returns malformed JSON,
 * we log a warning and ALLOW the message (relying on the deterministic Stage 2 filter).
 * Trade-off: prioritizes keeping live fan chat responsive during LLM outages over
 * catching subtle novel abuse that bypasses the local rules.
 *
 * @param {string} rawText
 * @param {{
 *   aiModerator?: (text: string, timeoutMs: number) => Promise<unknown>,
 *   timeoutMs?: number
 * }} [options]
 */
export async function runModerationPipeline(rawText, options = {}) {
  // Stage 1: Defensive validation
  if (typeof rawText !== 'string') {
    return { allowed: false, reason: 'Message text must be a string', stage: 'validation', fallback: false };
  }
  const text = rawText.trim();
  if (text.length === 0) {
    return { allowed: false, reason: 'Message cannot be empty', stage: 'validation', fallback: false };
  }
  if (text.length > 500) {
    return { allowed: false, reason: 'Message exceeds 500 characters', stage: 'validation', fallback: false };
  }

  // Stage 2: Deterministic local blocklist & spam/link filter (always active)
  const localResult = checkLocalModeration(text);
  if (!localResult.allowed) {
    return {
      allowed: false,
      reason: localResult.reason || 'Message blocked by local moderation',
      stage: 'local',
      fallback: false
    };
  }

  // Stage 3: AI moderation with hard timeout & fail-open fallback
  // Read optional AI env directly so unit tests don't require unrelated DB/JWT env vars.
  const envTimeout = Number(process.env.LLM_TIMEOUT_MODERATION_MS);
  const timeoutMs =
    options.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout >= 50 ? envTimeout : 3000);
  const aiModerator = options.aiModerator || defaultModerationProvider;
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  // Avoid unnecessary warning noise when no API key is configured and default provider is used.
  if (!options.aiModerator && !geminiKey) {
    return { allowed: true, reason: null, stage: 'local_only', fallback: true };
  }

  try {
    const raw = await withTimeout(aiModerator(text, timeoutMs), timeoutMs, 'Moderation LLM');
    const parsed = aiModerationSchema.safeParse(raw);
    if (!parsed.success) {
      logger.warn('AI moderation returned invalid shape; failing open after local filter', {
        issues: parsed.error.issues.length
      });
      return { allowed: true, reason: null, stage: 'ai_fallback_allow', fallback: true };
    }

    if (!parsed.data.allowed) {
      return {
        allowed: false,
        reason: parsed.data.reason || 'Message violates community guidelines',
        stage: 'ai',
        fallback: false
      };
    }

    return { allowed: true, reason: null, stage: 'ai', fallback: false };
  } catch (err) {
    logger.warn('AI moderation unavailable or timed out; failing open after local filter', {
      code: err && typeof err === 'object' ? err.code : undefined,
      error: err instanceof Error ? err.message : String(err)
    });
    return { allowed: true, reason: null, stage: 'ai_fallback_allow', fallback: true };
  }
}

export { callGeminiText };
