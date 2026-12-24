export { User } from './User.js';
export { Match } from './Match.js';
export { Ball } from './Ball.js';
export { Prediction } from './Prediction.js';
export { OverResult } from './OverResult.js';
export { ChatMessage } from './ChatMessage.js';
export { Summary } from './Summary.js';

import { User } from './User.js';
import { Match } from './Match.js';
import { Ball } from './Ball.js';
import { Prediction } from './Prediction.js';
import { OverResult } from './OverResult.js';
import { ChatMessage } from './ChatMessage.js';
import { Summary } from './Summary.js';

/**
 * Drops superseded pre-cycleId unique indexes if upgrading an existing database,
 * ignoring "index not found" (code 27) / "ns not found" (code 26).
 */
async function dropLegacyIndex(Model, indexName) {
  try {
    await Model.collection.dropIndex(indexName);
  } catch (err) {
    if (err && (err.code === 26 || err.code === 27 || err.codeName === 'IndexNotFound' || err.codeName === 'NamespaceNotFound')) {
      return;
    }
    throw err;
  }
}

/**
 * Ensures all Mongoose indexes exist in MongoDB at startup without dropping custom indexes.
 */
export async function ensureAllIndexes() {
  await Promise.all([
    dropLegacyIndex(Prediction, 'userId_1_matchId_1_innings_1_over_1'),
    dropLegacyIndex(Prediction, 'matchId_1_innings_1_over_1'),
    dropLegacyIndex(OverResult, 'matchId_1_innings_1_over_1'),
    dropLegacyIndex(Summary, 'matchId_1_innings_1')
  ]);

  const models = [User, Match, Ball, Prediction, OverResult, ChatMessage, Summary];
  await Promise.all(models.map((Model) => Model.createIndexes()));
}
