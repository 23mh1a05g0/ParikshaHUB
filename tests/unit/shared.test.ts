import { describe, it, expect } from 'vitest';
import {
  MutableClock,
  scoreAnswers,
  computeStats,
  normaliseScore,
  rupeesToPaise,
  paiseToRupeesString,
  createEnvelope,
  sharedUpcasters,
  signToken,
  verifyToken,
  signQrToken,
  verifyQrToken,
  signDepartmentWebhook,
  verifyDepartmentWebhook,
  hashPassword,
  verifyPassword,
  TokenBucketLimiter,
  assertCandidateAccess,
} from '../../packages/shared/src/index.js';

describe('MutableClock', () => {
  it('supports fixed time, advanceMs, offsetMs, and reset', () => {
    const clock = new MutableClock();
    clock.setFixed('2026-12-06T10:00:00.000Z');
    expect(clock.nowIso()).toBe('2026-12-06T10:00:00.000Z');
    expect(clock.state().mode).toBe('fixed');

    clock.advanceMs(60_000);
    expect(clock.nowIso()).toBe('2026-12-06T10:01:00.000Z');

    clock.reset();
    expect(clock.state().mode).toBe('real');
  });
});

describe('Decimal marks, money & normalisation', () => {
  it('converts rupees to integer paise cleanly', () => {
    expect(rupeesToPaise(500)).toBe(50_000);
    expect(rupeesToPaise('100.50')).toBe(10_050);
    expect(paiseToRupeesString(50_000)).toBe('500.00');
    expect(() => rupeesToPaise('10.123')).toThrow();
  });

  it('scores +1 / -0.25 / 0 / dropped (+1 even blank) / multi-answer', () => {
    const key = [
      { questionNo: 1, correctOptions: ['A'], dropped: false },
      { questionNo: 2, correctOptions: ['B', 'C'], dropped: false },
      { questionNo: 3, correctOptions: ['D'], dropped: false },
      { questionNo: 4, correctOptions: ['A'], dropped: false },
      { questionNo: 5, correctOptions: ['A'], dropped: true },
    ];
    const result = scoreAnswers({ '1': 'a', '2': 'C', '3': 'A', '4': '', '5': '' }, key);
    expect(result.correctCount).toBe(2);
    expect(result.wrongCount).toBe(1);
    expect(result.blankCount).toBe(1);
    expect(result.droppedCount).toBe(1);
    // 2 * 1 + 1 * (-0.25) + 0 + 1 (dropped) = 2.75
    expect(result.rawMarks).toBe('2.75');
  });

  it('computes population mean/SD and normalises with ROUND_HALF_UP', () => {
    const stats = computeStats([10, 20, 30]);
    expect(stats.mean).toBe('20.000000');
    expect(stats.count).toBe(3);

    const norm = normaliseScore(25, {
      shiftMean: '20.000000',
      shiftSd: '10.000000',
      overallMean: '50.000000',
      overallSd: '12.000000',
      candidateCount: 3,
      sdType: 'population',
      roundingMode: 'ROUND_HALF_UP',
    });
    expect(norm).toBe('56.00');

    // shiftSd == 0 falls back safely to overallMean
    expect(
      normaliseScore(10, {
        shiftMean: '10',
        shiftSd: '0',
        overallMean: '42.345',
        overallSd: '5',
        candidateCount: 1,
        sdType: 'population',
        roundingMode: 'ROUND_HALF_UP',
      })
    ).toBe('42.35');
  });
});

describe('EventEnvelope & Upcaster (S17 foundation)', () => {
  it('upcasts allocation.seat_allocated v1 to v2 cleanly', () => {
    const v1 = createEnvelope({
      type: 'allocation.seat_allocated',
      schemaVersion: 1,
      occurredAt: '2026-12-06T10:00:00.000Z',
      producer: 'allocation',
      payload: { candidateId: 'cand-1', shift: 2, requiresGroundFloor: true },
    });
    const v2 = sharedUpcasters.upcastTo(v1, 2);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.payload.shiftLabel).toBe('SHIFT_2');
    expect(v2.payload.seatCategory).toBe('ACCESSIBLE_GROUND');
    expect(v2.payload.candidateId).toBe('cand-1');
  });
});

describe('Auth, RBAC, QR & Department HMAC signatures', () => {
  const secret = 'test-secret-key-at-least-32-chars-long';

  it('signs and verifies JWT and rejects tampering', () => {
    const token = signToken(
      { sub: 'cand-1', role: 'candidate', email: 'c@example.com', name: 'Test' },
      secret,
      3600,
      1000
    );
    const claims = verifyToken(token, secret, 1500);
    expect(claims.sub).toBe('cand-1');
    expect(() => verifyToken(token + 'x', secret, 1500)).toThrow();
    expect(() => verifyToken(token, secret, 5000)).toThrow();
  });

  it('enforces per-candidate ownership (Invariant 10)', () => {
    const candA = { sub: 'cand-a', role: 'candidate' as const, email: 'a@x.com', name: 'A', iat: 1, exp: 999999 };
    const helpdesk = { sub: 'staff-1', role: 'helpdesk' as const, email: 'h@x.com', name: 'H', iat: 1, exp: 999999 };
    expect(() => assertCandidateAccess(candA, 'cand-a')).not.toThrow();
    expect(() => assertCandidateAccess(candA, 'cand-b')).toThrow();
    expect(() => assertCandidateAccess(helpdesk, 'cand-b')).not.toThrow();
  });

  it('signs and verifies QR tokens and department HMAC webhooks', () => {
    const qr = signQrToken({ cardId: 'card-1', candidateId: 'cand-1', version: 2 }, secret);
    expect(verifyQrToken(qr, secret)).toEqual({ cardId: 'card-1', candidateId: 'cand-1', version: 2 });
    expect(verifyQrToken(qr + 'bad', secret)).toBeNull();

    const sig = signDepartmentWebhook(secret, '1700000000', 42, '{"ok":true}');
    expect(verifyDepartmentWebhook(secret, '1700000000', 42, '{"ok":true}', sig)).toBe(true);
    expect(verifyDepartmentWebhook(secret, '1700000000', 43, '{"ok":true}', sig)).toBe(false);
  });

  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('demo1234');
    expect(verifyPassword('demo1234', hash)).toBe(true);
    expect(verifyPassword('wrong', hash)).toBe(false);
  });
});

describe('TokenBucketLimiter', () => {
  it('enforces rate limit and refills with injected clock', () => {
    let now = 0;
    const bucket = new TokenBucketLimiter(2, 2, () => now);
    expect(bucket.tryAcquire()).toBe(true);
    expect(bucket.tryAcquire()).toBe(true);
    expect(bucket.tryAcquire()).toBe(false);
    expect(bucket.msUntilAvailable()).toBeGreaterThan(0);

    now = 500;
    expect(bucket.tryAcquire()).toBe(true);
  });
});
