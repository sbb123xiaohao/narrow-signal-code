import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../dist/server/http.js';

export const fence = data => 'Reviewed.\n' + '\x60'.repeat(3) + 'nuvora\n' + JSON.stringify(data) + '\n' + '\x60'.repeat(3);
export function answer(body, text, usage) {
  if (body.input) return {status:'completed', output_text:text, usage};
  if (body.system) return {content:[{type:'text',text}], stop_reason:'end_turn', usage};
  return {choices:[{message:{role:'assistant',content:text}, finish_reason:'stop'}], usage};
}

export function invoke(body, prefix, args, id) {
  const tool = body.tools.map(t=>t.function??t).find(t=>t.name.startsWith(prefix+'_'));
  assert.ok(tool, prefix);
  const name = tool.name;
  const call = {name,arguments:JSON.stringify(args)};
  if (body.input) return {status:'completed',output:[{type:'function_call',call_id:id,...call}]};
  if (body.system) return {content:[{type:'tool_use',id,name,input:args}],stop_reason:'tool_use'};
  return {choices:[{message:{tool_calls:[{type:'function',id,function:call}]},finish_reason:'tool_calls'}]};
}

export async function fixture(t, responder, {protocol='chat', core='work', trim=true, approval='full', ...options}={}) {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'narrow-kernel-'));
  const root=path.join(dir,'project'), requests=[], routes=[], errors=[];
  await fs.mkdir(root);
  await fs.writeFile(path.join(root,'app.ts'),'export const flag = 21;\n');
  const model=http.createServer(async(req,res)=>{
    try {
      let raw='';
      for await (const chunk of req) raw+=chunk;
      const body=raw ? JSON.parse(raw) : {};
      routes.push(req.url);
      const index=requests.push(body)-1;
      const value=await responder(body,index,res,req);
      if (value!==undefined) res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(value));
    } catch(error) {errors.push(error);res.destroy();}
  });
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  const start=()=>startServer({dir:path.join(dir,'data'),root});
  let app=await start();
  t.after(async()=>{
    model.closeAllConnections();
    model.close();
    await app.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
    assert.deepEqual(errors,[]);
  });
  const api=async(route,data,status=200)=>{
    const r=await fetch(app.address+'/api/'+route,{headers:{'X-Nuvora-Core':core,'X-Nuvora-Client':'workspace','Content-Type':'application/json'},
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined});
    const payload=await r.text();
    assert.equal(r.status,status,route+' '+payload.slice(0,220));
    return route==='prompt'&&status===200 ? payload.trim().split('\n').map(line=>JSON.parse(line)) : JSON.parse(payload);
  };
  const {sessions}=await api('bootstrap'),session=sessions[0].id;
  const base='http://127.0.0.1:'+model.address().port+'/v1';
  const provider={id:'test',name:'Fixture',env:'',kind:protocol==='anthropic'?'anthropic':'compatible',model:'local-test',
    base:base+(protocol==='responses'?'/responses':''),context:64_000,promptCache:true,inputRate:1,outputRate:2,...options};
  await api('settings',{provider,active:provider.id,trim,approval});
  const request=(extra={})=>({session,mode:core==='work'?'build':'chat',text:'Find the flag.',locale:'en',
    id:randomUUID(),attachments:[],files:[],skillIds:[],...extra});
  const send=(extra,status)=>api('prompt',request(extra),status);
  const view=()=>api('session?id='+session);
  const restart=async()=>{await app.close();app=await start();};
  const enable=async(manifest,components=Object.keys(manifest.runtime??{}))=>{
    const {id}=manifest;
    const revision=async()=>(await api('overview')).plugins.find(p=>p.manifest.id===id).revision;
    await api('plugin',{action:'save',source:JSON.stringify(manifest)});
    await api('plugin',{action:'enable',id,revision:await revision()});
    const selected={id,revision:await revision()};
    if(components.length)await api('plugin/runtime',{selections:Object.fromEntries(components.map(k=>[k,selected]))});
    return selected;
  };
  return {api,request,send,view,root,dir,base,provider,session,requests,routes,restart,enable,get address(){return app.address;}};
}
