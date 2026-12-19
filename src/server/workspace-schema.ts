import type { DatabaseSync } from 'node:sqlite';
import { prepareHistorySearch } from './history.js';

export const workspaceSchemaVersion = 13;

// Databases created before versioning may contain any earlier additive schema.
function legacySchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, root TEXT UNIQUE, name TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), title TEXT NOT NULL, main INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS main_session ON sessions(project) WHERE main=1;
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id) ON DELETE CASCADE, role TEXT, text TEXT, parts TEXT NOT NULL DEFAULT '[]', created INTEGER, input INTEGER, output INTEGER, cost REAL);
  CREATE INDEX IF NOT EXISTS history ON messages(session, created);
  CREATE TABLE IF NOT EXISTS live_links (
  session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  thread TEXT NOT NULL,base TEXT NOT NULL,account TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,
  ready INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT 0,
  last_synced INTEGER,last_attempt INTEGER,error TEXT,has_more INTEGER NOT NULL DEFAULT 0,UNIQUE(base,account,thread)
  );
  CREATE TABLE IF NOT EXISTS live_positions (
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,origin TEXT NOT NULL,thread TEXT NOT NULL,
  seq INTEGER NOT NULL,PRIMARY KEY(session,origin),UNIQUE(session,thread,seq)
  );
  CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id) ON DELETE CASCADE, text TEXT, done INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS edits (id TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id) ON DELETE CASCADE, path TEXT, before TEXT, after TEXT, status TEXT NOT NULL DEFAULT 'pending');
  CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id) ON DELETE CASCADE, tasks TEXT, status TEXT NOT NULL DEFAULT 'pending');
  CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), title TEXT NOT NULL, due INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS scheduled_messages (
  id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  due INTEGER NOT NULL, text TEXT NOT NULL, locale TEXT NOT NULL, provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', started INTEGER, attempt TEXT, error TEXT
  );
  CREATE INDEX IF NOT EXISTS schedules_by_due ON scheduled_messages(status,due);
  CREATE INDEX IF NOT EXISTS schedules_by_session ON scheduled_messages(session);
  CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), name TEXT, body TEXT, source TEXT, UNIQUE(project,source));
  CREATE TABLE IF NOT EXISTS plugins (
  project TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
  manifest TEXT NOT NULL, enabled INTEGER NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(project,id)
  );
  CREATE TABLE IF NOT EXISTS plugin_catalog_origins (
  project TEXT NOT NULL, id TEXT NOT NULL, source TEXT NOT NULL, sha256 TEXT NOT NULL,
  PRIMARY KEY(project,id), FOREIGN KEY(project,id) REFERENCES plugins(project,id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS plugin_catalog_manifest_changed AFTER UPDATE OF manifest ON plugins
  WHEN NEW.manifest<>OLD.manifest BEGIN
    DELETE FROM plugin_catalog_origins WHERE project=OLD.project AND id=OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS plugin_calls (
  id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  plugin TEXT NOT NULL, name TEXT NOT NULL, tool TEXT NOT NULL, mode TEXT NOT NULL,
  args TEXT NOT NULL, files TEXT NOT NULL, revision TEXT NOT NULL,
  gateway_revision TEXT, gateway_target TEXT,
  status TEXT NOT NULL DEFAULT 'pending', output TEXT, error TEXT
  );
  CREATE INDEX IF NOT EXISTS calls_by_session ON plugin_calls(session);`);
  const add = (table: string, name: string, definition: string) => {
    if (db.prepare('PRAGMA table_info('+table+')').all().some(f=>f.name===name)) return false;
    db.exec('ALTER TABLE '+table+' ADD COLUMN '+name+' '+definition);
    return true;
  };
  add('messages','origin','TEXT');
  add('messages','model','TEXT');
  add('messages','duration','INTEGER');
  add('messages','context_usage','TEXT');
  add('sessions','task_current','TEXT');
  add('sessions','task_auto','INTEGER NOT NULL DEFAULT 0');
  add('sessions','pinned','INTEGER NOT NULL DEFAULT 0');
  add('tasks','revision','INTEGER NOT NULL DEFAULT 0');
  if (add('tasks','position','INTEGER NOT NULL DEFAULT 0')) db.exec('UPDATE tasks SET position=rowid');
  add('edits','message','TEXT REFERENCES messages(id) ON DELETE CASCADE');
  add('reminders','desktop_notified','INTEGER');
  for (const table of ['reminders','scheduled_messages']) {
    add(table,'repeat',"TEXT NOT NULL DEFAULT 'once'");
    add(table,'timezone',"TEXT NOT NULL DEFAULT 'UTC'");
    add(table,'anchor','INTEGER');
    add(table,'paused','INTEGER NOT NULL DEFAULT 0');
  }
  add('reminders','last_delivered','INTEGER');
  add('reminders','claim_started','INTEGER');
  add('scheduled_messages','queued_at','INTEGER');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schedule_runs (
      id TEXT PRIMARY KEY,
      schedule TEXT NOT NULL REFERENCES scheduled_messages(id) ON DELETE CASCADE,
      due INTEGER NOT NULL, started INTEGER NOT NULL, finished INTEGER,
      manual INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'running',
      error TEXT, message TEXT REFERENCES messages(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS schedule_runs_by_job ON schedule_runs(schedule,started);
    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      task TEXT REFERENCES tasks(id) ON DELETE SET NULL, text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'review', blocked INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_task_review ON task_runs(task) WHERE status='review' AND task IS NOT NULL;
    CREATE INDEX IF NOT EXISTS tasks_position ON tasks(session,position);
    CREATE INDEX IF NOT EXISTS edits_by_message ON edits(message);
    CREATE INDEX IF NOT EXISTS calls_by_message ON plugin_calls(message);`);
  prepareHistorySearch(db);

}

