import {
  QUEUE_NAMES,
  createLogger,
  createObjectStore,
  createPool,
  createRedis,
  createResilientWorker,
  loadConfig,
  waitForDb,
} from '@parikshahub/shared';

/**
 * Admit Card Worker (scalable with `docker compose up --scale worker-admitcard=N`)
 * Processes BOTH admitcard-urgent (high priority) and admitcard-bulk queues.
 * Idempotent: writing PDF to deterministic object key `cards/{candidateId}/v{version}.pdf`.
 */
async function main() {
  const config = loadConfig();
  const logger = createLogger('worker-admitcard');
  const pool = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const store = createObjectStore(config);

  await waitForDb(pool);
  await store.ensureBucket(config.s3BucketCards).catch((err) => {
    logger.warn('minio_bucket_init_skipped', { error: String(err) });
  });

  const handleJob = async (job: { id?: string; data: { cardId: string; candidateId: string; version: number; objectKey: string } }, lane: string) => {
    const { cardId, candidateId, version, objectKey } = job.data;
    const pdfPlaceholder = Buffer.from(
      `%PDF-1.4\n% ParikshaHub Admit Card\nCard: ${cardId}\nCandidate: ${candidateId}\nVersion: v${version}\nLane: ${lane}\n`
    );
    await store.putObject(config.s3BucketCards, objectKey, pdfPlaceholder, 'application/pdf').catch(() => {
      // If MinIO is temporarily unavailable, let BullMQ retry with backoff
      throw new Error(`Object storage write failed for ${objectKey}`);
    });
    logger.info('admitcard_rendered', { cardId, candidateId, version, lane, jobId: job.id });
    return { rendered: true, objectKey };
  };

  interface AdmitCardJob {
    cardId: string;
    candidateId: string;
    version: number;
    objectKey: string;
  }

  const urgent = createResilientWorker<AdmitCardJob>({
    queueName: QUEUE_NAMES.ADMITCARD_URGENT,
    connection: redis,
    pool,
    logger,
    concurrency: 10,
    processor: (job) => handleJob(job, 'URGENT'),
  });

  const bulk = createResilientWorker<AdmitCardJob>({
    queueName: QUEUE_NAMES.ADMITCARD_BULK,
    connection: redis,
    pool,
    logger,
    concurrency: 5,
    processor: (job) => handleJob(job, 'BULK'),
  });

  logger.info('worker_admitcard_started', { lanes: ['URGENT', 'BULK'] });

  const shutdown = async () => {
    logger.info('worker_admitcard_shutting_down');
    await urgent.close();
    await bulk.close();
    await pool.end().catch(() => {});
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void main();
