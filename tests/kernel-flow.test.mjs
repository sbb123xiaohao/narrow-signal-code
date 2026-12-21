import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { answer, fence, fixture, invoke } from './kernel-fixture.mjs';
import { planContext } from '../dist/server/context-budget.js';
import { examplePlugin, workspaceToolSource } from '../dist/shared/plugins.js';

// This is a deterministic prefix check, not a claim about billed cache tokens.
// Count identical complete request blocks, never simulated usage fields.
function blocks(body) {
  return [body.tools,body.system,body.instructions,...(body.messages??body.input)].filter(Boolean).map(item=>JSON.stringify(item));
}
function measure(requests) {
  let priorBytes=0, reused=0, intact=0;
  for (let i=1;i<requests.length;i++) {
    const before=blocks(requests[i-1]),after=blocks(requests[i]);
    priorBytes+=before.reduce((sum,line)=>sum+Buffer.byteLength(line),0);
    let n=0;
    while(n<before.length&&before[n]===after[n]) reused+=Buffer.byteLength(before[n++]);
    if(n===before.length)intact++;
  }
  return {priorBytes,reused,intact,transitions:requests.length-1};
}
const sequence=[['search-text',{query:'const flag'}],['read-lines',{path:'app.ts'}],['list-symbols',{path:'app.ts'}]];
for(const protocol of ['chat','anthropic','responses','fenced','local']) {
  test('stable multi-step prefix · '+protocol,async t=>{
    const f=await fixture(t,(body,i)=>{
      if(i===1)return fs.writeFile(path.join(f.root,'new.ts'),'Updated index.').then(()=>result());
      return result();
      function result(){
        if(i>=sequence.length)return answer(body,'Flag is 21.');
        const [tool,args]=sequence[i];
        return protocol==='fenced'?answer(body,fence({plugins:[{plugin:workspaceToolSource,tool,args}]})):
          invoke(body,tool,args,'item_'+i);
      }
    },{protocol,promptCache:protocol!=='local'});
    const data='Project request. '+ 'retain this exact context. '.repeat(200);
    const events=await f.send({text:data});
    assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
    assert.equal(f.requests.length,4);
    const stats=measure(f.requests);
    t.diagnostic(JSON.stringify({protocol,...stats}));
    const view=await f.view();
    assert.equal(view.messages.filter(m=>m.role==='user').length,1);
    assert.equal(view.pluginCalls.length,3);
    assert.equal(view.messages.at(-1).text,'Flag is 21.');
    assert.match(JSON.stringify(f.requests[3]),/new\.ts/);
    assert.ok(!JSON.stringify(view.messages).includes('Continue the current request'));
    assert.equal(stats.intact,3);
    assert.equal(stats.priorBytes,stats.reused);
    const last=f.requests[3],wire=JSON.stringify(last);
    if(protocol==='fenced'){
      for(const call of view.pluginCalls)assert.equal(wire.split(call.id).length-1,1);
    }else{
      const replies=protocol==='anthropic'
        ? last.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result').map(b=>[b.tool_use_id,b.content])
        : protocol==='responses'
          ? last.input.filter(m=>m.type==='function_call_output').map(m=>[m.call_id,m.output])
          : last.messages.filter(m=>m.role==='tool').map(m=>[m.tool_call_id,m.content]);
      assert.equal(replies.length,sequence.length);
      for(const [i,[tool]] of sequence.entries()){
        const call=view.pluginCalls.find(c=>c.tool===tool);
        assert.ok(call.id && !wire.includes(call.id));
        assert.equal(replies[i][0],'item_'+i);
        assert.deepEqual(JSON.parse(replies[i][1]),{
          plugin:call.plugin,tool,status:call.status,result:JSON.parse(call.output),
        });
      }
    }
    await f.send({text:'Next question.'});
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)),/Continue the current request/);
  });
}

test('unchanged selected files are sent once and replacements are appended exactly once',async t=>{
  const f=await fixture(t,async (body,i)=>{
    if (i===1) await fs.writeFile(path.join(f.root,'app.ts'),'export const newest = 74;\n');
    if(i>=sequence.length)return answer(body,'The updated file defines newest.');
    return invoke(body,'search-text',{query:'x'+i},'lookup_'+i);
  });
  const events=await f.send({files:['app.ts'],text:'Report on the attached file.'});
  assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
  assert.equal(f.requests.length,4);
  for(const [i,body] of f.requests.entries()) {
    const data=body.messages.filter(row=>row.role==='user').map(r=>r.content).join('\n');
    assert.equal(data.split('export const flag = 21;').length-1,1);
    assert.equal(data.split('export const newest = 74;').length-1,i>=2?1:0);
    assert.equal(data.split('workspace/app.ts').length-1,i>=2?2:1);
  }
  assert.equal(measure(f.requests).intact,3);
  const {messages}=await f.view();
  assert.equal(messages.filter(row=>row.role==='user').length,1);
  assert.deepEqual(messages[0].parts.map(p=>p.name),['workspace/app.ts']);
  await f.send({text:'A separate question.'});
  assert.match(f.requests.at(-1).messages[1].content,/export const flag = 21;/);
});

