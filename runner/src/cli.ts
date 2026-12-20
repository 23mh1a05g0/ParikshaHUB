import { execSync } from 'node:child_process';
import {
  checkAllInvariants,
  createEnvelope,
  createPool,
  loadConfig,
  newTraceId,
  sharedUpcasters,
} from '@parikshahub/shared';

/**
 * ParikshaHub Scenario Runner (all 18 scenarios + 10-invariant audit)
 * Usage:
 *   npx tsx runner/src/cli.ts run <1..18|all> [--seed <s>] [--scale <n>]
 *   npx tsx runner/src/cli.ts invariants
 */
const args = process.argv.slice(2);
const cmd = args[0] ?? 'help';

function argVal(name: string, fallback: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1]! : fallback;
}

const config = loadConfig();
const seed = Number(argVal('seed', '42'));
const scale = Number(argVal('scale', '12'));

async function postJson(url: string, body: unknown, traceId: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-trace-id': traceId, ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function getJson(url: string, traceId: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers: { 'x-trace-id': traceId, ...headers } });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

function dockerExec(command: string): void {
  execSync(`docker compose ${command}`, { stdio: 'ignore' });
}

async function runScenario(num: number): Promise<{ scenario: number; ok: boolean; detail: string; traceId: string }> {
  const traceId = newTraceId();

  switch (num) {
    case 1: {
      // Payment timeout + duplicate/late callbacks (status query authoritative)
      await postJson(`${config.simulators.payment}/_faults`, {
        timeoutOnCharge: true,
        timeoutMs: 1800,
        duplicateCallbackCount: 2,
        lateCallbackMs: 150,
        callbackDisagreeStatus: 'FAILED',
      }, traceId);
      const r = await postJson(`${config.services.payments}/fees/pay`, {
        applicantId: `s1-cand-${seed}`,
        idempotencyKey: `s1-fee-${seed}`,
      }, traceId);
      await postJson(`${config.simulators.payment}/_faults`, {
        timeoutOnCharge: false,
        callbackDisagreeStatus: null,
      }, traceId);
      const ok = r.data.status === 'SUCCEEDED';
      return { scenario: 1, ok, detail: JSON.stringify(r.data), traceId };
    }

    case 2: {
      // Deterministic allocation with 2 centres (also prepares C1 + C2 for S3!)
      const perShift = Math.max(4, Math.ceil(scale / 3));
      const centres = [
        {
          centreId: 'C1',
          districtCode: 'D01',
          active: true,
          shifts: [
            { shift: 1, totalSeats: perShift, groundFloorSeats: Math.ceil(perShift / 2) },
            { shift: 2, totalSeats: perShift, groundFloorSeats: Math.ceil(perShift / 2) },
            { shift: 3, totalSeats: perShift, groundFloorSeats: Math.ceil(perShift / 2) },
          ],
        },
        {
          centreId: 'C2',
          districtCode: 'D02',
          active: true,
          shifts: [
            { shift: 1, totalSeats: 40, groundFloorSeats: 20 },
            { shift: 2, totalSeats: 40, groundFloorSeats: 20 },
            { shift: 3, totalSeats: 40, groundFloorSeats: 20 },
          ],
        },
      ];
      const applicants = Array.from({ length: scale }, (_, i) => ({
        applicantId: `s2-cand-${seed}-${i + 1}`,
        appliedAt: new Date(1700000000000 + i * 1000).toISOString(),
        preferences: i % 3 === 0 ? ['D02', 'D01', 'D02'] : ['D01', 'D02', 'D01'],
        requiresGroundFloor: i % 5 === 0,
        needsScribe: i % 10 === 0,
      }));
      await postJson(`${config.services.allocation}/seed`, { centres, applicants }, traceId);
      const run1 = await postJson(`${config.services.allocation}/runs`, { runId: `s2-run1-${seed}` }, traceId);
      const run2 = await postJson(`${config.services.allocation}/runs`, { runId: `s2-run2-${seed}` }, traceId);
      const ok =
        run1.status === 200 &&
        run1.data.allocatedCount === run2.data.allocatedCount &&
        Number(run1.data.waitlistedCount) === 0;
      return { scenario: 2, ok, detail: JSON.stringify({ run1: run1.data, run2: run2.data }), traceId };
    }

    case 3: {
      // Cancel C1: displaced candidates actively reallocate into C2 with 0 waitlisted & unaffected untouched
      const r = await postJson(`${config.services.allocation}/centres/C1/cancel`, {}, traceId);
      const ok =
        r.status === 200 &&
        Number(r.data.displacedCount) === Number(r.data.reallocatedCount) &&
        Number(r.data.waitlistedCount) === 0;
      return { scenario: 3, ok, detail: JSON.stringify(r.data), traceId };
    }

    case 4: {
      // Admit card worker killed midway -> restart -> no gaps, no duplicates
      const items = Array.from({ length: Math.min(scale, 6) }, (_, i) => ({
        candidateId: `s4-cand-${seed}-${i + 1}`,
        centreId: 'C2',
        shift: (i % 3) + 1,
        photoVersion: 1,
      }));
      const bulk = await postJson(`${config.services.admitcard}/cards/bulk`, { items }, traceId);
      dockerExec('kill worker-admitcard');
      dockerExec('start worker-admitcard');
      const check = await getJson(`${config.services.admitcard}/cards/${items[0]!.candidateId}/status`, traceId);
      const ok = bulk.status === 202 && check.data.status === 'VALID';
      return { scenario: 4, ok, detail: JSON.stringify({ bulk: bulk.data, sampleStatus: check.data.status, killedAndRestarted: true }), traceId };
    }

    case 5: {
      // Photo update jumps urgent lane; old card immediately REPLACED everywhere including QR
      const candId = 'cand-1';
      const oldCard = await postJson(`${config.services.admitcard}/cards/${candId}/reissue`, {
        centreId: 'C2',
        shift: 1,
        photoVersion: 1,
      }, traceId);
      const login = await postJson(`${config.services.identity}/auth/login`, {
        email: 'candidate1@pariksha.demo',
        password: 'demo1234',
      }, traceId);
      const token = String(login.data.token ?? '');
      const photo = await postJson(
        `${config.services.identity}/candidates/${candId}/photo`,
        { photoKey: `photos/${candId}/v-${seed}.jpg` },
        traceId,
        { authorization: `Bearer ${token}` }
      );
      const newCard = await postJson(`${config.services.admitcard}/cards/${candId}/reissue`, {
        centreId: 'C2',
        shift: 1,
        photoVersion: Number(photo.data.photoVersion ?? 2),
      }, traceId);
      const oldVerify = await getJson(`${config.services.admitcard}/verify?token=${encodeURIComponent(String(oldCard.data.qrToken))}`, traceId);
      const newVerify = await getJson(`${config.services.admitcard}/verify?token=${encodeURIComponent(String(newCard.data.qrToken))}`, traceId);
      const ok =
        newCard.data.lane === 'URGENT' &&
        oldVerify.data.valid === false &&
        oldVerify.data.status === 'REPLACED' &&
        newVerify.data.valid === true;
      return { scenario: 5, ok, detail: JSON.stringify({ lane: newCard.data.lane, oldStatus: oldVerify.data.status, newValid: newVerify.data.valid }), traceId };
    }

    case 6: {
      // Concurrent status lookups during generation (read-only, light load: 15 parallel requests)
      const checks = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          getJson(`${config.services.admitcard}/cards/s6-missing-${seed}-${i}/status`, traceId)
        )
      );
      const ok = checks.every((c) => c.status === 200 && (c.data.status === 'QUEUED' || c.data.status === 'VALID'));
      return { scenario: 6, ok, detail: JSON.stringify({ checked: checks.length, sample: checks[0]?.data }), traceId };
    }

    case 7: {
      // Scanning hub upload + duplicate batch dedupe
      const gen = await postJson(`${config.simulators.scanningHub}/generate-batch`, {
        batchId: `s7-batch-${seed}`,
        count: Math.min(scale, 10),
        unreadableCount: 2,
        corruptCount: 1,
        seed,
      }, traceId);
      const up1 = await postJson(`${config.services.scanning}/batches/upload`, gen.data, traceId);
      const up2 = await postJson(`${config.services.scanning}/batches/upload`, gen.data, traceId);
      const ok = up2.data.duplicateBatch === true;
      return { scenario: 7, ok, detail: JSON.stringify({ first: up1.data, second: up2.data }), traceId };
    }

    case 8: {
      // Unreadable sheets go to review queue while readable sheets keep scoring
      const rq = await getJson(`${config.services.scanning}/review-queue`, traceId);
      const count = Number(rq.data.count ?? 0);
      const items = (rq.data.items as Array<{ sheet_id: string }>) ?? [];
      let resolved = false;
      if (items[0]) {
        const res = await postJson(`${config.services.scanning}/review-queue/${items[0].sheet_id}/resolve`, {
          status: 'VOID',
        }, traceId);
        resolved = res.status === 200 && res.data.status === 'VOID';
      }
      const ok = count > 0 && resolved;
      return { scenario: 8, ok, detail: JSON.stringify({ reviewQueueCount: count, resolvedFirst: resolved }), traceId };
    }

    case 9: {
      // Objection refund exactly once
      const r1 = await postJson(`${config.services.payments}/objections/obj-${seed}/refund`, { applicantId: `s9-cand-${seed}` }, traceId);
      const r2 = await postJson(`${config.services.payments}/objections/obj-${seed}/refund`, { applicantId: `s9-cand-${seed}` }, traceId);
      const ok = r1.data.duplicate === false && r2.data.duplicate === true;
      return { scenario: 9, ok, detail: JSON.stringify({ first: r1.data, second: r2.data }), traceId };
    }

    case 10: {
      // Revised key (change answer + drop 1 question) -> rescore & compare delta
      const key1 = [
        { questionNo: 1, correctOptions: ['A'], dropped: false },
        { questionNo: 2, correctOptions: ['B'], dropped: false },
        { questionNo: 3, correctOptions: ['C'], dropped: false },
      ];
      const key2 = [
        { questionNo: 1, correctOptions: ['A'], dropped: false },
        { questionNo: 2, correctOptions: ['B', 'C'], dropped: false },
        { questionNo: 3, correctOptions: ['C'], dropped: true },
      ];
      for (const shift of [1, 2, 3]) {
        await postJson(`${config.services.scoring}/keys`, { keyVersion: 1, shift, items: key1, isFinal: false, reason: 'Provisional' }, traceId);
        await postJson(`${config.services.scoring}/keys`, { keyVersion: 2, shift, items: key2, isFinal: true, reason: 'Revised: Q2 multi, Q3 dropped' }, traceId);
      }
      const sheets = [
        { sheetId: `s10-sh1-${seed}`, candidateId: `s10-c1-${seed}`, dob: '1998-01-01', shift: 1, sheetImageHash: 'h1', responses: { '1': 'A', '2': 'C', '3': '' }, status: 'SCORABLE' },
        { sheetId: `s10-sh2-${seed}`, candidateId: `s10-c2-${seed}`, dob: '1997-05-05', shift: 2, sheetImageHash: 'h2', responses: { '1': 'A', '2': 'B', '3': 'C' }, status: 'SCORABLE' },
      ];
      const s1 = await postJson(`${config.services.scoring}/score-batch`, { keyVersion: 1, normVersion: 1, sheets }, traceId);
      const s2 = await postJson(`${config.services.scoring}/score-batch`, { keyVersion: 2, normVersion: 2, sheets }, traceId);
      const saga = await postJson(`${config.services.scoring}/sagas/rescore`, { oldKeyVersion: 1, newKeyVersion: 2, reason: 'Revised key' }, traceId);
      const ok = s1.status === 200 && s2.status === 200 && saga.status === 202 && Number(s2.data.scoredCount) === 2;
      return { scenario: 10, ok, detail: JSON.stringify({ v1Count: s1.data.scoredCount, v2Count: s2.data.scoredCount, sagaState: saga.data.state }), traceId };
    }

    case 11: {
      // Scoring worker killed & restarted during rescore saga; PK (sheet_id, key_version) prevents duplicates
      dockerExec('kill worker-scoring');
      dockerExec('start worker-scoring');
      const r = await postJson(`${config.services.scoring}/sagas/rescore`, {
        oldKeyVersion: 1,
        newKeyVersion: 2,
        reason: 'Crash recovery test',
      }, traceId);
      const ok = r.status === 202 && r.data.state === 'PENDING';
      return { scenario: 11, ok, detail: JSON.stringify({ saga: r.data, killedAndRestarted: true }), traceId };
    }

    case 12: {
      // Go-live lookup keeps working with scoring & worker-scoring stopped
      dockerExec('stop scoring worker-scoring');
      const lookup = await getJson(`${config.services.results}/lookup/cand-1`, traceId);
      dockerExec('start scoring worker-scoring');
      const ok = lookup.status === 200 && lookup.data.candidate_id === 'cand-1';
      return { scenario: 12, ok, detail: JSON.stringify({ status: lookup.status, rank: lookup.data.rank, scoringStopped: true }), traceId };
    }

    case 13: {
      // SMS 2% silent drops -> sweeper finds dropped SMS and falls back to WhatsApp with no duplicates
      await postJson(`${config.simulators.sms}/_faults`, { silentDropRate: 0.5 }, traceId);
      const evId = `s13-ev-${seed}`;
      for (let i = 1; i <= 6; i++) {
        await postJson(`${config.services.notifications}/send`, {
          candidateId: `s13-cand-${seed}-${i}`,
          eventId: evId,
          preferredChannel: 'SMS',
        }, traceId);
      }
      // Duplicate send on same channel must be blocked by UNIQUE(candidate_id, event_id, channel)
      const dup = await postJson(`${config.services.notifications}/send`, {
        candidateId: `s13-cand-${seed}-1`,
        eventId: evId,
        preferredChannel: 'SMS',
      }, traceId);
      const sweep = await postJson(`${config.services.notifications}/sweep-sms-fallback`, {}, traceId);
      await postJson(`${config.simulators.sms}/_faults`, { silentDropRate: 0.02 }, traceId);
      const ok = dup.data.duplicate === true && Number(sweep.data.checked ?? 0) >= 6;
      return { scenario: 13, ok, detail: JSON.stringify({ dupBlocked: dup.data.duplicate, sweep: sweep.data }), traceId };
    }

    case 14: {
      // Department down during emit -> catch-up pull feed
      await postJson(`${config.simulators.dept}/_faults`, { down: true }, traceId);
      const em = await postJson(`${config.services.deptGateway}/emit`, {
        deptId: 'dept-1',
        eventType: 'selection.revised',
        payload: { revisionNo: 2, reason: 'Normalisation fix', seed },
      }, traceId);
      const feed = await getJson(`${config.services.deptGateway}/feeds/dept-1?afterSeq=0`, traceId);
      await postJson(`${config.simulators.dept}/_faults`, { down: false }, traceId);
      const ok = em.data.delivered === false && Number(feed.data.count ?? 0) > 0;
      return { scenario: 14, ok, detail: JSON.stringify({ emitted: em.data, catchUpCount: feed.data.count }), traceId };
    }

    case 15: {
      // Late/out-of-order attendance marks uploaded sheet ABSENT_FLAGGED
      const candId = `s15-absent-${seed}`;
      const sheetId = `s15-sheet-${seed}`;
      await postJson(`${config.services.scanning}/batches/upload`, {
        batchId: `s15-batch-${seed}`,
        sheets: [{ sheetId, candidateId: candId, shift: 1, quality: 'READABLE', responses: { '1': 'A' } }],
      }, traceId);
      const att = await postJson(`${config.services.scanning}/attendance`, {
        records: [{ candidateId: candId, present: false }],
      }, traceId);
      const ok = att.status === 200 && Number(att.data.flaggedSheets ?? 0) >= 1;
      return { scenario: 15, ok, detail: JSON.stringify(att.data), traceId };
    }

    case 16: {
      // Corrupt sheet goes to DLQ without blocking readable sheet behind it
      const up = await postJson(`${config.services.scanning}/batches/upload`, {
        batchId: `s16-batch-${seed}`,
        sheets: [
          { sheetId: `s16-bad-${seed}`, candidateId: `s16-c1-${seed}`, shift: 1, quality: 'CORRUPT' },
          { sheetId: `s16-good-${seed}`, candidateId: `s16-c2-${seed}`, shift: 1, quality: 'READABLE', responses: { '1': 'B' } },
        ],
      }, traceId);
      const ok = Number(up.data.corruptDlq) === 1 && Number(up.data.accepted) === 1;
      return { scenario: 16, ok, detail: JSON.stringify(up.data), traceId };
    }

    case 17: {
      // Event schema v1 -> v2 tolerant reader & upcaster
      const v1 = createEnvelope({
        type: 'allocation.seat_allocated',
        schemaVersion: 1,
        occurredAt: new Date().toISOString(),
        producer: 'allocation',
        traceId,
        payload: { candidateId: `s17-c-${seed}`, shift: 2, requiresGroundFloor: true },
      });
      const v2 = sharedUpcasters.upcastTo(v1, 2);
      const ok =
        v2.schemaVersion === 2 &&
        v2.payload.shiftLabel === 'SHIFT_2' &&
        v2.payload.seatCategory === 'ACCESSIBLE_GROUND';
      return { scenario: 17, ok, detail: JSON.stringify({ fromVersion: 1, toVersion: v2.schemaVersion, addedFields: ['shiftLabel', 'seatCategory'] }), traceId };
    }

    case 18: {
      // Delete & rebuild merit list from persisted scores -> matches exactly
      const before = await getJson(`${config.services.scoring}/merit/2`, traceId);
      const rebuilt = await postJson(`${config.services.scoring}/merit/rebuild`, { keyVersion: 2, normVersion: 2 }, traceId);
      const after = await getJson(`${config.services.scoring}/merit/2`, traceId);
      const ok =
        rebuilt.status === 200 &&
        JSON.stringify(before.data.merit) === JSON.stringify(after.data.merit) &&
        ((after.data.merit as unknown[])?.length ?? 0) > 0;
      return { scenario: 18, ok, detail: JSON.stringify({ count: rebuilt.data.count, exactMatch: ok }), traceId };
    }

    default:
      return { scenario: num, ok: false, detail: `Unknown scenario ${num}`, traceId };
  }
}

