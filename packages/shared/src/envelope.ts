import crypto from 'node:crypto';
import { z } from 'zod';
import { getTraceContext } from './tracing.js';

export const EventEnvelopeSchema = z.object({
  id: z.string().uuid(),
  type: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  occurredAt: z.string().min(1),
  traceId: z.string().min(1),
  causationId: z.string().nullable().optional(),
  correlationId: z.string().min(1),
  producer: z.string().min(1).optional(),
  aggregateType: z.string().optional(),
  aggregateId: z.string().optional(),
  payload: z.record(z.unknown()),
});

export type EventEnvelope<T extends Record<string, unknown> = Record<string, unknown>> = {
  id: string;
  type: string;
  schemaVersion: number;
  occurredAt: string;
  traceId: string;
  causationId?: string | null;
  correlationId: string;
  producer?: string;
  aggregateType?: string;
  aggregateId?: string;
  payload: T;
};

export interface CreateEnvelopeInput<T extends Record<string, unknown>> {
  type: string;
  schemaVersion?: number;
  occurredAt: string;
  producer: string;
  payload: T;
  aggregateType?: string;
  aggregateId?: string;
  traceId?: string;
  correlationId?: string;
  causationId?: string | null;
  id?: string;
}

export function createEnvelope<T extends Record<string, unknown>>(
  input: CreateEnvelopeInput<T>
): EventEnvelope<T> {
  const ctx = getTraceContext();
  return {
    id: input.id ?? crypto.randomUUID(),
    type: input.type,
    schemaVersion: input.schemaVersion ?? 1,
    occurredAt: input.occurredAt,
    traceId: input.traceId ?? ctx.traceId,
    correlationId: input.correlationId ?? ctx.correlationId,
    causationId: input.causationId ?? ctx.causationId ?? null,
    producer: input.producer,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    payload: input.payload,
  };
}

export type UpcasterFn = (payload: Record<string, unknown>) => Record<string, unknown>;

/**
 * Registry for tolerant readers & schema upcasting (used in Scenario 17).
 * Allows consumers on newer versions to read v1 events seamlessly, and
 * v1 consumers to ignore unknown extra fields from v2 events.
 */
export class EventUpcasterRegistry {
  private readonly upcasters = new Map<string, UpcasterFn>();

  register(eventType: string, fromVersion: number, upcaster: UpcasterFn): void {
    this.upcasters.set(`${eventType}@v${fromVersion}`, upcaster);
  }

  upcastTo(envelope: EventEnvelope, targetVersion: number): EventEnvelope {
    let currentVersion = envelope.schemaVersion;
    let payload: Record<string, unknown> = { ...envelope.payload };

    while (currentVersion < targetVersion) {
      const fn = this.upcasters.get(`${envelope.type}@v${currentVersion}`);
      if (!fn) {
        throw new Error(`No upcaster registered for ${envelope.type} from v${currentVersion} to v${currentVersion + 1}`);
      }
      payload = fn(payload);
      currentVersion += 1;
    }

    return {
      ...envelope,
      schemaVersion: currentVersion,
      payload,
    };
  }
}

export const sharedUpcasters = new EventUpcasterRegistry();

// Example built-in upcaster for Scenario 17:
// CandidateAdmitted / SeatAllocated v1 -> v2 (adds shiftLabel and seatCategory with safe defaults)
sharedUpcasters.register('allocation.seat_allocated', 1, (payload) => ({
  ...payload,
  shiftLabel: payload.shiftLabel ?? `SHIFT_${String(payload.shift ?? 1)}`,
  seatCategory: payload.seatCategory ?? (payload.requiresGroundFloor ? 'ACCESSIBLE_GROUND' : 'GENERAL'),
  schemaUpcastedFrom: 1,
}));

// Also register ResultPublished v1 -> v2 (adds revisionReason)
sharedUpcasters.register('results.published', 1, (payload) => ({
  ...payload,
  revisionReason: payload.revisionReason ?? 'Initial publication',
  schemaUpcastedFrom: 1,
}));