test('revised project rules invalidate even a matching run prefix',async t=>{
  const f=await fixture(t,async (body,i)=>{
    if(i)return answer(body,'New rule followed.');
    await fs.writeFile(path.join(f.root,'AGENTS.md'),'fixture-new-rule');
    return invoke(body,'search-text',{query:'flag'},'rules');
  });
  await fs.writeFile(path.join(f.root,'AGENTS.md'),'fixture-old-rule');
  assert.equal((await f.send()).at(-1).event,'done');
  assert.match(f.requests[0].messages[0].content,/fixture-old-rule/);
  assert.match(f.requests[1].messages[0].content,/fixture-new-rule/);
  assert.doesNotMatch(JSON.stringify(f.requests[1]),/fixture-old-rule/);
});

for(const historyTurns of [0,1]){
  test('a rolling session policy remains a hard boundary on follow-up requests · '+historyTurns,async t=>{
    const f=await fixture(t,(body,i)=>i===1?invoke(body,'read-lines',{path:'app.ts'},'item'):answer(body,'OK'));
    const choice=await f.enable({...examplePlugin,id:'short-replay',name:'Short replay',tools:[],runtime:{
      session:{order:'title',historyTurns},
    }});
    await f.send({text:'OLDER_SCOPE_MARKER'});
    const events=await f.send({text:'CURRENT_SCOPE_MARKER'});
    assert.equal(events.at(-1).event,'done');
    if (historyTurns===0) {
      assert.equal(f.requests.length,2);
      assert.equal(events.at(-1).data.reason,'context');
      assert.doesNotMatch(JSON.stringify(f.requests[1]),/OLDER_SCOPE_MARKER/);
    } else {
      assert.equal(f.requests.length,3);
      assert.match(JSON.stringify(f.requests[1]),/OLDER_SCOPE_MARKER/);
      assert.ok(!JSON.stringify(f.requests[2]).includes('OLDER_SCOPE_MARKER'));
      assert.match(JSON.stringify(f.requests[2]),/CURRENT_SCOPE_MARKER/);
    }
    await f.api('plugin',{action:'disable',...choice});
    await f.send({text:'Now restore.'});
    assert.match(JSON.stringify(f.requests.at(-1)),/OLDER_SCOPE_MARKER/);
  });
}

for(const local of [true,false])test('explicit project file references identify the available reader without loading source · '+local,async t=>{
  const f=await fixture(t,body=>answer(body,'File names acknowledged.'),{promptCache:!local});
  await fs.mkdir(path.join(f.root,'src'));
  await fs.writeFile(path.join(f.root,'src','settings.ts'),'NOT_AUTO_LOADED');
  const text='请先看 src/settings.ts 和 app.ts，说明配置。';
  const events=await f.send({mode:'plan',text});
  assert.equal(events.at(-1).event,'done');
  const {messages,tools}=f.requests[0], reader=tools.find(t=>t.function.name.startsWith('read-lines_')).function.name;
  const current=messages.at(-1).content;
  assert.ok(current.startsWith('Matched project paths'));
  assert.ok(current.includes(reader) && current.includes('src/settings.ts') && current.includes('app.ts'));
  assert.ok(current.indexOf(text)>current.indexOf(reader));
  assert.ok(!JSON.stringify(messages).includes('NOT_AUTO_LOADED'));
  assert.ok(!JSON.stringify(messages).includes('flag = 21'));
  const view=await f.view();
  assert.equal(view.messages[0].text,text);
  assert.equal(view.pluginCalls.length,0);
  await f.send({mode:'plan',text:'Follow-up.'});
  if(!local)assert.equal(f.requests[1].messages[1].content,current);
  assert.ok(!f.requests[1].messages.at(-1).content.includes('Matched project paths'));
});

test('avoid path hints on selected files, unrelated substrings and small text-only requests',async t=>{
  const f=await fixture(t,body=>answer(body,'OK'));
  for(const extra of [
    {text:'Change app.ts',files:['app.ts']},
    {text:'See other/app.ts or app.tsx or test-app.ts'},
    {text:'What is 2 + 2?'},
    {text:'Look at app.ts',attachments:[{name:'app.ts',type:'text',data:'Attachment'}]},
  ]) {
    await f.send(extra);
    assert.doesNotMatch(f.requests.at(-1).messages.at(-1).content,/Matched project paths/);
  }
  await f.api('settings',{provider:{...f.provider,context:2048}});
  await f.send({text:'Check app.ts.'});
  assert.equal(f.requests.at(-1).tools,undefined);
  assert.doesNotMatch(f.requests.at(-1).messages.at(-1).content,/Matched project paths/);
});

