import { Problem, nonempty, requiredText } from '../shared/contracts.js';
import type { Edit, Task, TaskRun } from '../shared/contracts.js';
import type { Store } from './store.js';
import { checkTaskEditRejection } from './edits.js';
import { historyStart } from './context-budget.js';

type TaskInput = { action?: unknown; id?: unknown; text?: unknown; done?: unknown; enabled?: unknown; expectedRevision?:unknown };
export type TaskAttempt = { task: Task; previousRun: string | undefined };

function setCurrent(store: Store, session: string, value: string | null) {
  store.db.prepare('UPDATE sessions SET task_current=? WHERE id=?').run(value,session);
}

function activeRun(store: Store, id: string) {
  return store.db.prepare("SELECT id FROM task_runs WHERE task=? AND status='review'").get(id)?.id as string | undefined;
}

function hasPending(store: Store, run: string) {
  return Boolean(store.db.prepare(`SELECT 1 FROM edits WHERE message=? AND status='pending'
    UNION ALL SELECT 1 FROM plugin_calls WHERE message=? AND status IN ('pending','running') LIMIT 1`).get(run,run));
}

function getTask(store: Store, session: string, id: string) {
  const task = store.db.prepare('SELECT * FROM tasks WHERE session=? AND id=?').get(session,id) as Task | undefined;
  if (!task) throw new Problem(404, 'task_missing');
  return task;
}

export function prepareAttempt(store: Store, session: string, id: string): TaskAttempt {
  const task = getTask(store,session,id);
  if (task.done) throw new Problem(409,'task_changed');
  const previousRun = activeRun(store,id);
  if (previousRun && hasPending(store,previousRun)) throw new Problem(409,'task_pending');
  return {task,previousRun};
}

export function previousAttemptContext(store:Store,task:Task,current?:string,historyTurns?:number) {
  if (historyTurns===0) return '';
  // task_runs points at the final reply. Earlier steps in the same attempt
  // hold the actual file reviews and tool outcomes. Do not reuse the live
  // attempt here, since the loop already delivers its receipts directly.
  const run = store.db.prepare(`SELECT r.id,r.status,r.blocked,s.run,s.step FROM task_runs r JOIN messages m ON m.id=r.id
    LEFT JOIN agent_steps s ON s.message=r.id WHERE r.task=? AND m.session=? AND (s.run IS NULL OR s.run IS NOT ?)
    ORDER BY m.rowid DESC LIMIT 1`).get(task.id,task.session,current??null);
  if (!run) return '';
  let messages=run.run ? store.db.prepare('SELECT message FROM agent_steps WHERE run=? AND step<=? ORDER BY step')
    .all(run.run,run.step).map(item=>String(item.message)) : [String(run.id)];
  if (historyTurns!==undefined) {
    const history=store.history(task.session,false,false,true);
    const visible=new Set(history.slice(historyStart(history,historyTurns)).map(row=>row.id));
    messages=messages.filter(id=>visible.has(id));
  }
  if (!messages.length) return '';
  const where=' WHERE session=? AND message IN ('+messages.map(()=>'?').join(',')+') ORDER BY rowid DESC LIMIT 12';
  const fileReviews=store.db.prepare('SELECT path,status FROM edits'+where).all(task.session,...messages).reverse();
  const toolReviews=store.db.prepare('SELECT plugin,tool,status,error FROM plugin_calls'+where).all(task.session,...messages).reverse();
  return 'Previous run of this TODO (quoted outcomes, up to 12 recent files and 12 operations):\n'+JSON.stringify({
    status:run.status, skippedProposals:run.blocked, fileReviews, toolReviews,
  });
}

export function saveAttempt(store: Store, session: string, id: string, context: TaskAttempt, blocked: number, continuing = false) {
  const {task,previousRun} = context;
  const current = getTask(store,session,task.id);
  if (current.done || current.revision!==task.revision || activeRun(store,task.id)!==previousRun) {
    throw new Problem(409,'task_changed');
  }
  if (previousRun) {
    if (hasPending(store,previousRun)) throw new Problem(409,'task_pending');
    if (continuing) {
      store.db.prepare('UPDATE task_runs SET id=?,blocked=blocked+? WHERE id=?').run(id,blocked,previousRun);
      return;
    }
    store.db.prepare("UPDATE task_runs SET status='superseded' WHERE id=?").run(previousRun);
  }
  store.db.prepare('INSERT INTO task_runs(id,task,text,blocked) VALUES(?,?,?,?)').run(id,task.id,task.text,blocked);
  setCurrent(store,session,task.id);
}

