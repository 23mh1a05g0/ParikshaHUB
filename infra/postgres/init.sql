-- ParikshaHub PostgreSQL Initialization
-- Strictly one schema per service. No cross-service reads or foreign keys.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE SCHEMA IF NOT EXISTS event_bus;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS payments;
CREATE SCHEMA IF NOT EXISTS allocation;
CREATE SCHEMA IF NOT EXISTS admitcard;
CREATE SCHEMA IF NOT EXISTS scanning;
CREATE SCHEMA IF NOT EXISTS scoring;
CREATE SCHEMA IF NOT EXISTS results;
CREATE SCHEMA IF NOT EXISTS notifications;
CREATE SCHEMA IF NOT EXISTS department_gateway;

-- Immutable, append-only replayable event log (source of truth for read-model rebuilds & S18)
CREATE TABLE IF NOT EXISTS event_bus.event_log (
  seq            BIGSERIAL PRIMARY KEY,
  event_id       UUID NOT NULL UNIQUE,
  event_type     TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  producer       TEXT NOT NULL,
  occurred_at    TIMESTAMPTZ NOT NULL,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trace_id       TEXT NOT NULL,
  causation_id   TEXT,
  correlation_id TEXT NOT NULL,
  aggregate_type TEXT,
  aggregate_id   TEXT,
  payload        JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_log_type_seq ON event_bus.event_log (event_type, seq);
CREATE INDEX IF NOT EXISTS idx_event_log_trace ON event_bus.event_log (trace_id);
CREATE INDEX IF NOT EXISTS idx_event_log_corr ON event_bus.event_log (correlation_id);
CREATE INDEX IF NOT EXISTS idx_event_log_agg ON event_bus.event_log (aggregate_type, aggregate_id, seq);

-- Dead-letter event archive for observability and replay
CREATE TABLE IF NOT EXISTS event_bus.dead_letters (
  id             BIGSERIAL PRIMARY KEY,
  queue_name     TEXT NOT NULL,
  job_id         TEXT,
  event_id       TEXT,
  trace_id       TEXT,
  payload        JSONB NOT NULL,
  error_message  TEXT NOT NULL,
  attempts_made  INTEGER NOT NULL DEFAULT 0,
  failed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_dead_letters_queue ON event_bus.dead_letters (queue_name, failed_at DESC);