for(const attached of [false,true])test('OpenCode text generation preserves the full prior conversation and carries quoted evidence · '+attached,async t=>{
  const f=await fixture(t,(body,i)=>{
    const call={plugin:workspaceToolSource,tool:i?'read-lines':'search-text',args:i?{path:'app.ts'}:{query:'flag'}};
    return {data:{text:i<2?fence({plugins:[call]}):'From app.ts, flag is 21.'}};
  },{kind:'opencode',model:'studio/team/example',promptCache:false});
  const events=await f.send({text:'Inspect the flag in app.ts.',files:attached?['app.ts']:[]});
  assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
  assert.equal(f.requests.length,3);
  for(const [i,body] of f.requests.entries()){
    assert.ok(f.routes[i].endsWith('/api/experimental/generate/text'));
    assert.deepEqual(body.model,{providerID:'studio',id:'team/example'});
    assert.equal(body.tools,undefined);
    if (i) {
      const prior=f.requests[i-1].prompt;
      assert.ok(body.prompt.startsWith(attached?prior:prior.slice(0,-1)));
    }
  }
  assert.match(f.requests.at(-1).prompt,/flag = 21/);
  const view=await f.view();
  assert.equal(view.pluginCalls.length,2);
  assert.equal(view.messages.filter(m=>m.role==='user').length,1);
  assert.equal(view.messages.at(-1).text,'From app.ts, flag is 21.');
});

for(const protocol of ['chat','anthropic','responses'])test('native-only inspection returns results directly to the model · '+protocol,async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'21'):invoke(body,'read-lines',{path:'app.ts'},'direct'),{protocol});
  const events=await f.send({text:'Read app.ts and report the value.'});
  assert.equal(events.at(-1).event,'done');
  const body=f.requests[1],row=(body.messages??body.input).at(-1);
  if(protocol==='anthropic')assert.equal(row.content[0].tool_use_id,'direct');
  else if(protocol==='responses')assert.equal(row.call_id,'direct');
  else assert.equal(row.tool_call_id,'direct');
  assert.ok(!JSON.stringify(body).includes('Continue the current request'));
  const view=await f.view();
  assert.equal(view.messages.at(-1).text,'21');
  assert.ok(view.pluginCalls[0].id);
  assert.ok(!JSON.stringify(row).includes(view.pluginCalls[0].id));
  assert.match(JSON.stringify(row),/flag = 21/);
});

test('respect the workspace operation the user named rather than inserting an unrelated reader',async t=>{
  const f=await fixture(t,body=>answer(body,'OK'));
  for(const op of ['search-text','list-symbols','read-lines']){
    await f.send({text:'Use '+op+' on app.ts to inspect it.'});
    assert.doesNotMatch(f.requests.at(-1).messages.at(-1).content,/Matched project paths/);
  }
});

test('a direct native follow-up still ends with a user request if a gateway rejects tools',async t=>{
  const f=await fixture(t,(body,i,res)=>{
    if(!i)return invoke(body,'read-lines',{path:'app.ts'},'read_for_fallback');
    if(body.tools){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{param:'tools'}}));return;}
    return answer(body,'21');
  });
  const events=await f.send();
  assert.equal(events.at(-1).event,'done');
  assert.equal(f.requests[1].messages.at(-1).role,'tool');
  const {messages}=f.requests[2];
  assert.equal(messages.at(-1).role,'user');
  assert.match(messages.at(-2).content,/quoted data[\s\S]+flag = 21/);
  assert.equal((await f.view()).pluginCalls.length,1);
});

for (const protocol of ['chat','anthropic','responses','local'])test('second and later follow-ups preserve paired native history across a restart · '+protocol,async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Recorded.'):invoke(body,'read-lines',{path:'app.ts'},'read_record'),
    {protocol,promptCache:protocol!=='local'});
  for (const text of ['Read the source.','What value was found?','Where was it?','Explain that line.']) {
    const events=await f.send({text});
    assert.equal(events.at(-1).event,'done');
    if(f.requests.length===3)await f.restart();
  }
  const stats=measure(f.requests);
  assert.equal(stats.transitions,4);
  assert.equal(stats.intact,4,JSON.stringify(stats));
  const final=JSON.stringify(f.requests.at(-1));
  assert.equal(final.split('read_record').length-1,2);
  assert.equal(final.split('export const flag = 21;').length-1,1);
  assert.equal((await f.view()).pluginCalls.length,1);
});

test('a new run can reuse a provider ID without creating two visible native calls with that ID',async t=>{
  const f=await fixture(t,(body,i)=>i===0||i===2?invoke(body,'read-lines',{path:'app.ts'},'one_id'):answer(body,'Seen.'));
  for (const text of ['First inspection','Second inspection','Last question']) {
    assert.equal((await f.send({text})).at(-1).event,'done');
  }
  assert.equal((await f.view()).pluginCalls.length,2);
  for(const request of f.requests){
    const calls=request.messages.flatMap(row=>row.tool_calls??[]);
    assert.ok(calls.length<=1);
    assert.equal(calls.length,request.messages.filter(row=>row.role==='tool').length);
  }
  assert.equal(f.requests[3].messages.filter(row=>row.role==='tool').length,1);
  const final=JSON.stringify(f.requests.at(-1));
  assert.equal(final.split('export const flag = 21;').length-1,2);
});

