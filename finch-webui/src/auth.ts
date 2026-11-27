import * as crypto from 'node:crypto';
import type * as finch from 'finch';

export const PASSWORD_SECRET_KEY = 'webui.password';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const HASH_LENGTH = 64;

interface PasswordRecord {
  readonly version: 1;
  readonly salt: string;
  readonly hash: string;
}

export interface BrowserSession {
  readonly id: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
  lastSeenAt: number;
}

function deriveHash(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, HASH_LENGTH, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });
}

function parseRecord(raw: string | undefined): PasswordRecord | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<PasswordRecord>;
    if (parsed.version !== 1 || typeof parsed.salt !== 'string' || typeof parsed.hash !== 'string') return undefined;
    return { version: 1, salt: parsed.salt, hash: parsed.hash };
  } catch {
    return undefined;
  }
}

/** Password hash and short-lived browser-session manager. Raw passwords never persist. */
export class WebUiAuth {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly secrets: finch.Secrets) {}

  async hasPassword(): Promise<boolean> {
    return !!parseRecord(await this.secrets.get(PASSWORD_SECRET_KEY));
  }

  async setPassword(password: string): Promise<void> {
    const salt = crypto.randomBytes(16);
    const hash = await deriveHash(password, salt);
    const record: PasswordRecord = {
      version: 1,
      salt: salt.toString('base64'),
      hash: hash.toString('base64'),
    };
    await this.secrets.set(PASSWORD_SECRET_KEY, JSON.stringify(record));
    this.clearSessions();
  }

  async verifyPassword(password: string): Promise<boolean> {
    const record = parseRecord(await this.secrets.get(PASSWORD_SECRET_KEY));
    if (!record) return false;
    const expected = Buffer.from(record.hash, 'base64');
    const actual = await deriveHash(password, Buffer.from(record.salt, 'base64'));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  isRateLimited(clientKey: string): boolean {
    const now = Date.now();
    const active = (this.attempts.get(clientKey) ?? []).filter((at) => now - at < LOGIN_WINDOW_MS);
    this.attempts.set(clientKey, active);
    return active.length >= MAX_LOGIN_ATTEMPTS;
  }

  recordFailedLogin(clientKey: string): void {
    const now = Date.now();
    const active = (this.attempts.get(clientKey) ?? []).filter((at) => now - at < LOGIN_WINDOW_MS);
    active.push(now);
    this.attempts.set(clientKey, active);
  }

  recordSuccessfulLogin(clientKey: string): void {
    this.attempts.delete(clientKey);
  }

  createSession(): BrowserSession {
    this.sweepSessions();
    const now = Date.now();
    const session: BrowserSession = {
      id: crypto.randomBytes(32).toString('base64url'),
      csrfToken: crypto.randomBytes(24).toString('base64url'),
      expiresAt: now + SESSION_TTL_MS,
      lastSeenAt: now,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  getSession(id: string | undefined): BrowserSession | undefined {
    if (!id) return undefined;
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id);
      return undefined;
    }
    session.lastSeenAt = Date.now();
    return session;
  }

  validateCsrf(session: BrowserSession, token: string | undefined): boolean {
    if (!token || token.length !== session.csrfToken.length) return false;
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(session.csrfToken));
  }

  clearSessions(): void {
    this.sessions.clear();
  }

  activeSessionCount(): number {
    this.sweepSessions();
    return this.sessions.size;
  }

  private sweepSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}
