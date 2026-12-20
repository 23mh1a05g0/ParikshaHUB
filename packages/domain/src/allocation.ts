/**
 * Pure deterministic centre & shift allocation engine (ADR-003).
 *
 * Guarantees:
 * - Sorted by (appliedAt ASC, applicantId ASC) so identical inputs produce identical outputs.
 * - Accessibility candidates (requiresGroundFloor) are placed first into reserved ground-floor pools.
 * - Remaining candidates follow district preference 1 -> 2 -> 3 -> deterministic fallback district.
 * - Shift assignment within a centre uses deterministic round-robin (1 -> 2 -> 3).
 * - Never exceeds centre+shift capacity or ground-floor capacity.
 */

export interface ApplicantInput {
  applicantId: string;
  appliedAt: string; // ISO timestamp
  preferences: [string, string, string]; // 3 district codes
  requiresGroundFloor: boolean;
  needsScribe: boolean;
}

export interface CentreCapacityInput {
  centreId: string;
  districtCode: string;
  active: boolean;
  shifts: {
    shift: 1 | 2 | 3;
    totalSeats: number;
    groundFloorSeats: number;
    takenTotal?: number;
    takenGroundFloor?: number;
  }[];
}

export interface SeatAllocationResult {
  applicantId: string;
  centreId: string;
  districtCode: string;
  shift: 1 | 2 | 3;
  seatNo: number;
  isGroundFloor: boolean;
  preferenceRank: 1 | 2 | 3 | 0; // 0 = fallback district
  needsScribe: boolean;
}

export interface AllocationRunOutput {
  allocated: SeatAllocationResult[];
  waitlisted: string[]; // applicantIds when all capacity is exhausted
}

interface MutableShift {
  centreId: string;
  districtCode: string;
  shift: 1 | 2 | 3;
  totalSeats: number;
  groundFloorSeats: number;
  takenTotal: number;
  takenGroundFloor: number;
}

function compareApplicants(a: ApplicantInput, b: ApplicantInput): number {
  const t = a.appliedAt.localeCompare(b.appliedAt);
  if (t !== 0) return t;
  return a.applicantId.localeCompare(b.applicantId);
}

function buildPools(centres: CentreCapacityInput[]): {
  byDistrict: Map<string, MutableShift[]>;
  allDistricts: string[];
} {
  const byDistrict = new Map<string, MutableShift[]>();
  const activeCentres = [...centres]
    .filter((c) => c.active)
    .sort((a, b) => a.districtCode.localeCompare(b.districtCode) || a.centreId.localeCompare(b.centreId));

  for (const c of activeCentres) {
    const list = byDistrict.get(c.districtCode) ?? [];
    for (const s of [...c.shifts].sort((x, y) => x.shift - y.shift)) {
      list.push({
        centreId: c.centreId,
        districtCode: c.districtCode,
        shift: s.shift,
        totalSeats: s.totalSeats,
        groundFloorSeats: Math.min(s.groundFloorSeats, s.totalSeats),
        takenTotal: s.takenTotal ?? 0,
        takenGroundFloor: s.takenGroundFloor ?? 0,
      });
    }
    byDistrict.set(c.districtCode, list);
  }

  return {
    byDistrict,
    allDistricts: [...byDistrict.keys()].sort(),
  };
}

function tryPickSeat(
  pools: MutableShift[] | undefined,
  requiresGroundFloor: boolean
): MutableShift | null {
  if (!pools || pools.length === 0) return null;

  // Pick the eligible shift with the fewest taken seats (tiebreak: centreId, shift)
  // This gives deterministic balanced fill across shifts 1, 2, 3 and centres.
  let best: MutableShift | null = null;
  for (const slot of pools) {
    if (slot.takenTotal >= slot.totalSeats) continue;
    if (requiresGroundFloor && slot.takenGroundFloor >= slot.groundFloorSeats) continue;

    if (
      !best ||
      slot.takenTotal < best.takenTotal ||
      (slot.takenTotal === best.takenTotal &&
        (slot.centreId.localeCompare(best.centreId) < 0 ||
          (slot.centreId === best.centreId && slot.shift < best.shift)))
    ) {
      best = slot;
    }
  }

  return best;
}