test('the tool vocabulary is not revived just because the original provider becomes available again',async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Noted.'):invoke(body,'read-lines',{path:'app.ts'},'first_call'));
  await f.send();
  await f.api('settings',{provider:{...f.provider,model:'alternate'}});
  await f.send({text:'Explain the earlier outcome.'});
  assert.equal(f.requests[2].messages.some(row=>row.tool_calls),false);
  await f.api('settings',{provider:f.provider});
  await f.send({text:'Review.'});
  const final=JSON.stringify(f.requests[3]);
  assert.ok(!final.includes('first_call'));
  assert.equal(final.split('export const flag = 21;').length-1,1);
});

for (const protocol of ['chat','responses','anthropic'])test('fit a complete set of typed project tools on a 4096-token model · '+protocol,async t=>{
  const f=await fixture(t,(b,i)=>i||!b.tools?answer(b,'Finished.'):invoke(b,'read-lines',{path:'app.ts'},'get_file'),{context:4096,protocol});
  const draft={text:'Inspect this file.',files:['app.ts']};
  const preview=await f.api('prompt/context',f.request(draft));
  assert.equal(preview.blocker,null);
  assert.equal((await f.send(draft)).at(-1).event,'done');
  assert.equal(f.requests.length,2);
  const {tools}=f.requests[0];
  assert.ok(Buffer.byteLength(JSON.stringify(tools))<=4096);
  const functions=tools.map(t=>t.function??t);
  const read=functions.find(t=>t.name.startsWith('read-lines_'));
  const schema=read.parameters??read.input_schema;
  assert.equal(schema.properties.start.type,'integer');
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.required,['path']);
  const edit=functions.find(t=>t.name==='edit_file');
  assert.ok((edit.parameters??edit.input_schema).properties.oldText.description);
  assert.deepEqual(f.requests[1].tools,tools);
  const view=await f.view();
  assert.equal(view.messages[1].contextUsage.estimatedInput,preview.estimatedInput);
  assert.equal(view.pluginCalls[0].status,'done');
});

test('a large user selection takes priority over optional native schemas on a small model',async t=>{
  const f=await fixture(t,b=>answer(b,'Read.'),{context:4096});
  const data='content:\n'+'line\n'.repeat(1000)+'KEEP_THIS_TAIL\n';
  await fs.writeFile(path.join(f.root,'data.txt'),data);
  const draft={text:'Review the attached document.',files:['data.txt']};
  const preview=await f.api('prompt/context',f.request(draft));
  assert.equal(preview.blocker,null);
  assert.equal((await f.send(draft)).at(-1).event,'done');
  assert.equal(f.requests[0].tools,undefined);
  assert.ok(f.requests[0].messages.at(-1).content.includes(data));
  assert.equal((await f.view()).messages[1].contextUsage.estimatedInput,preview.estimatedInput);
});

for(const protocol of ['chat','responses','anthropic','local'])test('a long run retains complete native inspection pairs across restarts · '+protocol,async t=>{
  const f=await fixture(t,(body,i)=>i%2
      ? answer(body,'Recorded.')
      : invoke(body,'read-lines',{path:'app.ts'},'read_'+i+'_done'),
    {protocol,promptCache:protocol!=='local'});
  for(let count=0;count<19;count++){
    if(count===17)await f.restart();
    const end=(await f.send({text:'Read the value, round '+count})).at(-1);
    assert.equal(end.data.reason,'complete');
  }
  assert.equal(f.requests.length,38);
  const {transitions,intact}=measure(f.requests);
  assert.equal(intact,transitions);
  const last=JSON.stringify(f.requests.at(-1));
  for(let i=0;i<19;i++)assert.equal(last.split('read_'+(i*2)+'_done').length-1,2);
  assert.equal(last.split('export const flag = 21;').length-1,19);
  assert.equal((await f.view()).pluginCalls.length,19);
});

