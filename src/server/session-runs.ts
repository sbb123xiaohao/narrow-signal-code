import { Problem } from '../shared/contracts.js';

interface Run {
  controller: AbortController;
  toolId?: string;
  done: Promise<void>;
}

// One registry per core. A cancelled writer owns its session through its final
// database write. A later request cannot release or cancel a different writer.
export class SessionRuns {
  private readonly active = new Map<string, Run>();
  private closed = false;

  get size() { return this.active.size; }
  has(session: string) { return this.active.has(session); }

  start(session: string, toolId?: string) {
    if (this.closed) throw new Problem(503, 'workspace_closing');
    if (this.has(session)) throw new Problem(409, 'session_busy');
    const controller = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const run = { controller, toolId, done };
    this.active.set(session, run);
    return {
      controller,
      release: () => {
        if (this.active.get(session) !== run) return;
        this.active.delete(session);
        finish();
      },
    };
  }

  cancel(session:string) {
    this.active.get(session)?.controller.abort();
  }

  stopTool(session: string, id: string) {
    const run = this.active.get(session);
    if (!run || !run.toolId || run.toolId !== id) return false;
    run.controller.abort();
    return true;
  }

  async wait(session:string,id:string,ms=5000) {
    const run=this.active.get(session);
    if (!run || run.toolId!==id) return;
    let timer:NodeJS.Timeout|undefined;
    try {
      await Promise.race([run.done,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})]);
    } finally { clearTimeout(timer); }
  }

  async close() {
    this.closed = true;
    const pending = [...this.active.values()];
    for (const run of pending) run.controller.abort();
    await Promise.all(pending.map(run => run.done));
  }
}
