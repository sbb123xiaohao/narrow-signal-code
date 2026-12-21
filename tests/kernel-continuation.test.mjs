import assert from 'node:assert/strict';
import test from 'node:test';
import {answer,fixture,invoke} from './kernel-fixture.mjs';

const marker='PRIVATE_TRANSPORT_FIXTURE';
const frame=events=>events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('');
function toolState(body,id,stream,res) {
  const reply=invoke(body,'read-lines',{path:'app.ts'},id);
  let events;
  if (body.input) {
    const info={id:'rs_'+id,type:'reasoning',encrypted_content:marker+'_'+id,summary:[]};
    reply.output.unshift(info);
    events=[{type:'response.output_item.done',output_index:0,item:info},
      {type:'response.output_item.done',output_index:1,item:reply.output[1]},
      {type:'response.completed',response:{status:'completed'}}];
  } else if (body.system) {
    const info={type:'thinking',thinking:marker+'_'+id,signature:'sig_'+id};
    const redacted={type:'redacted_thinking',data:'redacted_'+id};
    const text={type:'text',text:'Reading.'};
    const call=reply.content[0];
    reply.content.unshift(info,redacted,text);
    events=[{type:'message_start',message:{}},
      {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},
      {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:marker}},
      {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'_'+id}},
      {type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'sig_'+id}},
      {type:'content_block_stop',index:0},
      ...[redacted,text,call].flatMap((block,i)=>[{type:'content_block_start',index:i+1,content_block:block},{type:'content_block_stop',index:i+1}]),
      {type:'message_delta',delta:{stop_reason:'tool_use'}},{type:'message_stop'}];
  } else {
    const message=reply.choices[0].message;
    message.reasoning_content=marker+'_'+id;
    events=[{choices:[{delta:{reasoning_content:marker}}]},
      {choices:[{delta:{reasoning_content:'_'+id}}]},
      {choices:[{delta:{tool_calls:[{index:0,...message.tool_calls[0]}]},finish_reason:'tool_calls'}]}];
  }
  if (!stream) return reply;
  res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(events));
}
for(const protocol of ['chat','anthropic','responses']) {
  for(const stream of [false,true])test('only active native tool turns carry private protocol data · '+protocol+(stream?' SSE':' JSON'),async t=>{
    const f=await fixture(t,(body,i,res)=>i<2 ? toolState(body,'c'+i,stream,res) : answer(body,'Flag is 21.'),{protocol});
    const events=await f.send();
    assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
    assert.equal(f.requests.length,3);
    assert.ok(!JSON.stringify(events).includes(marker));
    for(let i=1;i<=2;i++) {
      const body=f.requests[i];
      for(let j=0;j<i;j++) {
        const id='c'+j;
        assert.equal(JSON.stringify(body).split(marker+'_'+id).length-1,1);
        if (protocol==='chat') {
          const row=body.messages.find(row=>row.tool_calls?.[0]?.id===id);
          assert.equal(row.reasoning_content,marker+'_'+id);
        } else if(protocol==='anthropic') {
          const parts=body.messages.find(row=>row.role==='assistant'&&row.content.some(b=>b.id===id)).content;
          assert.deepEqual(parts.map(b=>b.type),['thinking','redacted_thinking','text','tool_use']);
          assert.equal(parts[0].signature,'sig_'+id);
          assert.equal(parts[1].data,'redacted_'+id);
          assert.equal(parts[2].text,'Reading.');
        } else {
          const index=body.input.findIndex(item=>item.type==='function_call'&&item.call_id===id);
          assert.equal(body.input[index-1].encrypted_content,marker+'_'+id);
          assert.equal(body.input[index+1].call_id,id);
        }
      }
    }
    assert.ok(!JSON.stringify(await f.view()).includes(marker));
    for(const restart of [false,true]) {
      if(restart)await f.restart();
      await f.send({text:'Next question.'});
      assert.ok(!JSON.stringify(f.requests.at(-1)).includes(marker));
    }
  });
}

test('Responses preserves the order of opaque items interleaved with multiple calls',async t=>{
  const f=await fixture(t,(body,i)=>{
    if(i)return answer(body,'Verified.');
    const sequence=[['search-text',{query:'flag'}],['read-lines',{path:'app.ts'}]];
    return {status:'completed',output:sequence.flatMap(([name,args],j)=>[
      {type:'reasoning',id:'rs_'+j,encrypted_content:marker+j,summary:[]},
      ...invoke(body,name,args,'c'+j).output,
    ])};
  },{protocol:'responses'});
  const events=await f.send();
  assert.equal(events.at(-1).event,'done');
  const input=f.requests[1].input;
  assert.deepEqual(input.filter(i=>i.type).map(i=>[i.type,i.call_id??i.id]),[
    ['reasoning','rs_0'],['function_call','c0'],['reasoning','rs_1'],['function_call','c1'],
    ['function_call_output','c0'],['function_call_output','c1'],
  ]);
  assert.ok(!JSON.stringify(await f.view()).includes(marker));
});

for(const protocol of ['chat','anthropic','responses'])test('reused cross-run IDs retain only the active continuation · '+protocol,async t=>{
  const f=await fixture(t,(b,i,res)=>i%2===0?toolState(b,'reused',false,res):answer(b,'Read.'),{protocol});
  for(const text of ['First.','Another request.'])assert.equal((await f.send({text})).at(-1).event,'done');
  assert.equal(f.requests.length,4);
  assert.ok(!JSON.stringify(f.requests[2]).includes(marker));
  assert.equal(JSON.stringify(f.requests[3]).split(marker+'_reused').length-1,1);
  assert.ok(!JSON.stringify(await f.view()).includes(marker));
});

test('learn to quote older calls with missing reasoning but keep current tool state',async t=>{
  const f=await fixture(t,(b,i,res)=>{
    if(!i)return toolState(b,'old',false,res);
    if(i===1)return answer(b,'First result.');
    if(b.messages.some(m=>m.tool_calls&&!m.reasoning_content)) {
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'Missing reasoning_content'}}));
      return;
    }
    if(i===3)return toolState(b,'new',false,res);
    return answer(b,'Current result.');
  });
  for(const text of ['First.','Another question.'])assert.equal((await f.send({text})).at(-1).event,'done');
  assert.equal(f.requests.length,5);
  assert.ok(!JSON.stringify(f.requests[3]).includes(marker));
  const final=f.requests[4].messages;
  assert.equal(final.filter(m=>m.role==='tool').length,1);
  assert.equal(final.find(m=>m.tool_calls).reasoning_content,marker+'_new');
  assert.match(JSON.stringify(final),/quoted data/);
  assert.ok(!JSON.stringify(final).includes(marker+'_old'));
  assert.ok(!JSON.stringify(await f.view()).includes(marker));
});