test('extra inspection history respects the provider, session policy, current selection and reused call IDs',async t=>{
  let ask=false,callId;
  const f=await fixture(t,(body,i)=>{
    if(!ask)return answer(body,'Checked.');
    ask=false;
    return invoke(body,'read-lines',{path:'app.ts'},callId);
  });
  for(let i=0;i<17;i++){
    await fs.writeFile(path.join(f.root,'app.ts'),'export const flag = '+(1000+i)+';\n');
    ask=true;callId='value_'+i+'_id';
    assert.equal((await f.send({text:'Read #'+i})).at(-1).data.reason,'complete');
  }
  const earlier='export const flag = 1000;';
  const send=async(extra={})=>{
    const events=await f.send({text:'What did we learn?',...extra});
    assert.equal(events.at(-1).event,'done');
    return JSON.stringify(f.requests.at(-1));
  };
  const oldRead=(await f.view()).pluginCalls.find(c=>JSON.stringify(c.output).includes(earlier));
  assert.ok(oldRead);
  const withResult=await send({toolResultId:oldRead.id});
  assert.equal(withResult.split(earlier).length-1,1);
  assert.ok(!withResult.includes('value_0_id'));
  // Use another fixture marker for provider- and policy-scope checks.
  ask=true;callId='value_17_id';
  await send();
  const second='export const flag = 1001;';
  assert.ok((await send()).includes(second));
  await f.api('settings',{provider:{...f.provider,model:'different'}});
  const other=await send();
  assert.ok(!other.includes(second));
  assert.ok(!other.includes('value_1_id'));
  await f.api('settings',{provider:f.provider});
  const choice=await f.enable({...examplePlugin,id:'short-view',name:'Short view',tools:[],runtime:{
    session:{order:'title',historyTurns:1},
  }});
  const limited=await send();
  assert.ok(!limited.includes(second));
  assert.ok(!limited.includes('value_1_id'));
  await f.api('plugin',{action:'disable',...choice});
  assert.ok((await send()).includes(second));
  ask=true;callId='value_1_id';
  const replacement=await send();
  assert.equal(replacement.split(callId).length-1,2);
  assert.ok(!replacement.includes(second));
  assert.equal((await f.view()).pluginCalls.length,19);
});

test('optional inspection recovery never drops selected files, exceeds budget or restores a partial group',async t=>{
  const f=await fixture(t,(body,i)=>{
    if(i%2)return answer(body,'OK.');
    const first=invoke(body,'read-lines',{path:'app.ts'},'native_'+i);
    if(i===0)first.choices[0].message.tool_calls.push(
      ...invoke(body,'list-symbols',{path:'app.ts'},'paired_id').choices[0].message.tool_calls);
    return first;
  });
  for(let i=0;i<17;i++){
    if(i===16) {
      const body=f.request({text:'Review.'});
      const preview=await f.api('prompt/context',body);
      assert.equal(preview.blocker,null);
    }
    const end=(await f.send({text:'Check the file.'})).at(-1);
    assert.equal(end.data.reason,'complete');
  }
  const afterBoundary=JSON.stringify(f.requests[32]);
  assert.ok(!afterBoundary.includes('paired_id'));
  assert.ok(!afterBoundary.includes('native_0'));
  await fs.writeFile(path.join(f.root,'selected.md'),'SELECTED_TOKEN '+'Keep this file. '.repeat(200));
  await f.api('settings',{provider:{...f.provider,context:8192}});
  const extra={text:'Read the source.',files:['selected.md']};
  const preview=await f.api('prompt/context',f.request(extra));
  assert.equal(preview.blocker,null);
  assert.ok(preview.omittedMessages>0);
  assert.ok(preview.estimatedInput<=preview.inputLimit);
  await f.send(extra);
  const wire=JSON.stringify(f.requests[34]);
  assert.ok(wire.includes('SELECTED_TOKEN'));
  assert.ok(!wire.includes('native_0')&&!wire.includes('paired_id'));
});

test('small windows make room for a native result without removing another turn or shortening constraints',()=>{
  const current={role:'user',text:'Check this value.',parts:[{name:'doc.txt',type:'text',data:'Keep me.'}]};
  const provider={context:1536};
  const text='The original goal. '+'Background text. '.repeat(60);
  const compare=(first,policy={})=>{
    const history=[{role:'user',text:first,parts:[]},{role:'assistant',text:'x'.repeat(4000),parts:[]},
      {role:'user',text:'Another recent turn.',parts:[]},{role:'assistant',text:'Current status. '.repeat(110),parts:[]}];
    history.at(-1).toolResults=[{id:'lookup',tool:'read-lines',result:{id:'result',status:'done',text:'Checked.'}}];
    const run=followUp=>planContext('Rules',history,current,provider,true,0,undefined,
      {ids:['goal','failed','recent','answer'],followUp,...policy});
    return [run(false),run(true)];
  };
  const [base,ready]=compare(text);
  assert.equal(ready.budget.omittedMessages,2);
  assert.equal(ready.budget.omittedMessages,base.budget.omittedMessages);
  assert.ok(ready.budget.estimatedInput<base.budget.estimatedInput);
  assert.deepEqual(ready.inputs.slice(0,-1),base.inputs.slice(0,-1));
  assert.ok(ready.inputs.at(-1).context.includes('The original goal.'));
  assert.equal(ready.inputs.at(-1).parts[0].data,'Keep me.');
  for(const pair of [compare('Do not write to the project. '+text),compare('必须保留这些配置。'+text),
      compare(text,{failures:[{message:'failed',id:'test',text:'Failed checks.'}]}),
      compare(text,{select:()=>[0]})]){
    assert.deepEqual(pair[1],pair[0]);
  }
});

