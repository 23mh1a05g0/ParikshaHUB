import {
  reallocateCancelledCentre,
  runDeterministicAllocation,
  type ApplicantInput,
  type CentreCapacityInput,
  type SeatAllocationResult,
} from '@parikshahub/domain';
import { ValidationError, createEnvelope, withTransaction, writeOutbox } from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Allocation Service (port 3003, schema: allocation)
 * Enforces Invariants 2 & 3 in PostgreSQL:
 * - CHECK (taken <= capacity) on centre_shift_capacity
 * - UNIQUE(centre_id, shift, seat_no) on active allocations
 * - Partial UNIQUE(candidate_id) WHERE status = 'ACTIVE'
 */
async function main() {
  const ctx = await createService('allocation', 'allocation');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS allocation.centres (
      centre_id      TEXT PRIMARY KEY,
      district_code  TEXT NOT NULL,
      active         BOOLEAN NOT NULL DEFAULT TRUE
    );

    CREATE TABLE IF NOT EXISTS allocation.centre_shift_capacity (
      centre_id           TEXT NOT NULL,
      shift               INTEGER NOT NULL CHECK (shift IN (1, 2, 3)),
      capacity            INTEGER NOT NULL CHECK (capacity >= 0),
      ground_floor_seats  INTEGER NOT NULL CHECK (ground_floor_seats >= 0),
      taken               INTEGER NOT NULL DEFAULT 0 CHECK (taken >= 0 AND taken <= capacity),
      PRIMARY KEY (centre_id, shift)
    );

    CREATE TABLE IF NOT EXISTS allocation.applicants (
      applicant_id           TEXT PRIMARY KEY,
      applied_at             TIMESTAMPTZ NOT NULL,
      pref_1                 TEXT NOT NULL,
      pref_2                 TEXT NOT NULL,
      pref_3                 TEXT NOT NULL,
      requires_ground_floor  BOOLEAN NOT NULL DEFAULT FALSE,
      needs_scribe           BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS allocation.allocations (
      id               BIGSERIAL PRIMARY KEY,
      candidate_id     TEXT NOT NULL,
      centre_id        TEXT NOT NULL,
      district_code    TEXT NOT NULL,
      shift            INTEGER NOT NULL CHECK (shift IN (1, 2, 3)),
      seat_no          INTEGER NOT NULL CHECK (seat_no > 0),
      is_ground_floor  BOOLEAN NOT NULL DEFAULT FALSE,
      preference_rank  INTEGER NOT NULL,
      needs_scribe     BOOLEAN NOT NULL DEFAULT FALSE,
      status           TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DISPLACED')) DEFAULT 'ACTIVE',
      run_id           TEXT NOT NULL,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_alloc_active_candidate
      ON allocation.allocations (candidate_id) WHERE status = 'ACTIVE';

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_alloc_active_seat
      ON allocation.allocations (centre_id, shift, seat_no) WHERE status = 'ACTIVE';
  `);

  ctx.app.post('/seed', async (req, res, next) => {
    try {
      const { centres, applicants } = req.body as {
        centres: CentreCapacityInput[];
        applicants: ApplicantInput[];
      };
      await withTransaction(ctx.pool, async (client) => {
        for (const c of centres ?? []) {
          await client.query(
            `INSERT INTO allocation.centres (centre_id, district_code, active)
             VALUES ($1, $2, $3) ON CONFLICT (centre_id) DO UPDATE SET active = EXCLUDED.active`,
            [c.centreId, c.districtCode, c.active]
          );
          for (const s of c.shifts) {
            await client.query(
              `INSERT INTO allocation.centre_shift_capacity (centre_id, shift, capacity, ground_floor_seats, taken)
               VALUES ($1, $2, $3, $4, 0)
               ON CONFLICT (centre_id, shift) DO UPDATE SET capacity = EXCLUDED.capacity, ground_floor_seats = EXCLUDED.ground_floor_seats`,
              [c.centreId, s.shift, s.totalSeats, s.groundFloorSeats]
            );
          }
        }
        for (const a of applicants ?? []) {
          await client.query(
            `INSERT INTO allocation.applicants (applicant_id, applied_at, pref_1, pref_2, pref_3, requires_ground_floor, needs_scribe)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (applicant_id) DO NOTHING`,
            [a.applicantId, a.appliedAt, a.preferences[0], a.preferences[1], a.preferences[2], a.requiresGroundFloor, a.needsScribe]
          );
        }
      });
      res.json({ ok: true, centres: centres?.length ?? 0, applicants: applicants?.length ?? 0 });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.post('/runs', async (req, res, next) => {
    try {
      const runId = String((req.body as { runId?: string })?.runId ?? `run-${ctx.clock.nowMs()}`);
      const out = await withTransaction(ctx.pool, async (client) => {
        const centresRes = await client.query<{ centre_id: string; district_code: string; active: boolean }>(
          `SELECT centre_id, district_code, active FROM allocation.centres WHERE active = TRUE`
        );
        const capRes = await client.query<{ centre_id: string; shift: 1 | 2 | 3; capacity: number; ground_floor_seats: number }>(
          `SELECT centre_id, shift, capacity, ground_floor_seats FROM allocation.centre_shift_capacity`
        );
        const appRes = await client.query<{
          applicant_id: string;
          applied_at: Date;
          pref_1: string;
          pref_2: string;
          pref_3: string;
          requires_ground_floor: boolean;
          needs_scribe: boolean;
        }>(`SELECT * FROM allocation.applicants`);

        const centres: CentreCapacityInput[] = centresRes.rows.map((c) => ({
          centreId: c.centre_id,
          districtCode: c.district_code,
          active: c.active,
          shifts: capRes.rows
            .filter((s) => s.centre_id === c.centre_id)
            .map((s) => ({ shift: s.shift, totalSeats: s.capacity, groundFloorSeats: s.ground_floor_seats })),
        }));

        const applicants: ApplicantInput[] = appRes.rows.map((a) => ({
          applicantId: a.applicant_id,
          appliedAt: new Date(a.applied_at).toISOString(),
          preferences: [a.pref_1, a.pref_2, a.pref_3],
          requiresGroundFloor: a.requires_ground_floor,
          needsScribe: a.needs_scribe,
        }));

        const result = runDeterministicAllocation(applicants, centres);

        // Replace previous allocations atomically inside the same transaction
        await client.query(`UPDATE allocation.allocations SET status = 'DISPLACED' WHERE status = 'ACTIVE'`);
        await client.query(`UPDATE allocation.centre_shift_capacity SET taken = 0`);

        const takenCount = new Map<string, number>();
        for (const alloc of result.allocated) {
          await client.query(
            `INSERT INTO allocation.allocations
               (candidate_id, centre_id, district_code, shift, seat_no, is_ground_floor, preference_rank, needs_scribe, status, run_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9)`,
            [
              alloc.applicantId,
              alloc.centreId,
              alloc.districtCode,
              alloc.shift,
              alloc.seatNo,
              alloc.isGroundFloor,
              alloc.preferenceRank,
              alloc.needsScribe,
              runId,
            ]
          );
          const k = `${alloc.centreId}:${alloc.shift}`;
          takenCount.set(k, (takenCount.get(k) ?? 0) + 1);
        }

        for (const [k, cnt] of takenCount) {
          const [centreId, shiftStr] = k.split(':');
          await client.query(
            `UPDATE allocation.centre_shift_capacity SET taken = $3 WHERE centre_id = $1 AND shift = $2`,
            [centreId, Number(shiftStr), cnt]
          );
        }

        await writeOutbox(
          client,
          'allocation',
          createEnvelope({
            type: 'allocation.seat_allocated',
            schemaVersion: 2,
            producer: 'allocation',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'allocation_run',
            aggregateId: runId,
            payload: { runId, allocatedCount: result.allocated.length, waitlistedCount: result.waitlisted.length },
          })
        );

        return { runId, allocatedCount: result.allocated.length, waitlistedCount: result.waitlisted.length };
      });

      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  // Cancel a centre with minimal disturbance (Scenario 3)
  ctx.app.post('/centres/:centreId/cancel', async (req, res, next) => {
    try {
      const centreId = String(req.params.centreId);
      if (!centreId) throw new ValidationError('centreId required');

      const out = await withTransaction(ctx.pool, async (client) => {
        await client.query(`UPDATE allocation.centres SET active = FALSE WHERE centre_id = $1`, [centreId]);

        const activeRes = await client.query<{
          candidate_id: string;
          centre_id: string;
          district_code: string;
          shift: 1 | 2 | 3;
          seat_no: number;
          is_ground_floor: boolean;
          preference_rank: 1 | 2 | 3 | 0;
          needs_scribe: boolean;
        }>(`SELECT * FROM allocation.allocations WHERE status = 'ACTIVE'`);

        const centresRes = await client.query<{ centre_id: string; district_code: string; active: boolean }>(
          `SELECT centre_id, district_code, active FROM allocation.centres`
        );
        const capRes = await client.query<{ centre_id: string; shift: 1 | 2 | 3; capacity: number; ground_floor_seats: number }>(
          `SELECT centre_id, shift, capacity, ground_floor_seats FROM allocation.centre_shift_capacity`
        );
        const appRes = await client.query<{
          applicant_id: string;
          applied_at: Date;
          pref_1: string;
          pref_2: string;
          pref_3: string;
          requires_ground_floor: boolean;
          needs_scribe: boolean;
        }>(`SELECT * FROM allocation.applicants`);

        const existing: SeatAllocationResult[] = activeRes.rows.map((r) => ({
          applicantId: r.candidate_id,
          centreId: r.centre_id,
          districtCode: r.district_code,
          shift: r.shift,
          seatNo: r.seat_no,
          isGroundFloor: r.is_ground_floor,
          preferenceRank: r.preference_rank,
          needsScribe: r.needs_scribe,
        }));

        const centres: CentreCapacityInput[] = centresRes.rows.map((c) => ({
          centreId: c.centre_id,
          districtCode: c.district_code,
          active: c.active,
          shifts: capRes.rows
            .filter((s) => s.centre_id === c.centre_id)
            .map((s) => ({ shift: s.shift, totalSeats: s.capacity, groundFloorSeats: s.ground_floor_seats })),
        }));

        const applicantsById = new Map<string, ApplicantInput>(
          appRes.rows.map((a) => [
            a.applicant_id,
            {
              applicantId: a.applicant_id,
              appliedAt: new Date(a.applied_at).toISOString(),
              preferences: [a.pref_1, a.pref_2, a.pref_3],
              requiresGroundFloor: a.requires_ground_floor,
              needsScribe: a.needs_scribe,
            },
          ])
        );

        const realloc = reallocateCancelledCentre(centreId, existing, applicantsById, centres);

        // Mark ONLY displaced candidates as displaced and insert their new seats
        if (realloc.displaced.length > 0) {
          await client.query(
            `UPDATE allocation.allocations SET status = 'DISPLACED'
             WHERE status = 'ACTIVE' AND centre_id = $1`,
            [centreId]
          );
          await client.query(`UPDATE allocation.centre_shift_capacity SET taken = 0 WHERE centre_id = $1`, [centreId]);

          const runId = `cancel-${centreId}-${ctx.clock.nowMs()}`;
          for (const alloc of realloc.reallocated) {
            await client.query(
              `INSERT INTO allocation.allocations
                 (candidate_id, centre_id, district_code, shift, seat_no, is_ground_floor, preference_rank, needs_scribe, status, run_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9)`,
              [
                alloc.applicantId,
                alloc.centreId,
                alloc.districtCode,
                alloc.shift,
                alloc.seatNo,
                alloc.isGroundFloor,
                alloc.preferenceRank,
                alloc.needsScribe,
                runId,
              ]
            );
            await client.query(
              `UPDATE allocation.centre_shift_capacity SET taken = taken + 1 WHERE centre_id = $1 AND shift = $2`,
              [alloc.centreId, alloc.shift]
            );
          }

          await writeOutbox(
            client,
            'allocation',
            createEnvelope({
              type: 'allocation.centre_cancelled',
              schemaVersion: 1,
              producer: 'allocation',
              occurredAt: ctx.clock.nowIso(),
              aggregateType: 'centre',
              aggregateId: centreId,
              payload: {
                centreId,
                displacedCandidateIds: realloc.displaced,
                reallocatedCount: realloc.reallocated.length,
                unchangedCount: realloc.unchanged.length,
                waitlistedCount: realloc.waitlisted.length,
              },
            })
          );
        }

        return {
          centreId,
          unchangedCount: realloc.unchanged.length,
          displacedCount: realloc.displaced.length,
          reallocatedCount: realloc.reallocated.length,
          waitlistedCount: realloc.waitlisted.length,
        };
      });

      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/allocations', async (_req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT * FROM allocation.allocations WHERE status = 'ACTIVE' ORDER BY centre_id, shift, seat_no LIMIT 500`
      );
      res.json({ allocations: rows });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3003));
}

void main();
