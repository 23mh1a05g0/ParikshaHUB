import { describe, it, expect } from 'vitest';
import {
  runDeterministicAllocation,
  reallocateCancelledCentre,
  scoreBatch,
  normaliseAndRank,
  explainMarkChange,
  type ApplicantInput,
  type CentreCapacityInput,
  type CandidateSheet,
} from '../../packages/domain/src/index.js';

describe('Allocation engine (S2 & S3)', () => {
  const centres: CentreCapacityInput[] = [
    {
      centreId: 'C1',
      districtCode: 'D01',
      active: true,
      shifts: [
        { shift: 1, totalSeats: 2, groundFloorSeats: 1 },
        { shift: 2, totalSeats: 2, groundFloorSeats: 1 },
        { shift: 3, totalSeats: 2, groundFloorSeats: 1 },
      ],
    },
    {
      centreId: 'C2',
      districtCode: 'D02',
      active: true,
      shifts: [
        { shift: 1, totalSeats: 3, groundFloorSeats: 1 },
        { shift: 2, totalSeats: 3, groundFloorSeats: 1 },
        { shift: 3, totalSeats: 3, groundFloorSeats: 1 },
      ],
    },
  ];

  const applicants: ApplicantInput[] = [
    { applicantId: 'A1', appliedAt: '2026-10-01T10:00:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
    { applicantId: 'A2', appliedAt: '2026-10-01T10:01:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: true, needsScribe: true },
    { applicantId: 'A3', appliedAt: '2026-10-01T09:59:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
    { applicantId: 'A4', appliedAt: '2026-10-01T10:02:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
    { applicantId: 'A5', appliedAt: '2026-10-01T10:03:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
    { applicantId: 'A6', appliedAt: '2026-10-01T10:04:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
    { applicantId: 'A7', appliedAt: '2026-10-01T10:05:00Z', preferences: ['D01', 'D02', 'D01'], requiresGroundFloor: false, needsScribe: false },
  ];

  it('produces identical output on repeated runs regardless of input order', () => {
    const run1 = runDeterministicAllocation(applicants, centres);
    const run2 = runDeterministicAllocation([...applicants].reverse(), centres);
    expect(run1).toEqual(run2);

    // Accessibility candidate A2 MUST get ground floor
    const a2 = run1.allocated.find((x) => x.applicantId === 'A2');
    expect(a2?.isGroundFloor).toBe(true);
    expect(a2?.needsScribe).toBe(true);

    // D01 has 6 seats total, so 7th candidate overflows to D02
    const c2Alloc = run1.allocated.filter((x) => x.centreId === 'C2');
    expect(c2Alloc.length).toBe(1);
    expect(run1.waitlisted).toHaveLength(0);
  });

  it('reallocates ONLY displaced candidates when a centre cancels (S3)', () => {
    const initial = runDeterministicAllocation(applicants, centres);
    const map = new Map(applicants.map((a) => [a.applicantId, a]));

    const result = reallocateCancelledCentre('C1', initial.allocated, map, centres);
    expect(result.unchanged.every((u) => u.centreId !== 'C1')).toBe(true);
    expect(result.unchanged.length).toBe(1); // A7 stays untouched in C2
    expect(result.displaced.length).toBe(6);
    expect(result.reallocated.length).toBe(6);
    expect(result.waitlisted.length).toBe(0);
    expect(result.reallocated.every((r) => r.centreId === 'C2')).toBe(true);
  });
});

describe('Scoring, Normalisation, Revision Diff & Merit Rebuild (S10, S15, S18)', () => {
  const sheets: CandidateSheet[] = [
    { sheetId: 'S1', candidateId: 'C1', dob: '1998-01-10', shift: 1, sheetImageHash: 'h1', responses: { '1': 'A', '2': 'B', '3': 'C', '4': '' }, status: 'SCORABLE' },
    { sheetId: 'S2', candidateId: 'C2', dob: '1997-05-01', shift: 1, sheetImageHash: 'h2', responses: { '1': 'A', '2': 'C', '3': 'C', '4': 'D' }, status: 'SCORABLE' },
    { sheetId: 'S3', candidateId: 'C3', dob: '1999-02-02', shift: 2, sheetImageHash: 'h3', responses: { '1': 'B', '2': 'B', '3': 'A', '4': 'A' }, status: 'ABSENT_FLAGGED' },
  ];

  const keyV1 = {
    1: [
      { questionNo: 1, correctOptions: ['A'], dropped: false },
      { questionNo: 2, correctOptions: ['B'], dropped: false },
      { questionNo: 3, correctOptions: ['C'], dropped: false },
      { questionNo: 4, correctOptions: ['A'], dropped: false },
    ],
    2: [
      { questionNo: 1, correctOptions: ['B'], dropped: false },
      { questionNo: 2, correctOptions: ['B'], dropped: false },
      { questionNo: 3, correctOptions: ['A'], dropped: false },
      { questionNo: 4, correctOptions: ['A'], dropped: false },
    ],
  };

  it('excludes ABSENT_FLAGGED sheets from scoring (S15)', () => {
    const scored = scoreBatch(sheets, keyV1, 1);
    expect(scored.map((s) => s.candidateId)).toEqual(['C1', 'C2']);
  });

  it('rescores with revised key (drop 1 question + multi-answer) and explains delta (S10)', () => {
    const keyV2 = {
      ...keyV1,
      1: [
        { questionNo: 1, correctOptions: ['A'], dropped: false },
        { questionNo: 2, correctOptions: ['B', 'C'], dropped: false },
        { questionNo: 3, correctOptions: ['C'], dropped: false },
        { questionNo: 4, correctOptions: ['A'], dropped: true }, // dropped -> +1 even if blank
      ],
    };

    const oldMerit = normaliseAndRank(scoreBatch(sheets, keyV1, 1), 1);
    const newMerit = normaliseAndRank(scoreBatch(sheets, keyV2, 2), 2);

    const c1Old = oldMerit.entries.find((e) => e.candidateId === 'C1')!;
    const c1New = newMerit.entries.find((e) => e.candidateId === 'C1')!;
    const diff = explainMarkChange(c1Old, c1New, 'Q2 multi-answer, Q4 dropped');
    expect(diff.rawDelta).toBe('1.00');
    expect(diff.newKeyVersion).toBe(2);

    // Rebuild from same scored entries matches exactly (S18)
    const rebuilt = normaliseAndRank(scoreBatch(sheets, keyV2, 2), 2);
    expect(rebuilt.entries).toEqual(newMerit.entries);
  });
});
