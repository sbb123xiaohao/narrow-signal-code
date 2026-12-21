import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {answer,fixture,invoke} from './kernel-fixture.mjs';
import {inspectionNote} from '../dist/server/language-navigation.js';

const repeated='export const position = (point:Point) => [point.east, point.east, point.z];';
const issue='Source inspection (possible issue';
const inspect=(source,name='data.ts')=>inspectionNote(name,source,()=>{});
const text=b=>JSON.stringify(b.messages??b.input);

test('an ordinary verb in prose does not target a same-named helper',async()=>{
  const source='function send(data) { return queue(data); }\nfunction canSend(data) { return !!data; }';
  const ask=goal=>inspectionNote('queue.ts',source,()=>{},goal);
  assert.equal(await ask('Ensure each job can send a receipt.'),'');
  for (const goal of ['Update send().','Update the send method in `send`.','Update function send.','检查函数 send。'])
    assert.match(await ask(goal),/function send\(data\)/);
  assert.match(await ask('Fix canSend before we send anything.'),/function canSend\(data\)/);
});

test('a named declaration narrows the search and file names cannot claim a field',async()=>{
  const clue=(source,goal)=>inspectionNote('src/count.ts',source,()=>{},goal);
  const body='function summarize(items) {\n  return items.length;\n}';
  const candidate=await clue(repeated+'\n'+body,'Change summarize() in src/count.ts');
  assert.match(candidate,/return items.length/);
  assert.doesNotMatch(candidate,/point.east/);
  assert.equal(await clue(body+'\nfunction render() {}','summarize() and render()'), '');
  const first='function attributes(row) {\n  return [row.id, row.id];\n}';
  assert.match(await clue(first+'\n'+body,'Fix attributes(). Keep summarize() unchanged.'),/repeat the same expression/);
  assert.equal(await clue(first+'\n'+body.replace('items.length','[items.key,items.key]'),'Check attributes() and summarize()'),'');
  const defaults='function options(o) {\n return {\n x:o?.x ?? 1,\n y:o?.y ?? 2,\n count:5,\n };\n}';
  const request='Update count default in options() and preserve explicit values';
  assert.match(await clue(defaults,request),/o\?\.count \?\?/);
  assert.doesNotMatch(await clue(defaults,'Update count in options()'),/o\?\.count \?\?/);
  assert.doesNotMatch(await clue(defaults,'Update default in options() in src/count.ts and preserve values'),/o\?\.count \?\?/);
  assert.doesNotMatch(await clue(defaults.replace('o?.y','source?.y'),request),/o\?\.count \?\?/);
  assert.match(await clue(body+'\nconst rowCount=4;','Fix summarize() using row count.'),/matches the request: rowCount/);
  const size='function width(enabled, unit) {\n const value=enabled ? unit : 4 * unit;\n return value;\n}';
  assert.match(await clue(size,'Fix width()'),/alternative branch/);
  assert.equal(await clue(size,'Inspect the document.'),'');
});

test('numeric conversions are limited to a matching pair in the same branch',async()=>{
  const code='function rank(n,a,b) {\n return n ? cmp(String(a), String(b)) : cmp(a,b);\n}';
  const lookup=source=>inspectionNote('sort.ts',source,()=>{},'Preserve integer precision.');
  assert.match(await lookup(code),/cmp\(BigInt\(a\), BigInt\(b\)\)/);
  for(const source of [code.replace('cmp(a,b)','cmp(b,a)'),code.replace('cmp(a,b)','other(a,b)'),
    'const String=local;\n'+code,'function BigInt(){}\n'+code,code+'\nconst x=cmp(String(a), String(b));'])
    assert.doesNotMatch(await lookup(source),/newText/);
  assert.equal(await inspect(code),'');
});

test('distinguish a falsy filter check from transforming the output',async()=>{
  const filter='const entries=data.filter(d=>d.label && d.active);';
  const lookup=source=>inspectionNote('list.ts',source,()=>{},'Skip blank labels.');
  assert.match(await lookup(filter),/trim\(\) in the filter/);
  assert.equal(await lookup(filter.replace('filter','map')),'');
  assert.equal(await lookup(filter.replace('d.label','d.label.trim()')),'');
  assert.equal(await inspect(filter),'');
});