test('server rejection can drop only spare inspections without hiding a single conversation turn',async t=>{
  let review=false,rejected=false;
  const f=await fixture(t,(body,i,res)=>{
    if(review){
      if(!rejected){
        rejected=true;
        res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{code:'context_length_exceeded'}}));
        return;
      }
      return answer(body,'Recovered.');
    }
    return i%2?answer(body,'Read.'):invoke(body,'read-lines',{path:'app.ts'},'inspect_'+i+'_id');
  });
  const file=path.join(f.root,'app.ts');
  await fs.writeFile(file,('export const example = "'+'z'.repeat(80)+'";\n').repeat(75));
  for(let i=0;i<18;i++){
    if(i===2)await fs.writeFile(file,'export const flag = 21;\n');
    assert.equal((await f.send({text:'Look up marker_'+i+'_end'})).at(-1).data.reason,'complete');
  }
  review=true;
  const events=await f.send({text:'Please summarize.'});
  assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
  assert.equal(f.requests.length,38);
  const [prior,next]=f.requests.slice(-2).map(b=>JSON.stringify(b));
  assert.ok(prior.includes('inspect_0_id'));
  assert.ok(!next.includes('inspect_0_id'));
  assert.ok(next.includes('inspect_34_id'));
  for(let i=0;i<18;i++)assert.ok(next.includes('marker_'+i+'_end'));
  const view=await f.view();
  assert.equal(view.pluginCalls.length,18);
  assert.equal(view.messages.at(-1).contextUsage.omittedMessages,0);
});

test('tool continuation keeps its initial prefix when a constrained conversation uses automatic excerpts',async t=>{
  const f=await fixture(t,(body,i)=>i%2?answer(body,'It is 21.'):invoke(body,'read-lines',{path:'app.ts'},'read_'+i),
    {context:8192});
  let trimmed=0;
  for(let round=0;round<12;round++){
    const question='Inspect the flag at location '+round+'. '+'This is supporting background for the current question. '.repeat(8);
    const old=f.requests.length;
    const events=await f.send({text:question,locale:'en',webSearch:false,workChecks:false});
    assert.equal(events.at(-1).data.reason,'complete');
    const calls=f.requests.slice(old);
    assert.equal(calls.length,2);
    if(JSON.stringify(calls[0]).includes('Earlier excerpts')){
      trimmed++;
      assert.equal(measure(calls).intact,1);
      assert.ok(JSON.stringify(calls[1]).includes(question.trim()));
    }
  }
  assert.ok(trimmed>0);
  assert.equal((await f.view()).pluginCalls.length,12);
});

test('only prior generated reader hints may be reclaimed when a bounded chat would otherwise discard whole turns',()=>{
  const history=Array.from({length:6},(_,i)=>[
    {role:'user',text:'Question '+i,reference:'Optional project reader guidance. '.repeat(45),
      parts:i===2?[{name:'file.md',type:'text',data:'Permanent attachment'}]:[]},
    {role:'assistant',text:'Observed answer '+i,parts:[],toolResults:[{id:'read_'+i,result:{id:'row_'+i,status:'done',text:'Archived proof '+i}}]},
  ]).flat();
  const current={role:'user',text:'Current question',reference:'Current reader',parts:[]};
  const original=structuredClone(history);
  const run=(policy,turns,trim=true,context=4096)=>planContext('Rules',history,current,{context},trim,0,turns,policy);
  const regular=run({});
  assert.ok(regular.budget.omittedTurns>0);
  const policy={followUp:true,previousStart:0};
  const restored=run(policy);
  assert.equal(restored.budget.omittedTurns,0);
  assert.equal(restored.budget.omittedMessages,0);
  assert.deepEqual(restored.inputs.map(m=>m.text),[...history,current].map(m=>m.text));
  assert.equal(restored.inputs[4].parts[0].data,'Permanent attachment');
  assert.deepEqual(restored.inputs[9],history[9]);
  assert.equal(restored.inputs.some(m=>m.reference?.startsWith('Optional')),false);
  assert.deepEqual(restored.inputs.at(-1),current);
  const recount=planContext('Rules',restored.inputs.slice(0,-1),current,{context:4096},false);
  assert.equal(restored.budget.estimatedInput,recount.budget.estimatedInput);
  assert.ok(restored.budget.estimatedInput<regular.budget.estimatedInput);
  assert.deepEqual(run(policy,undefined,false),run({},undefined,false));
  assert.deepEqual(run(policy,undefined,true,64000),run({},undefined,true,64000));
  assert.deepEqual(run({...policy,select:()=>[0]}),run({select:()=>[0]}));
  for(const previousStart of [-1,1,2.5,99,'0'])assert.equal(run({...policy,previousStart}).budget.omittedMessages,regular.budget.omittedMessages);
  for(const turns of [0,1,5]){
    const limited=run(policy,turns);
    assert.ok(limited.budget.omittedMessages>=history.length-turns*2);
    assert.ok(!JSON.stringify(limited.inputs).includes('Question 0'));
  }
  assert.deepEqual(history,original);
});

