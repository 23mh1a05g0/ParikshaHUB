import DecimalModule from 'decimal.js';

const Decimal = (DecimalModule as unknown as { Decimal: typeof DecimalModule.Decimal }).Decimal ?? DecimalModule;

// Configure global precision and rounding policy for all marks/normalisation calculations:
// ROUND_HALF_UP (e.g., 1.235 -> 1.24, -1.235 -> -1.24). Documented in ADR-006.
export const MarksDecimal = Decimal.clone({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

export type DecimalValue = string | number | InstanceType<typeof Decimal>;

export type Paise = number;

export const EXAM_FEE_PAISE: Paise = 50_000; // ₹500.00
export const OBJECTION_FEE_PAISE: Paise = 10_000; // ₹100.00

export function rupeesToPaise(rupees: number | string): Paise {
  const d = new MarksDecimal(rupees).mul(100);
  if (!d.isInteger()) {
    throw new Error(`Amount cannot be represented as integer paise: ${rupees}`);
  }
  return d.toNumber();
}

export function paiseToRupeesString(paise: Paise): string {
  if (!Number.isInteger(paise)) {
    throw new Error(`Paise must be an integer, got: ${paise}`);
  }
  return new MarksDecimal(paise).div(100).toFixed(2);
}

/**
 * Round a Decimal/number/string to 2 decimal places using ROUND_HALF_UP.
 */
export function roundMarks2(value: DecimalValue): string {
  return new MarksDecimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export interface KeyItem {
  questionNo: number;
  correctOptions: string[]; // multi-answer accepts any option in this list
  dropped: boolean;
}

export interface RawScoreResult {
  rawMarks: string; // fixed 2dp string
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  droppedCount: number;
}

/**
 * Pure deterministic scoring function.
 * Rules: +1 correct, -0.25 wrong, 0 blank, +1 for dropped question (even if blank).
 * Multi-answer accepts any option listed in correctOptions.
 */
export function scoreAnswers(
  responses: Record<string, string | null | undefined>,
  keyItems: KeyItem[]
): RawScoreResult {
  let raw = new MarksDecimal(0);
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let droppedCount = 0;

  for (const item of keyItems) {
    if (item.dropped) {
      droppedCount += 1;
      raw = raw.plus(1);
      continue;
    }

    const ans = responses[String(item.questionNo)]?.trim().toUpperCase() ?? '';
    if (!ans) {
      blankCount += 1;
      continue;
    }

    const accepted = new Set(item.correctOptions.map((o) => o.trim().toUpperCase()));
    if (accepted.has(ans)) {
      correctCount += 1;
      raw = raw.plus(1);
    } else {
      wrongCount += 1;
      raw = raw.minus('0.25');
    }
  }

  return {
    rawMarks: roundMarks2(raw),
    correctCount,
    wrongCount,
    blankCount,
    droppedCount,
  };
}

export interface NormParams {
  shiftMean: string;
  shiftSd: string;
  overallMean: string;
  overallSd: string;
  candidateCount: number;
  sdType: 'population';
  roundingMode: 'ROUND_HALF_UP';
}

/**
 * Computes population mean and population SD (dividing by N) using fixed-point Decimal.
 */
export function computeStats(values: DecimalValue[]): { mean: string; sd: string; count: number } {
  if (values.length === 0) {
    return { mean: '0.000000', sd: '0.000000', count: 0 };
  }
  const n = new MarksDecimal(values.length);
  let sum = new MarksDecimal(0);
  for (const v of values) {
    sum = sum.plus(v);
  }
  const mean = sum.div(n);

  let varianceSum = new MarksDecimal(0);
  for (const v of values) {
    const diff = new MarksDecimal(v).minus(mean);
    varianceSum = varianceSum.plus(diff.mul(diff));
  }
  const sd = varianceSum.div(n).sqrt();

  return {
    mean: mean.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6),
    sd: sd.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6),
    count: values.length,
  };
}

/**
 * Normalised = ((raw - shiftMean) / shiftSd) * overallSd + overallMean, rounded HALF_UP to 2dp.
 * If shiftSd == 0, returns overallMean rounded HALF_UP to 2dp.
 */
export function normaliseScore(rawMarks: DecimalValue, params: NormParams): string {
  const shiftSd = new MarksDecimal(params.shiftSd);
  const overallMean = new MarksDecimal(params.overallMean);
  if (shiftSd.isZero()) {
    return roundMarks2(overallMean);
  }
  const raw = new MarksDecimal(rawMarks);
  const shiftMean = new MarksDecimal(params.shiftMean);
  const overallSd = new MarksDecimal(params.overallSd);

  const z = raw.minus(shiftMean).div(shiftSd);
  const norm = z.mul(overallSd).plus(overallMean);
  return roundMarks2(norm);
}
