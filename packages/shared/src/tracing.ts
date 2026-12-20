import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export interface TraceContext {
  traceId: string;
  correlationId: string;
  causationId?: string;
  service: string;
  userId?: string;
  role?: string;
}

export const traceStorage = new AsyncLocalStorage<TraceContext>();

export function getTraceContext(): TraceContext {
  return (
    traceStorage.getStore() ?? {
      traceId: crypto.randomUUID(),
      correlationId: crypto.randomUUID(),
      service: 'unknown',
    }
  );
}

export function newTraceId(): string {
  return crypto.randomUUID();
}

export interface LogEntry {
  ts: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  service: string;
  msg: string;
  traceId?: string;
  correlationId?: string;
  causationId?: string;
  [key: string]: unknown;
}

export function createLogger(service: string, clockNowIso: () => string = () => new Date().toISOString()) {
  const emit = (level: LogEntry['level'], msg: string, fields: Record<string, unknown> = {}) => {
    const ctx = traceStorage.getStore();
    const entry: LogEntry = {
      ts: clockNowIso(),
      level,
      service,
      msg,
      ...(ctx ? { traceId: ctx.traceId, correlationId: ctx.correlationId, causationId: ctx.causationId } : {}),
      ...fields,
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  };

  return {
    debug: (msg: string, fields?: Record<string, unknown>) => emit('debug', msg, fields),
    info: (msg: string, fields?: Record<string, unknown>) => emit('info', msg, fields),
    warn: (msg: string, fields?: Record<string, unknown>) => emit('warn', msg, fields),
    error: (msg: string, fields?: Record<string, unknown>) => emit('error', msg, fields),
  };
}

export type Logger = ReturnType<typeof createLogger>;

export function tracingMiddleware(service: string, logger?: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const traceId = (req.header('x-trace-id') ?? crypto.randomUUID()).toString();
    const correlationId = (req.header('x-correlation-id') ?? traceId).toString();
    const causationId = req.header('x-causation-id')?.toString();

    res.setHeader('x-trace-id', traceId);
    res.setHeader('x-correlation-id', correlationId);

    const start = performance.now();
    const ctx: TraceContext = { traceId, correlationId, causationId, service };

    traceStorage.run(ctx, () => {
      res.on('finish', () => {
        if (req.path === '/health' || req.path === '/ready') return;
        logger?.info('http_request', {
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          durationMs: Math.round((performance.now() - start) * 100) / 100,
        });
      });
      next();
    });
  };
}

export function outgoingTraceHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const ctx = getTraceContext();
  return {
    'x-trace-id': ctx.traceId,
    'x-correlation-id': ctx.correlationId,
    ...(ctx.causationId ? { 'x-causation-id': ctx.causationId } : {}),
    ...extra,
  };
}
