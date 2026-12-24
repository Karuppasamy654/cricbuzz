/**
 * Numerical grounding utilities shared by AI commentary, Ask the Match, and
 * innings summary. Ensures LLM-generated text never introduces invented stats
 * or numbers absent from the verified match facts.
 */

const NUMBER_TOKEN_REGEX = /\b\d+(?:\.\d+)?\b/g;

/**
 * Extracts all numeric values from free text.
 * @param {string} text
 * @returns {number[]}
 */
export function extractNumbers(text) {
  if (typeof text !== 'string' || !text) return [];
  const matches = text.match(NUMBER_TOKEN_REGEX) || [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n));
}

/**
 * Recursively collects every number present inside a facts object/array into a Set.
 * Strings like "12.3" contribute 12.3 as well as integer components (12, 3) so
 * phrasing like "12 overs and 3 balls" for "12.3" stays allowed while invented
 * figures like "15" are rejected.
 *
 * @param {unknown} input
 * @param {Set<number>} [target]
 * @returns {Set<number>}
 */
export function collectAllowedNumbers(input, target = new Set()) {
  if (input === null || input === undefined) return target;

  if (typeof input === 'number' && Number.isFinite(input)) {
    target.add(input);
    target.add(Number(input.toFixed(1)));
    target.add(Number(input.toFixed(2)));
    // Allow rounded display if value is non-integer? Keep strict: only exact + 1/2 decimals.
    return target;
  }

  if (typeof input === 'string') {
    const matches = input.match(NUMBER_TOKEN_REGEX) || [];
    for (const token of matches) {
      const n = Number(token);
      if (!Number.isFinite(n)) continue;
      target.add(n);
      if (token.includes('.')) {
        const [whole, frac] = token.split('.');
        if (whole !== undefined && /^\d+$/.test(whole)) target.add(Number(whole));
        if (frac !== undefined && /^\d+$/.test(frac)) target.add(Number(frac));
      }
    }
    return target;
  }

  if (Array.isArray(input)) {
    for (const item of input) collectAllowedNumbers(item, target);
    return target;
  }

  if (typeof input === 'object') {
    for (const val of Object.values(input)) collectAllowedNumbers(val, target);
    return target;
  }

  return target;
}

/**
 * Validates that every number in `text` exists in `allowedNumbers`.
 * Allows exact numeric matches (e.g. 12.0 === 12).
 *
 * @param {string} text
 * @param {Set<number>} allowedNumbers
 * @returns {{ valid: boolean, unexpectedNumbers: number[] }}
 */
export function validateNumericalClaims(text, allowedNumbers) {
  const found = extractNumbers(text);
  const unexpectedNumbers = [];

  for (const num of found) {
    const matched = allowedNumbers.has(num);
    if (!matched) {
      unexpectedNumbers.push(num);
    }
  }

  return {
    valid: unexpectedNumbers.length === 0,
    unexpectedNumbers
  };
}