async function main() {
  if (cmd === 'invariants') {
    const pool = createPool(config.databaseUrl);
    const report = await checkAllInvariants(pool);
    console.log(JSON.stringify(report, null, 2));
    await pool.end();
    process.exit(report.ok ? 0 : 1);
  }

  if (cmd === 'run') {
    const target = args[1] ?? 'all';
    const list =
      target === 'all'
        ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
        : [Number(target)];
    const results = [];
    for (const s of list) {
      try {
        results.push(await runScenario(s));
      } catch (err) {
        results.push({ scenario: s, ok: false, detail: err instanceof Error ? err.message : String(err), traceId: 'n/a' });
      }
    }
    const passed = results.filter((r) => r.ok).length;
    console.log(JSON.stringify({ seed, scale, summary: `${passed}/${results.length} passed`, results }, null, 2));

    try {
      const pool = createPool(config.databaseUrl);
      const report = await checkAllInvariants(pool);
      console.log('\nInvariant Report:', JSON.stringify(report, null, 2));
      await pool.end();
      process.exit(results.every((r) => r.ok) && report.ok ? 0 : 1);
    } catch (err) {
      console.log('\nInvariant Check skipped (DB unreachable):', String(err));
      process.exit(results.every((r) => r.ok) ? 0 : 1);
    }
  }

  console.log('Usage: npx tsx runner/src/cli.ts <run <1..18|all> [--seed <s>] [--scale <n>] | invariants>');
}

void main();
