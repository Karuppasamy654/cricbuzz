import { collectAllowedNumbers, validateNumericalClaims } from '../ai/facts.js';
import { callGeminiText, withTimeout } from '../ai/llm.js';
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
  if (ball.wicket) {
    return `WICKET! ${batter} is ${ball.wicketKind || 'out'} off ${bowler}!${scoreSuffix}`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${bowler}, ${extras} extra run(s).${scoreSuffix}`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball by ${bowler}! ${totalRuns} run(s) added.${scoreSuffix}`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.extraType === 'bye' ? 'Bye' : 'Leg-bye'} taken, ${extras} extra run(s).${scoreSuffix}`;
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
  return `${batter} works ${bowler} for ${totalRuns} run(s).${scoreSuffix}`;
}

function defaultCommentaryProvider({ prompt, timeoutMs }) {
  return callGeminiText({
    systemInstruction:
      'You are a concise cricket commentator. Write EXACTLY ONE short exciting line using ONLY the facts provided. Do NOT invent player names, venues, career stats, or any number not explicitly in the input facts.',
    prompt,
    timeoutMs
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
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (!provider && !geminiKey) {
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
  const prompt = `Write one line of cricket commentary in ${LANG_LABELS[safeLang]} strictly from these facts:\n${JSON.stringify(factData)}`;

  const llmFn = provider || defaultCommentaryProvider;

  try {
    const raw = await withTimeout(
      llmFn({ prompt, lang: safeLang, facts: factData, timeoutMs: effectiveTimeout }),
      effectiveTimeout,
      'Commentary LLM'
    );
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) {
      return { text: template, lang: safeLang, source: 'template', reason: 'empty_output' };
    }

    const check = validateNumericalClaims(cleaned, allowedNumbers);
    if (!check.valid) {
      logger.warn('Rejected AI commentary with unexpected numbers; using template', {
        seq: ball.seq,
        unexpectedNumbers: check.unexpectedNumbers
      });
      return {
        text: template,
        lang: safeLang,
        source: 'template',
        reason: 'invalid_numbers'
      };
    }

    return { text: cleaned, lang: safeLang, source: 'ai', reason: null };
  } catch (err) {
    logger.warn('AI commentary failed or timed out; using template fallback', {
      seq: ball.seq,
      lang: safeLang,
      code: err && typeof err === 'object' ? err.code : undefined,
      error: err instanceof Error ? err.message : String(err)
    });
    return { text: template, lang: safeLang, source: 'template', reason: 'provider_error' };
  }
}

/**
 * Bounded-concurrency, bounded-queue async worker for ball commentary.
 * Prevents slow LLM calls from starving later deliveries or growing memory
 * unboundedly under load. Dropped jobs fall back immediately to templates.
 */
export class CommentaryQueue {
  constructor(options = {}) {
    this.concurrency = options.concurrency ?? 2;
    this.maxQueueSize = options.maxQueueSize ?? 50;
    this.provider = options.provider;
    this.timeoutMs = options.timeoutMs;
    this.persistFn = options.persistFn || defaultPersistCommentary;
    this.events = options.events || matchEvents;
    this.queue = [];
    this.active = 0;
  }

  enqueue({ matchId, ball, score = null, lang = 'en' }) {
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
    this.#drain();
    return { queued: true, fallback: false };
  }

  #drain() {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      this.active += 1;
      void this.#runJob(job).finally(() => {
        this.active -= 1;
        this.#drain();
      });
    }
  }

  async #runJob(job) {
    const result = await generateCommentaryLine({
      ball: job.ball,
      score: job.score,
      lang: job.lang,
      provider: this.provider,
      timeoutMs: this.timeoutMs
    });
    await this.#finalize(job.matchId, job.ball.seq, result.lang, result.text, result.source);
  }

  async #finalize(matchId, seq, lang, text, source) {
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

  const generated = await generateCommentaryLine({
    ball,
    lang: safeLang,
    provider,
    timeoutMs
  });
  await defaultPersistCommentary({ matchId, seq, lang: safeLang, text: generated.text });
  return { seq, lang: safeLang, text: generated.text, source: generated.source, cached: false };
}

/**
 * Subscribes to `matchEvents.on('ball', ...)` and enqueues async English
 * commentary generation. Never blocks ball broadcasting.
 */
export function startCommentaryWorker(options = {}) {
  const events = options.events || matchEvents;
  const worker = new CommentaryQueue(options);

  const onBall = ({ matchId, ball, scorecard }) => {
    const score = scorecard
      ? { runs: scorecard.runs, wickets: scorecard.wickets, overs: scorecard.overs }
      : null;
    worker.enqueue({ matchId, ball, score, lang: 'en' });
  };

  events.on('ball', onBall);
  return {
    queue: worker,
    stop: () => events.off('ball', onBall)
  };
}
