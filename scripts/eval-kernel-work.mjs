// Linux/WSL. A dedicated local llama-server is required. Use only its loopback
// port. The slot is reset before each fresh task. Never consult app settings.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {fixture} from '../tests/kernel-fixture.mjs';
import {projects,transferProjects,auditProjects,freshProjects,sealedProjects,novelProjects,wideProjects,seed,grade,projectOutcome} from '../tests/work-projects.mjs';
import {probeLinux} from '../dist/server/isolation-linux.js';

const {values}=parseArgs({options:{port:{type:'string'},only:{type:'string'},trials:{type:'string',default:'1'},
  thinking:{type:'boolean',default:false},attach:{type:'boolean',default:false},
  explain:{type:'boolean',default:false},'edit-from-reads':{type:'boolean'},
  transfer:{type:'boolean'},audit:{type:'boolean'},fresh:{type:'boolean'},blind:{type:'boolean'},novel:{type:'boolean'},wide:{type:'boolean'}}});
const port=Number(values.port),trials=Number(values.trials);
assert.ok(Number.isInteger(port)&&port>0&&port<=65535&&Number.isInteger(trials)&&trials>0&&trials<=10,
  'Usage: node scripts/eval-kernel-work.mjs --port PORT [--only TASK] [--trials 1..10] [--attach] [--edit-from-reads] [--explain] [--thinking] [--transfer|--audit|--fresh|--blind|--novel|--wide]');
assert.equal(probeLinux(),null,'The offline command sandbox must be available.');
const suites={transfer:transferProjects,audit:auditProjects,fresh:freshProjects,blind:sealedProjects,novel:novelProjects,wide:wideProjects};
const selected=Object.keys(suites).filter(name=>values[name]);
assert.ok(selected.length<=1,'Specify one suite only.');
const suite=suites[selected[0]]??projects;
const tasks=suite.filter(task=>!values.only||values.only===task.id);
assert.ok(tasks.length,'Unknown task');

// Capture only bounded differences in the disposable fixtures. No user files,
// hidden assertions, provider bodies, or reasoning are included in this report.
function delta(before,after) {
  let prefix=0,tail=0;
  while(prefix<before.length && before[prefix]===after[prefix])prefix++;
  while(tail<Math.min(before.length,after.length)-prefix && before.at(-tail-1)===after.at(-tail-1))tail++;
  const clip=value=>value.length<=240?value:value.slice(0,116)+'…'+value.slice(-116);
  return {line:before.slice(0,prefix).split(/\r\n?|\n/).length,
    removed:clip(before.slice(prefix,before.length-tail)),added:clip(after.slice(prefix,after.length-tail))};
}

function diagnostics(message,task) {
  return message.tool_calls?.map(({function:call})=>{
    let args;
    try{args=JSON.parse(call.arguments);}catch{return {invalid:true};}
    const file=typeof args?.path==='string' && (Object.hasOwn(task.files,args.path)||task.target.includes(args.path)) ? args.path : undefined;
    if(call.name!=='edit_file' || typeof args?.oldText!=='string' || typeof args.newText!=='string')return {file};
    return {file,oldSize:args.oldText.length,newSize:args.newText.length,unchanged:args.oldText===args.newText,
      change:file?delta(args.oldText,args.newText):undefined};
  });
}
async function post(route,body) {
  const response=await fetch('http://127.0.0.1:'+port+route,{redirect:'error',method:'POST',
    headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(240000),body:JSON.stringify(body)});
  assert.equal(response.status,200,route+' '+response.status);
  return response.json();
}
async function attempt(task,trial) {
  assert.equal((await post('/slots/0?action=erase',{})).id_slot,0);
  let cleanup;
  const trace=[];
  const started=Date.now();
  try{
    const f=await fixture({after(fn){cleanup=fn;}},async body=>{
      const data=await post('/v1/chat/completions',{...body,stream:false,stream_options:undefined,
        chat_template_kwargs:{enable_thinking:values.thinking},temperature:0,seed:23,max_tokens:values.thinking?2450:1024});
      const {message,finish_reason}=data.choices[0];
      const tools=message.tool_calls?.map(call=>call.function.name.replace(/_[a-f0-9]{12}$/,''))??[];
      trace.push({tools,finish:finish_reason,input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens,
        ...(values.explain?{proposals:diagnostics(message,task),codeExample:/^```/m.test(message.content??'')}:{})});
      return data;
    },{context:16384,promptCache:false});
    await fs.unlink(path.join(f.root,'app.ts'));
    await seed(f.root,task);
    // Preserve the original historical budget. The newer suites exercise
    // the actual default, including any future changes to it.
    if (suite===projects || suite===transferProjects) await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:12});
    // The control supplies existing targets, just like the file picker. A
    // missing file can never be selected and remains a creation task.
    const files=values.attach?task.target.filter(name=>Object.hasOwn(task.files,name)):[];
    const editFromReads=values['edit-from-reads']??(files.length===0);
    const events=await f.send({text:task.text,locale:/[\u4e00-\u9fff]/.test(task.text)?'zh-CN':'en',
      workChecks:false,webSearch:false,pluginIds:[],files,editFromReads,restrictedCommands:Boolean(task.test)});
    const view=await f.view(),end=events.at(-1);
    const result=await grade(f.root,task);
    const {complete,verified,read,passed}=projectOutcome(task,view,end,result);
    const evidence=values.explain?{
      edits:view.edits.map(e=>({path:e.path,status:e.status,...delta(e.before??'',e.after??'')})),
      checks:view.agent?.checks.map(({status,outdated})=>({status,outdated})),
      failure:passed?null:!result.scope?(result.changed.length||result.unexpected.length||result.missing.length?'scope':'no_change')
        :!result.accepted?'behavior':!read?'read':!verified?'verification':'incomplete',
    }:undefined;
    return {trial,task:task.id,attached:files,editFromReads,thinking:values.thinking,passed,complete,verified:task.test?verified:null,read:task.requiredRead?read:null,...result,evidence,status:end.data.code??end.data.reason,
      elapsedMs:Date.now()-started,trace};
  }finally{await cleanup?.();}
}
for(let trial=1;trial<=trials;trial++)for(const task of tasks)console.log(JSON.stringify(await attempt(task,trial)));
