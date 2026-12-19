import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {startServer} from '../dist/server/http.js';

const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
async function repo(t,initial=true){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'narrow git '));
  const root=path.join(base,'工作 tree');
  fs.mkdirSync(root);
  git(root,'init','-q','-b','main');
  git(root,'config','user.name','Narrow Signal fixture');
  git(root,'config','user.email','test@example.invalid');
  git(root,'config','commit.gpgSign','false');
  git(root,'config','core.autocrlf','false');
  git(root,'config','core.hooksPath',path.join(base,'empty-hooks'));
  const file='note.txt';
  fs.writeFileSync(path.join(root,file),'original\n');
  fs.writeFileSync(path.join(root,'.gitignore'),'scratch/\n');
  if(initial){git(root,'add','.');git(root,'commit','-q','-m','Start');}
  const server=await startServer({dir:path.join(base,'data'),root});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true});});
  const send=async(route,body,core='work')=>{
    const res=await fetch(server.address+'/api/'+route,{method:body?'POST':'GET',headers:{
      'X-Nuvora-Core':core,'X-Nuvora-Client':'workspace','Content-Type':'application/json'
    },body:body&&JSON.stringify(body)});
    const response=await res.json();
    if(!res.ok)throw Object.assign(Error(JSON.stringify(response)),response);
    return response;
  };
  const session=(await send('bootstrap')).sessions[0].id;
  const action=(action,options={})=>send('git',{action,session,confirm:true,trusted:true,...options});
  const status=()=>action('status');
  const change=async(actionName,opts={})=>action(actionName,{version:(await status()).version,...opts});
  const create=async(branch='isolate')=>change('create',{branch});
  const inspect=id=>change('preview',{id});
  const finish=async(name,id,previewVersion)=>
    change(name,{id,previewVersion:previewVersion??(await inspect(id)).version});
  return {root,file,session,send,status,action,change,create,inspect,finish};
}

test('local Git requires explicit trust, exact staging and the reviewed version, with literal pathspecs and partial staging',async t=>{
  const {root,file,session,send,status,action,change}=await repo(t);
  await assert.rejects(action('status',{trusted:false}),{code:'git_trust'});
  await assert.rejects(action('push'),{code:'git_trust'});
  await assert.rejects(action('commit',{confirm:false}),{code:'git_confirm'});
  const state=await status();
  assert.equal(state.branch,'main');
  assert.equal(state.history[0].subject,'Start');
  const special='-报告 [1].txt';
  fs.writeFileSync(path.join(root,special),'你好\n');
  fs.writeFileSync(path.join(root,'-报告 1.txt'),'other\n');
  await assert.rejects(action('stage',{version:state.version,paths:[special]}),{code:'git_changed'});
  await assert.rejects(change('stage',{paths:['../bad']}),{code:'git_changed'});
  assert.match((await change('diff',{path:special})).diff,/你好/);
  await change('stage',{paths:[special]});
  assert.deepEqual((await status()).changes.filter(f=>f.staged).map(f=>f.path),[special]);
  await change('unstage',{paths:[special]});
  fs.writeFileSync(path.join(root,file),'reviewed\n');
  await change('stage',{paths:[file]});
  const previous=(await status()).version;
  fs.writeFileSync(path.join(root,file),'unstaged\n');
  assert.match((await change('diff',{path:file,staged:true})).diff,/reviewed/);
  assert.match((await change('diff',{path:file})).diff,/unstaged/);
  await assert.rejects(action('commit',{version:previous,paths:[file],message:'old'}),{code:'git_changed'});
  await change('stage',{paths:[special]});
  await assert.rejects(change('commit',{paths:[file],message:'omit'}),{code:'git_changed'});
  await change('commit',{paths:[file,special],message:'Selected only'});
  assert.equal(git(root,'show','HEAD:'+file),'reviewed');
  assert.equal(fs.readFileSync(path.join(root,file),'utf8'),'unstaged\n');
  await assert.rejects(change('switch',{branch:'other'}),{code:'git_dirty'});
  await send('agent/control',{session,action:'configure',readOnly:true});
  await assert.rejects(change('stage',{paths:[file]}),{code:'agent_readonly'});
  assert.equal((await status()).history[0].subject,'Selected only');
});

test('unborn index, local branches and detached working trees are handled without resetting files',async t=>{
  const {root,file,status,change}=await repo(t,false);
  assert.equal((await status()).head,'');
  await change('stage',{paths:[file]});
  await change('unstage',{paths:[file]});
  assert.ok(fs.existsSync(path.join(root,file)));
  const paths=[file,'.gitignore'];
  await change('stage',{paths});
  await change('commit',{paths,message:'First'});
  await change('branch',{branch:'fix/test'});
  assert.equal((await status()).branch,'fix/test');
  await change('switch',{branch:'main'});
  assert.equal((await status()).branch,'main');
  await assert.rejects(change('create',{branch:'--force'}),{code:'git_branch'});
  await assert.rejects(change('create',{branch:'bad..name'}),{code:'git_branch'});
});

