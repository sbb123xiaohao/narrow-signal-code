import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validId } from './live-messages.js';
import { Problem } from '../shared/contracts.js';

export const studioActions = new Set([
  'list', 'get', 'put', 'remove', 'subscription', 'live/list', 'live/info', 'live/create', 'live/delete', 'live/exchange',
]);

export function initializeStudioAccounts(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS studio_accounts(studio_id TEXT PRIMARY KEY, local_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE);');
}

export function studioAccount(db: DatabaseSync, externalId: string) {
  if (!validId(externalId)) throw new Problem(403, 'sync_auth');
  const query = db.prepare('SELECT u.id,u.email FROM studio_accounts a JOIN users u ON a.local_id=u.id WHERE a.studio_id=?');
  const existing = query.get(externalId);
  if (existing) return existing;
  db.exec('BEGIN IMMEDIATE');
  try {
    let account = query.get(externalId);
    if (!account) {
      const id = randomUUID();
      const email = 'studio-' + id + '@nuvora.invalid';
      const digest = randomBytes(16).toString('hex') + ':' + randomBytes(64).toString('hex');
      db.prepare('INSERT INTO users(id,email,pw,created) VALUES(?,?,?,?)').run(id, email, digest, Date.now());
      db.prepare('INSERT INTO studio_accounts VALUES(?,?)').run(externalId, id);
      account = { id, email };
    }
    db.exec('COMMIT');
    return account;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
