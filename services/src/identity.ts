import {
  ValidationError,
  assertCandidateAccess,
  createEnvelope,
  hashPassword,
  requireAuth,
  signToken,
  verifyPassword,
  withTransaction,
  writeOutbox,
  type UserRole,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

const DEMO_USERS: Array<{ id: string; email: string; name: string; role: UserRole }> = [
  { id: 'cand-1', email: 'candidate1@pariksha.demo', name: 'Aarav Sharma', role: 'candidate' },
  { id: 'cand-2', email: 'candidate2@pariksha.demo', name: 'Diya Reddy', role: 'candidate' },
  { id: 'staff-controller', email: 'controller@pariksha.demo', name: 'Controller of Exams', role: 'controller' },
  { id: 'staff-finance', email: 'finance@pariksha.demo', name: 'Finance Officer', role: 'finance' },
  { id: 'staff-scanning', email: 'scanning@pariksha.demo', name: 'Scanning Agency', role: 'scanning-agency' },
  { id: 'staff-expert', email: 'expert@pariksha.demo', name: 'Subject Expert', role: 'subject-expert' },
  { id: 'dept-1', email: 'department@pariksha.demo', name: 'Revenue Dept', role: 'department' },
  { id: 'staff-helpdesk', email: 'helpdesk@pariksha.demo', name: 'Helpdesk Agent', role: 'helpdesk' },
  { id: 'staff-admin', email: 'admin@pariksha.demo', name: 'System Admin', role: 'admin' },
];

async function main() {
  const ctx = await createService('identity', 'identity');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS identity.users (
      id             TEXT PRIMARY KEY,
      email          TEXT NOT NULL UNIQUE,
      name           TEXT NOT NULL,
      role           TEXT NOT NULL,
      password_hash  TEXT NOT NULL,
      photo_version  INTEGER NOT NULL DEFAULT 1,
      photo_key      TEXT,
      dob            TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Seed demo users idempotently (password: demo1234)
  const demoHash = hashPassword('demo1234');
  for (const u of DEMO_USERS) {
    await ctx.pool.query(
      `INSERT INTO identity.users (id, email, name, role, password_hash, dob)
       VALUES ($1, $2, $3, $4, $5, '1998-05-15')
       ON CONFLICT (id) DO NOTHING`,
      [u.id, u.email, u.name, u.role, demoHash]
    );
  }

  ctx.app.post('/auth/login', async (req, res, next) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) throw new ValidationError('email and password required');

      const { rows } = await ctx.pool.query<{
        id: string;
        email: string;
        name: string;
        role: UserRole;
        password_hash: string;
      }>(`SELECT id, email, name, role, password_hash FROM identity.users WHERE email = $1`, [email]);

      const user = rows[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        res.status(401).json({ error: 'INVALID_CREDENTIALS' });
        return;
      }

      const token = signToken(
        { sub: user.id, email: user.email, name: user.name, role: user.role },
        ctx.config.jwtSecret,
        86_400,
        Math.floor(ctx.clock.nowMs() / 1000)
      );
      res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
    } catch (err) {
      next(err);
    }
  });

  // Update candidate photo -> triggers urgent admit card regeneration (Scenario 5)
  ctx.app.post(
    '/candidates/:candidateId/photo',
    requireAuth(ctx.config.jwtSecret, () => Math.floor(ctx.clock.nowMs() / 1000)),
    async (req, res, next) => {
      try {
        const candidateId = String(req.params.candidateId);
        assertCandidateAccess(req.user, candidateId, ['admin']);
        const { photoKey } = req.body as { photoKey?: string };
        if (!photoKey) throw new ValidationError('photoKey required');

        const result = await withTransaction(ctx.pool, async (client) => {
          const updated = await client.query<{ id: string; photo_version: number }>(
            `UPDATE identity.users
             SET photo_version = photo_version + 1, photo_key = $2
             WHERE id = $1
             RETURNING id, photo_version`,
            [candidateId, photoKey]
          );
          if (updated.rowCount === 0) throw new ValidationError('Candidate not found');

          const photoVersion = updated.rows[0]!.photo_version;
          const env = createEnvelope({
            type: 'identity.photo_updated',
            schemaVersion: 1,
            producer: 'identity',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'candidate',
            aggregateId: candidateId,
            payload: { candidateId, photoVersion, photoKey },
          });
          await writeOutbox(client, 'identity', env);
          return { candidateId, photoVersion, photoKey, eventId: env.id };
        });

        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Get candidate profile (ownership enforced - Invariant 10)
  ctx.app.get(
    '/candidates/:candidateId',
    requireAuth(ctx.config.jwtSecret, () => Math.floor(ctx.clock.nowMs() / 1000)),
    async (req, res, next) => {
      try {
        const candidateId = String(req.params.candidateId);
        assertCandidateAccess(req.user, candidateId, ['admin', 'controller', 'helpdesk']);
        const { rows } = await ctx.pool.query(
          `SELECT id, email, name, role, photo_version, photo_key, dob FROM identity.users WHERE id = $1`,
          [candidateId]
        );
        if (rows.length === 0) {
          res.status(404).json({ error: 'NOT_FOUND' });
          return;
        }
        res.json(rows[0]);
      } catch (err) {
        next(err);
      }
    }
  );

  startService(ctx, Number(process.env.PORT ?? 3001));
}

void main();
