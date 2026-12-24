import { AppError } from '../errors.js';
import { matchEvents } from '../events.js';
import { ChatMessage } from '../models/index.js';
import { getMatchOrThrow } from './matches.js';
import { runModerationPipeline } from './moderation.js';

export const DEFAULT_CHAT_LIMIT = 50;
export const MAX_CHAT_LIMIT = 100;

/**
 * Strips null bytes and non-printable control characters while keeping plain text intact.
 * Messages are stored as plain text and must never be rendered as raw HTML.
 */
export function normalizePlainChatText(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

export function serializeChatMessage(doc) {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    userId: String(doc.userId),
    userName: doc.userName,
    text: doc.text,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt
  };
}

/**
 * Moderates, persists, and broadcasts a fan chat message.
 * Blocked messages throw HTTP 422 and are NEVER saved or broadcast.
 * Broadcast runs strictly AFTER successful MongoDB persistence.
 */
export async function postChatMessage({ matchId, user, text, moderationOptions }) {
  await getMatchOrThrow(matchId);

  const cleanText = normalizePlainChatText(text);
  const mod = await runModerationPipeline(cleanText, moderationOptions);
  if (!mod.allowed) {
    throw new AppError(422, 'Message blocked by moderation', {
      code: 'MODERATION_BLOCKED',
      reason: mod.reason || 'Message violates community guidelines'
    });
  }

  const created = await ChatMessage.create({
    matchId,
    userId: user.id,
    userName: user.name,
    text: cleanText
  });

  const message = serializeChatMessage(created);

  // Broadcast ONLY after successful DB persistence.
  matchEvents.emit('chat', { matchId, message });

  return message;
}

/**
 * Returns recent chat messages ordered oldest -> newest for natural feed display.
 */
export async function getChatHistory(matchId, limit = DEFAULT_CHAT_LIMIT) {
  await getMatchOrThrow(matchId);
  const safeLimit = Math.max(1, Math.min(MAX_CHAT_LIMIT, Math.floor(limit)));
  const docs = await ChatMessage.find({ matchId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(safeLimit)
    .lean();

  docs.reverse();
  return docs.map(serializeChatMessage);
}
