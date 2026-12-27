import {
  collectAllowedEntities,
  collectAllowedNumbers,
  validateEntityClaims,
  validateNumericalClaims
} from '../ai/facts.js';
import { callGeminiText, hasAvailableLlmProvider, withTimeout } from '../ai/llm.js';
import { isDuplicateKeyError } from '../errors.js';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Ball, Match, Summary } from '../models/index.js';
import { computeScorecard } from './scorecard.js';

/**
 * Computes exactly 3 deterministic highlights and structured facts for a completed innings.
 */
export function buildInningsHighlights(inningsData, inningsNumber) {
  const topBatter = [...(inningsData.batters || [])].sort(
    (a, b) => b.runs - a.runs || a.balls - b.balls
  )[0];
  const bestBowler = [...(inningsData.bowlers || [])].sort(
    (a, b) => b.wickets - a.wickets || a.runs - b.runs
  )[0];
  const biggestOver = [...(inningsData.overRuns || [])].sort((a, b) => b.runs - a.runs)[0];

  const plural = (n, singular, pluralForm = `${singular}s`) =>
    `${n} ${n === 1 ? singular : pluralForm}`;

  const h1 = topBatter
    ? `Top scorer: ${topBatter.name} made ${plural(topBatter.runs, 'run')} off ${plural(topBatter.balls, 'ball')}.`
    : `Innings ${inningsNumber} finished with ${inningsData.runs}/${inningsData.wickets}.`;

  const h2 = bestBowler
    ? `Best bowling: ${bestBowler.name} took ${plural(bestBowler.wickets, 'wicket')} for ${plural(bestBowler.runs, 'run')} in ${bestBowler.overs} overs.`
    : `Bowlers conceded ${plural(inningsData.runs, 'run')} in ${inningsData.overs} overs.`;

  const boundarySentence = `Innings boundaries: ${plural(inningsData.fours, 'four')} and ${plural(inningsData.sixes, 'six', 'sixes')}.`;
  const h3 = biggestOver
    ? `Biggest over: Over ${biggestOver.over + 1} went for ${plural(biggestOver.runs, 'run')}. ${boundarySentence}`
    : boundarySentence;

  const highlights = [h1, h2, h3];
  const facts = {
    innings: inningsNumber,
    runs: inningsData.runs,
    wickets: inningsData.wickets,
    overs: inningsData.overs,
    fours: inningsData.fours,
    sixes: inningsData.sixes,
    ...(topBatter
      ? { topBatter: { name: topBatter.name, runs: topBatter.runs, balls: topBatter.balls } }
      : {}),
    ...(bestBowler
      ? {
          bestBowler: {
            name: bestBowler.name,
            wickets: bestBowler.wickets,
            runs: bestBowler.runs,
            overs: bestBowler.overs
          }
        }
      : {}),
    ...(biggestOver ? { biggestOver: { overNumber: biggestOver.over + 1, runs: biggestOver.runs } } : {})
  };
  const fallbackText = `Innings ${inningsNumber} closed at ${inningsData.runs}/${inningsData.wickets} (${inningsData.overs} overs). ${highlights.join(' ')}`;

  return { highlights, facts, fallbackText };
}

function defaultSummaryProvider({ prompt, timeoutMs }) {
  return callGeminiText({
    systemInstruction:
      'Summarize a cricket innings in 2 crisp sentences using ONLY the supplied JSON facts and highlights. Never invent any name, stat, or number not present in the facts.',
    prompt,
    timeoutMs
  });
}

function serializeSummary(doc) {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    cycleId: doc.cycleId || 'legacy',
    innings: doc.innings,
    highlights: doc.highlights,
    text: doc.text,
    facts: doc.facts,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt
  };
}

/**
 * Generates and persists an idempotent innings summary (UNIQUE { matchId, cycleId, innings }).
 * If the summary already exists (E11000), skips silently without duplicate broadcast.
 */
