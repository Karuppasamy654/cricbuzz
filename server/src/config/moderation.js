/**
 * Tasteful deterministic moderation rules for fan chat (English + common
 * Hindi/Hinglish abuse terms, spam patterns, and link floods).
 * Runs synchronously before any LLM call and stays active even when the AI
 * provider is unavailable or times out.
 */

export const LOCAL_BLOCK_PATTERNS = [
  // English severe abuse / harassment
  { reason: 'Contains abusive language', regex: /\b(idiot|moron|bastard|asshole|bullshit|fuck(?:ing|er)?|bitch|slut|whore|kill\s+yourself|die\s+loser)\b/i },
  // Common Hinglish / Hindi abuse (transliterated, tasteful subset)
  { reason: 'Contains abusive language', regex: /\b(chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|randi|saala\s+kutta|kutta\s+kam?ina|bkc|mc\s*bc)\b/i },
  // Spam / scam / promo phrases
  { reason: 'Spam or promotional content detected', regex: /\b(free\s+money|guaranteed\s+win|telegram\s+link|whatsapp\s+number|click\s+here\s+now|crypto\s+giveaway|bet\s+now\s+win\s+100)\b/i }
];

const URL_REGEX = /(?:https?:\/\/|www\.)\S+/gi;
const REPEATED_CHAR_REGEX = /(.)\1{11,}/; // 12+ identical consecutive characters
const MAX_URLS_ALLOWED = 1;

/**
 * Escapes HTML special characters for safe embedding in HTML contexts.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Runs fast local deterministic moderation checks.
 * @param {string} text
 * @returns {{ allowed: boolean, reason: string | null }}
 */
export function checkLocalModeration(text) {
  const normalized = String(text || '').trim();
  if (!normalized) {
    return { allowed: false, reason: 'Message cannot be empty' };
  }

  for (const rule of LOCAL_BLOCK_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return { allowed: false, reason: rule.reason };
    }
  }

  const urls = normalized.match(URL_REGEX) || [];
  if (urls.length > MAX_URLS_ALLOWED) {
    return { allowed: false, reason: 'Too many links in a single message' };
  }

  if (REPEATED_CHAR_REGEX.test(normalized)) {
    return { allowed: false, reason: 'Repeated character spam detected' };
  }

  return { allowed: true, reason: null };
}
