import assert from 'node:assert/strict';
import test from 'node:test';
import { answer, fixture, invoke } from './kernel-fixture.mjs';

const older={text:'Keep working locally. '+ 'old test material. '.repeat(1300)};
const current={text:'Report the value precisely.',attachments:[{name:'guide.txt',type:'text',data:'IN_SCOPE_ATTACHMENT'}]};
const reject=(res,message='This model’s maximum context length is 8,192 tokens.',code='context_length_exceeded')=>{
  res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{code,message}}));
};
const event=(res,frames)=>{res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''));};
const size=body=>Buffer.byteLength(JSON.stringify(body));
const ok=events=>assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));

for(const [core,protocol] of [['work','chat'],['daily','chat'],['work','responses'],['daily','anthropic']]) {
  test('recover once after an upstream context rejection · '+core+' '+protocol,async t=>{
    const f=await fixture(t,(body,i,res)=>{
      if (i===1) {
        if(protocol==='anthropic')return reject(res,'prompt is too long: 10500 tokens > 8192 maximum','invalid_request_error');
        if(protocol==='responses')return event(res,[{type:'response.failed',response:{error:{code:'context_length_exceeded'}}}]);
        return reject(res);
      }
      return answer(body,i?'Value 21.':'OK');
    },{core,protocol});
    ok(await f.send(older));
    const events=await f.send({...current,files:core==='work'?['app.ts']:[]});
    ok(events);
    assert.equal(events.filter(x=>x.event==='start').length,1);
    assert.equal(events.filter(x=>x.event==='activity'&&x.data.phase==='retrying').length,1);
    assert.equal(f.requests.length,3);
    const [before,after]=f.requests.slice(1);
    assert.ok(size(after)<size(before)*0.7);
    assert.ok(JSON.stringify(after).includes(current.text));
    assert.ok(JSON.stringify(after).includes(current.attachments[0].data));
    if(core==='work')assert.ok(JSON.stringify(after).includes('export const flag = 21;'));
    assert.equal(after.prompt_cache_key,before.prompt_cache_key);
    if(protocol==='anthropic')assert.deepEqual(after.cache_control,before.cache_control);
    const {messages}=await f.view();
    assert.equal(messages.length,4);
    assert.equal(messages[0].text,older.text.trim());
    assert.equal(messages[3].text,'Value 21.');
    assert.equal(messages[3].contextUsage.omittedMessages,2);
    assert.equal((await f.api('bootstrap')).settings.providers.find(p=>p.id==='test').context,64_000);
  });
}

test('a second context rejection ends the attempt and never commits a partial exchange',async t=>{
  const f=await fixture(t,(body,i,res)=>i?reject(res):answer(body,'OK'));
  ok(await f.send(older));
  const events=await f.send(current);
  assert.equal(events.at(-1).data.code,'context_large');
  assert.equal(f.requests.length,3);
  assert.ok(size(f.requests[2])<size(f.requests[1])*0.7);
  assert.equal((await f.view()).messages.length,2);
});

for(const [label,options] of [['trim disabled',{trim:false}],['limit disabled',{contextLimit:false}],['no removable history',{}]]) {
  test('context retry respects '+label,async t=>{
    const f=await fixture(t,(body,i,res)=>i||!Object.keys(options).length?reject(res):answer(body,'OK'),options);
    if(Object.keys(options).length)ok(await f.send(older));
    const before=f.requests.length;
    const events=await f.send(current);
    assert.equal(events.at(-1).data.code,'context_large');
    assert.equal(before+1,f.requests.length);
    assert.equal((await f.view()).messages.length,2*before);
  });
}

test('a context error after a billable frame never retries',async t=>{
  const f=await fixture(t,(body,i,res)=>i?event(res,[
    {type:'response.in_progress',response:{usage:{input_tokens:99}}},
    {type:'response.failed',response:{error:{code:'context_length_exceeded'}}},
  ]):answer(body,'OK'),{protocol:'responses'});
  ok(await f.send(older));
  const events=await f.send(current);
  assert.equal(events.at(-1).data.code,'context_large');
  assert.equal(f.requests.length,2);
  assert.equal((await f.view()).messages.length,2);
});

