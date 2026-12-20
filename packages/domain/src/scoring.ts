import {
  MarksDecimal,
  computeStats,
  normaliseScore,
  scoreAnswers,
  type KeyItem,
  type NormParams,
  type RawScoreResult,
} from '@parikshahub/shared';

export interface CandidateSheet {
  sheetId: string;
  candidateId: string;
  dob: string; // YYYY-MM-DD
  shift: 1 | 2 | 3;
  sheetImageHash: string;
  responses: Record<string, string | null | undefined>;
  status: 'SCORABLE' | 'UNREADABLE' | 'CORRUPT' | 'ABSENT_FLAGGED' | 'VOID';
}

export interface ScoredEntry extends RawScoreResult {
  sheetId: string;
  candidateId: string;
  dob: string;
  shift: 1 | 2 | 3;
  sheetImageHash: string;
  keyVersion: number;
  normalisedMarks?: string;
  normVersion?: number;
  rank?: number;
}

export interface MeritCalculationResult {
  normVersion: number;
  overall: { mean: string; sd: string; count: number };
  shifts: Record<number, NormParams>;
  entries: ScoredEntry[];
}

/**
 * Computes raw scores for all SCORABLE sheets using the provided versioned answer key.
 * Sheets marked ABSENT_FLAGGED, UNREADABLE, CORRUPT, or VOID are NEVER scored.
 */
export function scoreBatch(
  sheets: CandidateSheet[],
  keyByShift: Record<number, KeyItem[]>,
  keyVersion: number
): ScoredEntry[] {
  const results: ScoredEntry[] = [];
  for (const sheet of sheets) {
    if (sheet.status !== 'SCORABLE') continue;
    const key = keyByShift[sheet.shift];
    if (!key) {
      throw new Error(`Missing answer key v${keyVersion} for shift ${sheet.shift}`);
    }
    const scored = scoreAnswers(sheet.responses, key);
    results.push({
      sheetId: sheet.sheetId,
      candidateId: sheet.candidateId,
      dob: sheet.dob,
      shift: sheet.shift,
      sheetImageHash: sheet.sheetImageHash,
      keyVersion,
      ...scored,
    });
  }
  return results;
}

/**
 * Computes normalised marks and deterministic merit ranking (ADR-006):
 * - Population SD over all scored (non-absent, non-void) candidates
 * - ROUND_HALF_UP to 2dp using decimal.js
 * - Ties: normalisedMarks DESC -> fewer wrongCount ASC -> earlier dob ASC -> candidateId ASC
 */
export function normaliseAndRank(
  scored: ScoredEntry[],
  normVersion: number
): MeritCalculationResult {
  const overall = computeStats(scored.map((s) => s.rawMarks));
  const shifts: Record<number, NormParams> = {};

  for (const shift of [1, 2, 3] as const) {
    const shiftScores = scored.filter((s) => s.shift === shift).map((s) => s.rawMarks);
    const st = computeStats(shiftScores);
    shifts[shift] = {
      shiftMean: st.mean,
      shiftSd: st.sd,
      overallMean: overall.mean,
      overallSd: overall.sd,
      candidateCount: st.count,
      sdType: 'population',
      roundingMode: 'ROUND_HALF_UP',
    };
  }

  const normalised = scored.map((entry) => ({
    ...entry,
    normVersion,
    normalisedMarks: normaliseScore(entry.rawMarks, shifts[entry.shift]!),
  }));

  normalised.sort((a, b) => {
    const cmpMarks = new MarksDecimal(b.normalisedMarks!).comparedTo(new MarksDecimal(a.normalisedMarks!));
    if (cmpMarks !== 0) return cmpMarks;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    const cmpDob = a.dob.localeCompare(b.dob);
    if (cmpDob !== 0) return cmpDob;
    return a.candidateId.localeCompare(b.candidateId);
  });

  const ranked = normalised.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));

  return {
    normVersion,
    overall,
    shifts,
    entries: ranked,
  };
}

/**
 * Generates a per-candidate explanation diff when a revised answer key changes marks (Scenario 10 & 14).
 */
export function explainMarkChange(
  oldEntry: ScoredEntry,
  newEntry: ScoredEntry,
  reason: string
): {
  candidateId: string;
  oldRawMarks: string;
  newRawMarks: string;
  rawDelta: string;
  oldNormalised?: string;
  newNormalised?: string;
  normalisedDelta?: string;
  oldKeyVersion: number;
  newKeyVersion: number;
  reason: string;
} {
  const rawDelta = new MarksDecimal(newEntry.rawMarks).minus(oldEntry.rawMarks).toFixed(2);
  const hasNorm = oldEntry.normalisedMarks !== undefined && newEntry.normalisedMarks !== undefined;
  const normalisedDelta = hasNorm
    ? new MarksDecimal(newEntry.normalisedMarks!).minus(oldEntry.normalisedMarks!).toFixed(2)
    : undefined;

  return {
    candidateId: newEntry.candidateId,
    oldRawMarks: oldEntry.rawMarks,
    newRawMarks: newEntry.rawMarks,
    rawDelta,
    oldNormalised: oldEntry.normalisedMarks,
    newNormalised: newEntry.normalisedMarks,
    normalisedDelta,
    oldKeyVersion: oldEntry.keyVersion,
    newKeyVersion: newEntry.keyVersion,
    reason,
  };
}
