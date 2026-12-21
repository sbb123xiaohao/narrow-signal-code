import { Problem, nonempty, requiredText } from '../shared/contracts.js';
import type { Core } from '../shared/contracts.js';
import { nextOccurrence } from '../shared/schedules.js';
import type { Reminder, ScheduleTiming } from '../shared/schedules.js';
import { creationId, resumeDue, timingFrom } from './schedule-timing.js';
import { digest } from './files.js';
import type { Store } from './store.js';

export interface DueReminder {
  id: string; title: string; due: number; projectName: string;
}
export interface NativeReminders {
  supported(): boolean;
  prepare(): boolean;
  notify(core: Core, reminders: DueReminder[]): Promise<boolean>;
}

const coreOrder:Core[]=['daily','work'];
const deliveryLease = 30_000;
type StoredReminder = ScheduleTiming & {
  id: string; title: string; paused: number;
  last_delivered: number | null; desktop_notified: number | null; claim_started: number | null;
};
type NotificationRow = StoredReminder & { projectName: string };

function revision(row:StoredReminder) {
  return digest(JSON.stringify([row.id,row.title,row.due,row.repeat,row.timezone,row.anchor,row.paused,
    row.last_delivered,row.desktop_notified]));
}

function delivered(row: StoredReminder) {
  return row.repeat === 'once' && (row.last_delivered !== null || row.desktop_notified !== null);
}

function dueRows(store: Store, now: number, project?: string) {
  return store.db.prepare(`SELECT r.*, p.name AS projectName FROM reminders r JOIN projects p ON p.id=r.project
    WHERE r.due<=? AND r.paused=0 AND (r.repeat<>'once' OR coalesce(r.last_delivered,r.desktop_notified) IS NULL)
    AND (r.claim_started IS NULL OR r.claim_started<=?) ${project ? 'AND r.project=?' : ''}
    ORDER BY r.due,r.id LIMIT 3`).all(now, now - deliveryLease, ...(project ? [project] : [])) as unknown as NotificationRow[];
}

function finish(store: Store, reminder: StoredReminder, now: number, desktop: boolean) {
  const next = nextOccurrence(reminder, Math.max(reminder.due, now));
  store.db.prepare('UPDATE reminders SET due=?,last_delivered=?,desktop_notified=?,claim_started=NULL WHERE id=?')
    .run(next, now, desktop ? now : null, reminder.id);
}

export class ReminderScheduler {
  private readonly stores:Record<Core,Store>;
  private readonly native?:NativeReminders;
  private timer?:ReturnType<typeof setInterval>;
  private active?:Promise<void>;
  private stopped=false;
  private readonly nextTry:Record<Core,number>={daily:0,work:0};

  constructor(stores:Record<Core,Store>, native?:NativeReminders) {
    this.stores=stores;
    this.native=native;
  }

  status(core:Core) {
    return {enabled:this.stores[core].kv('desktopReminders',false),supported:this.native?.supported()??false};
  }

  configure(core:Core, enabled:boolean) {
    if(enabled&&(!this.native?.supported()||!this.native.prepare()))throw new Problem(409,'reminder_native_unavailable');
    this.stores[core].put('desktopReminders',enabled);
    this.nextTry[core]=0;
    if(enabled)void this.check();
    return this.status(core);
  }

  list(core: Core, project: string): Reminder[] {
    const rows = this.stores[core].db.prepare('SELECT * FROM reminders WHERE project=? ORDER BY due,id')
      .all(project) as unknown as StoredReminder[];
    return rows.map(row => ({ id:row.id, title:row.title, due:row.due, repeat:row.repeat, timezone:row.timezone,
      desktopNotified:row.desktop_notified, lastDelivered:row.last_delivered??row.desktop_notified,
      paused:Boolean(row.paused), revision:revision(row) }));
  }