test('worktree lifecycle isolates edits, requires a fresh preview, protects ignored files and removes only clean managed trees',async t=>{
  const {root,file,create,inspect,finish,status}=await repo(t);
  const tree=await create();
  assert.ok((await status()).worktrees.some(row=>row.id===tree.id));
  const disk=path.join(tree.root,file);
  fs.writeFileSync(disk,'isolated\n');
  assert.equal(fs.readFileSync(path.join(root,file),'utf8'),'original\n');
  assert.ok((await inspect(tree.id)).dirty);
  await assert.rejects(finish('remove',tree.id),{code:'git_remove_blocked'});
  git(tree.root,'commit','-qam','Isolated change');
  const review=await inspect(tree.id);
  assert.equal(review.canMerge,true);
  assert.match(review.diff,/\+isolated/);
  fs.writeFileSync(disk,'latest\n');
  git(tree.root,'commit','-qam','Second change');
  await assert.rejects(finish('merge',tree.id,review.version),{code:'git_changed'});
  await finish('merge',tree.id);
  assert.equal(fs.readFileSync(path.join(root,file),'utf8'),'latest\n');
  const scratch=path.join(tree.root,'scratch');
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(scratch,'untracked.txt'),'never erase');
  assert.ok((await inspect(tree.id)).ignored);
  await assert.rejects(finish('remove',tree.id),{code:'git_remove_blocked'});
  assert.ok(fs.existsSync(path.join(scratch,'untracked.txt')));
  fs.rmSync(scratch,{recursive:true});
  git(root,'worktree','lock',tree.root);
  await assert.rejects(finish('remove',tree.id),{code:'git_remove_blocked'});
  git(root,'worktree','unlock',tree.root);
  await finish('remove',tree.id);
  assert.ok(!fs.existsSync(tree.root));
  assert.ok((await status()).branches.includes(tree.branch));
  await assert.rejects(inspect(tree.id),{code:'git_tree_changed'});
});

test('worktree divergence and foreign branch changes fail closed',async t=>{
  const {root,file,create,inspect,finish}=await repo(t);
  const tree=await create('isolated-other');
  for(const dir of [root,tree.root]){
    fs.writeFileSync(path.join(dir,file),dir+'\n');
    git(dir,'commit','-qam','Diverging');
  }
  assert.equal((await inspect(tree.id)).canMerge,false);
  await assert.rejects(finish('merge',tree.id),{code:'git_merge_blocked'});
  git(tree.root,'switch','-q','-c','unrelated');
  await assert.rejects(inspect(tree.id),{code:'git_tree_changed'});
  assert.ok(fs.existsSync(tree.root));
});

test('initializing a local repository is explicit and refuses nested or existing repositories',async t=>{
  const {send}=await repo(t);
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'git-init-test-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  await send('project',{root:base});
  const session=(await send('bootstrap')).sessions[0].id;
  const body={session,action:'init',trusted:true,confirm:true};
  await assert.rejects(send('git',{...body,confirm:false}),{code:'git_confirm'});
  await send('git',body);
  assert.equal(git(base,'symbolic-ref','HEAD'),'refs/heads/main');
  await assert.rejects(send('git',body),{code:'git_nested'});
  const nested=path.join(base,'nested');
  fs.mkdirSync(nested);await send('project',{root:nested});
  await assert.rejects(send('git',{...body,session:(await send('bootstrap')).sessions[0].id}),{code:'git_nested'});
  assert.ok(!fs.existsSync(path.join(nested,'.git')));
});

test('a selected Git guard can veto a commit, a removed service cannot, and no hook can force a write',async t=>{
  const {session,send,root,file,status,change}=await repo(t);
  const selection={};
  for(const [name,kind] of [['agent-guards','hooks'],['agent-review-service','service:guard']]){
    const source=fs.readFileSync(new URL('../docs/examples/'+name+'.json',import.meta.url),'utf8');
    const {id}=JSON.parse(source);
    await send('plugin',{action:'save',source});
    const get=async()=>({id,revision:(await send('overview')).plugins.find(p=>p.manifest.id===id).revision});
    await send('plugin',{action:'enable',...await get()});
    selection[kind]=await get();
  }
  await send('plugin/runtime',{selections:selection});
  fs.writeFileSync(path.join(root,file),'blocked\n');
  await change('stage',{paths:[file]});
  const commit=()=>change('commit',{paths:[file],message:'Reviewed'});
  await assert.rejects(commit(),{code:'hook_denied'});
  assert.equal(git(root,'log','-1','--pretty=%s'),'Start');
  assert.ok((await send('agent/hooks',{session})).some(row=>row.event==='git.before'&&row.decision==='deny'));
  await send('plugin',{action:'disable',...selection['service:guard']});
  await commit();
  assert.equal((await status()).history[0].subject,'Reviewed');
});