test('only a relevant, unambiguous flag literal is offered without copying the pattern',async()=>{
  const lookup=(source,goal='Support case-insensitive matching')=>inspectionNote('filter.ts',source,()=>{},goal);
  const expr="const filter = new RegExp(escape(userInput), 'msu');";
  const note=await lookup(expr);
  assert.match(note,/'msu'/);
  assert.doesNotMatch(note,/escape\(userInput\)/);
  assert.match(note,/'msui'/);
  assert.doesNotMatch(await lookup(expr,'Do not ignore case.'),/newText/);
  assert.doesNotMatch(await lookup(expr.replace('msu','imu')),/newText/);
  assert.match(await lookup(expr,'保留正则的多行匹配'),/m enables/);
  assert.equal(await lookup(expr,'Rename the filter.'),'');
  for(const code of [
    expr.replace("'msu'",'flags'),expr+"\nconst copy='msu';",
    expr+"\nconst second=RegExp('xyz','i');",
    'function build(RegExp){'+expr+'}',expr.replace('RegExp','lib.RegExp'),
    '// '+expr,expr.replace("'msu'","'not-a-flag'"),
  ])assert.equal(await lookup(code),'',code);
});

test('returning the original input is distinguished from translating an alias',async()=>{
  const guard="if (key === 'auto' || key === 'dark') return key;";
  const lookup=(body,goal='添加旧值的别名')=>inspectionNote('prefs.ts','function mode(key:string, title:string) {\n'+body+"\n return 'auto';\n}",()=>{},goal);
  assert.match(await lookup(guard),/canonical string literal/);
  assert.equal(await lookup(guard,'Explain how to add an alias.'),'');
  assert.equal(await lookup(guard,'删除旧别名。'),'');
  assert.equal(await lookup(guard,'Change the tooltip.'),'');
  for(const code of [guard.replace('return key','return title'),guard.replace('|| key','|| title'),
    guard.replace('return key','return translate(key)'),guard+'\n'+guard,guard+" else return 'light';"])
    assert.equal(await lookup(code),'',code);
});

for(const attached of [true,false]) test('short source hints only suggest an operation · selected '+attached,async t=>{
  const original="const rx = new RegExp(literal, 'um');";
  const f=await fixture(t,(body,i)=>{
    if(!attached&&!i)return invoke(body,'read-lines',{path:'app.ts'},'find');
    assert.match(text(body),/Regular expression flags/);
    return answer(body,'Inspected.');
  });
  await fs.writeFile(path.join(f.root,'app.ts'),original);
  await f.send({text:'Check the RegExp flags.',files:attached?['app.ts']:[],editFromReads:!attached});
  assert.equal((await f.view()).edits.length,0);
  assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),original);
});

test('loop bounds and defaults require an unambiguous condition or an actual nullable scalar',async()=>{
  const bound='for (let i=8; i >= 2; i--) { emit(i); }';
  const fallback='function title(input: string | null) { return input || "draft"; }';
  assert.match(await inspect(bound,'view.js'),/boundary itself/);
  assert.match(await inspect('do { row++; } while (row < 80);'),/boundary itself/);
  assert.match(await inspect(fallback),/only null or undefined/);
  assert.match(await inspect('const visible = (p: boolean | null) => p || true;'),/only null or undefined/);
  for(const source of [
    'if (n > 2) emit(n);', 'while (limit < end) move();', bound+'\n'+bound.replace('8','9'),
    fallback.replace('string','object'),fallback.replace('string','"x" | "y"'),
    'function label(s: string) { return s || "none"; } // null',
    'function label(s: any) { return s || "none"; } // null',
    fallback.replace('input ||','input || other ||'),fallback.replace('||','??'),
  ]) assert.equal(await inspect(source),'',source);
});

