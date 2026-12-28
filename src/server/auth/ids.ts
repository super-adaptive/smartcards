import { createHash } from 'node:crypto';
import type { Id } from '../../shared/types';

/** A user's stable id: the same person at the same issuer always gets the same id, on every backend. */
export function userIdFor(issuer: string, subject: string): Id {
  return `u-${createHash('sha256').update(`${issuer}\n${subject}`).digest('hex').slice(0, 32)}`;
}
