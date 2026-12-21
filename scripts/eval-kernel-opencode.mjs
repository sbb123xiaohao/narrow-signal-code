// Live OpenCode V2 contract test for Linux/WSL. Expose only the built app,
// an isolated temporary home and loopback. No real model, API key or project.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {parseArgs} from 'node:util';

if(process.argv[2]!=='--isolated'){
  const {values}=parseArgs({options:{opencode:{type:'string'}}});
  if(process.platform!=='linux'||!values.opencode)
    throw Error('Use Linux or WSL with Bubblewrap and npm run eval:kernel:opencode -- --opencode /path/to/opencode');
  const root=path.resolve(import.meta.dirname,'..');
  const binary=await fs.realpath(values.opencode);
  const files=['dist','node_modules','package.json','tests/kernel-fixture.mjs','scripts/eval-kernel-opencode.mjs'];
  const child=spawnSync('bwrap',[
    '--die-with-parent','--new-session','--unshare-net','--unshare-pid','--unshare-ipc',
    '--ro-bind','/usr','/usr','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin',
    '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--dir','/tmp/home','--dir','/tmp/demo',
    '--ro-bind',binary,'/opencode','--ro-bind',process.execPath,'/node',
    ...files.flatMap(file=>['--ro-bind',path.join(root,file),'/work/'+file]),
    '--chdir','/tmp/demo','--clearenv','--setenv','HOME','/tmp/home','--setenv','PATH','/usr/bin:/bin',
    '--setenv','LANG','C.UTF-8','--setenv','XDG_CONFIG_HOME','/tmp/home/.config',
    '/node','/work/scripts/eval-kernel-opencode.mjs','--isolated',
  ],{stdio:'inherit',timeout:60_000});
  if(child.error)throw child.error;
  assert.equal(child.status,0,'Isolated OpenCode V2 integration failed');
} else {
  assert.equal(process.execPath,'/node');
  assert.equal(process.cwd(),'/tmp/demo');
  assert.equal(process.env.HOME,'/tmp/home');
  await integration();
}

async function integration(){
  const {fixture}=await import('../tests/kernel-fixture.mjs');
  const host='127.0.0.1',base='http://127.0.0.1:4379';
  const calls=[],auth='test-only';
  const local=http.createServer(async(req,res)=>{
    let raw='';
    for await (const part of req)raw+=part;
    const body=JSON.parse(raw);
    calls.push({url:req.url,body});
    const message={role:'assistant',content:'Received '+calls.length};
    const response={id:'fixture',model:'unit',created:1};
    if(!body.stream){
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({...response,object:'chat.completion',
        choices:[{index:0,message,finish_reason:'stop'}]}));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const [i,delta] of [message,{}].entries())res.write('data: '+JSON.stringify({...response,object:'chat.completion.chunk',
      choices:[{index:0,delta,finish_reason:i?'stop':null}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  let close,child,finished;
  try{
    local.listen(0,host);
    await once(local,'listening');
    const config={model:'acme/unit',providers:{acme:{
      name:'Offline fixture',env:['LOCAL_DEMO_KEY'],package:'@opencode/ai/providers/openai-compatible',
      settings:{apiKey:'dummy',baseURL:'http://127.0.0.1:'+local.address().port+'/v1'},
      models:{unit:{name:'Local fixture',limit:{context:8192,output:2048}}},
    }}};
    await fs.mkdir('/tmp/home/.config/opencode',{recursive:true});
    await fs.writeFile('/tmp/home/.config/opencode/opencode.jsonc',JSON.stringify(config));
    child=spawn('/opencode',['serve','--hostname',host,'--port','4379','--log-level','error'],{
      env:{...process.env,OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
        LOCAL_DEMO_KEY:'dummy',OPENCODE_SERVER_PASSWORD:auth},
      stdio:['ignore','ignore','inherit']});
    finished=once(child,'exit');
    process.env.NARROW_FIXTURE_OC_TOKEN=auth;
    const f=await fixture({after(fn){close=fn;}},()=>assert.fail('Wrong model address'));
    const provider={...f.provider,base,kind:'opencode',model:'acme/unit',env:'NARROW_FIXTURE_OC_TOKEN',promptCache:false};
    await f.api('settings',{provider,active:provider.id});
    const deadline=Date.now()+12_000;
    while(true){
      assert.ok(child.exitCode===null&&Date.now()<deadline,'OpenCode did not start');
      const check=await fetch(base+'/api/model',{signal:AbortSignal.timeout(1000),redirect:'error'}).catch(()=>null);
      if(check) {
        await check.body?.cancel();
        if(check.status===401)break;
      }
      await wait(100);
    }
    const started=Date.now();
    const {models}=await f.api('models',{provider});
    console.log('Catalog returned',models.length,'entries in',Date.now()-started,'ms.');
    assert.ok(models.includes('acme/unit')&&models.includes('@default'));
    for(const [i,model] of ['acme/unit','@default'].entries()){
      if(i)await f.api('settings',{provider:{...provider,model}});
      const events=await f.send({text:'Reply to message '+(i+1),files:i?[]:['app.ts']});
      assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
      const reply=(await f.view()).messages.at(-1);
      assert.equal(reply.text,'Received '+(i+1));
      assert.equal(reply.input,null);
      assert.equal(calls.length,i+1);
      assert.equal(calls[i].url,'/v1/chat/completions');
      assert.equal(calls[i].body.model,'unit');
      const sent=JSON.stringify(calls[i].body.messages);
      assert.match(sent,/export const flag = 21/);
      assert.match(sent,/Reply to message 1/);
      if(i)assert.match(sent,/Received 1/);
    }
    assert.equal(f.requests.length,0);
    console.log('OpenCode V2 passed. Basic authentication, catalog, selected and default models, history, two downstream calls.');
  }finally{
    if(child&&child.exitCode===null){
      child.kill();
      const kill=setTimeout(()=>child.kill('SIGKILL'),3000);
      await finished;
      clearTimeout(kill);
    }
    await close?.();
    local.closeAllConnections();
    local.close();
  }
}