test('compiler notes distinguish match width, repeated properties and shared transforms in unrelated programs',async()=>{
  const loop='for (const piece of data.matchAll(/:+/g)) {\n  cursor = piece.index + 1;\n}';
  const cursor=await inspect(loop,'parser.mjs');
  assert.match(cursor,/piece\.index \+ piece\[0\]\.length/);
  assert.match(cursor,/cursor = piece\.index \+ 1/);
  assert.match(await inspect(repeated),/repeat the same expression point.east/);
  const helper='const trim = (p:string) => p.trim();\nconst left=trim(a);\nconst right=trim(b);';
  assert.match(await inspect(helper),/shared transformation/);
  for (const source of [
    loop.replace(':+','[+?*]'),loop.replace(':+','\\+'),loop.replace('piece.index','other.index'),
    loop.replace('cursor =','const piece = other; cursor ='),loop.replace('+ 1','+ piece[0].length'),
    helper.replace('trim(b)','trim(a)'),helper.replace('trim(b)','other(b)'),
    '// '+repeated,JSON.stringify(repeated),repeated.replace('east,','north,'),
    repeated+'\nconst vector = [a.x, a.x];',repeated+'\nconst broken = ;',
    repeated+'\n'+'a'.repeat(16_384),
  ])assert.equal(await inspect(source),'',source.slice(0,80));
  assert.equal(await inspect(repeated,'snippet.md'),'');
});

for (const protocol of ['chat','responses','anthropic']) {
  test('the selected source precedes the exact request, with no authority from a hint · '+protocol,async t=>{
    const goal='Fix the wrong coordinate. Do not touch the third component.';
    const f=await fixture(t,(b,i)=>{
      if(!i){
        const wire=text(b);
        assert.ok(wire.includes(issue));
        assert.ok(wire.lastIndexOf(goal)>wire.lastIndexOf(repeated));
        assert.equal(wire.split(goal).length,2);
      }
      return answer(b,'No operation requested.');
    },{protocol});
    await fs.writeFile(path.join(f.root,'app.ts'),repeated);
    const draft={text:goal,files:['app.ts'],editFromReads:false};
    const budget=await f.api('prompt/context',f.request(draft));
    assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
    const v=await f.view();
    assert.equal(v.messages[0].text,goal);
    assert.equal(v.messages[0].parts[0].name,'workspace/app.ts');
    assert.ok(text(f.requests[0]).includes(repeated));
    assert.equal(v.messages[1].contextUsage.estimatedInput,budget.estimatedInput);
    assert.equal(v.edits.length,0);
    assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),repeated);
    await f.send({text:'Summarize the previous reply.'});
    const again=text(f.requests[1]);
    assert.equal(again.split(issue).length,2);
    assert.equal(again.split(goal).length,2);
  });
}

test('guidance from a host read does not inspect lines outside the granted page',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'app.ts',start:1,end:1},'first');
    assert.ok(text(b).includes(issue));
    assert.doesNotMatch(text(b),/hiddenProperty/);
    return answer(b,'Checked.');
  });
  await fs.writeFile(path.join(f.root,'app.ts'),repeated+'\nconst hidden = [x.hiddenProperty,x.hiddenProperty];');
  await f.send({text:'Check the coordinates.',editFromReads:true});
  assert.equal(f.requests.length,2);
  assert.equal((await f.view()).edits.length,0);
});

test('replacement language and context providers compose and disabling the plugin restores inspection',async t=>{
  const f=await fixture(t,b=>answer(b,'Done.'));
  await fs.writeFile(path.join(f.root,'app.ts'),repeated);
  const draft={text:'Review position.',files:['app.ts'],editFromReads:false};
  const sample=JSON.parse(await fs.readFile(new URL('../docs/examples/agent-excerpts.json',import.meta.url),'utf8'));
  const choice=await f.enable(sample);
  await f.send(draft);
  assert.ok(!text(f.requests[0]).includes(issue));
  await f.api('plugin',{action:'disable',...choice});
  await f.send(draft);
  assert.ok(text(f.requests[1]).includes(issue));
});

test('planning and read-only turns do not receive editing advice',async t=>{
  const f=await fixture(t,b=>answer(b,'No edits.'));
  await fs.writeFile(path.join(f.root,'app.ts'),repeated);
  const draft={text:'Inspect the coordinates.',files:['app.ts']};
  await f.send({...draft,mode:'plan'});
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:true});
  await f.send({...draft,editFromReads:true});
  assert.equal(f.requests.length,2);
  for(const b of f.requests)assert.ok(!text(b).includes(issue));
});
