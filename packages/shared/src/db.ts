import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

const { Pool } = pg;

export type PgPool = pg.Pool;
export type PgClient = pg.PoolClient;

export function createPool(connectionString: string, max = 15): PgPool {
  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDrizzle(pool: PgPool) {
  return drizzle(pool);
}

/**
 * Executes a callback inside a single PostgreSQL transaction.
 */
export async function withTransaction<T>(
  pool: PgPool,
  fn: (client: PgClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Ensures the given schema has its standard transactional outbox and idempotent inbox tables.
 */
export async function ensureServiceTables(pool: PgPool, schema: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`Invalid schema name: ${schema}`);
  }
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.outbox (
      id              UUID PRIMARY KEY,
      event_type      TEXT NOT NULL,
      schema_version  INTEGER NOT NULL DEFAULT 1,
      producer        TEXT NOT NULL,
      occurred_at     TIMESTAMPTZ NOT NULL,
      trace_id        TEXT NOT NULL,
      causation_id    TEXT,
      correlation_id  TEXT NOT NULL,
      aggregate_type  TEXT,
      aggregate_id    TEXT,
      payload         JSONB NOT NULL,
      published_at    TIMESTAMPTZ,
      attempts        INTEGER NOT NULL DEFAULT 0,
      last_error      TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_${schema}_outbox_unpublished
      ON ${schema}.outbox (created_at ASC)
      WHERE published_at IS NULL;

    CREATE TABLE IF NOT EXISTS ${schema}.inbox (
      consumer      TEXT NOT NULL,
      message_id    UUID NOT NULL,
      event_type    TEXT NOT NULL,
      processed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (consumer, message_id)
    );
  `);
}

export async function waitForDb(pool: PgPool, retries = 20, delayMs = 1000): Promise<void> {
  for (let i = 0; i < retries; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}
