import { Problem, type ChatMessage } from '../shared/contracts.js';
import { chosenRuntime } from './runtime-components.js';
import type { Store } from './store.js';

// Keep the host transcript available to search, sync, export and recovery.
// Materialize the plugin's replay once, in the same transaction as its entry.
export function sessionLog(store: Store, session: string) {
  const project = store.db.prepare('SELECT project FROM sessions WHERE id=?').get(session)?.project;
  if (typeof project !== 'string') return;
  const provider = chosenRuntime(store, project, 'sessionLog');
  if (!provider) return;
  const { id, revision, invoke } = provider;
  return {
    append(message: ChatMessage) {
      const { parts, ...event } = message;
      const entry = invoke({
        phase: 'append', message: { ...event, parts: parts.map(({ name, type }) => ({ name, type })) },
      }, 2_500_000);
      const projection = invoke({ phase: 'read', entry }, 2_500_000);
      if (typeof projection !== 'string' || projection.length > 500_000 || projection.includes('\0')) {
        throw new Problem(422, 'runtime_failed', 'sessionLog');
      }
      store.db.prepare('INSERT INTO session_log_entries(message,plugin,revision,entry,projection) VALUES(?,?,?,?,?)')
        .run(message.id, id, revision, JSON.stringify(entry), projection);
    },
    replay() {
      const rows = store.db.prepare(`SELECT l.message,l.projection FROM messages m
        JOIN session_log_entries l ON l.message=m.id WHERE m.session=? AND l.plugin=? AND l.revision=?`)
        .all(session, id, revision);
      return new Map(rows.map(row => [String(row.message), String(row.projection)]));
    },
  };
}
