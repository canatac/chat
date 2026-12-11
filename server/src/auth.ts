import { compareSync, hashSync } from 'bcryptjs';
import jwt from 'jsonwebtoken';

export interface TokenPayload {
  sub: number;
  name: string;
  version?: number;
  purpose?: 'session' | 'password-change';
}

export function hashPassword(password: string): string {
  return hashSync(password, 10);
}

export function verifyPassword(password: string, hash: string): boolean {
  return compareSync(password, hash);
}

export function signToken(user: { id: number; name: string; version?: number }, secret: string): string {
  return jwt.sign({ sub: user.id, name: user.name, version: user.version ?? 0, purpose: 'session' } satisfies TokenPayload, secret, { expiresIn: '30d', algorithm: 'HS256' });
}

export function signPasswordChangeToken(user: { id: number; login: string; session_version: number }, secret: string, expiresAt: number): string {
  return jwt.sign({ sub: user.id, name: user.login, version: user.session_version, purpose: 'password-change',
    exp: Math.floor(expiresAt / 1000) } satisfies TokenPayload & { exp: number }, secret, { algorithm: 'HS256' });
}

export function verifyToken(token: string, secret: string): TokenPayload {
  return jwt.verify(token, secret, { algorithms: ['HS256'] }) as unknown as TokenPayload;
}
