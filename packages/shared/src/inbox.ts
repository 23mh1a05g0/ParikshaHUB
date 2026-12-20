import type { PgClient } from './db.js';
import type { EventEnvelope } from './envelope.js';

/**
 * Executes handler only once per (consumer, message_id) inside the caller's DB transaction.
 * Returns { processed: true } if handled now, or { processed: false } if it was a duplicate.
 */
export async function processIdempotent<T>(
  client: PgClient,
  schema: string,
  consumer: string,
  envelope: EventEnvelope,
  handler: () => Promise<T>
): Promise<{ processed: boolean; result?: T }> {
  const res = await client.query(
    `INSERT INTO ${schema}.inbox (consumer, message_id, event_type)
     VALUES ($1, $2, $3)
     ON CONFLICT (consumer, message_id) DO NOTHING
     RETURNING message_id`,
    [consumer, envelope.id, envelope.type]
  );

  if (res.rowCount === 0) {
    return { processed: false };
  }

  const result = await handler();
  return { processed: true, result };
}
