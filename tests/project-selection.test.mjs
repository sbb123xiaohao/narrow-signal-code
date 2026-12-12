import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../dist/server/http.js';
import { Store } from '../dist/server/store.js';

async function fixture(t, configure = () => ({})) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-project-choice-'));
  const dir = path.join(base, 'data'), root = path.join(base, '用户项目');
  fs.mkdirSync(dir); fs.mkdirSync(root);
  const options = await configure({dir, root});
  let app = await startServer({dir, ...options});
  t.after(async () => { await app.close(); fs.rmSync(base, {recursive:true, force:true}); });
  const raw = (route, body, core = 'work') => fetch(app.address + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {'X-Nuvora-Client':'workspace', 'X-Nuvora-Core':core, 'Content-Type':'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const api = async (...args) => { const result = await raw(...args); const data = await result.json(); assert.ok(result.ok, JSON.stringify(data)); return data; };
  const counts = () => {
    const db = new DatabaseSync(path.join(dir, 'workspace.sqlite'), {readOnly:true});
    try {return ['projects','sessions'].map(table => db.prepare('SELECT count(*) AS count FROM ' + table).get().count);}
    finally {db.close();}
  };
  return {dir, root, raw, api, counts, restart:async () => { await app.close(); app = await startServer({dir, ...options}); }, beginWork:() => app.beginWork()};
}

test('fresh Work waits for a folder without creating an example project or a work conversation', async t => {
  const f = await fixture(t), boot = await f.api('bootstrap?usage=core');
  assert.equal(boot.project, null); assert.deepEqual(boot.projects, []); assert.deepEqual(boot.sessions, []);
  const snapshot = await f.api('workspace');
  assert.equal(snapshot.boot.project, null); assert.equal(snapshot.view, undefined); assert.equal(snapshot.overview, undefined);
  assert.equal(boot.usage.turns, 0); assert.equal(boot.coreUsage.turns, 0);
  assert.deepEqual(f.counts(), [0, 0]); assert.equal(fs.existsSync(path.join(f.dir, 'nuvora-starter')), false);
  for (const [route, body] of [['overview',undefined], ['session/new',{}], ['task',{action:'add',text:'Needs a folder'}], ['prompt',{mode:'build',text:'Needs a folder'}]]) {
    const response = await f.raw(route, body); assert.equal(response.status, 409); assert.equal((await response.json()).code, 'project_required');
  }
  const daily = await f.api('bootstrap', undefined, 'daily');
  assert.ok(daily.project); assert.equal(daily.sessions.length, 1);
  assert.equal((await f.raw('project',{root:f.root},'daily')).status, 400);
  assert.deepEqual(f.counts(), [0, 0]);
});

test('workspace loads only the requested core and project with its selected session', async t => {
  const f = await fixture(t, ({root}) => ({root}));
  const {id} = await f.api('session/new', {title:'Work selection'});
  fs.writeFileSync(path.join(f.root, 'mine.ts'), 'export const mine = true;\n');
  const work=await f.api('workspace?session='+id);
  assert.equal(work.boot.core, 'work');
  assert.equal(work.view.session.id, id);
  assert.equal(work.view.session.project, work.boot.project.id);
  assert.deepEqual(work.overview.files.map(file=>file.path), ['mine.ts']);
  const refresh=await f.api('workspace?overview=0&session='+id);
  assert.equal(refresh.view.session.id, id);
  assert.equal(refresh.overview, undefined);
  const daily=await f.api('workspace?session='+id, undefined, 'daily');
  assert.equal(daily.boot.core, 'daily');
  assert.notEqual(daily.view.session.id, id);
  assert.notEqual(daily.view.session.project, work.boot.project.id);
  assert.deepEqual(daily.overview.files, []);
  assert.equal(daily.boot.restrictedCommands, undefined);
});

test('choosing a folder creates its own Work session, writes no sample files and persists across restart', async t => {
  const f = await fixture(t);
  const project = (await f.api('project', {root:f.root})).project;
  assert.equal(project.root, fs.realpathSync.native(f.root)); assert.deepEqual(fs.readdirSync(f.root), []);
  const boot = await f.api('bootstrap'); assert.equal(boot.project.id, project.id); assert.equal(boot.sessions.length, 1);
  const session = boot.sessions[0].id;
  fs.writeFileSync(path.join(f.root, 'mine.ts'), 'export const mine = true;\n');
  assert.deepEqual((await f.api('overview')).files.map(file => file.path), ['mine.ts']);
  await f.restart();
  const reopened = await f.api('bootstrap');
  assert.equal(reopened.project.id, project.id); assert.equal(reopened.sessions[0].id, session);
  assert.equal(fs.readFileSync(path.join(f.root, 'mine.ts'), 'utf8'), 'export const mine = true;\n');
  assert.equal(fs.existsSync(path.join(f.dir, 'nuvora-starter')), false);
});

test('Windows short and long project paths reopen the same registered history', {skip:process.platform!=='win32'}, async t => {
  let short, full, projectId, session;
  const f=await fixture(t,async ({dir,root}) => {
    short=fs.realpathSync(root);
    full=fs.realpathSync.native(root);
    if (short===full) return {};
    const store=await Store.open(path.join(dir, 'workspace.sqlite'));
    try {
      projectId=randomUUID();
      store.db.prepare('INSERT INTO projects(id,root,name) VALUES(?,?,?)').run(projectId,short,path.basename(short));
      session=store.session(projectId,'Existing Windows conversation',true);
    } finally { store.db.close(); }
    return {};
  });
  if (short===full) { t.skip('The temporary directory has no Windows short path'); return; }
  const longChoice=(await f.api('project',{root:full})).project;
  assert.equal(longChoice.id,projectId);
  assert.equal(longChoice.root,full);
  const shortChoice=(await f.api('project',{root:short})).project;
  assert.equal(shortChoice.id,projectId);
  assert.equal(shortChoice.root,full);
  await f.restart();
  assert.equal((await f.api('bootstrap')).sessions[0].id,session);
  assert.deepEqual(f.counts(),[1,1]);

  const duplicate=randomUUID(), duplicateSession=randomUUID();
  const db=new DatabaseSync(path.join(f.dir,'workspace.sqlite'));
  try {
    db.prepare('INSERT INTO projects(id,root,name) VALUES(?,?,?)').run(duplicate,short,'Separate legacy history');
    db.prepare('INSERT INTO sessions(id,project,title,main,updated) VALUES(?,?,?,?,?)')
      .run(duplicateSession,duplicate,'Other conversation',1,Date.now());
  } finally { db.close(); }
  assert.equal((await f.api('project',{root:short})).project.id,duplicate);
  assert.equal((await f.api('bootstrap')).sessions[0].id,duplicateSession);
  assert.equal((await f.api('project',{root:full})).project.id,projectId);
  assert.equal((await f.api('bootstrap')).sessions[0].id,session);
  assert.deepEqual(f.counts(),[2,2]);
});

test('cancelling the native folder picker leaves Work unselected', async t => {
  let calls = 0;
  const f = await fixture(t, () => ({pickDirectory:async () => { calls++; return undefined; }}));
  assert.equal((await f.api('bootstrap')).nativePicker, true);
  assert.equal((await f.api('project', {pick:true})).project, null); assert.equal(calls, 1);
  assert.equal((await f.api('bootstrap')).project, null); assert.deepEqual(f.counts(), [0, 0]);
});

test('the native picker can select the initial project without an existing project header', async t => {
  const f = await fixture(t, ({root}) => ({pickDirectory:async () => root}));
  assert.equal((await f.api('project', {pick:true})).project.root, fs.realpathSync.native(f.root));
  assert.equal((await f.api('bootstrap')).sessions.length, 1);
});

test('invalid, missing and non-directory choices leave the project selection state intact', async t => {
  const f = await fixture(t), file = path.join(f.root, 'source.ts'); fs.writeFileSync(file, 'keep');
  for (const root of ['relative/folder', path.join(f.dir, 'missing'), file]) {
    const response = await f.raw('project', {root}); assert.equal(response.status, 400);
    assert.equal((await f.api('bootstrap')).project, null); assert.deepEqual(f.counts(), [0, 0]);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('an old automatic example is retained but requires an explicit folder selection', async t => {
  let legacy, session;
  const f = await fixture(t, async ({dir}) => {
    legacy = path.join(dir, 'nuvora-starter'); fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, 'my-work.txt'), 'User changes');
    const store = await Store.open(path.join(dir, 'workspace.sqlite'));
    try { const project = store.openProject(legacy); session = store.sessions(project.id)[0].id; }
    finally {store.db.close();}
    return {};
  });
  const boot = await f.api('bootstrap'); assert.equal(boot.project, null); assert.deepEqual(boot.projects, []); assert.deepEqual(boot.sessions, []);
  assert.deepEqual(f.counts(), [1, 1]); assert.equal(fs.readFileSync(path.join(legacy, 'my-work.txt'), 'utf8'), 'User changes');
  await f.api('project', {root:legacy}); await f.restart();
  const chosen = await f.api('bootstrap'); assert.equal(chosen.project.root, fs.realpathSync.native(legacy)); assert.equal(chosen.sessions[0].id, session);
});

test('a missing remembered project returns to folder selection without deleting its history', async t => {
  const f = await fixture(t); await f.api('project', {root:f.root});
  fs.rmdirSync(f.root); await f.restart();
  assert.equal((await f.api('bootstrap')).project, null); assert.deepEqual(f.counts(), [1, 1]);
  assert.equal(fs.existsSync(path.join(f.dir, 'nuvora-starter')), false);
});

test('an explicit root and deferred desktop startup both support the folder-selection contract', async t => {
  const explicit = await fixture(t, ({root}) => ({root}));
  assert.equal((await explicit.api('bootstrap')).project.root, fs.realpathSync.native(explicit.root));
  const deferred = await fixture(t, () => ({deferWork:true}));
  assert.equal((await deferred.api('bootstrap')).project, null);
  assert.equal((await deferred.raw('project', {root:deferred.root})).status, 503);
  deferred.beginWork(); assert.ok((await deferred.api('project', {root:deferred.root})).project);
});
