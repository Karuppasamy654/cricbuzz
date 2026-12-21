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
 * Ensures all Mongoose indexes exist in MongoDB at startup without dropping custom indexes.
 */
export async function ensureAllIndexes() {
  const models = [User, Match, Ball, Prediction, OverResult, ChatMessage, Summary];
  await Promise.all(models.map((Model) => Model.createIndexes()));
}
