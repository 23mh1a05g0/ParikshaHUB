import { Redis } from 'ioredis';
import { Queue, Worker, type JobsOptions, type Processor, type WorkerOptions } from 'bullmq';
import type { PgPool } from './db.js';
import type { Logger } from './tracing.js';

export const QUEUE_NAMES = {
  DOMAIN_EVENTS: 'domain-events',
  ALLOCATION_BULK: 'allocation-bulk',
  ADMITCARD_URGENT: 'admitcard-urgent',
  ADMITCARD_BULK: 'admitcard-bulk',
  SCAN_INGEST: 'scan-ingest',
  SCAN_DLQ: 'scan-dlq',
  SCORING_BULK: 'scoring-bulk',
  SCORING_RESCORE: 'scoring-rescore',
  NOTIFICATIONS_SMS: 'notifications-sms',
  NOTIFICATIONS_WHATSAPP: 'notifications-whatsapp',
  DEPT_WEBHOOK: 'dept-webhook',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export function createRedis(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

/**
 * Exponential backoff with jitter helper.
 */
export function backoffWithJitterMs(attempt: number, baseMs = 1000, maxMs = 60_000): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.random() * exp * 0.3;
  return Math.round(exp + jitter);
}

export function defaultJobOptions(attempts = 5, baseBackoffMs = 1000): JobsOptions {
  return {
    attempts,
    backoff: {
      type: 'exponential',
      delay: baseBackoffMs,
    },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  };
}

export function createQueue<T = unknown>(name: string, connection: Redis): Queue<T> {
  return new Queue<T>(name, {
    connection: connection as unknown as WorkerOptions['connection'],
    defaultJobOptions: defaultJobOptions(),
  });
}

export function createDlqName(queueName: string): string {
  return `${queueName}-dlq`;
}

export interface ResilientWorkerOptions<T> {
  queueName: string;
  connection: Redis;
  processor: Processor<T>;
  logger: Logger;
  pool?: PgPool;
  concurrency?: number;
  limiter?: { max: number; duration: number };
}

/**
 * Creates a BullMQ worker that automatically forwards exhausted jobs to a DLQ queue
 * and archives them in event_bus.dead_letters if a pg pool is provided.
 */
export function createResilientWorker<T>(opts: ResilientWorkerOptions<T>): {
  worker: Worker<T>;
  dlq: Queue;
  close: () => Promise<void>;
} {
  const dlq = createQueue(createDlqName(opts.queueName), opts.connection);

  const worker = new Worker<T>(opts.queueName, opts.processor, {
    connection: opts.connection as unknown as WorkerOptions['connection'],
    concurrency: opts.concurrency ?? 5,
    limiter: opts.limiter,
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    const exhausted = job.attemptsMade >= maxAttempts;

    opts.logger.warn(exhausted ? 'job_exhausted_to_dlq' : 'job_failed_will_retry', {
      queue: opts.queueName,
      jobId: job.id,
      attemptsMade: job.attemptsMade,
      maxAttempts,
      error: err.message,
    });

    if (exhausted) {
      await dlq.add(
        'dead-letter',
        {
          originalQueue: opts.queueName,
          originalJobId: job.id,
          data: job.data,
          error: err.message,
          attemptsMade: job.attemptsMade,
        },
        { removeOnComplete: false }
      );

      if (opts.pool) {
        try {
          const payload = (job.data ?? {}) as Record<string, unknown>;
          await opts.pool.query(
            `INSERT INTO event_bus.dead_letters (queue_name, job_id, event_id, trace_id, payload, error_message, attempts_made)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
            [
              opts.queueName,
              String(job.id ?? ''),
              typeof payload.id === 'string' ? payload.id : null,
              typeof payload.traceId === 'string' ? payload.traceId : null,
              JSON.stringify(job.data ?? {}),
              err.message,
              job.attemptsMade,
            ]
          );
        } catch (dbErr) {
          opts.logger.error('dlq_db_archive_failed', {
            error: dbErr instanceof Error ? dbErr.message : String(dbErr),
          });
        }
      }
    }
  });

  const close = async () => {
    await worker.close();
    await dlq.close();
  };

  return { worker, dlq, close };
}

/**
 * Simple in-memory / local token-bucket rate limiter for vendor back-pressure.
 */
export class TokenBucketLimiter {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    private readonly nowMs: () => number = () => Date.now()
  ) {
    this.tokens = capacity;
    this.lastRefillMs = nowMs();
  }

  private refill(): void {
    const now = this.nowMs();
    const elapsedSec = Math.max(0, (now - this.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
      this.lastRefillMs = now;
    }
  }

  tryAcquire(cost = 1): boolean {
    this.refill();
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }

  msUntilAvailable(cost = 1): number {
    this.refill();
    if (this.tokens >= cost) return 0;
    const needed = cost - this.tokens;
    return Math.ceil((needed / this.refillPerSec) * 1000);
  }
}
