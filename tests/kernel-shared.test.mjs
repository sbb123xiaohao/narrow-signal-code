import assert from 'node:assert/strict';
import test from 'node:test';
import { answer, fence, fixture, invoke } from './kernel-fixture.mjs';
import { examplePlugin } from '../dist/shared/plugins.js';
import { webSearchToolId } from '../dist/shared/web-search.js';

// The test service has no internet route or account. Only the selected
// search executor can produce a receipt with this marker.
const lookup={plugin:webSearchToolId,tool:'search',args:{query:'release notes'}};
const searchTools={targets:['search'],code:"return {source:'LOCAL_RESULT',query:args.input.query};"};
const extension=(id,runtime)=>({...examplePlugin,id,tools:[],modes:['chat','plan','build'],runtime});

test('daily · stale workspace toggles cannot enable project capabilities',async t=>{
  const f=await fixture(t,body=>answer(body,'OK'),{core:'daily'});
  const toggles={editFromReads:true,restrictedCommands:true,workChecks:true};
  await f.api('prompt/context',f.request(toggles));
  assert.equal((await f.send(toggles)).at(-1).event,'done');
  assert.equal(f.requests.length,1);
  assert.doesNotMatch(JSON.stringify(f.requests[0].tools??[]),/edit_file|create_file|read-lines|run-command/);
  assert.equal((await f.view()).edits.length,0);
});

for (const core of ['daily','work']) {
  for (const historyTurns of [0,1]) test(core+' · search continuation respects the session history boundary '+historyTurns,async t=>{
    const f=await fixture(t,(body,i)=>answer(body,i===1 ? fence({plugins:[lookup]}) : 'OK'),{core});
    await f.enable(extension('local-search',{tools:searchTools}));
    const policy=await f.enable(extension('history-policy',{session:{order:'title',historyTurns}}));
    await f.send({text:'PREVIOUS_REQUEST'});
    const events=await f.send({text:'THIS_REQUEST'});
    const last=events.at(-1);
    assert.equal(last.event,'done',JSON.stringify(last));
    const view=await f.view();
    assert.equal(view.pluginCalls.length,1);
    assert.equal(view.pluginCalls[0].status,'done');
    assert.match(view.pluginCalls[0].output,/LOCAL_RESULT/);
    assert.equal(f.requests.length,historyTurns===0?2:3);
    if (historyTurns===0) {
      assert.equal(last.data.reason,'context');
      assert.equal(view.messages.length,4);
    } else {
      const second=JSON.stringify(f.requests[2]);
      assert.match(second,/THIS_REQUEST/);
      assert.match(second,/LOCAL_RESULT/);
      assert.doesNotMatch(second,/PREVIOUS_REQUEST/);
    }
    await f.api('plugin',{action:'disable',...policy});
    await f.send({text:'New question'});
    assert.match(JSON.stringify(f.requests.at(-1)),/PREVIOUS_REQUEST/);
  });
  test(core+' · mode boundaries apply to both previews and replies before model invocation',async t=>{
    const f=await fixture(t,body=>answer(body,'unreachable'),{core});
    const denied=core==='daily' ? [{mode:'build'},{mode:'plan'},{files:['app.ts']},{taskId:'foreign'},
      {editSources:['other']},{resumeMessage:'work-step'},{queuedInput:'work-input'}] : [{mode:'chat'}];
    for (const override of denied) {
      for (const route of ['prompt/context','prompt']) {
        const error=await f.api(route,f.request(override),400);
        assert.equal(error.code,'core_mode');
      }
    }
    assert.equal(f.requests.length,0);
    assert.deepEqual((await f.view()).messages,[]);
  });
}

for (const core of ['daily','work']) for (const protocol of ['responses','anthropic']) {
  test(core+' · '+protocol+' retains search tools ahead of variable context with one stable prefix',async t=>{
    const f=await fixture(t,(body,i)=>i===0 ? invoke(body,'search',lookup.args,'lookup-id') :
      answer(body,'OK'),{core,protocol});
    const runtime=await f.enable(extension('local-search',{tools:searchTools}));
    const end=(await f.send({text:'First question',attachments:[{type:'text',name:'guide.txt',data:'LONG '.repeat(1000)}]})).at(-1);
    assert.equal(end.event,'done',JSON.stringify(end));
    assert.equal(f.requests.length,2);
    const [a,b]=f.requests;
    const leading=body=>protocol==='responses'?body.input[0].content:body.system[0].text;
    assert.ok(leading(a).includes(webSearchToolId));
    assert.equal(leading(a),leading(b));
    assert.deepEqual(a.tools,b.tools);
    if(protocol==='responses') {
      assert.equal(a.input[0].role,'developer');
      assert.ok(!a.instructions?.includes(webSearchToolId));
      assert.ok(a.prompt_cache_key);
      assert.equal(a.prompt_cache_key,b.prompt_cache_key);
      assert.deepEqual(b.input.slice(0,a.input.length),a.input);
    }else{
      assert.equal(a.system[0].cache_control.type,'ephemeral');
      assert.deepEqual(b.messages.slice(0,a.messages.length),a.messages);
    }
    assert.match(JSON.stringify(b),/LOCAL_RESULT/);
    assert.equal(JSON.stringify(b).split('LONG ').length-1,1000);
    await f.api('plugin',{action:'disable',...runtime});
    await f.send({text:'Another question'});
    assert.ok(!leading(f.requests.at(-1)).includes(webSearchToolId));
  });
}