  action(core: Core, project: string, body: Record<string, unknown>) {
    const store = this.stores[core];
    const action = body.action;
    if (action === 'collect') {
      const now = Date.now();
      if (this.native?.supported() && store.kv('desktopReminders', false) && this.nextTry[core] <= now) return [];
      return store.tx(() => dueRows(store, now, project).map(row => {
        finish(store, row, now, false);
        return { id: row.id, title: row.title, due: row.due };
      }));
    }
    if (action === 'add') {
      const id=creationId('reminder',project,body.requestId);
      const title=requiredText(body.title,240);
      return store.tx(()=>{
        const previous=store.db.prepare('SELECT * FROM reminders WHERE id=? AND project=?').get(id,project) as StoredReminder|undefined;
        const {due,repeat,timezone,anchor}=timingFrom(body,previous);
        if(previous){
          if(previous.title!==title)throw new Problem(409,'schedule_changed');
        }else store.db.prepare('INSERT INTO reminders(id,project,title,due,repeat,timezone,anchor) VALUES(?,?,?,?,?,?,?)')
          .run(id,project,title,due,repeat,timezone,anchor);
        return {ok:true,id};
      });
    }
    if (action !== 'edit' && action !== 'remove' && action !== 'pause' && action !== 'resume')
      throw new Problem(400, 'invalid_input');
    const id = nonempty(body.id, 80);
    return store.tx(() => {
      const current = () => store.db.prepare('SELECT * FROM reminders WHERE id=? AND project=?').get(id, project) as StoredReminder | undefined;
      const row = current();
      if (!row && action === 'remove') return { ok: true };
      if (!row) throw new Problem(404, 'missing');
      if (body.expectedRevision!==undefined && body.expectedRevision!==revision(row)) throw new Problem(409,'schedule_changed');
      if (row.claim_started !== null && row.claim_started > Date.now() - deliveryLease) throw new Problem(409, 'changed');
      if (action === 'remove') store.db.prepare('DELETE FROM reminders WHERE id=?').run(id);
      else if (action === 'edit') {
        const title = requiredText(body.title, 240);
        if (body.due === undefined) store.db.prepare('UPDATE reminders SET title=? WHERE id=?').run(title, id);
        else {
          const { due, repeat, timezone, anchor } = timingFrom(body);
          store.db.prepare(`UPDATE reminders SET title=?,due=?,repeat=?,timezone=?,anchor=?,
            last_delivered=NULL,desktop_notified=NULL,claim_started=NULL WHERE id=?`)
            .run(title, due, repeat, timezone, anchor, id);
        }
      } else if (!delivered(row)) {
        if (action === 'pause') store.db.prepare('UPDATE reminders SET paused=1 WHERE id=?').run(id);
        else if (row.paused) store.db.prepare('UPDATE reminders SET paused=0,due=? WHERE id=?').run(resumeDue(row), id);
      } else throw new Problem(409, 'changed');
      return { ok: true, revision: action==='remove' ? undefined : revision(current()!) };
    });
  }

  start() {
    if(!this.native)return;
    this.timer=setInterval(()=>void this.check(),10_000);
    this.timer.unref();
    void this.check();
  }

  check(cores:readonly Core[]=coreOrder):Promise<void> {
    if(this.stopped||!this.native?.supported())return Promise.resolve();
    if(!this.active) {
      this.active=this.checkDue(cores).catch(()=>{/* Transient local errors will retry on the next poll. */})
        .finally(()=>{this.active=undefined;});
    }
    return this.active;
  }

  private async checkDue(cores:readonly Core[]) {
    for(const core of cores){
      if(this.stopped)return;
      const store=this.stores[core], now=Date.now();
      if(!store.kv('desktopReminders',false)||this.nextTry[core]>now)continue;
      const due = store.tx(() => {
        const rows = dueRows(store, now);
        const reserve = store.db.prepare('UPDATE reminders SET claim_started=? WHERE id=?');
        for (const row of rows) reserve.run(now, row.id);
        return rows;
      });
      if (!due.length) continue;
      const sent = await this.native!.notify(core, due).catch(() => false);
      const finished = Date.now();
      if (!sent) this.nextTry[core] = finished + 60_000;
      store.tx(()=>{
        const claim = store.db.prepare('SELECT claim_started FROM reminders WHERE id=?');
        const release = store.db.prepare('UPDATE reminders SET claim_started=NULL WHERE id=?');
        for (const item of due) {
          if (claim.get(item.id)?.claim_started !== now) continue;
          if (sent) finish(store, item, finished, true);
          else release.run(item.id);
        }
      });
    }
  }

  async close() {
    this.stopped=true;
    clearInterval(this.timer);
    await this.active;
  }
}
