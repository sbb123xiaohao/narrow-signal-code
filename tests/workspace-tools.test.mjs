import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectTools, workspaceTarget, runWorkspaceTool } from '../dist/server/workspace-tools.js';
import { manifest } from '../dist/server/plugins.js';

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-')));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  fs.mkdirSync(path.join(root, 'src'));
  const put = (name,text) => fs.writeFileSync(path.join(root, name),text);
  put('src/one.ts', 'export function hello() {\r\n  return "HELLO";\r\n}\r\n');
  put('src/two.ts', 'hello();\nhelloWorld();\nconst $值 = 1;\n');
  put('a.txt', 'a\nb\n');
  put('b.txt', 'a\nc\n');
  return {root, put, run:(op,args={},check=()=>{}) => runWorkspaceTool(root, op, args, check)};
}

test('project explorer provides indexed navigation, line ranges, outline, lexical matches and line diff', async t => {
  const {run} = project(t);
  assert.deepEqual((await run('list-directory')).results.at(-1),{path:'src',directory:true});
  const files = ['src/one.ts','src/two.ts'];
  assert.deepEqual((await run('list-directory',{directory:'src'})).results.map(row=>row.path),files);
  assert.deepEqual((await run('find-files',{pattern:'src/**/*.ts'})).results.map(row=>row.path),files);
  assert.deepEqual((await run('read-lines',{path:files[0],start:2,end:2})).results,
    [{line:2,column:1,text:'  return "HELLO";'}]);
  assert.deepEqual((await run('list-symbols',{path:files[1]})).results.map(row=>row.line),[3]);
  assert.equal((await run('search-text',{query:'HELLO',caseSensitive:false,pattern:'**/*.ts'})).results.length,4);
  assert.equal((await run('search-text',{query:'hello()'})).results.length,2);
  assert.equal((await run('find-references',{name:'hello'})).results.length,2);
  assert.equal((await run('find-references',{name:'$值'})).results.length,1);
  assert.deepEqual((await run('compare-files',{path:'a.txt',other:'b.txt'})).results,
    [{kind:'remove',line:2,column:1,text:'b\n'},{kind:'add',line:2,column:1,text:'c\n'}]);
});

test('project explorer limits inputs and never searches hidden paths, links, binary or oversized files', async t => {
  const {root,run,put} = project(t);
  put('.env','sensitive'); put('credentials.json','sensitive');
  put('binary.bin','sensitive\0'); put('huge.txt','sensitive'.repeat(250000));
  if (process.platform !== 'win32') fs.symlinkSync('.env', path.join(root,'public.txt'));
  else {
    const secret=path.join(root,'.private');
    fs.mkdirSync(secret);
    put('.private/secret.txt','sensitive');
    fs.symlinkSync(secret,path.join(root,'linked'),'junction');
    await assert.rejects(run('read-lines',{path:'linked/secret.txt'}));
  }
  for (const name of ['../file','/etc/test','C:/abc','src/.env','.env','credentials.json','src\\one.ts']) {
    assert.equal(workspaceTarget('read-lines',{path:name}), undefined);
  }
  for (const pattern of ['../**', 'a/{x,y}', 'a@(b)', 'a[b]', '**/'.repeat(20)]) {
    assert.equal(workspaceTarget('find-files',{pattern}),undefined);
  }
  assert.equal(workspaceTarget('read-lines',{path:'a.txt',start:3,end:1}),undefined);
  assert.equal(workspaceTarget('find-references',{name:'(.*)'}),undefined);
  assert.equal(workspaceTarget('search-text',{query:'ok',cursor:'-1:0'}),undefined);
  const found = await run('search-text',{query:'sensitive'});
  assert.equal(found.skipped,2);
  assert.deepEqual(found.results,[]);
  for (const name of ['binary.bin','huge.txt','public.txt','no.txt']) await assert.rejects(run('read-lines',{path:name}));
});

