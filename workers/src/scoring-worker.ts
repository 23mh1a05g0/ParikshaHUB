import {
  QUEUE_NAMES,
  createLogger,
  createPool,
  createRedis,
  createResilientWorker,
  loadConfig,
  scoreAnswers,
  waitForDb,
  type KeyItem,
} from '@parikshahub/shared';

/**
 * Scoring & Rescoring Worker (scalable with `docker compose up --scale worker-scoring=N`)
 * Idempotent via DB PK (sheet_id, key_version): safe under mid-run kill (Scenario 11).
 */
async function main() {
  const config = loadConfig();
  const logger = createLogger('worker-scoring');
  const pool = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  await waitForDb(pool);

  const processor = async (job: {
    id?: string;
    data: {
      sheetId: string;
      candidateId: string;
      dob: string;
      shift: 1 | 2 | 3;
      sheetImageHash: string;
      keyVersion: number;
      responses: Record<string, string>;
    };
  }) => {
    const d = job.data;
    const keyRes = await pool.query<{ items: KeyItem[] }>(
      `SELECT items FROM scoring.answer_keys WHERE key_version = $1 AND shift = $2`,
      [d.keyVersion, d.shift]
    );
    const items = keyRes.rows[0]?.items;
    if (!items) throw new Error(`Missing key v${d.keyVersion} for shift ${d.shift}`);

    const scored = scoreAnswers(d.responses, items);
    await pool.query(
      `INSERT INTO scoring.scores
         (sheet_id, candidate_id, dob, shift, sheet_image_hash, key_version, raw_marks, correct_count, wrong_count, blank_count, dropped_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (sheet_id, key_version) DO NOTHING`,
      [
        d.sheetId, d.candidateId, d.dob, d.shift, d.sheetImageHash, d.keyVersion,
        scored.rawMarks, scored.correctCount, scored.wrongCount, scored.blankCount, scored.droppedCount,
      ]
    );
    return { sheetId: d.sheetId, keyVersion: d.keyVersion, rawMarks: scored.rawMarks };
  };

  const bulk = createResilientWorker({
    queueName: QUEUE_NAMES.SCORING_BULK,
    connection: redis,
    pool,
    logger,
    concurrency: 10,
    processor,
  });

  const rescore = createResilientWorker({
    queueName: QUEUE_NAMES.SCORING_RESCORE,
    connection: redis,
    pool,
    logger,
    concurrency: 10,
    processor,
  });

  logger.info('worker_scoring_started');

  const shutdown = async () => {
    logger.info('worker_scoring_shutting_down');
    await bulk.close();
    await rescore.close();
    await pool.end().catch(() => {});
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void main();