export function changeTask(store: Store, session: string, input: TaskInput) {
  const { action } = input;
  return store.tx(() => {
    if (action === 'add') store.addTask(session,nonempty(input.text,400));
    else if (action === 'auto') {
      if (typeof input.enabled!=='boolean') throw new Problem(400,'invalid_input');
      store.db.prepare('UPDATE sessions SET task_auto=? WHERE id=?').run(Number(input.enabled),session);
    } else {
      const id = nonempty(input.id,80);
      const task = getTask(store,session,id);
      if (input.expectedRevision!==undefined && input.expectedRevision!==task.revision)
        throw new Problem(409,'task_changed');
      if (action === 'select') {
        if (task.done) throw new Problem(409,'task_changed');
        setCurrent(store,session,id);
      } else if (action === 'up' || action === 'down') {
        const rows = store.tasks(session);
        const neighbor = rows[rows.findIndex(item=>item.id===id)+(action==='up'?-1:1)];
        if (!neighbor) return {ok:true};
        const move = store.db.prepare('UPDATE tasks SET position=? WHERE id=?');
        move.run(neighbor.position,id);
        move.run(task.position,neighbor.id);
      } else {
        if (activeRun(store,id)) throw new Problem(409,'task_review_required');
        if (action === 'edit') {
          const text = requiredText(input.text,400);
          const changed=store.db.prepare('UPDATE tasks SET text=?,revision=revision+1 WHERE id=? AND text<>?').run(text,id,text);
          return {ok:true,revision:task.revision+Number(changed.changes)};
        } else if (action === 'toggle') {
          if (typeof input.done !== 'boolean') throw new Problem(400,'invalid_input');
          const done = Number(input.done);
          store.db.prepare('UPDATE tasks SET done=?,revision=revision+1 WHERE id=? AND done<>?').run(done,id,done);
          if (done) store.db.prepare('UPDATE sessions SET task_current=NULL WHERE id=? AND task_current=?').run(session,id);
        } else if (action === 'remove') {
          store.db.prepare('UPDATE sessions SET task_current=NULL WHERE id=? AND task_current=?').run(session,id);
          store.db.prepare('DELETE FROM tasks WHERE id=?').run(id);
        } else throw new Problem(400,'invalid_input');
      }
    }
    return {ok:true};
  });
}

export function reviewTask(store: Store, session: string, id: string, action: unknown, root: string) {
  if (action!=='accept' && action!=='retry') throw new Problem(400,'invalid_input');
  return store.tx(() => {
    const run = store.db.prepare(`SELECT r.* FROM task_runs r JOIN messages m ON m.id=r.id
      WHERE r.id=? AND m.session=?`).get(id,session) as Omit<TaskRun,'pending'> | undefined;
    if (!run) throw new Problem(404,'task_missing');
    if (run.status === 'accepted' && action === 'accept') return {next:null,auto:false};
    if (!run.task || run.status !== 'review') throw new Problem(409,'task_changed');
    const task = getTask(store,session,run.task);
    if (task.done) throw new Problem(409,'task_changed');
    if (action === 'retry') {
      if (store.db.prepare("SELECT 1 FROM plugin_calls WHERE message=? AND status='running'").get(id)) throw new Problem(409,'task_pending');
      const edits=store.db.prepare("SELECT path,before,after,tool_call FROM edits WHERE message=? AND status='pending' ORDER BY rowid")
        .all(id) as unknown as Pick<Edit,'path'|'before'|'after'|'tool_call'>[];
      checkTaskEditRejection(root,edits);
      store.db.prepare("UPDATE edits SET status='rejected' WHERE message=? AND status='pending'").run(id);
      store.db.prepare("UPDATE plugin_calls SET status='rejected' WHERE message=? AND status='pending'").run(id);
      store.db.prepare("UPDATE task_runs SET status='superseded' WHERE id=?").run(id);
      setCurrent(store,session,task.id);
      return {next:null,auto:false};
    }
    if (hasPending(store,id)) throw new Problem(409,'task_pending');
    store.db.prepare("UPDATE task_runs SET status='accepted' WHERE id=?").run(id);
    store.db.prepare('UPDATE tasks SET done=1,revision=revision+1 WHERE id=?').run(task.id);
    const remaining = store.tasks(session).filter(value=>!value.done);
    const next = remaining.find(value=>value.position>task.position) ?? remaining[0];
    setCurrent(store,session,next?.id??null);
    const auto = Boolean(store.db.prepare('SELECT task_auto FROM sessions WHERE id=?').get(session)?.task_auto);
    const otherReview = store.db.prepare(`SELECT 1 FROM task_runs r JOIN tasks t ON r.task=t.id
      WHERE t.session=? AND r.status='review' LIMIT 1`).get(session);
    return {next:next?.id??null,auto:Boolean(auto&&next&&!otherReview)};
  });
}
