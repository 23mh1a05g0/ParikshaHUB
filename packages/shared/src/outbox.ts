import type { PgClient, PgPool } from './db.js';
import type { EventEnvelope } from './envelope.js';
import type { Logger } from './tracing.js';

/**
 * Inserts an event into the service's transactional outbox within the caller's DB transaction.
 * Guarantees state change and event publication are atomic (Pattern #2).
 */
export async function writeOutbox(
  client: PgClient,
  schema: string,
  envelope: EventEnvelope
): Promise<void> {
  await client.query(
    `INSERT INTO ${schema}.outbox
       (id, event_type, schema_version, producer, occurred_at, trace_id, causation_id, correlation_id, aggregate_type, aggregate_id, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
    [
      envelope.id,
      envelope.type,
      envelope.schemaVersion,
      envelope.producer ?? schema,
      envelope.occurredAt,
      envelope.traceId,
      envelope.causationId ?? null,
      envelope.correlationId,
      envelope.aggregateType ?? null,
      envelope.aggregateId ?? null,
      JSON.stringify(envelope.payload),
    ]
  );
}

/**
 * Appends an event into the global immutable event_bus.event_log (idempotent on event_id).
 */
export async function appendEventLog(client: PgClient, envelope: EventEnvelope): Promise<void> {
  await client.query(
    `INSERT INTO event_bus.event_log
       (event_id, event_type, schema_version, producer, occurred_at, trace_id, causation_id, correlation_id, aggregate_type, aggregate_id, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
     ON CONFLICT (event_id) DO NOTHING`,
    [
      envelope.id,
      envelope.type,
      envelope.schemaVersion,
      envelope.producer ?? 'unknown',
      envelope.occurredAt,
      envelope.traceId,
      envelope.causationId ?? null,
      envelope.correlationId,
      envelope.aggregateType ?? null,
      envelope.aggregateId ?? null,
      JSON.stringify(envelope.payload),
    ]
  );
}

export interface OutboxRelayOptions {
  pool: PgPool;
  schema: string;
  logger: Logger;
  publish: (envelope: EventEnvelope) => Promise<void>;
  batchSize?: number;
  pollIntervalMs?: number;
}

/**
 * Polls unpublished outbox rows with FOR UPDATE SKIP LOCKED (safe for multiple replicas),
 * appends to event_bus.event_log, calls publish(), and marks published_at.
 * At-least-once delivery: consumers MUST be idempotent.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(private readonly opts: OutboxRelayOptions) {}

  start(): void {
    this.stopped = false;
    const interval = this.opts.pollIntervalMs ?? 500;
    this.timer = setInterval(() => {
      void this.tick();
    }, interval);
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<number> {
    if (this.running || this.stopped) return 0;
    this.running = true;
    let publishedCount = 0;

    try {
      const client = await this.opts.pool.connect();
      try {
        await client.query('BEGIN');
        const batchSize = this.opts.batchSize ?? 50;
        const { rows } = await client.query<{
          id: string;
          event_type: string;
          schema_version: number;
          producer: string;
          occurred_at: Date;
          trace_id: string;
          causation_id: string | null;
          correlation_id: string;
          aggregate_type: string | null;
          aggregate_id: string | null;
          payload: Record<string, unknown>;
        }>(
          `SELECT id, event_type, schema_version, producer, occurred_at, trace_id,
                  causation_id, correlation_id, aggregate_type, aggregate_id, payload
           FROM ${this.opts.schema}.outbox
           WHERE published_at IS NULL
           ORDER BY created_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED`,
          [batchSize]
        );

        for (const row of rows) {
          const envelope: EventEnvelope = {
            id: row.id,
            type: row.event_type,
            schemaVersion: row.schema_version,
            producer: row.producer,
            occurredAt: new Date(row.occurred_at).toISOString(),
            traceId: row.trace_id,
            causationId: row.causation_id,
            correlationId: row.correlation_id,
            aggregateType: row.aggregate_type ?? undefined,
            aggregateId: row.aggregate_id ?? undefined,
            payload: row.payload,
          };

          try {
            await appendEventLog(client, envelope);
            await this.opts.publish(envelope);
            await client.query(
              `UPDATE ${this.opts.schema}.outbox SET published_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
              [row.id]
            );
            publishedCount += 1;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await client.query(
              `UPDATE ${this.opts.schema}.outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1`,
              [row.id, msg]
            );
            this.opts.logger.warn('outbox_publish_failed', {
              schema: this.opts.schema,
              eventId: row.id,
              eventType: row.event_type,
              error: msg,
            });
          }
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      this.opts.logger.error('outbox_tick_error', {
        schema: this.opts.schema,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.running = false;
    }

    return publishedCount;
  }
}
