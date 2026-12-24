import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getConfig } from './config.js';
import { AppError } from './errors.js';
import { logger } from './logger.js';
import { aiRouter } from './routes/ai.js';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import { healthRouter } from './routes/health.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

export function createApp(options = {}) {
  const config = getConfig();
  const app = express();
  const clientDistDir = options.clientDistDir || DEFAULT_CLIENT_DIST;

  app.disable('x-powered-by');
  // Explicit hop count from TRUST_PROXY (default 0 = do not trust X-Forwarded-For on direct access;
  // fly.toml sets TRUST_PROXY="1" for the single Fly Proxy hop).
  if (config.TRUST_PROXY > 0) {
    app.set('trust proxy', config.TRUST_PROXY);
  }
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: null
        }
      },
      crossOriginEmbedderPolicy: false
    })
  );

  const allowedOrigins = config.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins.includes('*')
        ? '*'
        : (origin, callback) => {
            // Allow requests with no Origin header (CLI, health checks, load tests).
            if (!origin || allowedOrigins.includes(origin)) {
              callback(null, true);
              return;
            }
            callback(null, false);
          },
      // API authenticates strictly via Authorization: Bearer tokens (no cookies),
      // so credentials stays false to prevent credentialed cross-origin exposure.
      credentials: false
    })
  );

  app.use(express.json({ limit: '1mb' }));

  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      if (config.NODE_ENV === 'test') return;
      logger.info('http_request', {
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs: Date.now() - startedAt
      });
    });
    next();
  });

  app.use('/api/health', healthRouter);
  // Sub-millisecond server clock endpoint for RTT-calibrated load test latency measurement.
  app.get('/api/time', (_req, res) => {
    res.status(200).json({ serverTs: Date.now() });
  });
  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/matches/:id', predictionsRouter);
  app.use('/api/matches/:id', chatRouter);
  app.use('/api/matches/:id', aiRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Serve built React app in production (or whenever client/dist is present).
  // SPA fallback explicitly ignores /api and /ws so it never hijacks backend routes.
  const indexHtmlPath = path.join(clientDistDir, 'index.html');
  const shouldServeClient =
    (options.serveStatic ?? config.NODE_ENV === 'production') && fs.existsSync(indexHtmlPath);

  if (shouldServeClient) {
    app.use(express.static(clientDistDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (
        req.path === '/api' ||
        req.path.startsWith('/api/') ||
        req.path === '/ws' ||
        req.path.startsWith('/ws/')
      ) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  // Global error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      if (err.headers) {
        for (const [k, v] of Object.entries(err.headers)) {
          res.set(k, v);
        }
      }
      const body = { error: err.message };
      if (err.reason) body.reason = err.reason;
      if (err.code) body.code = err.code;
      if (err.details !== undefined) body.details = err.details;
      res.status(err.statusCode).json(body);
      return;
    }

    if (err && typeof err === 'object' && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON request body', code: 'INVALID_JSON' });
      return;
    }

    const message = err instanceof Error ? err.message : 'Internal server error';
    logger.error('Unhandled error', { error: message });
    res.status(500).json({
      error: config.NODE_ENV === 'production' ? 'Internal server error' : message
    });
  });

  return app;
}
