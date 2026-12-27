import { z } from 'zod';
import {
  callGeminiText,
  defaultModerationProvider,
  hasAvailableLlmProvider,
  withTimeout
} from '../ai/llm.js';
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
 * Configurable failure policy (`MODERATION_AI_FAIL_MODE`):
 * - `'local_fallback'` (default): if the AI provider is unconfigured, times out,
 *   errors, or returns malformed JSON, log a warning and ALLOW the message
 *   after passing the deterministic Stage 2 local filter (keeps fan chat live).
 * - `'closed'`: if an AI moderator is configured/expected and fails or times out,
 *   block the message (HTTP 422) to fail closed during AI outages.
 *
 * @param {string} rawText
 * @param {{
 *   aiModerator?: (text: string, timeoutMs: number) => Promise<unknown>,
 *   timeoutMs?: number,
 *   failMode?: 'local_fallback' | 'closed'
 * }} [options]
 */
export async function runModerationPipeline(rawText, options = {}) {
  const defaultFailMode = process.env.NODE_ENV === 'production' ? 'closed' : 'local_fallback';
  const failMode =
    options.failMode ||
    (process.env.MODERATION_AI_FAIL_MODE === 'closed'
      ? 'closed'
      : process.env.MODERATION_AI_FAIL_MODE === 'local_fallback'
        ? 'local_fallback'
        : defaultFailMode);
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

  // Avoid unnecessary warning noise when no API key is configured or Gemini is cooling down.
  if (!options.aiModerator && !hasAvailableLlmProvider()) {
    if (failMode === 'closed') {
      return {
        allowed: false,
        reason: 'AI moderation service unavailable',
        stage: 'ai_fail_closed',
        fallback: true
      };
    }
    return { allowed: true, reason: null, stage: 'local_only', fallback: true };
  }

  try {
    const raw = await withTimeout(aiModerator(text, timeoutMs), timeoutMs, 'Moderation LLM');
    const providerUsed =
      raw && typeof raw === 'object' && raw.__provider
        ? raw.__provider
        : options.aiModerator
          ? 'custom'
          : 'gemini';
    const parsed = aiModerationSchema.safeParse(raw);
    if (!parsed.success) {
      logger.warn('AI moderation returned invalid shape; applying fail-safe policy', {
        provider: providerUsed,
        failMode,
        issues: parsed.error.issues.length
      });
      if (failMode === 'closed') {
        return {
          allowed: false,
          reason: 'AI moderation returned an invalid response',
          stage: 'ai_fail_closed',
          provider: 'none',
          fallback: true
        };
      }
      return { allowed: true, reason: null, stage: 'ai_fallback_allow', provider: 'local', fallback: true };
    }

    logger.info('Moderation answered', { provider: providerUsed, allowed: parsed.data.allowed });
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
    if (err?.code !== 'LLM_COOLDOWN') {
      logger.warn('AI moderation unavailable or timed out; applying fail-safe policy', {
        failMode,
        code: err && typeof err === 'object' ? err.code : undefined,
        error: err instanceof Error ? err.message : String(err)
      });
    }
    if (failMode === 'closed') {
      return {
        allowed: false,
        reason: 'AI moderation temporarily unavailable',
        stage: 'ai_fail_closed',
        fallback: true
      };
    }
    return { allowed: true, reason: null, stage: 'ai_fallback_allow', fallback: true };
  }
}

export { callGeminiText };