test('reduced context persists within the run and preserves completed tool results without re-execution',async t=>{
  const f=await fixture(t,(body,i,res)=>{
    if (!i)return answer(body,'OK');
    if (i===1)return invoke(body,'read-lines',{path:'app.ts'},'read_1');
    if (size(body)>24_000) return reject(res);
    if (i===3)return invoke(body,'list-symbols',{path:'app.ts'},'symbols_1');
    return answer(body,'The flag is 21.');
  });
  ok(await f.send(older));
  const events=await f.send(current);
  ok(events);
  assert.equal(f.requests.length,5);
  for(const body of f.requests.slice(3)) {
    assert.ok(JSON.stringify(body).includes(current.text));
    assert.ok(JSON.stringify(body).includes(current.attachments[0].data));
    assert.ok(JSON.stringify(body).includes('flag = 21'));
    assert.ok(size(body)<24_000);
  }
  const view=await f.view();
  assert.equal(view.pluginCalls.length,2);
  assert.equal(view.messages.at(-1).text,'The flag is 21.');
  assert.equal(view.messages.filter(row=>row.role==='user').length,2);
});

for(const scenario of ['http-veto','sse-veto','nested-billing','cache-write','cache-created','responses-nested']) {
  test('explicit replay vetoes and even partial nested usage prevent smaller replays · '+scenario,async t=>{
    const protocol=scenario==='responses-nested'?'responses':scenario==='cache-created'?'anthropic':'chat';
    const f=await fixture(t,(body,i,res)=>{
      if (!i)return answer(body,'OK');
      if (scenario.endsWith('-veto'))res.setHeader('x-should-retry','false');
      if (scenario==='http-veto') return reject(res);
      const usage={'nested-billing':{prompt_tokens:17},'responses-nested':{total_tokens:44},
        'cache-write':{prompt_tokens_details:{cache_write_tokens:42}},
        'cache-created':{cache_creation:{ephemeral_1h_input_tokens:98}}}[scenario];
      const error={code:'context_length_exceeded',usage};
      return event(res,[protocol==='responses'?{type:'response.failed',response:{error}}:{type:'error',error}]);
    },{protocol});
    ok(await f.send(older));
    const events=await f.send(current);
    assert.equal(events.at(-1).data.code,'context_large');
    assert.equal(f.requests.length,2);
    assert.equal((await f.view()).messages.length,2);
  });
}

for (const [bytes,keptNative] of [[2700,true],[5400,false]])test('fit the explicit smaller window by reducing only tool descriptions · '+bytes,async t=>{
  const f=await fixture(t,(b,i,res)=>!i?reject(res,'Maximum context length is 4096 tokens.'):answer(b,'Understood.'));
  const text='KEEP_START '+'X'.repeat(bytes)+' KEEP_END';
  const events=await f.send({...current,text,files:['app.ts']});
  ok(events);
  assert.equal(f.requests.length,2);
  const [initial,smaller]=f.requests;
  assert.ok(initial.tools.length>0);
  assert.equal(Boolean(smaller.tools),keptNative);
  if (keptNative) {
    assert.equal(smaller.tools.length,initial.tools.length);
    assert.ok(size(smaller.tools)<size(initial.tools));
  } else assert.match(smaller.messages[0].content,/fenced nuvora/);
  assert.ok(size(smaller)<size(initial));
  assert.equal(smaller.messages.at(-1).content,initial.messages.at(-1).content);
  assert.ok(smaller.messages.at(-1).content.includes(text));
  assert.equal((await f.view()).messages.length,2);
  assert.equal((await f.api('bootstrap')).settings.providers.find(p=>p.id==='test').context,64_000);
});
test('never retry when the user input alone is too large even without tools',async t=>{
  const f=await fixture(t,(b,i,res)=>reject(res,'Maximum context length is 4096 tokens.'));
  const events=await f.send({text:'X'.repeat(12500)});
  assert.equal(events.at(-1).data.code,'context_large');
  assert.equal(f.requests.length,1);
  assert.equal((await f.view()).messages.length,0);
});
