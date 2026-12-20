import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { ForbiddenError, UnauthorizedError } from './errors.js';

export type UserRole =
  | 'candidate'
  | 'controller'
  | 'finance'
  | 'scanning-agency'
  | 'subject-expert'
  | 'department'
  | 'helpdesk'
  | 'admin';

export interface AuthClaims {
  sub: string; // userId / candidateId / deptId
  role: UserRole;
  email: string;
  name: string;
  iat: number;
  exp: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthClaims;
    }
  }
}

function b64urlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function b64urlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

/**
 * Minimal HS256 JWT implementation using Node's built-in crypto (zero extra dependency).
 */
export function signToken(
  claims: Omit<AuthClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds = 86_400,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64urlEncode(
    JSON.stringify({
      ...claims,
      iat: nowSec,
      exp: nowSec + ttlSeconds,
    })
  );
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): AuthClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new UnauthorizedError('Malformed token');
  const [header, payload, sig] = parts as [string, string, string];
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new UnauthorizedError('Invalid token signature');
  }

  const parsed = JSON.parse(b64urlDecode(payload)) as AuthClaims;
  if (parsed.exp < nowSec) throw new UnauthorizedError('Token expired');
  return parsed;
}

export function requireAuth(secret: string, nowSec: () => number = () => Math.floor(Date.now() / 1000)) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      next(new UnauthorizedError('Missing Bearer token'));
      return;
    }
    try {
      req.user = verifyToken(authHeader.slice(7), secret, nowSec());
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    if (!allowed.has(req.user.role) && req.user.role !== 'admin') {
      next(new ForbiddenError(`Role ${req.user.role} cannot access this resource`));
      return;
    }
    next();
  };
}

/**
 * Per-object ownership guard (Invariant 10):
 * Candidates may only access their own records; staff roles listed in bypassRoles may view.
 */
export function assertCandidateAccess(
  user: AuthClaims | undefined,
  targetCandidateId: string,
  bypassRoles: UserRole[] = ['admin', 'controller', 'helpdesk']
): void {
  if (!user) throw new UnauthorizedError();
  if (bypassRoles.includes(user.role)) return;
  if (user.role === 'candidate' && user.sub === targetCandidateId) return;
  throw new ForbiddenError('Cannot access another candidate’s data');
}

/**
 * Signs a QR verification payload for admit cards.
 */
export function signQrToken(
  payload: { cardId: string; candidateId: string; version: number },
  secret: string
): string {
  const body = b64urlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyQrToken(
  token: string,
  secret: string
): { cardId: string; candidateId: string; version: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  return JSON.parse(b64urlDecode(body)) as { cardId: string; candidateId: string; version: number };
}

/**
 * HMAC-SHA256 webhook signature for recruiting department feeds.
 * Headers: X-Pariksha-Signature (hex), X-Pariksha-Timestamp (ISO/unix), X-Pariksha-Seq
 */
export function signDepartmentWebhook(
  secret: string,
  timestamp: string,
  seq: number,
  rawBody: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${seq}.${rawBody}`)
    .digest('hex');
}

export function verifyDepartmentWebhook(
  secret: string,
  timestamp: string,
  seq: number,
  rawBody: string,
  signatureHex: string
): boolean {
  const expected = signDepartmentWebhook(secret, timestamp, seq, rawBody);
  const a = Buffer.from(signatureHex, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Password hashing using Node's built-in scrypt (zero extra dependency).
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}
