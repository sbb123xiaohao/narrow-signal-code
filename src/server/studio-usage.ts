import type { Core } from '../shared/contracts.js';
import type { Store } from './store.js';

export interface StudioUsageEvent {
  id: string;
  session: string;
  model: string;
  input: number | null;
  output: number | null;
  duration: number;
  kind: 'reply' | 'task' | 'scheduled';
}
export type StudioUsageRecorder = (event: StudioUsageEvent) => void;
const validEventId = (id: string) => /^[a-zA-Z0-9_-]{1,80}$/.test(id);
const count = (value: number | null) => value !== null && Number.isSafeInteger(value) && value >= 0 && value <= 2_000_000_000 ? value : null;

export class StudioUsage {
  private readonly store: Store;
  private readonly core: Core;

  constructor(store: Store, core: Core) {
    this.store = store;
    this.core = core;
    store.db.exec('CREATE TABLE IF NOT EXISTS studio_usage_outbox(base TEXT NOT NULL, account TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(base,account,id));');
  }

  enqueue(base: string, account: string, event: StudioUsageEvent) {
    const thread = this.store.db.prepare('SELECT thread FROM live_links WHERE session=? AND base=? AND account=? AND enabled=1')
      .get(event.session, base, account)?.thread;
    const session = typeof thread === 'string' && validEventId(thread) ? thread : event.session;
    const model = event.model.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 160);
    if (!validEventId(event.id) || !validEventId(session) || !model) return;
    const payload = {
      id: event.id, session, core: this.core, kind: event.kind, model,
      input: count(event.input), output: count(event.output), duration: event.duration,
    };
    this.store.db.prepare('INSERT OR IGNORE INTO studio_usage_outbox VALUES(?,?,?,?)')
      .run(base, account, event.id, JSON.stringify(payload));
  }

  async deliver(base: string, account: string, send: (events: StudioUsageEvent[]) => Promise<boolean>) {
    const rows = this.store.db.prepare('SELECT id,payload FROM studio_usage_outbox WHERE base=? AND account=? ORDER BY rowid LIMIT 100')
      .all(base, account);
    if (!rows.length || !await send(rows.map(row => JSON.parse(String(row.payload)) as StudioUsageEvent))) return;
    this.store.tx(() => {
      const remove = this.store.db.prepare('DELETE FROM studio_usage_outbox WHERE base=? AND account=? AND id=?');
      for (const { id } of rows) remove.run(base, account, id);
    });
  }
}
