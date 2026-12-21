import { EventEmitter } from 'node:events';

/**
 * In-process event bus decoupling the simulator / services from the WebSocket
 * hub, scoring engine, and async AI queue (no MongoDB change streams required).
 *
 * Events:
 * - 'ball': ({ matchId, ball, scorecard, serverTs })
 * - 'commentary': ({ matchId, seq, lang, text })
 * - 'leaderboard': ({ matchId, leaderboard })
 * - 'chat': ({ matchId, message })
 * - 'inningsEnd': ({ matchId, innings, cycle, balls })
 * - 'summary': ({ matchId, summary })
 */
export const matchEvents = new EventEmitter();
matchEvents.setMaxListeners(50);