export function runDeterministicAllocation(
  applicants: ApplicantInput[],
  centres: CentreCapacityInput[]
): AllocationRunOutput {
  const { byDistrict, allDistricts } = buildPools(centres);

  // Accessibility candidates first, then general; both sorted deterministically by (appliedAt, applicantId).
  const ordered = [...applicants].sort((a, b) => {
    if (a.requiresGroundFloor !== b.requiresGroundFloor) {
      return a.requiresGroundFloor ? -1 : 1;
    }
    return compareApplicants(a, b);
  });

  const allocated: SeatAllocationResult[] = [];
  const waitlisted: string[] = [];

  for (const app of ordered) {
    let chosen: MutableShift | null = null;
    let preferenceRank: 1 | 2 | 3 | 0 = 0;

    // 1. Check declared preferences in order
    for (let i = 0; i < 3; i++) {
      const dist = app.preferences[i];
      if (!dist) continue;
      const slot = tryPickSeat(byDistrict.get(dist), app.requiresGroundFloor);
      if (slot) {
        chosen = slot;
        preferenceRank = (i + 1) as 1 | 2 | 3;
        break;
      }
    }

    // 2. Fallback to nearest available district deterministically (ascending district code)
    if (!chosen) {
      for (const dist of allDistricts) {
        const slot = tryPickSeat(byDistrict.get(dist), app.requiresGroundFloor);
        if (slot) {
          chosen = slot;
          preferenceRank = 0;
          break;
        }
      }
    }

    if (!chosen) {
      waitlisted.push(app.applicantId);
      continue;
    }

    chosen.takenTotal += 1;
    const isGroundFloor = app.requiresGroundFloor || chosen.takenGroundFloor < chosen.groundFloorSeats;
    if (isGroundFloor) {
      chosen.takenGroundFloor += 1;
    }

    allocated.push({
      applicantId: app.applicantId,
      centreId: chosen.centreId,
      districtCode: chosen.districtCode,
      shift: chosen.shift,
      seatNo: chosen.takenTotal,
      isGroundFloor,
      preferenceRank,
      needsScribe: app.needsScribe,
    });
  }

  return { allocated, waitlisted };
}

/**
 * Minimal-disturbance reallocation for a cancelled centre (Scenario 3):
 * Keeps every unaffected candidate in their exact seat, computes remaining free
 * capacity on active centres, and deterministically reallocates ONLY displaced candidates.
 */
export function reallocateCancelledCentre(
  cancelledCentreId: string,
  existingAllocations: SeatAllocationResult[],
  applicantsById: Map<string, ApplicantInput>,
  centres: CentreCapacityInput[]
): {
  unchanged: SeatAllocationResult[];
  displaced: string[];
  reallocated: SeatAllocationResult[];
  waitlisted: string[];
} {
  const unchanged: SeatAllocationResult[] = [];
  const displaced: string[] = [];

  // Count occupied seats on remaining active centres
  const occupiedTotal = new Map<string, number>();
  const occupiedGround = new Map<string, number>();

  for (const alloc of existingAllocations) {
    if (alloc.centreId === cancelledCentreId) {
      displaced.push(alloc.applicantId);
    } else {
      unchanged.push(alloc);
      const key = `${alloc.centreId}:${alloc.shift}`;
      occupiedTotal.set(key, (occupiedTotal.get(key) ?? 0) + 1);
      if (alloc.isGroundFloor) {
        occupiedGround.set(key, (occupiedGround.get(key) ?? 0) + 1);
      }
    }
  }

  const remainingCentres: CentreCapacityInput[] = centres.map((c) => ({
    ...c,
    active: c.active && c.centreId !== cancelledCentreId,
    shifts: c.shifts.map((s) => {
      const key = `${c.centreId}:${s.shift}`;
      return {
        ...s,
        takenTotal: occupiedTotal.get(key) ?? 0,
        takenGroundFloor: occupiedGround.get(key) ?? 0,
      };
    }),
  }));

  const displacedApplicants = displaced
    .map((id) => applicantsById.get(id))
    .filter((a): a is ApplicantInput => a !== undefined);

  const run = runDeterministicAllocation(displacedApplicants, remainingCentres);
  return {
    unchanged,
    displaced,
    reallocated: run.allocated,
    waitlisted: run.waitlisted,
  };
}
