import { Router, type Request, type Response } from 'express';

/**
 * Injectable Clock service.
 * Domain code MUST call clock.now() / clock.nowIso() instead of Date.now() / new Date().
 * Supports freezing or offsetting time in non-production for testing deadlines and go-live minute.
 */
export interface Clock {
  now(): Date;
  nowMs(): number;
  nowIso(): string;
  setFixed(isoOrDate: Date | string): void;
  advanceMs(ms: number): void;
  setOffsetMs(offsetMs: number): void;
  reset(): void;
  state(): { mode: 'real' | 'fixed' | 'offset'; now: string; offsetMs: number };
}

export class MutableClock implements Clock {
  private fixedMs: number | null = null;
  private offsetMs = 0;

  nowMs(): number {
    if (this.fixedMs !== null) return this.fixedMs;
    return Date.now() + this.offsetMs;
  }

  now(): Date {
    return new Date(this.nowMs());
  }

  nowIso(): string {
    return this.now().toISOString();
  }

  setFixed(isoOrDate: Date | string): void {
    const ms = typeof isoOrDate === 'string' ? Date.parse(isoOrDate) : isoOrDate.getTime();
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid clock timestamp: ${String(isoOrDate)}`);
    }
    this.fixedMs = ms;
    this.offsetMs = 0;
  }

  advanceMs(ms: number): void {
    if (this.fixedMs !== null) {
      this.fixedMs += ms;
    } else {
      this.offsetMs += ms;
    }
  }

  setOffsetMs(offsetMs: number): void {
    this.fixedMs = null;
    this.offsetMs = offsetMs;
  }

  reset(): void {
    this.fixedMs = null;
    this.offsetMs = 0;
  }

  state(): { mode: 'real' | 'fixed' | 'offset'; now: string; offsetMs: number } {
    return {
      mode: this.fixedMs !== null ? 'fixed' : this.offsetMs !== 0 ? 'offset' : 'real',
      now: this.nowIso(),
      offsetMs: this.offsetMs,
    };
  }
}

export const defaultClock = new MutableClock();

/**
 * Mounts /_clock endpoints on a service when CLOCK_CONTROL_ENABLED=true.
 */
export function createClockRouter(clock: Clock, enabled: boolean): Router {
  const router = Router();

  router.get('/_clock', (_req: Request, res: Response) => {
    res.json(clock.state());
  });

  router.post('/_clock/set', (req: Request, res: Response) => {
    if (!enabled) {
      res.status(403).json({ error: 'Clock control disabled in this environment' });
      return;
    }
    const { now, offsetMs, advanceMs } = req.body as {
      now?: string;
      offsetMs?: number;
      advanceMs?: number;
    };
    if (typeof now === 'string') {
      clock.setFixed(now);
    } else if (typeof offsetMs === 'number') {
      clock.setOffsetMs(offsetMs);
    } else if (typeof advanceMs === 'number') {
      clock.advanceMs(advanceMs);
    } else {
      res.status(400).json({ error: 'Provide now (ISO string), offsetMs, or advanceMs' });
      return;
    }
    res.json(clock.state());
  });

  router.post('/_clock/reset', (_req: Request, res: Response) => {
    if (!enabled) {
      res.status(403).json({ error: 'Clock control disabled in this environment' });
      return;
    }
    clock.reset();
    res.json(clock.state());
  });

  return router;
}
