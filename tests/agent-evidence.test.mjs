import test from 'node:test';
import assert from 'node:assert/strict';
import { planContext } from '../dist/server/context-budget.js';
import { captureCommand,outputLimit } from '../dist/server/command-output.js';
import { runSandboxProcess } from '../dist/server/isolation-runtime.js';

test('five turns in a small window retain source-linked goals, failed checks, constraints and outstanding requests',()=>{
  const history=['Ship the editor','Do not touch billing','Fix selection','Check shortcuts','Still need the docs'].flatMap(text=>[
    {role:'user',text,parts:[]},{role:'assistant',text:'never invent a constraint'+'x'.repeat(4000),parts:[]}]);
  const original=structuredClone(history);
  const current={role:'user',text:'continue',parts:[]};
  const memory={ids:history.map((_,i)=>'msg'+i),failures:[{message:'msg7',id:'test4',text:'broken shortcut'}]};
  const run=(turns,extra={},trim=true)=>planContext('rules',history,current,{context:1024},trim,0,turns,{...memory,...extra});
  const {budget,inputs}=run();
  assert.ok(budget.estimatedInput<=budget.inputLimit);
  for (const term of ['msg0','msg2','msg8','test4','Ship the editor','Do not touch billing','broken shortcut','Still need the docs'])
    assert.ok(inputs.at(-1).context.includes(term),term);
  assert.doesNotMatch(inputs.at(-1).context,/invent/);
  assert.deepEqual(history,original);
  assert.equal(run(0).budget.summary,undefined);
  assert.doesNotMatch(run(1).inputs.at(-1).context,/billing|test4|editor/);
  assert.equal(run(undefined,{},false).budget.blocker,'history');
  assert.equal(run(undefined,{},false).budget.summary,undefined);
  let seen;
  const custom=run(undefined,{select:request=>{seen=request;return [0];}});
  assert.doesNotMatch(JSON.stringify(seen),/broken shortcut|invent/);
  assert.match(custom.inputs.at(-1).context,/test4/);
  assert.throws(()=>run(undefined,{select:()=>[40]}),{code:'runtime_failed'});
});

test('logs preserve UTF-8 and mark the bounded middle gap, including when a single chunk exceeds the entire capacity',()=>{
  for(const chunk of [17,1024,2200000]){
    const capture=captureCommand(),data=Buffer.from('a'.repeat(2100000)+'stack-trace at line 9');
    for(let i=0;i<data.length;i+=chunk) capture.stdout(data.subarray(i,i+chunk));
    capture.stderr(Buffer.from('末尾错误'));
    const {stdout,stderr,transcript}=capture.finish();
    assert.ok(Buffer.byteLength(stdout+stderr)<=outputLimit);
    assert.equal(stderr,'末尾错误');
    assert.equal(transcript.omittedBytes,data.length-1024*1024);
    assert.ok(transcript.stdout.endsWith('stack-trace at line 9'));
    assert.ok(stdout.endsWith('stack-trace at line 9'));
  }
});

test('both sides of a clipped UTF-8 log keep complete characters and count actual omitted bytes',()=>{
  const data=Buffer.from('首行'+ '汉'.repeat(500000)+'末尾');
  const stream=captureCommand();
  stream.stdout(data);
  const {transcript}=stream.finish();
  assert.doesNotMatch(transcript.stdout,/�/);
  assert.match(transcript.stdout,/^首行.*\n.*\n.*末尾$/);
  const visible=transcript.stdout.replace(/\n.*bytes omitted.*\n/,'');
  assert.equal(Buffer.byteLength(visible)+transcript.omittedBytes,data.length);
});

test('a real native process printing its error after 30 KiB retains both streams, with timeout and cancellation',async()=>{
  const program=(source,options)=>runSandboxProcess(process.execPath,['-e',source],process.cwd(),process.env,options);
  const result=await program('process.stdout.write("汉".repeat(14000)+" end");process.stderr.write("stack: line 3");process.exitCode=1');
  assert.equal(result.code,1);
  assert.equal(result.stderr,'stack: line 3');
  assert.ok(result.stdout.endsWith(' end'));
  assert.ok(!result.stdout.includes('�'));
  assert.equal(result.transcript.stdout,'汉'.repeat(14000)+' end');
  assert.equal(result.transcript.omittedBytes,0);
  await assert.rejects(program('setInterval(()=>{},500)',{timeoutMs:50}),{code:'isolated_timeout'});
  const ac=new AbortController();
  const pending=program('setInterval(()=>{},500)',{signal:ac.signal});
  ac.abort();
  await assert.rejects(pending,{code:'tool_cancelled'});
});