const migrations: Record<number, (db: DatabaseSync) => void> = {
  1: legacySchema,
  2: db => db.exec(`CREATE TABLE IF NOT EXISTS edit_batches (
    project TEXT PRIMARY KEY REFERENCES projects(id), id TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL, conflicts TEXT NOT NULL DEFAULT '[]'
  )`),
  3: db => {
    const existing=db.prepare('PRAGMA table_info(messages)').all();
    for(const name of ['cache_read','cache_write'])if(!existing.some(row=>row.name===name))db.exec('ALTER TABLE messages ADD COLUMN '+name+' INTEGER');
  },
  4: db => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS permission_rules (
        id TEXT PRIMARY KEY,
        core TEXT NOT NULL,
        project TEXT NOT NULL,
        plugin TEXT NOT NULL,
        tool TEXT NOT NULL,
        target TEXT NOT NULL,
        decision TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(core, project, plugin, tool, target)
      );
      CREATE TABLE IF NOT EXISTS permission_grants (
        id TEXT PRIMARY KEY,
        core TEXT NOT NULL,
        project TEXT NOT NULL,
        session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        plugin TEXT NOT NULL,
        tool TEXT NOT NULL,
        target TEXT NOT NULL,
        decision TEXT NOT NULL DEFAULT 'allow',
        source TEXT NOT NULL DEFAULT 'session',
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE(core, project, session, plugin, tool, target)
      );
      CREATE INDEX IF NOT EXISTS grants_by_session ON permission_grants(session);
      CREATE TABLE IF NOT EXISTS project_policy_reviews (
        project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        hash TEXT NOT NULL,
        status TEXT NOT NULL,
        rules TEXT NOT NULL,
        reviewed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS permission_audit (
        id TEXT PRIMARY KEY,
        core TEXT NOT NULL,
        project TEXT NOT NULL,
        session TEXT,
        plugin TEXT NOT NULL,
        tool TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        decision TEXT NOT NULL,
        effective_scope TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS audit_by_core_project ON permission_audit(core, project, created_at);
    `);
    const callCols = db.prepare('PRAGMA table_info(plugin_calls)').all();
    for (const [col, def] of [
      ['source', 'TEXT'],
      ['decision', 'TEXT'],
      ['effective_scope', 'TEXT'],
      ['expires_at', 'INTEGER'],
    ] as const) {
      if (!callCols.some(row => row.name === col)) db.exec('ALTER TABLE plugin_calls ADD COLUMN ' + col + ' ' + def);
    }
  },
  5: db => db.exec(`
    UPDATE permission_audit
    SET action='tool-decision', target='resource',
        effective_scope=CASE WHEN source='session' THEN 'session' ELSE 'project' END
  `),
  6: db => {
    const columns = db.prepare('PRAGMA table_info(permission_grants)').all();
    for (const name of ['plugin_revision', 'gateway_revision']) {
      if (!columns.some(row => row.name === name)) {
        db.exec("ALTER TABLE permission_grants ADD COLUMN " + name + " TEXT NOT NULL DEFAULT ''");
      }
    }
    // Old grants never recorded which code or gateway was approved.
    db.exec("DELETE FROM permission_grants WHERE plugin_revision=''");
  },
  7: db => {
    const columns = db.prepare('PRAGMA table_info(edits)').all();
    for (const name of ['before_mode', 'after_mode']) {
      if (!columns.some(row => row.name === name)) db.exec('ALTER TABLE edits ADD COLUMN ' + name + ' INTEGER');
    }
  },
  8: db => {
    if (!db.prepare('PRAGMA table_info(edits)').all().some(row => row.name === 'tool_call')) {
      db.exec('ALTER TABLE edits ADD COLUMN tool_call TEXT REFERENCES plugin_calls(id) ON DELETE SET NULL');
    }
    db.exec('CREATE INDEX IF NOT EXISTS edits_by_call ON edits(tool_call) WHERE tool_call IS NOT NULL');
  },
  9: db => {
    const columns = db.prepare('PRAGMA table_info(plugin_calls)').all();
    for (const name of ['runner_revision', 'runner_name']) {
      if (!columns.some(row => row.name === name)) db.exec('ALTER TABLE plugin_calls ADD COLUMN ' + name + ' TEXT');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS message_image_payloads (
      message TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      part INTEGER NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(message,part)
    )`);
  },
  10: db => {
    if (!db.prepare('PRAGMA table_info(messages)').all().some(row=>row.name==='prompt_context')) {
      db.exec('ALTER TABLE messages ADD COLUMN prompt_context TEXT');
    }
  },
  11: db => db.exec(`CREATE TABLE IF NOT EXISTS session_log_entries (
    message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    plugin TEXT NOT NULL, revision TEXT NOT NULL, entry TEXT NOT NULL, projection TEXT NOT NULL
  )`),
  12: db => db.exec(`CREATE TABLE IF NOT EXISTS agent_steps (
    message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    run TEXT NOT NULL, step INTEGER NOT NULL, context TEXT, UNIQUE(run,step)
  );
  CREATE TABLE IF NOT EXISTS native_calls (
    request TEXT PRIMARY KEY REFERENCES plugin_calls(id) ON DELETE CASCADE,
    run TEXT NOT NULL, remote_id TEXT NOT NULL, name TEXT NOT NULL, provider TEXT NOT NULL,
    UNIQUE(run,remote_id)
  );
  CREATE INDEX IF NOT EXISTS calls_by_status ON plugin_calls(session,mode,status)`),
  13: db => db.exec(`CREATE TABLE IF NOT EXISTS command_transcripts (
    request TEXT PRIMARY KEY REFERENCES plugin_calls(id) ON DELETE CASCADE, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS command_jobs (
    request TEXT PRIMARY KEY REFERENCES plugin_calls(id) ON DELETE CASCADE, started INTEGER NOT NULL, finished INTEGER
  );
  CREATE TABLE IF NOT EXISTS agent_controls (
    session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, read_only INTEGER NOT NULL DEFAULT 0,
    step_limit INTEGER NOT NULL DEFAULT 0, token_limit INTEGER NOT NULL DEFAULT 0, cost_limit REAL NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    goal TEXT NOT NULL, status TEXT NOT NULL, step_limit INTEGER NOT NULL, token_limit INTEGER NOT NULL, cost_limit REAL NOT NULL,
    started INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_runs_by_session ON agent_runs(session,started);
  CREATE TABLE IF NOT EXISTS agent_inputs (
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    run TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_inputs_by_session ON agent_inputs(session);
  CREATE TABLE IF NOT EXISTS session_forks (
    session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    parent TEXT REFERENCES sessions(id) ON DELETE SET NULL, message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS investigations (
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    child TEXT UNIQUE NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, question TEXT NOT NULL,
    evidence TEXT NOT NULL, status TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER, error TEXT,
    message TEXT REFERENCES messages(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS investigations_in_session ON investigations(session,status);
  CREATE TABLE IF NOT EXISTS hook_events (
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, session TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    created INTEGER NOT NULL, provider TEXT NOT NULL, event TEXT NOT NULL, decision TEXT NOT NULL, note TEXT
  );
  CREATE INDEX IF NOT EXISTS hooks_in_project ON hook_events(project);
  CREATE TABLE IF NOT EXISTS managed_worktrees (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    root TEXT UNIQUE NOT NULL, branch TEXT NOT NULL, base TEXT NOT NULL, parent_branch TEXT NOT NULL, git_dir TEXT NOT NULL
  );
  `),
};

export function workspaceSchema(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version);
}

export function verifyDatabase(db: DatabaseSync) {
  const result = db.prepare('PRAGMA quick_check(1)').get();
  if (result?.quick_check !== 'ok') throw Error('Workspace database failed its integrity check.');
}

export function migrateWorkspace(db: DatabaseSync, before: number) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (workspaceSchema(db)!==before) throw Error('Workspace schema changed during backup.');
    for (let next=before+1;next<=workspaceSchemaVersion;next++) {
      migrations[next](db);
      db.exec('PRAGMA user_version='+next);
    }
    verifyDatabase(db);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Workspace migration left invalid relationships.');
    db.exec('COMMIT');
  } catch(error) {
    if(db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }
}
