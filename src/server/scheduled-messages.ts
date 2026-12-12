import { chosenRuntime } from './runtime-components.js';
import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str } from '../shared/contracts.js';
import type { Core, Provider, ScheduledMessage } from '../shared/contracts.js';
import { nextOccurrence } from '../shared/schedules.js';
import type { ScheduleRun, ScheduleTiming } from '../shared/schedules.js';
import { recordExchange } from './assistant.js';
import type { ScheduledRequest } from './assistant.js';
import { failure } from './net.js';
import { withProvider } from './providers.js';
import type { Result } from './providers.js';
import type { ChatGptPlan } from './chatgpt-plan.js';
import { resumeDue, timingFrom } from './schedule-timing.js';
import type { SessionRuns } from './session-runs.js';
import type { Store } from './store.js';
import type { StudioUsageRecorder } from './studio-usage.js';

interface ScheduleCore {
  runs: SessionRuns;
  store: Store;
  keys: ReadonlyMap<string, string>;
  sync?: { usageRecorder(): StudioUsageRecorder | undefined };
  scheduledReply(request: ScheduledRequest): Promise<Result>;
}

type Target = Pick<Provider, 'id' | 'name' | 'kind' | 'base' | 'model' | 'env' | 'planAccount'>;
type Job = ScheduleTiming & {
  id: string; session: string; project: string; text: string; provider: string; locale: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  error: string | null; attempt: string | null; paused: number; queued_at: number | null;
};

const pollInterval = 5_000;
const requestTimeout = 120_000;
const leaseDuration = 180_000;
const jobSelect = 'SELECT j.*,s.project FROM scheduled_messages j JOIN sessions s ON s.id=j.session';

function boundModel(store: Store, body: Record<string, unknown>): Target {
  const { active, providers } = store.settings();
  const provider = providers.find(item => item.id === active);
  if (!provider?.model) throw new Problem(400, 'model_required');
  if (body.provider !== provider.id || body.model !== provider.model || body.base !== provider.base)
    throw new Problem(409, 'schedule_model_changed');
  const { id, name, kind, base, model, env, planAccount } = provider;
  return { id, name, kind, base, model, env, ...(planAccount ? { planAccount } : {}) };
}

function findJob(store: Store, project: string, id: string) {
  const row = store.db.prepare(jobSelect + ' WHERE j.id=? AND s.project=?').get(id, project) as Job | undefined;
  if (!row) throw new Problem(404, 'missing');
  return row;
}

// Settle the run and advance the schedule inside the same transaction that saves its reply.
function finish(store: Store, job: Job, attempt: string | null, manual: boolean, error: string | null, message: string | null) {
  const now = Date.now();
  const status = error === null ? 'done' : 'failed';
  const repeated = job.repeat !== 'once';
  const due = repeated && !manual ? nextOccurrence(job, Math.max(job.due, now)) : job.due;
  store.db.prepare('UPDATE schedule_runs SET status=?,finished=?,error=?,message=? WHERE id=?')
    .run(status, now, error, message, attempt);
  store.db.prepare(`UPDATE scheduled_messages SET status=?,due=?,error=?,started=NULL,attempt=NULL,queued_at=NULL
    WHERE id=? AND attempt IS ?`).run(repeated ? 'pending' : status, due, error, job.id, attempt);
}

export class ScheduledMessages {
  private readonly cores: Record<Core, ScheduleCore>;
  private readonly chatGpt: ChatGptPlan;
  private timer?: ReturnType<typeof setInterval>;
  private readonly active: Partial<Record<Core, Promise<void>>> = {};
  private readonly requests = new Set<AbortController>();
  private stopped = false;

  constructor(cores: Record<Core, ScheduleCore>, chatGpt: ChatGptPlan) {
    this.cores = cores;
    this.chatGpt = chatGpt;
  }

  list(core: Core, project: string): ScheduledMessage[] {
    const rows = this.cores[core].store.db.prepare(`SELECT j.id,j.session,s.title AS sessionTitle,j.text,j.due,j.repeat,j.timezone,
      json_extract(j.provider,'$.name') AS providerName,json_extract(j.provider,'$.model') AS model,
      CASE WHEN j.paused=1 THEN 'paused' ELSE j.status END AS status,j.error,j.queued_at IS NOT NULL AS queued,
      m.id AS message,m.session AS resultSession
      FROM scheduled_messages j JOIN sessions s ON s.id=j.session
      LEFT JOIN messages m ON m.id=coalesce(
        (SELECT r.message FROM schedule_runs r WHERE r.schedule=j.id AND r.message IS NOT NULL ORDER BY r.rowid DESC LIMIT 1),j.id)
      WHERE s.project=? ORDER BY j.due DESC,j.rowid DESC`).all(project) as unknown as (Omit<ScheduledMessage, 'queued'> & { queued: number })[];
    return rows.map(row => ({ ...row, queued: Boolean(row.queued) }));
  }

