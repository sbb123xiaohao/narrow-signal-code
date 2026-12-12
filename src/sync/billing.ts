import { Problem, nonempty, str } from '../shared/contracts.js';
import type { DatabaseSync } from 'node:sqlite';
import type { SyncSubscription } from '../shared/subscription.js';

type Plan = { id:string; name:string; price:number; currency:string; backup_limit:number; active:number };
type Subscription = { plan:string; expires:number; name:string; price:number; currency:string; backup_limit:number };
const defaultBackupLimit = 100;

export function initializeBilling(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_plans (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, currency TEXT NOT NULL,
      backup_limit INTEGER NOT NULL, active INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL REFERENCES billing_plans(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stripe_memberships (
      user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL REFERENCES billing_plans(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS billing_events (
      id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, reference TEXT, amount INTEGER, currency TEXT, note TEXT NOT NULL, created INTEGER NOT NULL,
      UNIQUE(user, reference)
    );
    CREATE INDEX IF NOT EXISTS billing_events_user ON billing_events(user,id);
  `);
}

export function billingTransaction<T>(db: DatabaseSync, run: () => T) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function subscription(db: DatabaseSync, user: string): SyncSubscription {
  const row = db.prepare(`SELECT s.plan,s.expires,p.name,p.price,p.currency,p.backup_limit
    FROM (SELECT * FROM subscriptions WHERE user=? UNION ALL SELECT * FROM stripe_memberships WHERE user=?) s
    JOIN billing_plans p ON p.id=s.plan ORDER BY s.expires>? DESC,p.backup_limit DESC,s.expires DESC LIMIT 1`)
    .get(user,user,Date.now()) as Subscription | undefined;
  const active = Boolean(row && row.expires > Date.now());
  return { membership: row ? { plan:row.plan, name:row.name, expires:row.expires, active } : null,
    backupLimit: active ? row!.backup_limit : defaultBackupLimit };
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Problem(400, 'invalid_input');
  return value;
}
function currency(value: unknown) {
  const code = nonempty(value, 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || !Intl.supportedValuesOf('currency').includes(code)) throw new Problem(400, 'invalid_input');
  return code;
}

export function adminBilling(db: DatabaseSync, action: string, b: Record<string, unknown>) {
  if (action === 'overview') return {
    plans: db.prepare('SELECT * FROM billing_plans ORDER BY active DESC,name,id').all(),
    active: db.prepare('SELECT count(*) AS n FROM (SELECT user FROM subscriptions WHERE expires>? UNION SELECT user FROM stripe_memberships WHERE expires>?)').get(Date.now(),Date.now())?.n,
    ledger: db.prepare(`SELECT currency,sum(CASE kind WHEN 'payment' THEN amount ELSE -amount END) AS net
      FROM billing_events WHERE kind IN ('payment','refund') GROUP BY currency ORDER BY currency`).all(),
  };
  if (action === 'users') {
    const search = str(b.search ?? '', 120).trim().toLowerCase();
    const offset = integer(b.offset ?? 0, 0, 1_000_000);
    const matches = db.prepare(`SELECT u.id,u.email,s.plan,s.expires,p.name AS plan_name,
      (SELECT count(*) FROM backups WHERE user=u.id) AS backups
      FROM users u LEFT JOIN subscriptions s ON s.user=u.id LEFT JOIN billing_plans p ON p.id=s.plan
      WHERE instr(lower(u.email),?)>0 ORDER BY u.email LIMIT 51 OFFSET ?`).all(search, offset);
    return { users: matches.slice(0,50), next: matches.length>50 ? offset+50 : null };
  }
  if (action === 'plan') {
    const id = nonempty(b.id, 40), name = nonempty(b.name, 80), code = currency(b.currency);
    if (!/^[a-z][a-z0-9_-]*$/.test(id) || typeof b.active !== 'boolean') throw new Problem(400, 'invalid_input');
    const price = integer(b.price, 0, 100_000_000), limit = integer(b.backupLimit, 0, 1_000);
    db.prepare(`INSERT INTO billing_plans(id,name,price,currency,backup_limit,active) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,price=excluded.price,currency=excluded.currency,
        backup_limit=excluded.backup_limit,active=excluded.active`).run(id,name,price,code,limit,Number(b.active));
    return { id };
  }
  if (action !== 'subscription' && action !== 'record' && action !== 'ledger') throw new Problem(404, 'missing');
  const user = nonempty(b.user, 80);
  if (!db.prepare('SELECT id FROM users WHERE id=?').get(user)) throw new Problem(404, 'missing');
  if (action === 'ledger') {
    const before = integer(b.before ?? Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
    const events = db.prepare(`SELECT id,kind,reference,amount,currency,note,created FROM billing_events
      WHERE user=? AND id<? ORDER BY id DESC LIMIT 51`).all(user,before);
    return { events:events.slice(0,50), next:events.length>50 ? events[49].id : null };
  }
  return billingTransaction(db, () => {
    if (action === 'record') {
      const kind = b.kind;
      if (kind !== 'payment' && kind !== 'refund') throw new Problem(400, 'invalid_input');
      const reference = nonempty(b.reference, 120), note = str(b.note ?? '', 300), code = currency(b.currency);
      const value = integer(b.amount, 1, 1_000_000_000);
      const old = db.prepare('SELECT id,kind,amount,currency,note FROM billing_events WHERE user=? AND reference=?').get(user,reference);
      if (old) {
        if (old.kind !== kind || old.amount !== value || old.currency !== code || old.note !== note) throw new Problem(409, 'billing_reference');
        return { id:old.id };
      }
      const inserted = db.prepare(`INSERT INTO billing_events(user,kind,reference,amount,currency,note,created)
        VALUES(?,?,?,?,?,?,?)`).run(user,kind,reference,value,code,note,Date.now());
      return { id:Number(inserted.lastInsertRowid) };
    }
    const now = Date.now(), current = db.prepare('SELECT plan,expires FROM subscriptions WHERE user=?').get(user);
    if (b.plan === null) {
      if (current) {
        db.prepare('DELETE FROM subscriptions WHERE user=?').run(user);
        db.prepare("INSERT INTO billing_events(user,kind,note,created) VALUES(?,'revoke',?,?)").run(user,current.plan,now);
      }
    } else {
      const id = nonempty(b.plan, 40), expires = integer(b.expires, now + 1, now + 10 * 366 * 86_400_000);
      const plan = db.prepare('SELECT * FROM billing_plans WHERE id=?').get(id) as Plan | undefined;
      if (!plan?.active) throw new Problem(400, 'billing_plan');
      if (current?.plan !== id || current.expires !== expires) {
        db.prepare(`INSERT INTO subscriptions(user,plan,expires) VALUES(?,?,?)
          ON CONFLICT(user) DO UPDATE SET plan=excluded.plan,expires=excluded.expires`).run(user,id,expires);
        db.prepare("INSERT INTO billing_events(user,kind,note,created) VALUES(?,'assign',?,?)")
          .run(user,plan.name+' · '+new Date(expires).toISOString(),now);
      }
    }
    return subscription(db,user);
  });
}
