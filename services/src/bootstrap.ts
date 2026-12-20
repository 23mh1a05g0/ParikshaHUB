import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import {
  AppError,
  MutableClock,
  OutboxRelay,
  QUEUE_NAMES,
  createClockRouter,
  createLogger,
  createPool,
  createQueue,
  createRedis,
  ensureServiceTables,
  loadConfig,
  tracingMiddleware,
  waitForDb,
  type AppConfig,
  type EventEnvelope,
  type Logger,
  type PgPool,
} from '@parikshahub/shared';
import type { Redis } from 'ioredis';

export interface ServiceContext {
  name: string;
  schema?: string;
  app: Express;
  config: AppConfig;
  clock: MutableClock;
  logger: Logger;
  pool: PgPool;
  redis: Redis;
  publishEvent: (envelope: EventEnvelope) => Promise<void>;
  relay?: OutboxRelay;
}

export async function createService(name: string, schema?: string): Promise<ServiceContext> {
  const config = loadConfig();
  const clock = new MutableClock();
  const logger = createLogger(name, () => clock.nowIso());
  const pool = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const domainQueue = createQueue<EventEnvelope>(QUEUE_NAMES.DOMAIN_EVENTS, redis);

  await waitForDb(pool);
  if (schema) {
    await ensureServiceTables(pool, schema);
  }

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(tracingMiddleware(name, logger));
  app.use(createClockRouter(clock, config.clockControlEnabled));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: name, clock: clock.state() });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, service: name });
    } catch (err) {
      res.status(503).json({ ok: false, error: String(err) });
    }
  });

  const publishEvent = async (envelope: EventEnvelope) => {
    await domainQueue.add(envelope.type, envelope, {
      jobId: envelope.id,
      removeOnComplete: { count: 2000 },
    });
  };

  let relay: OutboxRelay | undefined;
  if (schema) {
    relay = new OutboxRelay({
      pool,
      schema,
      logger,
      publish: publishEvent,
      pollIntervalMs: 500,
    });
    relay.start();
  }

  return { name, schema, app, config, clock, logger, pool, redis, publishEvent, relay };
}

export function attachErrorHandler(app: Express, logger: Logger): void {
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ error: err.code, message: err.message, details: err.details });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error('unhandled_error', { error: message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message });
  });
}

export function startService(ctx: ServiceContext, port: number): void {
  attachErrorHandler(ctx.app, ctx.logger);
  const server = ctx.app.listen(port, () => {
    ctx.logger.info('service_started', { port, schema: ctx.schema });
  });

  const shutdown = async () => {
    ctx.logger.info('service_shutting_down');
    ctx.relay?.stop();
    server.close();
    await ctx.pool.end().catch(() => {});
    ctx.redis.disconnect();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