  runs(core: Core, project: string, id: string): ScheduleRun[] {
    const { store } = this.cores[core];
    const job = findJob(store, project, id);
    const rows = store.db.prepare(`SELECT r.id,r.due,r.started,r.finished,r.manual,r.status,r.error,r.message,m.session
      FROM schedule_runs r LEFT JOIN messages m ON m.id=r.message
      WHERE r.schedule=? ORDER BY r.started DESC,r.rowid DESC LIMIT 50`)
      .all(id) as unknown as (Omit<ScheduleRun, 'manual'> & { manual: number })[];
    if (rows.length) return rows.map(row => ({ ...row, manual: Boolean(row.manual) }));
    if (job.status !== 'done' && job.status !== 'failed') return [];
    const message = store.db.prepare('SELECT id,created FROM messages WHERE id=? AND session=?').get(id, job.session);
    return [{ id, due: job.due, started: null, finished: typeof message?.created === 'number' ? message.created : null,
      status: job.status, error: job.error, message: message ? id : null, session: message ? job.session : null, manual: false }];
  }

  add(core: Core, project: string, body: Record<string, unknown>) {
    const { store } = this.cores[core];
    const session = store.getSession(project, nonempty(body.session, 80));
    const provider = boundModel(store, body);
    const timing = timingFrom(body);
    const id = randomUUID();
    store.db.prepare('INSERT INTO scheduled_messages(id,session,due,text,locale,provider,repeat,timezone,anchor) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, session.id, timing.due, nonempty(body.text, 8000), str(body.locale ?? '', 12), JSON.stringify(provider),
        timing.repeat, timing.timezone, timing.anchor);
    return { id };
  }

  change(core: Core, project: string, id: string, body: Record<string, unknown>) {
    const { store } = this.cores[core];
    const action = body.action;
    store.tx(() => {
      const job = findJob(store, project, id);
      if (job.status === 'running') throw new Problem(409, 'changed');
      if (action === 'remove') {
        store.db.prepare('DELETE FROM scheduled_messages WHERE id=?').run(id);
        return;
      }
      if (job.status === 'done') throw new Problem(409, 'changed');
      if (action === 'edit' && job.queued_at === null) {
        const session = store.getSession(project, nonempty(body.session, 80));
        const text = nonempty(body.text, 8000);
        const locale = body.locale === undefined ? job.locale : str(body.locale, 12);
        const provider = body.useCurrent === true ? JSON.stringify(boundModel(store, body)) : job.provider;
        const changedTime = body.due !== undefined;
        const timing = changedTime ? timingFrom(body) : job;
        store.db.prepare(`UPDATE scheduled_messages SET session=?,text=?,locale=?,provider=?,due=?,repeat=?,timezone=?,anchor=?,
          status=?,error=? WHERE id=?`).run(session.id, text, locale, provider, timing.due, timing.repeat, timing.timezone, timing.anchor,
            changedTime ? 'pending' : job.status, changedTime ? null : job.error, id);
      } else if (action === 'pause') {
        store.db.prepare('UPDATE scheduled_messages SET paused=1,queued_at=NULL WHERE id=?').run(id);
      } else if (action === 'resume') {
        if (job.paused) store.db.prepare('UPDATE scheduled_messages SET paused=0,due=? WHERE id=?').run(resumeDue(job), id);
      } else if (action === 'retry' && job.status === 'failed' && !job.paused) {
        store.db.prepare("UPDATE scheduled_messages SET status='pending',error=NULL,queued_at=? WHERE id=?").run(Date.now(), id);
      } else if (action === 'run' && job.status === 'pending' && !job.paused) {
        if (job.queued_at === null) store.db.prepare('UPDATE scheduled_messages SET queued_at=? WHERE id=?').run(Date.now(), id);
      } else throw new Problem(409, 'changed');
    });
    if (action === 'retry' || action === 'run' || action === 'resume') void this.checkCore(core);
    return { ok: true };
  }

  start() {
    this.timer = setInterval(() => void this.check(), pollInterval);
    this.timer.unref();
    void this.check();
  }

  async check(cores:readonly Core[]=['daily','work']) {
    await Promise.all(cores.map(core=>this.checkCore(core)));
  }

