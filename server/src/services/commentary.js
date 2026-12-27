import {
  collectAllowedEntities,
  collectAllowedNumbers,
  validateEntityClaims,
  validateNumericalClaims
} from '../ai/facts.js';
import {
  callLlmWithMeta,
  hasActiveHighPriorityRequests,
  hasAvailableLlmProvider,
  isGeminiCoolingDown,
  isGroqCoolingDown,
  resetAllLlmCooldowns,
  triggerGeminiCooldown,
  withTimeout
} from '../ai/llm.js';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Ball } from '../models/index.js';
import { getMatchOrThrow } from './matches.js';

export const SUPPORTED_LANGS = ['en', 'hinglish', 'hi', 'ta'];

const LANG_LABELS = {
  en: 'English',
  hinglish: 'Hinglish (Hindi written in Latin script)',
  hi: 'Hindi (Devanagari script)',
  ta: 'Tamil (Tamil script)'
};

function ballLabel(ball) {
  return `${ball.over}.${ball.ballInOver}`;
}

/**
 * Deterministic one-line commentary template using strictly delivery & score facts.
 * Supports English, Hinglish, Hindi, and Tamil.
 */
export function buildTemplateCommentary(ball, score = null, lang = 'en') {
  const runsBat = Number(ball.runsBat || 0);
  const extras = Number(ball.extras || 0);
  const totalRuns = runsBat + extras;
  const batter = ball.batter || 'Batter';
  const bowler = ball.bowler || 'Bowler';
  const scoreSuffix = score
    ? ` ${score.runs}/${score.wickets} (${score.overs}).`
    : '';

  if (lang === 'hinglish') {
    if (ball.wicket) {
      return `OUT! ${batter} ${ball.wicketKind || 'out'} ho gaye ${bowler} ki ball par!${scoreSuffix}`;
    }
    if (ball.extraType === 'wide') return `Wide ball! ${bowler} se ${extras} extra run.${scoreSuffix}`;
    if (ball.extraType === 'noball') return `No-ball! ${batter} ko ${totalRuns} run mile.${scoreSuffix}`;
    if (runsBat === 6) return `CHHAKKA! ${batter} ne ${bowler} ko 6 run ke liye bheja!${scoreSuffix}`;
    if (runsBat === 4) return `CHAUKA! ${batter} ka shaandar 4 run shot ${bowler} ke khilaf!${scoreSuffix}`;
    if (totalRuns === 0) return `Dot ball! ${bowler} ne ${batter} ko roka.${scoreSuffix}`;
    return `${batter} ne ${bowler} ki ball par ${totalRuns} run liya.${scoreSuffix}`;
  }

  if (lang === 'hi') {
    if (ball.wicket) {
      return `विकेट! ${bowler} की गेंद पर ${batter} ${ball.wicketKind || 'आउट'} हुए।${scoreSuffix}`;
    }
    if (ball.extraType === 'wide') return `वाइड गेंद! ${bowler} से ${extras} अतिरिक्त रन।${scoreSuffix}`;
    if (ball.extraType === 'noball') return `नो-बॉल! ${batter} के खाते में ${totalRuns} रन।${scoreSuffix}`;
    if (runsBat === 6) return `छक्का! ${batter} ने ${bowler} की गेंद पर 6 रन जड़े!${scoreSuffix}`;
    if (runsBat === 4) return `चौका! ${batter} ने ${bowler} के खिलाफ 4 रन बटोरे!${scoreSuffix}`;
    if (totalRuns === 0) return `डॉट गेंद! ${bowler} ने ${batter} को कोई रन नहीं दिया।${scoreSuffix}`;
    return `${batter} ने ${bowler} की गेंद पर ${totalRuns} रन लिए।${scoreSuffix}`;
  }

  if (lang === 'ta') {
    if (ball.wicket) {
      return `விக்கெட்! ${bowler} பந்தில் ${batter} ${ball.wicketKind || 'அவுட்'}.${scoreSuffix}`;
    }
    if (ball.extraType === 'wide') return `வைடு பந்து! ${bowler} மூலம் ${extras} கூடுதல் ரன்.${scoreSuffix}`;
    if (ball.extraType === 'noball') return `நோ-பால்! ${totalRuns} ரன்கள்.${scoreSuffix}`;
    if (runsBat === 6) return `சிக்ஸர்! ${batter} ${bowler} பந்தில் 6 ரன்கள் அடித்தார்!${scoreSuffix}`;
    if (runsBat === 4) return `ஃபோர்! ${batter} ${bowler} பந்தில் 4 ரன்கள்!${scoreSuffix}`;
    if (totalRuns === 0) return `டாட் பந்து! ${bowler} சிறப்பாக வீசினார்.${scoreSuffix}`;
    return `${batter} ${bowler} பந்தில் ${totalRuns} ரன்கள் எடுத்தார்.${scoreSuffix}`;
  }

  // Default: English
  const pluralRun = (n) => `${n} ${n === 1 ? 'run' : 'runs'}`;
  if (ball.wicket) {
    return `WICKET! ${batter} is ${ball.wicketKind || 'out'} off ${bowler}!${scoreSuffix}`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${bowler}, ${pluralRun(extras)} extra.${scoreSuffix}`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball by ${bowler}! ${pluralRun(totalRuns)} added.${scoreSuffix}`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.extraType === 'bye' ? 'Bye' : 'Leg-bye'} taken, ${pluralRun(extras)} extra.${scoreSuffix}`;
  }
  if (runsBat === 6) {
    return `SIX! ${batter} launches ${bowler} for 6 runs!${scoreSuffix}`;
  }
  if (runsBat === 4) {
    return `FOUR! ${batter} strikes ${bowler} for 4 runs!${scoreSuffix}`;
  }
  if (totalRuns === 0) {
    return `Dot ball. ${bowler} keeps it tight against ${batter}.${scoreSuffix}`;
  }
  return `${batter} works ${bowler} for ${pluralRun(totalRuns)}.${scoreSuffix}`;
}

function defaultCommentaryProvider({ prompt, timeoutMs }) {
  return callLlmWithMeta({
    systemInstruction:
      'You are a concise cricket commentator. Write EXACTLY ONE short exciting line using ONLY the facts provided. Do NOT invent player names, venues, career stats, or any number not explicitly in the input facts.',
    prompt,
    timeoutMs,
    task: 'commentary',
    priority: 'low'
  });
}

/**
 * Generates a single validated line of commentary for a delivery.
 * Always falls back to the deterministic template on missing key, timeout,
 * provider error, empty output, or invented numerical claims.
 */
export async function generateCommentaryLine({
  ball,
  score = null,
  lang = 'en',
  provider,
  timeoutMs
}) {
  const safeLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  const template = buildTemplateCommentary(ball, score, safeLang);
  const envTimeout = Number(process.env.LLM_TIMEOUT_COMMENTARY_MS);
  const effectiveTimeout =
    timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout >= 50 ? envTimeout : 3000);
  if (!provider && !hasAvailableLlmProvider()) {
    return { text: template, lang: safeLang, source: 'template', reason: 'no_api_key' };
  }

  const factData = {
    delivery: ballLabel(ball),
    batter: ball.batter,
    bowler: ball.bowler,
    runsBat: Number(ball.runsBat || 0),
    extras: Number(ball.extras || 0),
    totalRunsOnBall: Number(ball.runsBat || 0) + Number(ball.extras || 0),
    extraType: ball.extraType || null,
    wicket: Boolean(ball.wicket),
    wicketKind: ball.wicketKind || null,
    ...(score ? { score: `${score.runs}/${score.wickets}`, overs: score.overs } : {})
  };
  const allowedNumbers = collectAllowedNumbers(factData);
  const allowedEntities = collectAllowedEntities(factData);
  const prompt = `Write one line of cricket commentary in ${LANG_LABELS[safeLang]} strictly from these facts:\n${JSON.stringify(factData)}`;

  const llmFn = provider || defaultCommentaryProvider;

  try {
    const res = await withTimeout(
      llmFn({ prompt, lang: safeLang, facts: factData, timeoutMs: effectiveTimeout }),
      effectiveTimeout,
      'Commentary LLM'
    );
    const raw = res && typeof res === 'object' && 'text' in res ? res.text : res;
    const providerUsed =
      res && typeof res === 'object' && res.provider ? res.provider : provider ? 'custom' : 'gemini';
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) {
      return { text: template, lang: safeLang, source: 'template', provider: 'template', reason: 'empty_output' };
    }

    const check = validateNumericalClaims(cleaned, allowedNumbers);
    if (!check.valid) {
      logger.warn('Rejected AI commentary with unexpected numbers; using template', {
        seq: ball.seq,
        provider: providerUsed,
        unexpectedNumbers: check.unexpectedNumbers
      });
      return {
        text: template,
        lang: safeLang,
        source: 'template',
        provider: 'template',
        reason: 'invalid_numbers'
      };
    }

    const entityCheck = validateEntityClaims(cleaned, allowedEntities);
    if (!entityCheck.valid) {
      logger.warn('Rejected AI commentary with unexpected entities; using template', {
        seq: ball.seq,
        provider: providerUsed,
        unexpectedEntities: entityCheck.unexpectedEntities
      });
      return {
        text: template,
        lang: safeLang,
        source: 'template',
        provider: 'template',
        reason: 'invalid_entities'
      };
    }

    logger.info('Commentary answered', { seq: ball.seq, lang: safeLang, source: 'ai', provider: providerUsed });
    return { text: cleaned, lang: safeLang, source: 'ai', provider: providerUsed, reason: null };
  } catch (err) {
    const status = err && typeof err === 'object' ? err.status : undefined;
    logger.warn('AI commentary failed or timed out; using template fallback', {
      seq: ball.seq,
      lang: safeLang,
      code: err && typeof err === 'object' ? err.code : undefined,
      ...(status ? { status } : {}),
      error: err instanceof Error ? err.message : String(err)
    });
    return {
      text: template,
      lang: safeLang,
      source: 'template',
      reason: 'provider_error',
      ...(status ? { status } : {})
    };
  }
}

/**
 * Resets the shared HTTP 429 cooldown state (used by tests for isolation).
 */
export function resetCommentaryCooldown() {
  resetAllLlmCooldowns();
}

/**
 * Identifies high-impact deliveries worthy of an LLM commentary call
 * (boundaries and wickets), cutting routine-ball API volume by ~70-80%.
 */
export function isKeyMomentBall(ball) {
  if (!ball) return false;
  if (ball.wicket || ball.isWicket) return true;
  const runsBat = Number(ball.runsBat || 0);
  return runsBat === 4 || runsBat === 6;
}

function isCooldownActive(state) {
  return state ? Date.now() < state.until : isGeminiCoolingDown();
}

function recordQueue429(state, explicitCooldownMs, meta = {}) {
  return triggerGeminiCooldown({
    ...(typeof explicitCooldownMs === 'number' ? { cooldownMs: explicitCooldownMs } : {}),
    ...(state ? { state } : {}),
    meta
  });
}

/**
 * Token-bucket budget for live AI commentary.
 * Prioritises wickets, sixes, and fours by reserving a small portion of
 * tokens so routine balls never starve high-impact deliveries.
 */
export class CommentaryBudget {
  constructor(perMinute = 12, nowFn = () => Date.now()) {
    this.capacity = Math.max(0, Number(perMinute) || 0);
    this.reserveForKeyMoments = this.capacity >= 3 ? Math.min(3, Math.floor(this.capacity / 3)) : 0;
    this.tokens = this.capacity;
    this.nowFn = nowFn;
    this.lastRefillMs = this.nowFn();
  }

  #refill() {
    if (this.capacity <= 0) {
      this.tokens = 0;
      return;
    }
    const now = this.nowFn();
    const elapsedMs = Math.max(0, now - this.lastRefillMs);
    if (elapsedMs > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + (elapsedMs * this.capacity) / 60_000);
      this.lastRefillMs = now;
    }
  }

  tryConsume(isKeyMoment) {
    if (this.capacity <= 0) return false;
    this.#refill();
    const minRequired = isKeyMoment ? 1 : 1 + this.reserveForKeyMoments;
    if (this.tokens >= minRequired) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
}

/**
 * Bounded-concurrency, bounded-queue async worker for ball commentary.
 * Prevents slow LLM calls from starving later deliveries or growing memory
 * unboundedly under load. Dropped jobs fall back immediately to templates.
 * Also shares the global Gemini HTTP 429 circuit breaker with exponential
 * backoff and logs an hourly AI-vs-template counter.
 */
function buildBallFactData(ball, score = null) {
  return {
    delivery: ballLabel(ball),
    batter: ball.batter,
    bowler: ball.bowler,
    runsBat: Number(ball.runsBat || 0),
    extras: Number(ball.extras || 0),
    totalRunsOnBall: Number(ball.runsBat || 0) + Number(ball.extras || 0),
    extraType: ball.extraType || null,
    wicket: Boolean(ball.wicket),
    wicketKind: ball.wicketKind || null,
    ...(score ? { score: `${score.runs}/${score.wickets}`, overs: score.overs } : {})
  };
}

function defaultBatchCommentaryProvider({ prompt, timeoutMs }) {
  return callLlmWithMeta({
    systemInstruction:
      'You are a concise cricket commentator. Return ONLY a strict JSON object mapping each delivery "seq" string to EXACTLY ONE short exciting line using ONLY that delivery\'s facts. Never invent player names, venues, career stats, or numbers not present in that delivery\'s facts.',
    prompt,
    timeoutMs,
    jsonMode: true,
    task: 'commentary_batch',
    priority: 'low'
  });
}

function parseBatchJson(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Generates validated commentary for multiple queued deliveries in ONE LLM call
 * to respect free-tier RPM quotas. Each delivery's line is validated independently
 * against its own numbers and entities; invalid/missing entries fall back strictly
 * to their own deterministic template without discarding valid siblings.
 */
export async function generateBatchedCommentary({
  items,
  lang = 'en',
  batchProvider,
  provider,
  timeoutMs
}) {
  const safeLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  if (!Array.isArray(items) || items.length === 0) return [];
  if (items.length === 1 && !batchProvider) {
    const single = await generateCommentaryLine({
      ball: items[0].ball,
      score: items[0].score,
      lang: safeLang,
      provider,
      timeoutMs
    });
    return [{ seq: items[0].ball.seq, ...single }];
  }

  const prepared = items.map((item) => {
    const facts = buildBallFactData(item.ball, item.score);
    return {
      seq: item.ball.seq,
      facts,
      template: buildTemplateCommentary(item.ball, item.score, safeLang),
      allowedNumbers: collectAllowedNumbers(facts),
      allowedEntities: collectAllowedEntities(facts)
    };
  });

  if (!batchProvider && !hasAvailableLlmProvider()) {
    return prepared.map((p) => ({
      seq: p.seq,
      text: p.template,
      lang: safeLang,
      source: 'template',
      reason: 'no_api_key'
    }));
  }

  const envTimeout = Number(process.env.LLM_TIMEOUT_COMMENTARY_MS);
  const effectiveTimeout =
    timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout >= 50 ? envTimeout : 3000);
  const prompt = `Write one line of cricket commentary in ${LANG_LABELS[safeLang]} for each delivery below. Return strict JSON object {"<seq>":"<line>"}:\n${JSON.stringify(
    prepared.map((p) => ({ seq: String(p.seq), facts: p.facts }))
  )}`;

  const llmFn = batchProvider || defaultBatchCommentaryProvider;
  try {
    const res = await withTimeout(
      llmFn({ prompt, lang: safeLang, items: prepared.map((p) => ({ seq: p.seq, facts: p.facts })), timeoutMs: effectiveTimeout }),
      effectiveTimeout,
      'Batched Commentary LLM'
    );
    const raw = res && typeof res === 'object' && 'text' in res ? res.text : res;
    const providerUsed =
      res && typeof res === 'object' && res.provider ? res.provider : batchProvider ? 'custom' : 'gemini';
    const map = parseBatchJson(raw);
    if (!map) {
      return prepared.map((p) => ({
        seq: p.seq,
        text: p.template,
        lang: safeLang,
        source: 'template',
        provider: 'template',
        reason: 'invalid_json'
      }));
    }

    const mapped = prepared.map((p) => {
      const candidate = String(map[String(p.seq)] || '').replace(/\s+/g, ' ').trim();
      if (!candidate) {
        return { seq: p.seq, text: p.template, lang: safeLang, source: 'template', provider: 'template', reason: 'missing_item' };
      }
      const numCheck = validateNumericalClaims(candidate, p.allowedNumbers);
      if (!numCheck.valid) {
        logger.warn('Rejected batched AI commentary with unexpected numbers; using template', {
          seq: p.seq,
          provider: providerUsed,
          unexpectedNumbers: numCheck.unexpectedNumbers
        });
        return { seq: p.seq, text: p.template, lang: safeLang, source: 'template', provider: 'template', reason: 'invalid_numbers' };
      }
      const entCheck = validateEntityClaims(candidate, p.allowedEntities);
      if (!entCheck.valid) {
        logger.warn('Rejected batched AI commentary with unexpected entities; using template', {
          seq: p.seq,
          provider: providerUsed,
          unexpectedEntities: entCheck.unexpectedEntities
        });
        return { seq: p.seq, text: p.template, lang: safeLang, source: 'template', provider: 'template', reason: 'invalid_entities' };
      }
      return { seq: p.seq, text: candidate, lang: safeLang, source: 'ai', provider: providerUsed, reason: null };
    });
    logger.info('Commentary batch answered', {
      provider: providerUsed,
      batchSize: prepared.length,
      aiCount: mapped.filter((m) => m.source === 'ai').length,
      templateCount: mapped.filter((m) => m.source === 'template').length
    });
    return mapped;
  } catch (err) {
    const status = err && typeof err === 'object' ? err.status : undefined;
    logger.warn('Batched AI commentary failed or timed out; using template fallback', {
      batchSize: prepared.length,
      lang: safeLang,
      code: err && typeof err === 'object' ? err.code : undefined,
      ...(status ? { status } : {}),
      error: err instanceof Error ? err.message : String(err)
    });
    return prepared.map((p) => ({
      seq: p.seq,
      text: p.template,
      lang: safeLang,
      source: 'template',
      reason: 'provider_error',
      ...(status ? { status } : {})
    }));
  }
}

export class CommentaryQueue {
  constructor(options = {}) {
    this.concurrency = options.concurrency ?? 2;
    this.maxQueueSize = options.maxQueueSize ?? 50;
    this.batchSize = Math.max(1, Math.min(20, Number(options.batchSize) || 1));
    this.batchWaitMs = Math.max(0, Number(options.batchWaitMs) || 0);
    this.flushOnOverComplete = Boolean(options.flushOnOverComplete);
    this.rateLimitCooldownMs = options.rateLimitCooldownMs;
    this.cooldownState = options.cooldownState || null;
    this.provider = options.provider;
    this.batchProvider = options.batchProvider;
    this.timeoutMs = options.timeoutMs;
    this.persistFn = options.persistFn || defaultPersistCommentary;
    this.events = options.events || matchEvents;
    this.queue = [];
    this.active = 0;
    this.batchTimer = null;
    this.stats = {
      hourStartMs: Date.now(),
      ai: 0,
      template: 0
    };
  }

  #recordSource(source) {
    const now = Date.now();
    if (now - this.stats.hourStartMs >= 3_600_000) {
      logger.info('Commentary hourly stats', {
        windowStart: new Date(this.stats.hourStartMs).toISOString(),
        ai: this.stats.ai,
        template: this.stats.template
      });
      this.stats = { hourStartMs: now, ai: 0, template: 0 };
    }
    if (source === 'ai') this.stats.ai += 1;
    else this.stats.template += 1;
  }

  getStats() {
    return { ...this.stats };
  }

  stop() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
  }

  emitTemplate({ matchId, ball, score = null, lang = 'en', reason = 'routine_ball' }) {
    const text = buildTemplateCommentary(ball, score, lang);
    void this.#finalize(matchId, ball.seq, lang, text, 'template');
    return { queued: false, fallback: true, reason };
  }

  enqueue({ matchId, ball, score = null, lang = 'en' }) {
    const canGroq = Boolean((process.env.GROQ_API_KEY || '').trim() && !isGroqCoolingDown());
    if (isCooldownActive(this.cooldownState) && !canGroq) {
      return this.emitTemplate({ matchId, ball, score, lang, reason: 'rate_limit_cooldown' });
    }

    if (this.queue.length >= this.maxQueueSize) {
      const text = buildTemplateCommentary(ball, score, lang);
      void this.#finalize(matchId, ball.seq, lang, text, 'template');
      logger.warn('Commentary queue full; fell back immediately to template', {
        matchId,
        seq: ball.seq,
        queueSize: this.queue.length
      });
      return { queued: false, fallback: true };
    }

    this.queue.push({ matchId, ball, score, lang });
    const overComplete = Boolean(ball?.legal && ball?.ballInOver === 6);

    if (this.flushOnOverComplete) {
      // Wait cleanly until the over completes (or safety cap batchSize is reached)
      // so commentary uses 1 LLM call per over, leaving daily quota for Ask & moderation.
      if (overComplete || this.queue.length >= this.batchSize) {
        if (this.batchTimer) {
          clearTimeout(this.batchTimer);
          this.batchTimer = null;
        }
        this.#drain(true);
      } else {
        // Show an immediate deterministic template line right away; the batched AI
        // response replaces it in-place when the over completes.
        this.emitTemplate({ matchId, ball, score, lang, reason: 'awaiting_over_batch' });
        if (this.batchWaitMs > 0 && !this.batchTimer) {
          this.batchTimer = setTimeout(() => {
            this.batchTimer = null;
            this.#drain(true);
          }, this.batchWaitMs);
          this.batchTimer.unref?.();
        }
      }
      return { queued: true, fallback: false };
    }

    if (this.batchSize > 1 && this.batchWaitMs > 0 && this.queue.length < this.batchSize) {
      if (!this.batchTimer) {
        this.batchTimer = setTimeout(() => {
          this.batchTimer = null;
          this.#drain(true);
        }, this.batchWaitMs);
        this.batchTimer.unref?.();
      }
    } else {
      if (this.batchTimer && this.queue.length >= this.batchSize) {
        clearTimeout(this.batchTimer);
        this.batchTimer = null;
      }
      this.#drain(true);
    }
    return { queued: true, fallback: false };
  }

  flush() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.#drain(true);
  }

  #drain(allowPartial = false) {
    while (this.active < this.concurrency && this.queue.length > 0) {
      // Yield briefly to high-priority Ask and chat moderation calls.
      if (hasActiveHighPriorityRequests()) {
        if (!this.batchTimer) {
          this.batchTimer = setTimeout(() => {
            this.batchTimer = null;
            this.#drain(allowPartial);
          }, 120);
          this.batchTimer.unref?.();
        }
        break;
      }
      if (this.batchSize > 1 && !allowPartial && this.queue.length < this.batchSize) break;
      const first = this.queue[0];
      // Group consecutive deliveries from the same matchId + lang into one LLM batch.
      const batch = [];
      while (
        batch.length < this.batchSize &&
        this.queue.length > 0 &&
        this.queue[0].matchId === first.matchId &&
        this.queue[0].lang === first.lang
      ) {
        batch.push(this.queue.shift());
      }
      this.active += 1;
      void this.#runBatch(batch).finally(() => {
        this.active -= 1;
        this.#drain(this.queue.length >= this.batchSize);
      });
    }
  }

  async #runBatch(jobs) {
    if (jobs.length === 1 && !this.batchProvider) {
      const job = jobs[0];
      const result = await generateCommentaryLine({
        ball: job.ball,
        score: job.score,
        lang: job.lang,
        provider: this.provider,
        timeoutMs: this.timeoutMs
      });
      if (result.status === 429) {
        recordQueue429(this.cooldownState, this.rateLimitCooldownMs, {
          source: 'commentary',
          matchId: job.matchId,
          seq: job.ball.seq
        });
      }
      await this.#finalize(job.matchId, job.ball.seq, result.lang, result.text, result.source);
      return;
    }

    const results = await generateBatchedCommentary({
      items: jobs,
      lang: jobs[0].lang,
      batchProvider: this.batchProvider,
      provider: this.provider,
      timeoutMs: this.timeoutMs
    });

    const saw429 = results.some((r) => r.status === 429);
    if (saw429) {
      recordQueue429(this.cooldownState, this.rateLimitCooldownMs, {
        source: 'commentary_batch',
        matchId: jobs[0].matchId,
        seq: jobs[0].ball.seq
      });
    }

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const r = results[i];
      await this.#finalize(job.matchId, job.ball.seq, r.lang, r.text, r.source);
    }
  }

  async #finalize(matchId, seq, lang, text, source) {
    this.#recordSource(source);
    try {
      await this.persistFn({ matchId, seq, lang, text });
    } catch (err) {
      logger.warn('Failed to persist commentary on ball document', {
        matchId,
        seq,
        lang,
        error: err instanceof Error ? err.message : String(err)
      });
    }
    this.events.emit('commentary', { matchId, seq, lang, text, source });
  }
}

async function defaultPersistCommentary({ matchId, seq, lang, text }) {
  await Ball.updateOne({ matchId, seq }, { $set: { [`commentary.${lang}`]: text } });
}

/**
 * Lazy on-demand commentary lookup/generation for any supported language
 * (`en`, `hinglish`, `hi`, `ta`). Cached onto the ball document.
 */
export async function getOrGenerateCommentary({
  matchId,
  seq,
  lang = 'en',
  provider,
  timeoutMs
}) {
  await getMatchOrThrow(matchId);
  const safeLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  const ball = await Ball.findOne({ matchId, seq }).lean();
  if (!ball) return null;

  const cachedText = ball.commentary?.[safeLang];
  if (cachedText) {
    return { seq, lang: safeLang, text: cachedText, source: 'cache', cached: true };
  }

  const canGroq = Boolean((process.env.GROQ_API_KEY || '').trim() && !isGroqCoolingDown());
  if (isGeminiCoolingDown() && !canGroq) {
    return {
      seq,
      lang: safeLang,
      text: buildTemplateCommentary(ball, null, safeLang),
      source: 'template',
      provider: 'template',
      cached: false
    };
  }

  const generated = await generateCommentaryLine({
    ball,
    lang: safeLang,
    provider,
    timeoutMs
  });
  if (generated.status === 429 && !(process.env.GROQ_API_KEY || '').trim()) {
    triggerGeminiCooldown({
      meta: { source: 'commentary_ondemand', matchId, seq, lang: safeLang }
    });
  }
  await defaultPersistCommentary({ matchId, seq, lang: safeLang, text: generated.text });
  return {
    seq,
    lang: safeLang,
    text: generated.text,
    source: generated.source,
    provider: generated.provider || generated.source,
    cached: false
  };
}

/**
 * Subscribes to `matchEvents.on('ball', ...)` and enqueues async English
 * commentary generation. Never blocks ball broadcasting.
 */
export function startCommentaryWorker(options = {}) {
  const events = options.events || matchEvents;
  const usesSingleProviderOnly = Boolean(
    options.provider && !options.batchProvider && options.batchSize === undefined && !options.flushOnOverComplete
  );
  const envBatchSize = Number(process.env.COMMENTARY_BATCH_SIZE);
  const envBatchWaitMs = Number(process.env.COMMENTARY_BATCH_WAIT_MS);
  const envPerOver = process.env.COMMENTARY_PER_OVER !== 'false';
  const flushOnOverComplete = usesSingleProviderOnly
    ? false
    : options.flushOnOverComplete ?? envPerOver;
  const batchSize = usesSingleProviderOnly
    ? 1
    : options.batchSize ?? (Number.isFinite(envBatchSize) && envBatchSize >= 1 ? envBatchSize : 12);
  const batchWaitMs = usesSingleProviderOnly
    ? 0
    : options.batchWaitMs ??
      (Number.isFinite(envBatchWaitMs) && envBatchWaitMs >= 0 ? envBatchWaitMs : 0);
  const getViewerCount = typeof options.getViewerCount === 'function' ? options.getViewerCount : null;
  const worker = new CommentaryQueue({ ...options, batchSize, batchWaitMs, flushOnOverComplete });
  const envKeyMoments = process.env.COMMENTARY_KEY_MOMENTS_ONLY === 'true';
  const keyMomentsOnly = options.keyMomentsOnly ?? envKeyMoments;
  const envPerMinute = Number(process.env.COMMENTARY_AI_PER_MINUTE);
  const perMinute =
    options.aiPerMinute ??
    (Number.isFinite(envPerMinute) && envPerMinute >= 0 ? envPerMinute : 12);
  const budget = new CommentaryBudget(perMinute, options.nowFn);

  const onBall = ({ matchId, ball, scorecard }) => {
    const score = scorecard
      ? { runs: scorecard.runs, wickets: scorecard.wickets, overs: scorecard.overs }
      : null;
    // Save daily LLM quota: emit instant template when zero WebSocket viewers are connected.
    if (getViewerCount && getViewerCount(matchId) <= 0) {
      worker.emitTemplate({ matchId, ball, score, lang: 'en', reason: 'no_viewers' });
      return;
    }
    const keyMoment = isKeyMomentBall(ball);
    if (keyMomentsOnly && !keyMoment) {
      worker.emitTemplate({ matchId, ball, score, lang: 'en', reason: 'routine_ball' });
      return;
    }
    if (!budget.tryConsume(keyMoment)) {
      worker.emitTemplate({ matchId, ball, score, lang: 'en', reason: 'budget_exhausted' });
      return;
    }
    worker.enqueue({ matchId, ball, score, lang: 'en' });
  };

  events.on('ball', onBall);
  return {
    queue: worker,
    budget,
    stop: () => {
      worker.stop();
      events.off('ball', onBall);
    }
  };
}