test('project explorer pages preserve long Unicode lines and recheck authority during a search', async t => {
  const {put,run} = project(t);
  const source = '🎁'.repeat(8000)+'\n'+'hit\n'.repeat(150);
  put('long.txt',source);
  let cursor;
  const lines = new Map();
  do {
    const page = await run('read-lines',{path:'long.txt',cursor});
    assert.ok(Buffer.byteLength(JSON.stringify(page))<16384);
    for (const row of page.results) lines.set(row.line,(lines.get(row.line)??'')+row.text);
    cursor=page.next;
  } while (cursor);
  assert.equal([...lines.values()].join('\n')+'\n',source);
  const hits=[];
  do {
    const page=await run('search-text',{pattern:'**/*.txt',query:'hit',cursor});
    hits.push(...page.results.map(row=>row.line));
    cursor=page.next;
  } while (cursor);
  assert.deepEqual(hits,Array.from({length:150},(_,i)=>i+2));
  let checks=0;
  await assert.rejects(run('search-text',{query:'hit'},()=>{if (++checks>1) throw Error('revoked');}),/revoked/);
});

test('workspace manifests use host-defined schemas and reject chat, scripts and unsupported operations', () => {
  const sample = JSON.parse(fs.readFileSync(new URL('../docs/examples/project-reader.json',import.meta.url)));
  const normalized=manifest(sample);
  assert.equal(normalized.tools[0].parameters.path.required,true);
  assert.deepEqual(manifest(normalized),normalized);
  assert.throws(()=>manifest({...sample,id:projectTools.id}));
  assert.deepEqual(projectTools.tools.find(tool=>tool.workspace==='read-lines'), {...normalized.tools[0],id:'read-lines'});
  assert.throws(()=>manifest({...sample,modes:['chat','build']}));
  assert.throws(()=>manifest({...sample,format:'nuvora-plugin-v1'}));
  for (const extra of [{code:'return 1'},{workspace:'delete'},{files:'selected'},{runtime:'node'},{mcp:{}}]) {
    assert.throws(()=>manifest({...sample,tools:[{...sample.tools[0],...extra}]}));
  }
});

test('exploration goes past the bounded overview, including large UTF-8 lines, search and safe snapshots', async t => {
  const {root,run,put}=project(t);
  const {populateProject}=await import('../dist/server/sandbox-files.js');
  const {scan}=await import('../dist/server/files.js');
  for(let i=0;i<1810;i++) put('src/f'+i+'.ts','export {};');
  put('zzz.ts','长'.repeat(160000)+'\nconst afterLimit = true;\n');
  assert.equal(scan(root).truncated,true);
  assert.deepEqual((await run('find-files',{pattern:'zzz.ts'})).results.map(x=>x.path),['zzz.ts']);
  const hit=await run('search-text',{query:'afterLimit'});
  assert.equal(hit.results[0].path,'zzz.ts');
  assert.equal(hit.indexTruncated,false);
  const page=await run('read-lines',{path:'zzz.ts',start:2,end:2});
  assert.equal(page.results[0].text,'const afterLimit = true;');
  assert.equal(page.version,undefined,'inspection must not authorize a full edit of a large file');
  const snap=populateProject(root);
  assert.ok(snap.originals.has('zzz.ts'));
  assert.equal(snap.omitted,false);
  put('oversize.txt','a'.repeat(2*1024*1024+1));
  assert.equal((await run('search-text',{query:'none',pattern:'*.txt'})).skippedByReason.oversized,1);
  assert.equal(populateProject(root).coverage.exclusions.oversized,1);
});

test('language navigation uses the selected symbol, follows imports, labels fallbacks and ignores comments',async t=>{
  const {run,put}=project(t);
  for(const file of ['a','b'])put(file+'.ts','export function start() {}\nstart();\n// start\n');
  put('use.ts',"import {start} from './a';\nstart();\n");
  const args={path:'a.ts',line:2,column:2,action:'references'};
  const refs=await run('navigate-code',args);
  assert.equal(refs.navigation.method,'typescript');
  assert.deepEqual(refs.results.map(x=>x.path+':'+x.line).sort(),['a.ts:1','a.ts:2','use.ts:1','use.ts:2']);
  const definition=await run('navigate-code',{...args,path:'use.ts',action:'definition'});
  assert.equal(definition.results[0].path,'a.ts');
  const hover=await run('navigate-code',{...args,action:'hover'});
  assert.match(hover.results[0].text,/function start/);
  put('c.py','def start(): pass\n');
  const fallback=await run('navigate-code',{...args,path:'c.py',line:1,column:6});
  assert.equal(fallback.navigation.method,'lexical');
  assert.equal(fallback.navigation.reason,'unsupported_language');
  await assert.rejects(run('navigate-code',{...args,column:30}));
  await assert.rejects(run('navigate-code',{...args,path:'.env'}));
});
