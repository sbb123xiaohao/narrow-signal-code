import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { createCoreServices } from '../dist/server/core-runtime.js';
import { SessionRuns } from '../dist/server/session-runs.js';
import { ScheduledMessages } from '../dist/server/scheduled-messages.js';
import { openWorkspace } from '../dist/server/workspace-runtime.js';
import { startServer } from '../dist/server/http.js';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-cores-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return dir;
}

test('core services bind the matching vault and isolate writers with identical session and tool IDs', async t => {
  const workspace = await openWorkspace(folder(t));
  try {
    const vault = { read: core => new Map([['ollama', {base: 'http://127.0.0.1:11434/v1', key: core}]]) };
    const { daily, work } = createCoreServices(workspace, vault);
    assert.equal(daily.keys.get('ollama'), 'daily');
    assert.equal(work.keys.get('ollama'), 'work');
    assert.equal(daily.store, workspace.daily);
    assert.equal(work.store, workspace.work);
    assert.notEqual(daily.turn, work.turn);
    assert.notEqual(daily.scheduledReply, work.scheduledReply);
    const first = daily.runs.start('shared', 'tool');
    const other = work.runs.start('shared', 'tool');
    assert.equal(daily.runs.stopTool('shared', 'stale'), false);
    assert.equal(first.controller.signal.aborted, false);
    assert.equal(daily.runs.stopTool('shared', 'tool'), true);
    assert.equal(first.controller.signal.aborted, true);
    assert.equal(other.controller.signal.aborted, false);
    assert.throws(() => daily.runs.start('shared'), { status:409, code:'session_busy' });
    first.release();
    const next = daily.runs.start('shared');
    first.release();
    assert.equal(daily.runs.has('shared'), true);
    assert.equal(daily.runs.stopTool('shared', 'tool'), false);
    assert.equal(next.controller.signal.aborted, false);
    next.release();
    other.release();
    assert.equal(daily.runs.size + work.runs.size, 0);
  } finally { workspace.close(); }
});

test('shutdown stops callers immediately and waits for every session to finish cleanup', async () => {
  const runs = new SessionRuns();
  const a = runs.start('a'), b = runs.start('b', 'tool');
  let drained = false;
  const closing = runs.close().then(() => { drained = true; });
  assert.equal(a.controller.signal.aborted && b.controller.signal.aborted, true);
  assert.throws(() => runs.start('c'), { status:503, code:'workspace_closing' });
  a.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  b.release();
  await closing;
  assert.equal(drained, true);
  await runs.close();
});

test('manual-first skips an occupied writer and gives priority only within the first ready project', async t => {
  const dir = folder(t);
  const workspace = await openWorkspace(dir);
  const { work:store } = workspace;
  const cores = createCoreServices(workspace);
  const calls = [];
  cores.work.scheduledReply = async ({text}) => {
    calls.push(text);
    return { text:'ok', input:1, output:1 };
  };
  const scheduler = new ScheduledMessages(cores);
  try {
    const projects = ['first','second'].map(name => {
      const root = path.join(dir, name);
      fs.mkdirSync(root);
      return store.openProject(root);
    });
    const [project, other] = projects;
    const busy = store.session(project.id, 'occupied');
    const free = store.session(project.id, 'available');
    const elsewhere = store.session(other.id, 'other');
    const settings = store.settings();
    const provider = settings.providers.find(p => p.id === settings.active);
    provider.model = 'fixture';
    store.put('settings', settings);
    store.db.prepare('INSERT INTO plugins VALUES(?,?,?,?,?)').run(project.id, 'priority',
      JSON.stringify({ name:'priority', runtime:{ scheduler:{order:'manual-first'} } }), 1, 'v1');
    store.put('runtimeComponents:'+project.id, { scheduler:{ id:'priority', revision:'v1' } });
    const now = Date.now();
    function add(project, session, text, offset, manual = false) {
      const {id} = scheduler.add('work', project.id, { session, text, due:now+60000,
        model:provider.model, provider:provider.id, base:provider.base });
      store.db.prepare('UPDATE scheduled_messages SET due=?,queued_at=? WHERE id=?')
        .run(manual ? now+60000 : now-offset, manual ? now-offset : null, id);
    }
    add(project, busy, 'held', 4000);
    add(project, free, 'due', 3000);
    add(other, elsewhere, 'another project', 2000, true);
    add(project, free, 'manual', 1000, true);
    const run = cores.work.runs.start(busy);
    await scheduler.check(['work']);
    assert.deepEqual(calls, ['manual']);
    await scheduler.check(['work']);
    assert.deepEqual(calls, ['manual','due']);
    run.release();
    await scheduler.check(['work']);
    await scheduler.check(['work']);
    assert.deepEqual(calls, ['manual','due','held','another project']);
    assert.equal(cores.work.runs.size, 0);
    assert.equal(store.db.prepare("SELECT count(*) AS count FROM schedule_runs WHERE status='done'").get().count, 4);
  } finally {
    await scheduler.close();
    workspace.close();
  }
});

test('concurrent server shutdowns share completion and a deferred launch cannot restart the closed runtime', async t => {
  const dir = folder(t);
  const server = await startServer({dir, deferWork:true});
  const closing = server.close();
  server.beginWork();
  assert.equal(server.close(), closing);
  await closing;
  server.beginWork();
  await server.close();
  const reopened = await startServer({dir});
  await reopened.close();
});

test('shutdown releases browser preconnects, partial headers and unfinished request bodies', async t => {
  const dir = folder(t);
  const server = await startServer({dir});
  const {host, hostname, port} = new URL(server.address);
  const sockets = Array.from({length:3}, () => net.connect(Number(port), hostname));
  const limit = new AbortController();
  try {
    await Promise.all(sockets.map(socket => once(socket, 'connect')));
    sockets[1].write('GET / HTTP/1.1\r\nHost: '+host+'\r\n');
    sockets[2].write('POST /api/session/new HTTP/1.1\r\nHost: '+host+
      '\r\nContent-Type: application/json\r\nContent-Length: 80\r\nX-Nuvora-Client: workspace\r\nX-Nuvora-Core: daily\r\n\r\n{"tit');
    await wait(50);
    const closed = await Promise.race([
      server.close().then(() => true),
      wait(3000, false, { signal:limit.signal }),
    ]);
    assert.equal(closed, true, 'HTTP connections prevented the server from exiting');
  } finally {
    limit.abort();
    for (const socket of sockets) socket.destroy();
    await server.close();
  }
  const reopened = await startServer({dir, port:Number(port)});
  await reopened.close();
});
