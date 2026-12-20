import express from 'express';
import { createLogger, sha256Hex, tracingMiddleware } from '@parikshahub/shared';

/**
 * Scanning Hub Simulator (port 4004)
 * Generates deterministic answer-sheet payloads (valid, unreadable, corrupt)
 * for resumable upload & duplicate batch scenarios (S7, S8, S16).
 */
const logger = createLogger('sim-scanning-hub');
const app = express();
app.use(express.json());
app.use(tracingMiddleware('sim-scanning-hub', logger));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'sim-scanning-hub' });
});

app.post('/generate-batch', (req, res) => {
  const {
    batchId,
    count = 10,
    unreadableCount = 0,
    corruptCount = 0,
    shift = 1,
    seed = 1,
  } = req.body as {
    batchId: string;
    count?: number;
    unreadableCount?: number;
    corruptCount?: number;
    shift?: 1 | 2 | 3;
    seed?: number;
  };

  const options = ['A', 'B', 'C', 'D', ''];
  const sheets = [];

  for (let i = 0; i < count; i++) {
    const isCorrupt = i < corruptCount;
    const isUnreadable = !isCorrupt && i < corruptCount + unreadableCount;
    const sheetId = `${batchId}-sheet-${i + 1}`;
    const responses: Record<string, string> = {};
    for (let q = 1; q <= 10; q++) {
      responses[String(q)] = options[(seed + i + q) % options.length]!;
    }
    const content = isCorrupt ? `CORRUPT_BYTES_${sheetId}` : JSON.stringify({ sheetId, responses });
    sheets.push({
      sheetId,
      candidateId: `cand-${seed}-${i + 1}`,
      shift,
      quality: isCorrupt ? 'CORRUPT' : isUnreadable ? 'UNREADABLE' : 'READABLE',
      imageBase64: Buffer.from(content).toString('base64'),
      imageSha256: sha256Hex(content),
      responses: isCorrupt || isUnreadable ? null : responses,
    });
  }

  const batchSha256 = sha256Hex(sheets.map((s) => s.imageSha256).join(':'));
  res.json({ batchId, batchSha256, sheets });
});

const port = Number(process.env.PORT ?? 4004);
app.listen(port, () => logger.info('sim_scanning_hub_started', { port }));