export async function generateInningsSummary({
  matchId,
  innings,
  cycle = 1,
  cycleId,
  balls = null,
  provider,
  timeoutMs
}) {
  const match = await Match.findById(matchId).lean();
  const effectiveCycleId = cycleId || match?.cycleId || 'legacy';

  const existing = await Summary.findOne({ matchId, cycleId: effectiveCycleId, innings }).lean();
  if (existing) {
    return { created: false, reason: 'already_exists', summary: serializeSummary(existing) };
  }

  const sourceBalls =
    balls ||
    (await Ball.find({ matchId, cycle: match?.cycle ?? cycle }).sort({ seq: 1 }).lean());
  const scorecard = computeScorecard(sourceBalls, {
    target: match?.target,
    oversLimit: match?.format || 20
  });
  const inningsData = innings === 2 ? scorecard.innings2 : scorecard.innings1;
  if (!inningsData) {
    return { created: false, reason: 'no_innings_data' };
  }

  const { highlights, facts, fallbackText } = buildInningsHighlights(inningsData, innings);
  let text = fallbackText;
  let source = 'template';

  const envTimeout = Number(process.env.LLM_TIMEOUT_ASK_MS);
  const effectiveTimeout =
    timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout >= 50 ? envTimeout : 6000);
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (provider || hasAvailableLlmProvider()) {
    const allowedNumbers = collectAllowedNumbers({ facts, highlights });
    const allowedEntities = collectAllowedEntities({ facts, highlights, teams: match?.teams });
    const llmFn = provider || defaultSummaryProvider;
    try {
      const raw = await withTimeout(
        llmFn({
          prompt: `Facts:\n${JSON.stringify(facts)}\nHighlights:\n${JSON.stringify(highlights)}`,
          facts,
          highlights,
          timeoutMs: effectiveTimeout
        }),
        effectiveTimeout,
        'Summary LLM'
      );
      const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
      if (
        cleaned &&
        validateNumericalClaims(cleaned, allowedNumbers).valid &&
        validateEntityClaims(cleaned, allowedEntities).valid
      ) {
        text = cleaned;
        source = 'ai';
      }
    } catch (err) {
      if (err?.code !== 'LLM_COOLDOWN') {
        logger.warn('Summary LLM failed or timed out; using deterministic fallback', {
          matchId,
          innings,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  try {
    const created = await Summary.create({
      matchId,
      cycleId: effectiveCycleId,
      innings,
      highlights,
      text,
      facts
    });
    const summary = { ...serializeSummary(created), source };
    matchEvents.emit('summary', { matchId, summary });
    logger.info('Generated innings summary', { matchId, cycleId: effectiveCycleId, innings, source });
    return { created: true, summary };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return { created: false, reason: 'already_exists' };
    }
    throw err;
  }
}

export async function getMatchSummaries(matchId, { cycleId } = {}) {
  let targetCycleId = cycleId;
  if (!targetCycleId) {
    const match = await Match.findById(matchId).select('cycleId').lean();
    targetCycleId = match?.cycleId || 'legacy';
  }
  const docs = await Summary.find({ matchId, cycleId: targetCycleId }).sort({ innings: 1 }).lean();
  return docs.map(serializeSummary);
}

/**
 * Listens for `matchEvents.on('inningsEnd', ...)` asynchronously.
 */
export function startSummaryWorker(options = {}) {
  const events = options.events || matchEvents;
  const onInningsEnd = ({ matchId, innings, cycle, cycleId, balls }) => {
    void generateInningsSummary({
      matchId,
      innings,
      cycle,
      cycleId,
      balls,
      provider: options.provider,
      timeoutMs: options.timeoutMs
    }).catch((err) => {
      logger.error('Failed to generate innings summary', {
        matchId,
        innings,
        error: err instanceof Error ? err.message : String(err)
      });
    });
  };
  events.on('inningsEnd', onInningsEnd);
  return () => events.off('inningsEnd', onInningsEnd);
}
