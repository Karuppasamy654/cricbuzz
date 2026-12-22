import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getConfig } from './config.js';
import { AppError } from './errors.js';
import { logger } from './logger.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { matchesRouter } from './routes/matches.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

export function createApp(options = {}) {
  const config = getConfig();
  const app = express();
  const clientDistDir = options.clientDistDir || DEFAULT_CLIENT_DIST;

  app.disable('x-powered-by');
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
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true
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
  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);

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
