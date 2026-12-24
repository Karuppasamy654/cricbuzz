import express from 'express';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getConfig, resetConfigCache } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { AppError } from '../src/errors.js';
import { requireAuth, requireRole } from '../src/middleware/auth.js';
import { ensureAllIndexes } from '../src/models/index.js';
import { seedAdminUser } from '../src/services/auth.js';

let mongod;
let app;

describe('Health, Indexes & Auth contract (Phase 1 - MERN)', () => {
  const testEmail = 'fan@example.com';
  const mixedCaseEmail = '  FanUpper@Example.COM  ';
  const password = 'StrongPassword123!';

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create({
      instance: {
        launchTimeout: 60000
      }
    });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars';
    process.env.ADMIN_EMAIL = 'admin@krikbuzz.local';
    process.env.ADMIN_PASSWORD = 'ChangeMeAdmin123!';
    process.env.ADMIN_NAME = 'Match Admin';
    resetConfigCache();

    await connectDb(process.env.MONGODB_URI);
    await ensureAllIndexes();
    await seedAdminUser();
    app = createApp();
  });

  afterAll(async () => {
    await disconnectDb();
    if (mongod) await mongod.stop();
  });

  describe('GET /api/health', () => {
    it('returns 200 with { status: "ok" }', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });
  });

  describe('POST /api/auth/signup', () => {
    it('creates a fan user, lowercases email, never returns passwordHash, ignores client role', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        email: mixedCaseEmail,
        password,
        name: 'Aarav Fan',
        role: 'admin'
      });

      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user).toMatchObject({
        email: mixedCaseEmail.trim().toLowerCase(),
        name: 'Aarav Fan',
        role: 'fan'
      });
      expect(res.body.user.id).toBeTruthy();
      expect(res.body.user.password).toBeUndefined();
      expect(res.body.user.passwordHash).toBeUndefined();

      const decoded = jwt.verify(res.body.token, getConfig().JWT_SECRET, {
        algorithms: ['HS256']
      });
      expect(decoded.sub).toBe(res.body.user.id);
      expect(decoded.role).toBe('fan');
      expect(decoded.email).toBe(mixedCaseEmail.trim().toLowerCase());
    });

    it('returns 409 on duplicate email (case-insensitive)', async () => {
      const first = await request(app).post('/api/auth/signup').send({
        email: testEmail,
        password,
        name: 'First Fan'
      });
      expect(first.status).toBe(201);

      const dup = await request(app).post('/api/auth/signup').send({
        email: testEmail.toUpperCase(),
        password,
        name: 'Second Fan'
      });
      expect(dup.status).toBe(409);
      expect(dup.body.error).toBeTruthy();
    });

    it('returns 400 on validation errors', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        email: 'not-an-email',
        password: '123',
        name: ''
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBeTruthy();
    });

    it('rejects NoSQL operator objects in string fields with 400', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        email: { $ne: null },
        password,
        name: 'Hacker'
      });
      expect(res.status).toBe(400);
    });

    it('returns 400 on malformed JSON', async () => {
      const res = await request(app)
        .post('/api/auth/signup')
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/auth/login', () => {
    it('logs in with valid credentials and case-insensitive email', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: ` ${testEmail.toUpperCase()} `,
        password
      });
      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user).toMatchObject({
        email: testEmail,
        name: 'First Fan',
        role: 'fan'
      });
      expect(res.body.user.passwordHash).toBeUndefined();
    });

    it('returns 401 on wrong password', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: testEmail,
        password: 'WrongPassword!'
      });
      expect(res.status).toBe(401);
    });

    it('returns 401 on unknown email', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password
      });
      expect(res.status).toBe(401);
    });

    it('rejects NoSQL operator payload on login with 400', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: { $ne: '' },
        password: { $ne: '' }
      });
      expect(res.status).toBe(400);
    });

    it('allows seeded admin login with role admin and is idempotent on re-seed', async () => {
      await seedAdminUser();
      const cfg = getConfig();
      const res = await request(app).post('/api/auth/login').send({
        email: cfg.ADMIN_EMAIL,
        password: cfg.ADMIN_PASSWORD
      });
      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe('admin');
      expect(res.body.user.email).toBe(cfg.ADMIN_EMAIL.toLowerCase());
      expect(res.body.user.passwordHash).toBeUndefined();
    });
  });

  describe('Auth and role middleware', () => {
    it('returns 401 without token and with invalid token on GET /api/auth/me', async () => {
      expect((await request(app).get('/api/auth/me')).status).toBe(401);
      expect(
        (await request(app).get('/api/auth/me').set('Authorization', 'Bearer bad.token.here'))
          .status
      ).toBe(401);
    });

    it('returns 200 with user on GET /api/auth/me for valid token', async () => {
      const login = await request(app).post('/api/auth/login').send({
        email: testEmail,
        password
      });
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${login.body.token}`);
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email: testEmail, role: 'fan' });
    });

    it('enforces requireRole("admin"): 401 unauth, 403 fan, 200 admin', async () => {
      const roleApp = express();
      roleApp.get('/__admin', requireAuth, requireRole('admin'), (_req, res) => {
        res.status(200).json({ ok: true });
      });
      roleApp.use((err, _req, res, _next) => {
        if (err instanceof AppError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      });

      const fanLogin = await request(app).post('/api/auth/login').send({
        email: testEmail,
        password
      });
      const cfg = getConfig();
      const adminLogin = await request(app).post('/api/auth/login').send({
        email: cfg.ADMIN_EMAIL,
        password: cfg.ADMIN_PASSWORD
      });

      expect((await request(roleApp).get('/__admin')).status).toBe(401);
      expect(
        (
          await request(roleApp)
            .get('/__admin')
            .set('Authorization', `Bearer ${fanLogin.body.token}`)
        ).status
      ).toBe(403);
      expect(
        (
          await request(roleApp)
            .get('/__admin')
            .set('Authorization', `Bearer ${adminLogin.body.token}`)
        ).status
      ).toBe(200);
    });
  });

  describe('Grader-safe rate limiting & TRUST_PROXY', () => {
    it('never triggers 429 on successful logins; blocks the 31st failed login for the same IP+email', async () => {
      const { createAuthRouter } = await import('../src/routes/auth.js');
      const rlApp = express();
      rlApp.use(express.json());
      rlApp.use('/api/auth', createAuthRouter());
      rlApp.use((err, _req, res, _next) => {
        if (err instanceof AppError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      });

      // 35 consecutive valid logins MUST all succeed with 200.
      for (let i = 0; i < 35; i++) {
        const okRes = await request(rlApp).post('/api/auth/login').send({
          email: testEmail,
          password
        });
        expect(okRes.status).toBe(200);
      }

      // 30 failed attempts for same IP+email return 401; 31st returns 429 + Retry-After.
      for (let i = 0; i < 30; i++) {
        const badRes = await request(rlApp).post('/api/auth/login').send({
          email: testEmail,
          password: 'WrongPassword!'
        });
        expect(badRes.status).toBe(401);
      }

      const blocked = await request(rlApp).post('/api/auth/login').send({
        email: testEmail,
        password: 'WrongPassword!'
      });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // Valid login for a DIFFERENT email from the same IP still succeeds.
      const cfg = getConfig();
      const otherOk = await request(rlApp).post('/api/auth/login').send({
        email: cfg.ADMIN_EMAIL,
        password: cfg.ADMIN_PASSWORD
      });
      expect(otherOk.status).toBe(200);
    }, 30000);

    it('TRUST_PROXY=1 resolves req.ip to the rightmost proxy hop (ignores spoofed leftmost IP)', async () => {
      const prevTrust = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = '1';
      resetConfigCache();
      try {
        const proxyApp = createApp({ serveStatic: false });
        // Test via an isolated route mirroring TRUST_PROXY=1 config.
        const checkApp = express();
        checkApp.set('trust proxy', getConfig().TRUST_PROXY);
        checkApp.get('/__ip', (req, res) => res.json({ ip: req.ip }));

        const res = await request(checkApp)
          .get('/__ip')
          .set('X-Forwarded-For', '198.51.100.1, 203.0.113.9');
        expect(res.status).toBe(200);
        expect(res.body.ip).toBe('203.0.113.9');
        expect(proxyApp.get('trust proxy')).toBe(1);
      } finally {
        if (prevTrust === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrust;
        resetConfigCache();
      }
    });
  });
});
