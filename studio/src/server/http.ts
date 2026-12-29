// Shared HTTP plumbing: typed context, security headers, session loading, CSRF and permission guards.
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import type { DB } from './db/client.ts';
import type { Config } from './config.ts';
import { SESSION_COOKIE, validateSession } from './auth/session.ts';
import { can, type Permission, type Role } from './rbac.ts';
import type { Publisher } from './modules/publish/service.ts';

export type SessionUser = { id: string; email: string; name: string; role: Role };
export type Env = {
  Variables: {
    db: DB; cfg: Config; publisher: Publisher;
    user: SessionUser | null; sessionId: string | null; csrf: string | null;
  };
};

/** A loggable copy of a server error with the query's parameters removed (they can hold personal data). */
export function redactQueryError(err: unknown) {
  if (!(err instanceof Error) || !('params' in err)) return err;
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  const e = new Error(err.message.replace(/\nparams: [\s\S]*$/, '\nparams: [redacted]'));
  e.name = err.name; e.stack = `${e.name}: ${e.message}\n${(err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n')}`;
  return cause ? Object.assign(e, { cause: { code: cause.code, message: cause.message } }) : e;
}

/** The visitor's address. Studio runs behind one proxy (Caddy), which appends the address it saw to X-Forwarded-For:
 *  that last entry is the one to trust. Earlier entries are whatever the client sent and can be forged (audit S-09). */
export const clientIp = (c: Context) =>
  c.req.header('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean).at(-1) || (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress || null;

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('X-Frame-Options', 'SAMEORIGIN');
  // Studio's own screens may use the camera (check-in scans QR codes at the door); public pages and previews may not
  const own = /^\/studio(\/|$)/.test(c.req.path) && !/^\/studio\/(site|preview|media-file|api)\//.test(c.req.path);
  c.header('Permissions-Policy', `camera=(${own ? 'self' : ''}), microphone=(), geolocation=()`);
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  if (c.req.url.startsWith('https://')) c.header('Strict-Transport-Security', 'max-age=31536000');
  if (!c.res.headers.has('Content-Security-Policy')) {
    c.header('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
      "font-src 'self' https://fonts.gstatic.com; script-src 'self'; frame-src 'self'; frame-ancestors 'self'; " +
      "form-action 'self'; base-uri 'self'; object-src 'none'");
  }
};

/** Loads the session (if any) for every request. */
export const loadSession: MiddlewareHandler<Env> = async (c, next) => {
  const s = await validateSession(c.var.db, getCookie(c, SESSION_COOKIE));
  c.set('user', s ? { id: s.user.id, email: s.user.email, name: s.user.name, role: s.user.role as Role } : null);
  c.set('sessionId', s?.sessionId ?? null);
  c.set('csrf', s?.csrf ?? null);
  await next();
};

/** Blocks cross-site writes: Origin must match the Studio origin and the X-CSRF-Token header must match the session. */
export const csrfGuard: MiddlewareHandler<Env> = async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const origin = c.req.header('origin');
  if (origin && origin !== c.var.cfg.origin) throw new HTTPException(403, { message: 'Cross-origin request blocked.' });
  if (c.var.sessionId) {
    if (c.req.header('x-csrf-token') !== c.var.csrf) throw new HTTPException(403, { message: 'Invalid or missing CSRF token.' });
  }
  await next();
};

export function requireUser(c: Context<Env>): SessionUser {
  const u = c.var.user;
  if (!u) throw new HTTPException(401, { message: 'Please sign in.' });
  return u;
}

export function requirePerm(c: Context<Env>, perm: Permission): SessionUser {
  const u = requireUser(c);
  if (!can(u.role, perm)) throw new HTTPException(403, { message: `Your role cannot do this (${perm}).` });
  return u;
}

export const perm = (p: Permission): MiddlewareHandler<Env> => async (c, next) => { requirePerm(c, p); await next(); };

export class AppError extends Error {
  constructor(public status: 400 | 404 | 409 | 422 | 429 | 503, message: string, public details?: unknown) { super(message); }
}