test('Responses accepts a follow-up after a native read and a service restart',async t=>{
  const f=await fixture(t,(body,i,res)=>{
    if(body.input.some(item=>item.role==='assistant'&&item.type!=='message')){
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{
        type:'invalid_request_error',message:"Cannot determine type of 'item'",
      }}));
      return;
    }
    return !i?invoke(body,'read-lines',{path:'app.ts'},'inspection_read'):answer(body,i===1?'The value is 21.':'21');
  },{protocol:'responses'});
  assert.equal((await f.send({mode:'plan',text:'Read app.ts to identify the flag.'})).at(-1).event,'done');
  await f.restart();
  assert.equal((await f.send({mode:'plan',text:'What was the number?'})).at(-1).event,'done');
  const view=await f.view();
  assert.equal(f.requests.length,3);
  assert.equal(view.pluginCalls.length,1);
  assert.equal(view.messages.at(-1).text,'21');
  const {input}=f.requests.at(-1);
  assert.deepEqual(input.filter(item=>item.role==='assistant'),[
    {type:'message',role:'assistant',content:'The value is 21.'},
  ]);
  assert.deepEqual(input.filter(i=>i.call_id==='inspection_read').map(i=>i.type),['function_call','function_call_output']);
});

async function crowdedTree(f) {
  await fs.mkdir(path.join(f.root,'many'));
  await fs.mkdir(path.join(f.root,'other'));
  await Promise.all(Array.from({length:185},(_,i)=>fs.writeFile(path.join(f.root,'many','unrelated-'+i+'.ts'),'export const v'+i+' = '+i+';')));
  await fs.writeFile(path.join(f.root,'other','billing-cycle.ts'),'export const billingCycle = "TARGET_REQUIRES_A_READ";');
}

for (const protocol of ['chat','responses','anthropic']) test('large projects suggest one likely source by name without attaching it · '+protocol,async t=>{
  const f=await fixture(t,(b,i)=>i===0?invoke(b,'read-lines',{path:'other/billing-cycle.ts'},'pay'):answer(b,'Recorded.'),{protocol,context:16384});
  await crowdedTree(f);
  const draft={mode:'plan',text:'Where is billingCycle declared?'};
  const preview=await f.api('prompt/context',f.request(draft));
  assert.equal(preview.blocker,null);
  assert.equal((await f.send(draft)).at(-1).event,'done');
  assert.equal(f.requests.length,2);
  const [first,next]=f.requests.map(req=>JSON.stringify(req));
  assert.match(first,/other\/billing-cycle\.ts/);
  assert.doesNotMatch(first,/TARGET_REQUIRES_A_READ|unrelated-12\.ts/);
  assert.match(next,/TARGET_REQUIRES_A_READ/);
  const view=await f.view();
  assert.equal(view.messages[1].contextUsage.estimatedInput,preview.estimatedInput);
  assert.equal(view.pluginCalls.length,1);
  assert.equal(view.pluginCalls[0].args.path,'other/billing-cycle.ts');
  assert.equal(measure(f.requests).intact,1);
  await fs.writeFile(path.join(f.root,'many','more.ts'),'same directory');
  await f.restart();
  await f.send({mode:'plan',text:'Follow up.'});
  assert.equal(measure(f.requests).intact,2);
});

test('explicit path beyond the previous overview and an attached file use distinct roles',async t=>{
  const f=await fixture(t,b=>answer(b,'Noted.'),{context:8192});
  await crowdedTree(f);
  await f.send({mode:'build',files:['app.ts'],text:'Check other/billing-cycle.ts before changing app.ts.'});
  const prompt=f.requests[0].messages.at(-1).content;
  assert.match(prompt,/Matched project paths[^\n]*other\/billing-cycle\.ts/);
  assert.doesNotMatch(prompt,/TARGET_REQUIRES_A_READ/);
  assert.match(prompt,/export const flag = 21/);
  assert.equal((await f.view()).pluginCalls.length,0);
});

test('large project hints never pick a duplicate basename or read a hidden file',async t=>{
  const f=await fixture(t,b=>answer(b,'Acknowledged.'));
  await crowdedTree(f);
  await fs.writeFile(path.join(f.root,'many','billing_cycle.py'),'IGNORED_VALUE');
  await fs.mkdir(path.join(f.root,'.private'));
  await fs.writeFile(path.join(f.root,'.private','red-button.ts'),'PRIVATE_VALUE');
  await f.send({mode:'plan',text:'Locate billingCycle, redButton and any missingName.'});
  assert.doesNotMatch(JSON.stringify(f.requests[0]),/billing_cycle\.py|billing-cycle\.ts|red-button\.ts|_VALUE|Possible source by filename/);
  assert.equal((await f.view()).pluginCalls.length,0);
});


