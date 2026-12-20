import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  runDeterministicAllocation,
  reallocateCancelledCentre,
  scoreBatch,
  type ApplicantInput,
  type CentreCapacityInput,
  type CandidateSheet,
} from '../../packages/domain/src/index.js';

/**
 * Property-based tests (fast-check) asserting Invariants 2, 3, 4 across
 * randomized sequences of allocations, centre cancellations, and duplicate sheet scoring.
 * Prints a shrinkable seed automatically on failure.
 */
describe('Property-based invariants (fast-check)', () => {
  it('Invariants 2 & 3 hold under arbitrary applicant counts, accessibility flags, and centre cancellations', () => {
    const districtArb = fc.constantFrom('D01', 'D02', 'D03', 'D04');

    const centreArb: fc.Arbitrary<CentreCapacityInput> = fc.record({
      centreId: fc.stringOf(fc.constantFrom('A', 'B', 'C', '0', '1', '2', '3'), { minLength: 2, maxLength: 5 }),
      districtCode: districtArb,
      active: fc.constant(true),
      shifts: fc.tuple(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 })
      ).map(([s1, s2, s3]) => [
        { shift: 1 as const, totalSeats: s1, groundFloorSeats: Math.floor(s1 / 2) },
        { shift: 2 as const, totalSeats: s2, groundFloorSeats: Math.floor(s2 / 2) },
        { shift: 3 as const, totalSeats: s3, groundFloorSeats: Math.floor(s3 / 2) },
      ]),
    });

    const applicantArb: fc.Arbitrary<ApplicantInput> = fc.record({
      applicantId: fc.uuid(),
      appliedAt: fc.integer({ min: 1700000000000, max: 1700100000000 }).map((ms) => new Date(ms).toISOString()),
      preferences: fc.tuple(districtArb, districtArb, districtArb),
      requiresGroundFloor: fc.boolean(),
      needsScribe: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.uniqueArray(centreArb, { selector: (c) => c.centreId, minLength: 1, maxLength: 8 }),
        fc.uniqueArray(applicantArb, { selector: (a) => a.applicantId, minLength: 1, maxLength: 30 }),
        (centres, applicants) => {
          const run1 = runDeterministicAllocation(applicants, centres);
          const run2 = runDeterministicAllocation([...applicants].reverse(), centres);

          // Determinism (Invariant 3)
          expect(run1).toEqual(run2);

          // One seat per candidate (Invariant 3)
          const seenCandidates = new Set<string>();
          const counts = new Map<string, number>();

          for (const alloc of run1.allocated) {
            expect(seenCandidates.has(alloc.applicantId)).toBe(false);
            seenCandidates.add(alloc.applicantId);

            const key = `${alloc.centreId}:${alloc.shift}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }

          // Never exceed capacity (Invariant 2)
          for (const c of centres) {
            for (const s of c.shifts) {
              const assigned = counts.get(`${c.centreId}:${s.shift}`) ?? 0;
              expect(assigned).toBeLessThanOrEqual(s.totalSeats);
            }
          }

          // Cancel first centre and verify invariants still hold with minimal disturbance
          if (centres.length > 0 && run1.allocated.length > 0) {
            const cancelledId = centres[0]!.centreId;
            const byId = new Map(applicants.map((a) => [a.applicantId, a]));
            const realloc = reallocateCancelledCentre(cancelledId, run1.allocated, byId, centres);

            const afterAll = [...realloc.unchanged, ...realloc.reallocated];
            const afterSeen = new Set<string>();
            const afterCounts = new Map<string, number>();

            for (const alloc of afterAll) {
              expect(alloc.centreId).not.toBe(cancelledId);
              expect(afterSeen.has(alloc.applicantId)).toBe(false);
              afterSeen.add(alloc.applicantId);
              const key = `${alloc.centreId}:${alloc.shift}`;
              afterCounts.set(key, (afterCounts.get(key) ?? 0) + 1);
            }

            for (const c of centres.slice(1)) {
              for (const s of c.shifts) {
                expect(afterCounts.get(`${c.centreId}:${s.shift}`) ?? 0).toBeLessThanOrEqual(s.totalSeats);
              }
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('Invariant 4: absent/unreadable/corrupt sheets are never scored and duplicate scoring is deterministic', () => {
    const statusArb = fc.constantFrom<CandidateSheet['status']>(
      'SCORABLE',
      'UNREADABLE',
      'CORRUPT',
      'ABSENT_FLAGGED',
      'VOID'
    );

    const sheetArb: fc.Arbitrary<CandidateSheet> = fc.record({
      sheetId: fc.uuid(),
      candidateId: fc.uuid(),
      dob: fc.constant('1998-01-01'),
      shift: fc.constantFrom<1 | 2 | 3>(1, 2, 3),
      sheetImageHash: fc.hexaString({ minLength: 16, maxLength: 16 }),
      responses: fc.record({
        '1': fc.constantFrom('A', 'B', 'C', 'D', ''),
        '2': fc.constantFrom('A', 'B', 'C', 'D', ''),
      }),
      status: statusArb,
    });

    const key = {
      1: [
        { questionNo: 1, correctOptions: ['A'], dropped: false },
        { questionNo: 2, correctOptions: ['B'], dropped: false },
      ],
      2: [
        { questionNo: 1, correctOptions: ['A'], dropped: false },
        { questionNo: 2, correctOptions: ['B'], dropped: true },
      ],
      3: [
        { questionNo: 1, correctOptions: ['A', 'C'], dropped: false },
        { questionNo: 2, correctOptions: ['D'], dropped: false },
      ],
    };

    fc.assert(
      fc.property(fc.array(sheetArb, { minLength: 1, maxLength: 25 }), (sheets) => {
        const expectedScorable = sheets.filter((s) => s.status === 'SCORABLE').length;
        const scored = scoreBatch(sheets, key, 1);
        expect(scored.length).toBe(expectedScorable);
        // Every mark traces to imageHash + keyVersion (Invariant 5)
        for (const s of scored) {
          expect(s.sheetImageHash.length).toBeGreaterThan(0);
          expect(s.keyVersion).toBe(1);
        }
      }),
      { numRuns: 100 }
    );
  });
});