  private checkCore(core: Core) {
    if (this.stopped) return Promise.resolve();
    return this.active[core] ??= this.runDue(core)
      .catch(() => {/* Retry local database errors on the next poll. */})
      .finally(() => { delete this.active[core]; });
  }

  private claim(store: Store, core: Core, now: number) {
    return store.tx(() => {
      const expired = store.db.prepare(jobSelect + " WHERE j.status='running' AND j.started<=?")
        .all(now - leaseDuration) as unknown as Job[];
      const activeRun = store.db.prepare('SELECT manual FROM schedule_runs WHERE id=?');
      for (const job of expired) {
        const manual = Boolean(activeRun.get(job.attempt)?.manual);
        finish(store, job, job.attempt, manual, 'schedule_interrupted', null);
      }
      // Walk only the queue metadata and load the payload of the winning job.
      // A scheduler plugin can change order inside the first eligible project.
      const ready = store.db.prepare(`SELECT j.id,j.session,s.project,j.queued_at
        FROM scheduled_messages j JOIN sessions s ON s.id=j.session
        WHERE j.status='pending' AND j.paused=0 AND (j.queued_at IS NOT NULL OR j.due<=?)
        ORDER BY coalesce(j.queued_at,j.due),j.id`);
      type Candidate = Pick<Job, 'id' | 'session' | 'project' | 'queued_at'>;
      let selected: Candidate | undefined;
      let order: 'due' | 'manual-first' | 'newest-first' = 'due';
      for (const row of ready.iterate(now)) {
        const item = row as Candidate;
        if (this.cores[core].runs.has(item.session)) continue;
        if (!selected) {
          selected = item;
          order = chosenRuntime(store, item.project, 'scheduler')?.component.order ?? 'due';
        }
        if (item.project !== selected.project) continue;
        if (order === 'due') break;
        if (order === 'newest-first') selected = item;
        if (order === 'manual-first' && item.queued_at !== null) {
          selected = item;
          break;
        }
      }
      if (!selected) return;
      const job = findJob(store, selected.project, selected.id);
      const attempt = randomUUID();
      const manual = job.queued_at !== null && job.due > now;
      store.db.prepare("UPDATE scheduled_messages SET status='running',started=?,attempt=?,queued_at=NULL WHERE id=?").run(now, attempt, job.id);
      store.db.prepare('INSERT INTO schedule_runs(id,schedule,due,started,manual) VALUES(?,?,?,?,?)')
        .run(attempt, job.id, manual ? now : job.due, now, Number(manual));
      return { job, attempt, manual };
    });
  }

  private async runDue(core: Core) {
    const { store, keys, scheduledReply, sync } = this.cores[core];
    const claim = this.claim(store, core, Date.now());
    if (!claim) return;
    const { job, attempt, manual } = claim;
    const stillRunning = store.db.prepare("SELECT id FROM scheduled_messages WHERE id=? AND status='running' AND attempt=?");
    const { controller: ac, release } = this.cores[core].runs.start(job.session);
    const timeout = setTimeout(() => ac.abort(), requestTimeout);
    timeout.unref();
    this.requests.add(ac);
    try {
      const session = store.getSession(job.project, job.session);
      const target = JSON.parse(job.provider) as Target;
      const provider = store.settings().providers.find(p => p.id === target.id && p.kind === target.kind &&
        p.base === target.base && p.model === target.model && p.env === target.env && p.planAccount === target.planAccount);
      if (!provider) throw new Problem(409, 'schedule_model_changed');
      const recordUsage = sync?.usageRecorder();
      const begin = performance.now();
      const reply = await withProvider(provider,keys,this.chatGpt,ac.signal,(key,signal)=>
        scheduledReply({ text:job.text,locale:job.locale,provider,key,signal,
          adapter:chosenRuntime(store, job.project, 'model')?.component }));
      const duration = Math.round(performance.now() - begin);
      store.tx(() => {
        if (!stillRunning.get(job.id, attempt)) return;
        const message = job.repeat === 'once' ? job.id : attempt;
        recordExchange({ store, session, provider, recordUsage }, { id: message, text: job.text, parts: [] }, { ...reply, duration }, 'scheduled');
        finish(store, job, attempt, manual, null, message);
      });
    } catch (error) {
      const code = ac.signal.aborted ? this.stopped ? 'schedule_interrupted' : 'schedule_timeout' : failure(error).code;
      store.tx(() => {
        if (stillRunning.get(job.id, attempt)) finish(store, job, attempt, manual, code, null);
      });
    } finally {
      clearTimeout(timeout);
      this.requests.delete(ac);
      release();
    }
  }

  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const request of this.requests) request.abort();
    await Promise.all(Object.values(this.active));
  }
}