test('a crowded overview is bounded and remains stable as an unrelated folder gains files',async ()=>{
  const {workspaceOutline,symbolReference}=await import('../dist/server/prompt-prefix.js');
  const paths=Array.from({length:260},(_,i)=>'src/lib'+Math.floor(i/20)+'/service-'+i+'.ts');
  const outline=workspaceOutline(paths);
  assert.deepEqual(workspaceOutline(['src/lib0/another.ts',...paths]),outline);
  assert.ok(outline.includes('src/lib12/'));
  const long=workspaceOutline(Array.from({length:1800},(_,i)=>'数据'.repeat(70)+i+'\\.ts'));
  assert.ok(Buffer.byteLength(long.map(p=>JSON.stringify(p)).join('\n'))<=1200);
  for(const text of ['readLog','READ_LOG','word','read-log.ts','nothing']) {
    const prompt=symbolReference(['src/read-log.ts'],text,'tool');
    if(text==='readLog'||text==='READ_LOG')assert.match(prompt,/src\/read-log\.ts/);
    else assert.equal(prompt,'');
  }
  assert.match(symbolReference(['src/read-log.ts'],'inspect read_log','tool'),/src\/read-log\.ts/);
  assert.equal(symbolReference(['src/read-log.ts','src/read_log.py'],'inspect readLog','tool'),'');
  assert.equal(symbolReference(['src/read-log.ts'],'repeat readLogService','tool'),'');
});

test('a third-party context component keeps its existing project list and disabling restores the outline',async t=>{
  const f=await fixture(t,b=>answer(b,'OK'));
  await crowdedTree(f);
  const choice=await f.enable({format:'nuvora-plugin-v2',id:'outline-context',name:'Context',description:'Select summary records.',
    version:'1.0.0',modes:['plan','build'],tools:[],runtime:{context:{code:'return [];'}}});
  await f.send({mode:'plan',text:'Look for billingCycle.'});
  assert.match(JSON.stringify(f.requests[0]),/Current workspace file index/);
  assert.doesNotMatch(JSON.stringify(f.requests[0]),/billing-cycle\.ts/);
  await f.api('plugin',{action:'disable',...choice});
  await f.send({mode:'plan',text:'Where is billingCycle?'});
  assert.match(f.requests[1].messages.at(-1).content,/Partial project outline/);
  assert.match(f.requests[1].messages.at(-1).content,/billing-cycle\.ts/);
  assert.doesNotMatch(JSON.stringify(f.requests),/TARGET_REQUIRES_A_READ/);
});

for(const protocol of ['chat','responses','anthropic'])test('a long first lookup keeps the whole result and a short reply-format reminder · '+protocol,async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'14'):invoke(b,'read-lines',{path:'other/billing-cycle.ts'},'long_read'),{protocol,context:16384});
  await crowdedTree(f);
  await fs.writeFile(path.join(f.root,'other/billing-cycle.ts'),'// line\n'.repeat(45)+'export const billingCycle = 14; // verified end');
  const request={mode:'plan',text:'Check the value of billingCycle. Reply only with the number.'};
  assert.equal((await f.send(request)).at(-1).event,'done');
  assert.equal(f.requests.length,2);
  assert.equal(measure(f.requests).intact,1);
  const next=f.requests[1],wire=JSON.stringify(next);
  assert.ok(wire.includes('verified end'));
  assert.ok(wire.indexOf('verified end')<wire.indexOf('follow the requested reply format'));
  assert.equal((next.messages??next.input).at(-1).role,'user');
  assert.equal(wire.split(request.text).length-1,1);
  const view=await f.view();
  assert.equal(view.messages.at(-1).text,'14');
  assert.equal(view.pluginCalls.length,1);
  assert.doesNotMatch(JSON.stringify(view.messages),/follow the requested reply format/);
});


test('an optional source reminder never displaces the result or the original question',async ()=>{
  const {extendPrefix}=await import('../dist/server/prompt-prefix.js');
  const question={role:'user',text:'Check the export.',parts:[]};
  const result={id:'r',status:'done',result:{text:'retained data '.repeat(160)}};
  const assistant={role:'assistant',text:'',parts:[],toolResults:[
    {id:'source',plugin:workspaceToolSource,tool:'read-lines',name:'read',args:{path:'value.ts'},result},
  ]};
  const prior={index:0,scope:'same',message:'a',inputs:[question],result:{text:''},system:'Rules',
    selected:new Map(),history:[],receipts:[],budget:{omittedMessages:0,omittedTurns:0}};
  const run=(context,guideLookup)=>extendPrefix(prior,{scope:'same',index:1,messages:[{role:'user',id:'q'},{role:'assistant',id:'a'}],
    assistant,guideLookup,directResults:true,receipts:[],selected:new Map(),parts:[],text:'Continue',schemas:'',outcomes:'',provider:{context}});
  const plain=run(4096,false);
  assert.deepEqual(plain.inputs,[question,assistant]);
  const full=run(4096,true);
  assert.deepEqual(full.inputs.slice(0,2),plain.inputs);
  assert.match(full.inputs.at(-1).text,/follow the requested reply format/);
  const tight=Math.ceil(plain.budget.estimatedInput*4/3);
  const limited=run(tight,true);
  assert.ok(limited);
  assert.deepEqual(limited.inputs,[question,assistant]);
  assert.equal(limited.budget.estimatedInput,plain.budget.estimatedInput);
  assert.equal(limited.budget.blocker,null);
  assert.equal(run(tight-64,true),undefined);
});
