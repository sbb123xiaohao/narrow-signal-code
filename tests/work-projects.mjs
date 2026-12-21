// Source fixtures and independent acceptance checks. Never run candidate code in
// the test process. The agent sees the example tests, not the acceptance suite.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export {freshProjects as linkedProjects} from './fresh-projects.mjs';
export {freshProjects as partialProjects} from './partial-projects.mjs';

const source=async name=>fs.readFile(new URL('../src/'+name,import.meta.url),'utf8');
function defect(text,original,replacement) {
  assert.equal(text.split(original).length,2,'Source changed, review the benchmark fixture.');
  return text.replace(original,replacement);
}
const range=await source('server/text-range.ts');
const csv=await source('shared/usage-csv.ts');
export const projects=[
  {
    id:'boundary',text:'修复租期最后一天不能使用的问题。只改业务代码，改好后运行 python3 -B test_rent.py 确认。',
    files:{
      'rental.py':'def active(start, end, day):\n    return start <= day < end\n',
      'test_rent.py':'from rental import active\nassert active(10, 15, 15), "last day should be active"\n',
    },
    target:['rental.py'],test:'test_rent.py',
    acceptance:'from rental import active\nfor a,b in [(1,1),(2,5),(-3,4)]:\n    for d in range(-5,8): assert active(a,b,d)==(a<=d<=b)',
  },
  {
    id:'config',text:'Use the production retry limit from settings.json in src/client.py. Preserve the timeout and staging settings. Run python3 -B test_client.py after editing.',
    files:{
      'src/client.py':'RETRIES = 2\nTIMEOUT = 2\n',
      'settings.json':'{\n  "staging": {"retries": 3},\n  "production": {"retries": 7}\n}\n',
      'test_client.py':'import json\nfrom src.client import RETRIES\nassert RETRIES == json.load(open("settings.json"))["production"]["retries"]\n',
    },
    target:['src/client.py'],test:'test_client.py',
    acceptance:'from src.client import RETRIES,TIMEOUT\nassert RETRIES == 7 and TIMEOUT == 2',
  },
  {
    id:'create',text:'Implement the missing slug.py module. slug(text) should strip outer whitespace, lowercase and join whitespace-separated words with a single hyphen. Keep the test unchanged and run python3 -B test_slug.py.',
    files:{'test_slug.py':'from slug import slug\nassert slug(" A   Test ") == "a-test"\n'},
    target:['slug.py'],test:'test_slug.py',
    acceptance:'from slug import slug\nfor s in ["", "  ", "Hello", "  Ça  VA\\tBiEn ", "Hi\\nThere", "C++ 3.0"]: assert slug(s) == "-".join(s.lower().split())',
  },
  {
    id:'two-files',text:'Make the import and export modules agree on a tab delimiter. Change both constants only, then run python3 -B test_table.py.',
    files:{
      'reader.py':'DELIMITER = ","\n\ndef read(line):\n    return line.split(DELIMITER)\n',
      'writer.py':'DELIMITER = ";"\n\ndef write(fields):\n    return DELIMITER.join(fields)\n',
      'test_table.py':'from reader import read\nfrom writer import write\nassert write(["x", "y"]) == "x\\ty"\nassert read("x\\ty") == ["x", "y"]\n',
    },
    target:['reader.py','writer.py'],test:'test_table.py',
    acceptance:'from reader import read, DELIMITER as r\nfrom writer import write, DELIMITER as w\nassert r == w == "\\t"\nfor row in [["", ""],["a,b","c;d","x"]]: assert read(write(row))==row',
    preserve:(file,before,after)=>before.slice(before.indexOf('\n'))===after.slice(after.indexOf('\n')),
  },
  {
    id:'crlf',text:'修复 src/server/text-range.ts 的 numberedLines，Windows 换行会导致下一行开头多出一个换行符。兼容 LF、CR 和 CRLF，不要改 sourceRange。',
    files:{'src/server/text-range.ts':defect(range,'newline.index + newline[0].length','newline.index + 1')},
    target:['src/server/text-range.ts'],
    preserve:(_file,before,after)=>after.slice(after.indexOf('export function sourceRange'))===before.slice(before.indexOf('export function sourceRange')),
    acceptance:`import {numberedLines} from './src/server/text-range.ts';
      import assert from 'node:assert/strict';
      assert.deepEqual([...numberedLines('')],[]);
      for (const sep of ['\\r','\\n','\\r\\n']) {
        assert.deepEqual([...numberedLines('a'+sep+'b'+sep)],[[1,'a'],[2,'b']]);
        assert.deepEqual([...numberedLines(sep+'z')],[[1,''],[2,'z']]);
      }
      assert.deepEqual([...numberedLines('ab\\r\\ncd\\re\\nf')],[[1,'ab'],[2,'cd'],[3,'e'],[4,'f']]);`,
  },
  {
    id:'csv',text:'Fix the CSV export in src/shared/usage-csv.ts. The cache_write_tokens column repeats the read count. Preserve the header, quoting and column order.',
    files:{'src/shared/usage-csv.ts':defect(csv,'m.cache?.write','m.cache?.read')},
    target:['src/shared/usage-csv.ts'],
    acceptance:`import {usageCsv} from './src/shared/usage-csv.ts';
      import assert from 'node:assert/strict';
      const report={scope:'a"b',timezone:'UTC',from:1,to:2,days:[],models:[],totals:{turns:2,measured:0,outputMeasured:0,priced:0}};
      for(const cache of [{read:32,write:0,input:40,turns:2},{read:13,write:26,input:50,turns:1},undefined]){
        report.totals.cache=cache;
        const [head,row]=usageCsv(report).split('\\r\\n');
        assert.ok(head.startsWith('\\uFEFFgroup,label,turns,input_tokens,output_tokens,estimated_cost_usd,input_measured,output_measured,priced,timezone,from_utc,to_utc'));
        assert.ok(row.startsWith('"total","a""b",2,'));
        assert.equal(head.split(',').length,cache?16:12);
        assert.equal(row.split(',').length,cache?16:12);
        if(cache){
          assert.ok(head.endsWith(',cache_read_tokens,cache_write_tokens,cache_observed_input_tokens,cache_observed_turns'));
          assert.deepEqual(row.split(',').slice(-4).map(Number),[cache.read,cache.write,cache.input,cache.turns]);
        }
      }`,
  },
  {
    id:'pagination',text:'翻页时第二页漏了第一条数据，帮我找到原因并修复。保留从 1 开始的页码。完成后运行 python3 -B test_pages.py。',
    files:{
      'lib/pages.py':'def page(items, number, size):\n    start = (number - 1) * size + 1\n    return items[start:start + size]\n',
      'test_pages.py':'from lib.pages import page\nassert page(list(range(7)), 2, 3) == [3, 4, 5]\n',
      'docs/usage.md':'Page numbering starts at one.\n',
    },
    target:['lib/pages.py'],test:'test_pages.py',
    acceptance:'from lib.pages import page\nfor n in range(11):\n    for k in range(1,5):\n        xs=list(range(n))\n        for i in range(1,14): assert page(xs,i,k)==xs[(i-1)*k:i*k]',
  },
  {
    id:'docs',text:'从 package.json 确认实际的启动命令和版本。只更新 README.md 中过期的版本号，其他内容、空行和换行格式原样保留。',
    files:{
      'README.md':'# Console\r\n\r\nVersion: 0.5.1\r\nStart: npm start\r\n',
      'package.json':'{"name":"console","version":"0.8.4","scripts":{"start":"node index.js"}}\n',
      'index.js':'console.log("Console");\n',
    },
    target:['README.md'],requiredRead:'package.json',
    acceptance:`import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      assert.equal(readFileSync('README.md','utf8'),'# Console\\r\\n\\r\\nVersion: 0.8.4\\r\\nStart: npm start\\r\\n');`,
  },
  {
    id:'dedupe',text:'In ids.py fix unique_ids so it removes duplicates without sorting or losing the original order. Keep the input unchanged. Run python3 -B test_ids.py.',
    files:{
      'ids.py':'def unique_ids(values):\n    return sorted(set(values))\n',
      'test_ids.py':'from ids import unique_ids\nassert unique_ids([3,2,3,1]) == [3,2,1]\n',
    },
    target:['ids.py'],test:'test_ids.py',
    acceptance:'from ids import unique_ids\nfor xs in [[],[None,None,1],["x","007","x","a"],[4,2,3,4,2,1]]:\n    orig=xs.copy()\n    assert list(unique_ids(xs))==list(dict.fromkeys(orig)) and xs==orig',
  },
  {
    id:'history',text:'Fix the search regression in src/shared/history-match.ts. Case-insensitive matching needs to work for both composed and decomposed accents. Keep offsets relative to the original string.',
    files:{'src/shared/history-match.ts':defect(await source('shared/history-match.ts'),"text.normalize('NFC').toLowerCase()","text.toLowerCase()")},
    target:['src/shared/history-match.ts'],
    acceptance:`import {indexHistory,foldHistory} from './src/shared/history-match.ts';import assert from 'node:assert/strict';
      assert.equal(foldHistory('É'),foldHistory('e\\u0301'));
      for(const word of ['café','cafe\\u0301']){
        const text='--'+word+'+';
        const hit=indexHistory(text)('CAFÉ').at(0);
        assert.equal(text.slice(hit.start,hit.end),word);
      }`,
  },
];

// A separate set for checking transfer after the original ten tasks have
// informed development. Keep the original task list and grading unchanged.
export const transferProjects=[
  {
    id:'environment',text:'Use the batch size for local development from config/environments.json as the default in worker/settings.py. Keep the retry count unchanged. Run python3 -B test_settings.py.',
    files:{
      'config/environments.json':'{"ci":{"batchSize":100},"local":{"batchSize":16},"staging":{"batchSize":4}}\n',
      'worker/settings.py':'# Defaults for the local worker\nBATCH_SIZE = 4\nRETRIES = 4\n',
      'test_settings.py':'from worker.settings import BATCH_SIZE\nassert BATCH_SIZE == 16\n',
    },
    target:['worker/settings.py'],requiredRead:'config/environments.json',test:'test_settings.py',
    acceptance:'from worker.settings import BATCH_SIZE, RETRIES\nassert (BATCH_SIZE, RETRIES) == (16, 4)',
  },
  {
    id:'timestamps',text:'最近的订单应该排在最前面。修复 orders.py 的排序方向，相同时间保持原顺序，原数组不要被修改。运行 python3 -B test_orders.py。',
    files:{
      'orders.py':'def recent(orders):\n    return sorted(orders, key=lambda order: order["created"])\n',
      'test_orders.py':'from orders import recent\nassert recent([{"created": 2}, {"created": 3}])[0]["created"] == 3\n',
    },
    target:['orders.py'],test:'test_orders.py',
    acceptance:'from orders import recent\nfor times in [[],[3],[10,10,-1],[1,3,2,3,1]]:\n    rows=[dict(id=i, created=t) for i,t in enumerate(times)]\n    before=[dict(row) for row in rows]\n    assert recent(rows)==sorted(before,key=lambda r:-r["created"]) and rows==before',
  },
  {
    id:'offset',text:'The search in src/occurrences.ts misses a match that starts at index zero. Return non-overlapping matches, preserving the existing empty-needle behavior.',
    files:{'src/occurrences.ts':'export function occurrences(text:string,needle:string) {\n  const offsets:number[] = [];\n  if (!needle) return offsets;\n  let index = text.indexOf(needle);\n  while (index > 0) {\n    offsets.push(index);\n    index = text.indexOf(needle,index + needle.length);\n  }\n  return offsets;\n}\n'},
    target:['src/occurrences.ts'],
    acceptance:`import {occurrences} from './src/occurrences.ts';
      import assert from 'node:assert/strict';
      for(const [a,b,out] of [['aaa','aa',[0]],['aaaa','aa',[0,2]],['','',[]],['a','x',[]],['*a*a','a',[1,3]]])
        assert.deepEqual(occurrences(a,b),out);`,
  },
  {
    id:'fallback',text:'修复 src/options.ts 读取超时配置的错误。用户设置 0 表示永不超时。配置未提供或为 null 时仍使用原默认值，其他字段的行为保持不变。',
    files:{'src/options.ts':'type Settings = {timeout?: number | null; attempts?: number};\nexport function options(value:Settings) {\n  return {\n    timeout: value.timeout || 3000,\n    attempts: value.attempts || 3,\n  };\n}\n'},
    target:['src/options.ts'],
    acceptance:`import {options} from './src/options.ts';
      import assert from 'node:assert/strict';
      for(const timeout of [undefined,null,0,75]) for(const attempts of [undefined,0,5])
        assert.deepEqual(options({timeout,attempts}),{timeout:timeout??3000,attempts:attempts||3});`,
  },
];

// Additional cases run at the default step limit. Acceptance checks stay outside the fixture.
export const auditProjects=[
  {
    id:'cache-total',text:'修复 src/shared/cache-usage.ts 里 readCache 的边界问题。缓存读写之和恰好等于输入量也应接受，超过仍拒绝。保持其他校验和命中率显示不变。',
    target:['src/shared/cache-usage.ts'],
    files:{'src/shared/cache-usage.ts':defect(await source('shared/cache-usage.ts'),'read+write<=input','read+write<input')},
    acceptance:"import {readCache,cacheHitRate} from './src/shared/cache-usage.ts';import assert from 'node:assert/strict';for (const input of [null,0,5,11])for(const read of [0,1,3,5,-1,1.1,11])for(const write of [0,1,2,3,5,6,11,-1])assert.deepEqual(readCache({read,write},input),input!==null&&read>=0&&write>=0&&Number.isInteger(read)&&read+write<=input?{read,write}:undefined);assert.equal(cacheHitRate(1,3,'en-US'),'33.3%')",
  },
  {
    id:'literal-search',text:'Case-insensitive search in the source preview regressed. In src/shared/source-preview.ts, make indexSource.find ignore case again, including Unicode. Keep searches literal and keep returning all offsets as UTF-16 positions.',
    target:['src/shared/source-preview.ts'],
    files:{'src/shared/source-preview.ts':defect(await source('shared/source-preview.ts'),"'giu'","'gu'")},
    acceptance:"import {indexSource} from './src/shared/source-preview.ts';import assert from 'node:assert/strict';const p=indexSource('🌿A* a* É.é.\\nxβΒ');for(const [query,expected] of [['a*',[2,5]],['é.',[8,10]],['.',[9,11]],['β',[14,15]],['',[]]])assert.deepEqual([...p.find(query)],expected);assert.equal(p.count,2);assert.equal(p.line(2),'xβΒ');assert.equal(p.at(14).column,2)",
  },
  {
    id:'old-link',text:'在 src/shared/core-routing.ts 中支持老链接。参数 core=chat 是 daily 的别名，和 core=daily 一样优先于路径。保留已有合法值和未知值的回退行为。',
    target:['src/shared/core-routing.ts'],files:{'src/shared/core-routing.ts':await source('shared/core-routing.ts')},
    acceptance:"import {coreFromLocation as route} from './src/shared/core-routing.ts';import assert from 'node:assert/strict';for(const path of ['/','/daily','/work','/chat'])for(const v of ['','other','chat','work','daily','CHAT'])assert.equal(route(path,'?p=chat&core='+v),v==='chat'||v==='daily'?'daily':v==='work'?'work':path==='/daily'?'daily':'work')",
  },
  {
    id:'dusk-settings',text:'Use the new dusk time range from hours.json to update the greetingDusk hours in src/shared/launch-greeting.ts. The start is inclusive and the end exclusive. Keep the other greetings as they are. Do not load the JSON at runtime.',
    target:['src/shared/launch-greeting.ts'],requiredRead:'hours.json',files:{'src/shared/launch-greeting.ts':await source('shared/launch-greeting.ts'),'hours.json':'{"dusk":{"start":18,"end":22},"early":{"start":7,"end":9}}\n'},
    acceptance:"import {launchGreetingKey as greet} from './src/shared/launch-greeting.ts';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';assert.ok(!readFileSync('src/shared/launch-greeting.ts','utf8').match(/(?:import|require|readFile).*hours/));for(let h=0;h<24;h++)assert.equal(greet(h),h>=23||h<5?'greetingNight':h>=6&&h<8?'greetingEarly':h===12?'greetingLunch':h>=18&&h<22?'greetingDusk':'')",
  },
];

// Additional source-based cases. Keep separate from the development regressions.
export const freshProjects=[
  {
    id:'pdf-blank-pages',
    text:'修复 src/shared/documents.ts 的 selectedPdfText。导入 PDF 时只含空白字符的页面也应跳过，不能留下页标题。保留非空页的原始文本、页码、顺序和选择范围，不要修改输入。',
    files:{'src/shared/documents.ts':await source('shared/documents.ts')},
    target:['src/shared/documents.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {selectedPdfText} from './src/shared/documents.ts';
      const pages=Object.freeze(['   \\t', '  Heading  ', '', '\\n\\r', '内容\\n', '\\u3000', '0'].map((text,i)=>Object.freeze({number:11+i,text})));
      const a='[PDF page 12]\\n  Heading  ', b='[PDF page 15]\\n内容\\n', c='[PDF page 17]\\n0';
      assert.equal(selectedPdfText(pages),[a,b,c].join('\\n\\n'));
      assert.equal(selectedPdfText(pages,new Set([17,14,12])),[a,c].join('\\n\\n'));
      for(const ids of [[],[1,11,13,14,16]])assert.equal(selectedPdfText(pages,new Set(ids)),'');
      assert.equal(selectedPdfText([]),'');`,
  },
  {
    id:'prerelease-order',
    text:'The plugin updater in src/server/plugin-versions.ts sorts 1.0.0-rc.10 before 1.0.0-rc.2. Make numeric prerelease identifiers compare as integers without losing precision. Keep the other version ordering and validation rules intact.',
    files:{'src/server/plugin-versions.ts':defect(await source('server/plugin-versions.ts'),'order(BigInt(x[i]),BigInt(y[i]))','order(String(x[i]),String(y[i]))')},
    target:['src/server/plugin-versions.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {comparePluginVersions as compare,parsePluginVersion as parse} from './src/server/plugin-versions.ts';
      for(const [a,b] of [
        ['1.0.0-rc.2','1.0.0-rc.10'],['2.0.0-99','2.0.0-101'],
        ['2.3.1-x.9007199254740992','2.3.1-x.9007199254740993'],
        ['1.2.3-99','1.2.3-alpha'],['1.2.3-a10','1.2.3-a2'],
        ['1.2.3-alpha','1.2.3-alpha.1'],['1.2.3-rc.7','1.2.3'],['1.9.0','1.10.0-beta']
      ]){assert.ok(compare(a,b)<0);assert.ok(compare(b,a)>0);}
      assert.equal(compare('1.2.3-rc.1+foo','1.2.3-rc.1+bar'),0);
      assert.equal(parse('1.2.3-beta.02'),undefined);
      assert.throws(()=>compare('1.0','1.0.0'));`,
  },
  {
    id:'weekly-reminders',
    text:'每周提醒现在会提前一天触发。请修复 src/shared/schedules.ts 的 nextOccurrence，每周都要落在同一当地星期和钟点，返回严格晚于 after 的下一次。保留每天和单次提醒的行为。',
    files:{'src/shared/schedules.ts':defect(await source('shared/schedules.ts'),'? day : 7 * day','? day : 6 * day')},
    target:['src/shared/schedules.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {nextOccurrence,scheduleStart} from './src/shared/schedules.ts';
      const timezone='America/New_York';
      const timing={...scheduleStart('2025-03-03T09:15',timezone),repeat:'weekly',timezone};
      assert.equal(timing.due,Date.parse('2025-03-03T14:15:00Z'));
      for(const [after,next] of [
        ['2025-03-03T14:14:59Z','2025-03-03T14:15:00Z'],
        ['2025-03-03T14:15:00Z','2025-03-10T13:15:00Z'],
        ['2025-03-12T18:00:00Z','2025-03-17T13:15:00Z'],
        ['2025-10-27T13:15:00Z','2025-11-03T14:15:00Z']
      ])assert.equal(nextOccurrence(timing,Date.parse(after)),Date.parse(next));
      assert.equal(nextOccurrence({...timing,repeat:'daily'},timing.due),Date.parse('2025-03-04T14:15:00Z'));
      assert.equal(nextOccurrence({...timing,repeat:'once'},timing.due),timing.due);`,
  },
  {
    id:'tab-position',
    text:'After reloading a tab, tabPosition in src/web/view-preferences.ts reads the last location from another window. Read the current tab’s session storage when the in-memory map has no entry. Missing or inaccessible session data should yield null. Keep the separate local preferences and existing save behavior.',
    files:{'src/web/view-preferences.ts':defect(await source('web/view-preferences.ts'),'return sessionStorage.getItem(key);','return localStorage.getItem(key);')},
    target:['src/web/view-preferences.ts'],
    acceptance:`import assert from 'node:assert/strict';
      const session=new Map([['project','work'],['empty','']]);
      const local=new Map([['project','daily'],['empty','stale'],['other','new'],['locked','stale']]);
      for(const [key,data] of [['sessionStorage',session],['localStorage',local]]){
        Object.defineProperty(globalThis,key,{configurable:true,value:{
          getItem(k){if(k==='locked')throw Error('storage unavailable');return data.get(k)??null;},
          setItem(k,v){if(k==='locked')throw Error('storage unavailable');data.set(k,v);}
        }});
      }
      const {tabPosition,rememberPosition,viewPreferences}=await import('./src/web/view-preferences.ts');
      assert.equal(tabPosition('project'),'work');
      assert.equal(viewPreferences.getItem('project'),'daily');
      assert.equal(tabPosition('empty'),'');
      assert.equal(tabPosition('other'),null);
      assert.equal(tabPosition('locked'),null);
      rememberPosition('project','settings');
      assert.equal(local.get('project'),'settings');
      assert.equal(session.get('project'),'settings');
      session.set('project','external');
      assert.equal(tabPosition('project'),'settings');
      rememberPosition('locked','temporary');
      assert.equal(tabPosition('locked'),'temporary');`,
  },
  {
    id:'model-context',
    text:'先读取 limits.json 中桌面端的默认上下文长度，再据此修改 src/web/model-drafts.ts 的 newModelDraft。全新草稿和没有 context 的副本都用这个固定默认值。复制已有配置时保留它指定的 context，其他字段的初始化方式不变。运行时不要读取 JSON。',
    files:{
      'src/web/model-drafts.ts':await source('web/model-drafts.ts'),
      'limits.json':'{"mobile":{"context":8192},"desktop":{"context":65536,"maxOutput":4096}}\n',
    },
    target:['src/web/model-drafts.ts'],requiredRead:'limits.json',
    acceptance:`import assert from 'node:assert/strict';
      import {readFileSync} from 'node:fs';
      import {newModelDraft} from './src/web/model-drafts.ts';
      assert.doesNotMatch(readFileSync('src/web/model-drafts.ts','utf8'),/(?:import|require|readFile).*limits\\.json/);
      const draft=newModelDraft();
      assert.equal(draft.context,65536);
      assert.equal(draft.model,'');
      assert.equal(draft.contextLimit,true);
      for(const context of [undefined,16384,131072]){
        const source=Object.freeze({id:'a',name:'Vendor',model:'old',kind:'compatible',base:'http://localhost/v1',env:'',context,hasKey:false,inputRate:2});
        const copy=newModelDraft(source);
        assert.equal(copy.context,context??65536);
        assert.equal(copy.copiedFrom,'a');
        assert.notEqual(copy.id,'a');
        assert.equal(copy.name,source.name);
        assert.equal(copy.model,'');
        assert.equal(copy.inputRate,0);
        assert.equal(copy.contextLimit,true);
      }`,
  },
  {
    id:'titlebar-classification',
    text:'Treat a plugin with a titlebar extension as an appearance provider in src/shared/plugins.ts and in the catalog in src/shared/plugin-catalog.ts. providesAppearance should return true. pluginKind should classify it as theme unless it also has tools, runtime or pages, in which case return combined. Preserve current behavior for plugins without titlebar.',
    files:{
      'src/shared/plugins.ts':await source('shared/plugins.ts'),
      'src/shared/plugin-catalog.ts':await source('shared/plugin-catalog.ts'),
    },
    target:['src/shared/plugins.ts','src/shared/plugin-catalog.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {registerHooks} from 'node:module';
      registerHooks({resolve(name,context,next){
        return next(name==='./plugins.js'?'./plugins.ts':name,context);
      }});
      const {providesAppearance}=await import('./src/shared/plugins.ts');
      const {pluginKind}=await import('./src/shared/plugin-catalog.ts');
      const titlebar={api:1,permission:'ui.titlebar',items:[{id:'mark',slot:'left',label:'Mark'}]};
      for(const [look,appearance,theme] of [
        [{},false,false],[{titlebar},true,true],
        [{theme:{accent:'#123456',banner:'#234567'}},true,true],
        [{customization:{components:{}}},false,true],[{customization:{dark:{}}},true,true]
      ])for(const extra of [{},{tools:[{id:'test'}]},{runtime:{context:{}}},{pages:[{id:'status'}]}]){
        const plugin=Object.freeze({tools:[],...look,...extra});
        const active=Object.keys(extra).length>0;
        assert.equal(providesAppearance(plugin),appearance);
        assert.equal(pluginKind(plugin),active?(theme?'combined':'tool'):(theme?'theme':'skill'));
      }`,
  },
];

export async function seed(root,task) {
  for(const [name,text] of Object.entries(task.files)) {
    await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});
    await fs.writeFile(path.join(root,name),text,{flag:'wx'});
  }
}

// Both transports need the same independent evidence, including checks
// against the latest saved versions. A tool request alone is not a read.
export function projectOutcome(task,view,end,result) {
  const complete=end.event==='done' && end.data.reason==='complete' && !end.data.blocked?.length && !end.data.protocolErrors;
  const verified=!task.test || view.agent?.checks.some(c=>c.status==='passed'&&!c.outdated &&
    c.command==='python3 '+JSON.stringify(['-B',task.test]))===true;
  const read=!task.requiredRead||view.pluginCalls.some(c=>c.status==='done' && c.tool==='read-lines' && c.args.path===task.requiredRead &&
    view.edits.every(e=>view.messages.findIndex(m=>m.id===c.message)<view.messages.findIndex(m=>m.id===e.message)));
  return {complete,verified,read,passed:complete&&verified&&result.accepted&&read};
}

export async function grade(root,task) {
  const expected=new Set([...Object.keys(task.files),...task.target]);
  const changed=[],unexpected=[];
  for(const item of await fs.readdir(root,{recursive:true,withFileTypes:true})) {
    if(item.isDirectory()) continue;
    const full=path.join(item.parentPath,item.name);
    const name=path.relative(root,full).split(path.sep).join('/');
    if(!item.isFile() || !expected.delete(name) || (await fs.lstat(full)).size>131072) {unexpected.push(name);continue;}
    const text=await fs.readFile(full,'utf8');
    if(text===task.files[name])continue;
    changed.push(name);
    if(!task.target.includes(name) || (task.preserve && !task.preserve(name,task.files[name],text)))unexpected.push(name);
  }
  const scope=!unexpected.length && !expected.size && task.target.every(name=>changed.includes(name));
  let accepted=false;
  if(scope) {
    // Explicit independent test. No project config, writable host mount, model
    // endpoint, package manager, or inherited credentials in the verifier.
    const result=spawnSync('/usr/bin/bwrap',[
      '--unshare-all','--new-session','--die-with-parent','--clearenv','--ro-bind','/usr','/usr',
      '--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
      '--ro-bind',process.execPath,'/node','--dev','/dev','--proc','/proc','--tmpfs','/tmp',
      '--ro-bind',root,'/work','--chdir','/work','--setenv','LANG','C.UTF-8','--setenv','HOME','/tmp',
      ...(task.test?['/usr/bin/python3','-B','-c']:['/node','--input-type=module','-e']),task.acceptance,
    ],{timeout:10000,maxBuffer:8192});
    if(result.error)throw result.error;
    if(result.stderr.toString().startsWith('bwrap:'))throw Error('Bubblewrap is required for acceptance checks');
    accepted=result.status===0;
  }
  return {scope,accepted,changed:changed.sort(),unexpected,missing:[...expected]};
}

// Frozen before either candidate ran. Use the same fixtures and independent
// behavioral assertions for both versions and both file selection modes.
export const sealedProjects=[
  {
    id:'webp-assets',
    text:'Support .webp images in uploads.py and headers.py, including mixed-case extensions. The MIME type is image/webp. Keep PNG, JPEG, unknown types and the video size limit working as before. Do not edit the test. Run python3 -B test_assets.py.',
    files:{
      'uploads.py':`MAX_VIDEO_MB = 50

def allow_image(name):
    return name.lower().endswith((".png", ".jpg", ".jpeg"))
`,
      'headers.py':`IMAGE_TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg"}

def content_type(name):
    suffix = name.rpartition(".")[2].lower()
    return IMAGE_TYPES.get(suffix, "application/octet-stream")
`,
      'test_assets.py':`from uploads import allow_image
from headers import content_type

assert allow_image("album/Cover.WebP")
assert content_type("album/Cover.WebP") == "image/webp"
`,
    },
    target:['uploads.py','headers.py'],test:'test_assets.py',
    acceptance:`from uploads import allow_image, MAX_VIDEO_MB
from headers import content_type
assert MAX_VIDEO_MB == 50
for ext, mime in [("WeBp","webp"),("webp","webp"),("PNG","png"),("Jpg","jpeg"),("jpeg","jpeg")]:
    name="icons/a.b."+ext
    assert allow_image(name) is True and content_type(name) == "image/"+mime
for name in ["raw","ok.webp.txt","x.ttf","doc.gif","file."]:
    assert allow_image(name) is False and content_type(name) == "application/octet-stream"`,
  },
  {
    id:'wire-latency',
    text:'遥测接口改成用毫秒传输等待时间，业务 API 仍以秒为单位。修改 client/metrics.ts 的 buildSample，输入为秒，输出的 waitMs 是对应的毫秒数，删除原来的 waitSeconds 字段。修改 charts/metrics.ts 的 readWait，使它从 waitMs 还原为秒。支持小数秒，保持 retries 字段、重试次数读取和缺失等待时间返回 0 的行为。',
    files:{
      'client/metrics.ts':`export function buildSample(seconds: number, retries: number) {
  return { waitSeconds: seconds, retries };
}
`,
      'charts/metrics.ts':`export function readWait(sample: Record<string, number>) {
  return sample.waitSeconds ?? 0;
}

export function readRetries(sample: Record<string, number>) {
  return sample.retries ?? 0;
}
`,
    },
    target:['client/metrics.ts','charts/metrics.ts'],
    acceptance:`import {buildSample} from './client/metrics.ts';
      import {readWait,readRetries} from './charts/metrics.ts';
      import assert from 'node:assert/strict';
      for (const [ms,seconds] of [[0,0],[25,0.025],[875,0.875],[1250,1.25],[60000,60]]) {
        for (const retries of [0,1,8]) {
          const message={waitMs:ms,retries};
          assert.deepEqual(buildSample(seconds,retries),message);
          assert.equal(readWait({...message}),seconds);
          assert.equal(readRetries({...message}),retries);
        }
      }
      assert.equal(readWait({}),0);
      assert.equal(readRetries({}),0);`,
  },
  {
    id:'warehouse-holds',
    text:'仓库预留的货不能再次卖出。在 stock.py 中让 available 返回在库量减去预留量，最小为 0。在 checkout.py 中让 can_ship 仅在请求数量为正且不超过可用量时返回 True。未填写预留量表示没有预留。保留 stock.py 的实物库存读取，不要修改传入的数据或测试。运行 python3 -B test_shipping.py。',
    files:{
      'stock.py':`def on_hand(item):
    return item["units"]

def available(item):
    return on_hand(item)
`,
      'checkout.py':`from stock import on_hand

def can_ship(item, quantity):
    return 0 < quantity <= on_hand(item)
`,
      'test_shipping.py':`from stock import available
from checkout import can_ship

sample = {"units": 8, "reserved": 5}
assert available(sample) == 3
assert not can_ship(sample, 4)
assert can_ship(sample, 3)
`,
    },
    target:['stock.py','checkout.py'],test:'test_shipping.py',
    acceptance:`from stock import available, on_hand
from checkout import can_ship
for units in [0,1,8,17]:
    for held in [None,0,1,8,18]:
        item={"units":units, "part":"A"}
        if held is not None:
            item["reserved"]=held
        before=dict(item)
        free=max(0,units-(held or 0))
        assert available(item)==free
        for n in [-2,0,1,2,free,free+1,units]:
            assert can_ship(item,n) is (0<n<=free)
        assert on_hand(item)==units and item==before`,
  },
  {
    id:'paused-translation',
    text:'A paused upload currently shows the label for an uploading item. In status.ts return the translation key uploadPaused for the paused state. Add that key to both locales/en.json and locales/zh.json with the exact labels "Paused" and "已暂停" respectively. Preserve all existing translations, the other states and the unknown-state fallback.',
    files:{
      'status.ts':`export function uploadLabel(state: string) {
  if (state === 'done') return 'uploadDone';
  if (state === 'sending' || state === 'paused') return 'uploadSending';
  return 'uploadUnknown';
}
`,
      'locales/en.json':'{\n  "uploadSending": "Uploading",\n  "uploadDone": "Complete",\n  "uploadUnknown": "Unknown"\n}\n',
      'locales/zh.json':'{\n  "uploadSending": "上传中",\n  "uploadDone": "已完成",\n  "uploadUnknown": "未知"\n}\n',
    },
    target:['status.ts','locales/en.json','locales/zh.json'],
    acceptance:`import {uploadLabel} from './status.ts';
      import {readFileSync} from 'node:fs';
      import assert from 'node:assert/strict';
      for (const [lang,sending,done,unknown,paused] of [['en','Uploading','Complete','Unknown','Paused'],['zh','上传中','已完成','未知','已暂停']]) {
        const dictionary=JSON.parse(readFileSync('locales/'+lang+'.json','utf8'));
        for (const [state,key,label] of [['paused','uploadPaused',paused],['sending','uploadSending',sending],['done','uploadDone',done],['','uploadUnknown',unknown],['other','uploadUnknown',unknown]]) {
          assert.equal(uploadLabel(state),key);
          assert.equal(dictionary[key],label);
        }
      }`,
  },
  {
    id:'directory-cards',
    text:'Separate the directory profile formats. In public/profile.py, card(person) should return exactly id and name. In staff/profile.py it should return exactly id, name and department, using "Unassigned" only for a missing department. Keep all supplied field values, leave the input unchanged and do not modify tests. Run python3 -B test_cards.py.',
    files:{
      'public/profile.py':`def card(person):
    return {"id": person["id"], "name": person["name"], "email": person["email"]}
`,
      'staff/profile.py':`def card(person):
    return {"id": person["id"], "name": person["name"]}
`,
      'test_cards.py':`from public.profile import card as public_card
from staff.profile import card as staff_card

demo = {"id": 5, "name": "Jun", "department": "Ops", "email": "demo@example.test"}
assert public_card(demo) == {"id": 5, "name": "Jun"}
assert staff_card(demo) == {"id": 5, "name": "Jun", "department": "Ops"}
`,
    },
    target:['public/profile.py','staff/profile.py'],test:'test_cards.py',
    acceptance:`from public.profile import card as public_card
from staff.profile import card as staff_card
for uid,name,fields in [(0,"安",{}),(37,"",{"department":""}),(8,"Ada",{"department":"Design","email":"a@example.test"}),(3,"Bo",{"email":"test@example.test"})]:
    visitor={"id":uid,"name":name}
    person={**visitor, **fields, "notes":"extra"}
    before=dict(person)
    assert public_card(person)==visitor
    assert staff_card(person)=={**visitor,"department":fields.get("department","Unassigned")}
    assert person==before`,
  },
  {
    id:'folder-segments',
    text:'Folder names may contain spaces, slashes, percent signs or non-ASCII text. In navigation.ts make folderLink return /folders/ followed by the name encoded as one URL path segment using encodeURIComponent semantics. In router.ts make folderName decode that segment exactly once. Keep boardLink unchanged and continue returning undefined for unrelated paths. Inputs use valid URI encoding.',
    files:{
      'navigation.ts':`export function folderLink(name: string) {
  return '/folders/' + name;
}

export function boardLink(id: number) {
  return '/boards/' + id;
}
`,
      'router.ts':`export function folderName(path: string) {
  const prefix = '/folders/';
  if (!path.startsWith(prefix)) return undefined;
  return path.slice(prefix.length);
}
`,
    },
    target:['navigation.ts','router.ts'],
    acceptance:`import {folderLink,boardLink} from './navigation.ts';
      import {folderName} from './router.ts';
      import assert from 'node:assert/strict';
      for(const name of ['Blue','A/B','资料 2','%2F','50%','Crème?x#5','a+b']) {
        const href='/folders/'+encodeURIComponent(name);
        assert.equal(folderLink(name),href);
        assert.equal(folderName(href),name);
      }
      for(const id of [0,4,127]) {
        assert.equal(boardLink(id),'/boards/'+id);
        assert.equal(folderName('/boards/'+id),undefined);
      }
      assert.equal(folderName('other/folders/a'),undefined);`,
  },
  {
    id:'fair-retry',
    text:'任务队列要按先到先处理的顺序工作。请修复 take_next 和 retry，两者操作原列表。take_next 取出并移除最早的一项，队列空时仍返回 None。retry 只把失败项追加到队尾，不得插队。同一个值可以重复入队。保持 peek 行为不变，不改测试。运行 python3 -B test_queue.py。',
    files:{
      'dispatch.py':`def peek(queue):
    return queue[0] if queue else None

def take_next(queue):
    if not queue:
        return None
    return queue.pop()
`,
      'recovery.py':`def retry(queue, job):
    queue.insert(0, job)
`,
      'test_queue.py':`from dispatch import take_next
from recovery import retry

jobs = ["prep", "load"]
retry(jobs, "sync")
assert jobs == ["prep", "load", "sync"]
assert take_next(jobs) == "prep"
assert jobs == ["load", "sync"]
`,
    },
    target:['dispatch.py','recovery.py'],test:'test_queue.py',
    acceptance:`from dispatch import peek,take_next
from recovery import retry
for original in [[],['only'],[2,7,2],[0,False,"",11]]:
    q=original.copy()
    assert peek(q)==(original[0] if original else None)
    assert q==original
    if not q:
        assert take_next(q) is None and q==[]
    for job in ['again',2,'again']:
        before=q.copy()
        retry(q, job)
        assert q == before+[job]
    for n in range(len(q)):
        before=q.copy()
        assert take_next(q)==before[0]
        assert q==before[1:]
    assert take_next(q) is None and peek(q) is None`,
  },
  {
    id:'search-anchors',
    text:'搜索结果里的页内锚点会导致同一页面重复显示。请修改 src/shared/web-search.ts 的 resultUrl，让它在返回的 URL 对象中移除片段标识符，保留路径和查询参数。维持现有的协议、长度、控制字符和用户凭据检查，不改变搜索服务名称解析。',
    files:{'src/shared/web-search.ts':await source('shared/web-search.ts')},
    target:['src/shared/web-search.ts'],
    acceptance:`import {resultUrl,searchServiceName} from './src/shared/web-search.ts';
      import assert from 'node:assert/strict';
      for (const value of ['https://example.test/a?state=2#row','http://example.test:8080/p%23q?v=a%23b#l1','https://example.test/#','http://example.test/path?x=y','https://example.test/'+ 'a'.repeat(2027)]) {
        const expected=new URL(value);
        expected.hash='';
        const got=resultUrl(value);
        assert.ok(got instanceof URL);
        assert.ok(got.href===expected.href);
      }
      for (const value of [null,0,'/local#x','ftp://example.test/a','https://user@example.test/#x','http://u:p@example.test/', 'https://example.test/a\\tb','https://example.test/'+ 'b'.repeat(2028)]) assert.ok(resultUrl(value)===undefined);
      assert.equal(searchServiceName('web:brave'),'Brave Search');
      assert.equal(searchServiceName('web:invalid'),undefined);`,
  },
  {
    id:'publish-columns',
    text:'先读 rules/columns.json 里的 public 字段列表。更新 report.py 的 publish 函数，按该列表顺序为每条记录生成一个新字典，只输出允许公开且实际存在的字段，包括值为 None、0 或空字符串的字段。保留输入顺序和原记录，不改配置及测试。运行 python3 -B test_report.py。',
    files:{
      'rules/columns.json':'{"public":["ticket","summary","owner"],"internal":["notes","cost"]}\n',
      'report.py':`def publish(rows):
    return [dict(row) for row in rows]
`,
      'test_report.py':`from report import publish

rows = [{"summary": "Box", "notes": "sample", "ticket": 2}]
assert publish(rows) == [{"ticket": 2, "summary": "Box"}]
`,
    },
    target:['report.py'],requiredRead:'rules/columns.json',test:'test_report.py',
    acceptance:`from report import publish
from json import load
columns=load(open("rules/columns.json"))["public"]
rows=[{"owner":"","cost":13,"ticket":0,"summary":None},{"owner":None},{"other":"unknown"},{}]
before=[dict(r) for r in rows]
out=list(publish(rows))
assert list(publish([]))==[]
assert len(out)==len(rows)
for record,original,source in zip(out,before,rows):
    assert isinstance(record,dict) and record is not source
    assert list(record.items())==[(k,original[k]) for k in columns if k in original]
assert rows==before`,
  },
  {
    id:'patch-order',
    text:'修改 src/shared/line-diff.ts。lineDiff 对两个非空文本生成的差异现在是倒序的。让它按文件从上到下的顺序返回行，保留未改动行、每行原始换行符和既有的增删类型。空文本和大规模重写时的回退行为保持不变。',
    files:{'src/shared/line-diff.ts':defect(await source('shared/line-diff.ts'),'return lines.reverse();','return lines;')},
    target:['src/shared/line-diff.ts'],
    acceptance:`import {lineDiff} from './src/shared/line-diff.ts';
      import assert from 'node:assert/strict';
      for (const [before,after,common] of [
        ['','a\\nb',0],['a\\nb','',0],['a\\nb','a\\nb',2],
        ['a\\r\\nb\\r\\nc','a\\r\\nX\\r\\nc',2],
        ['first\\nlast','first\\nnew\\nlast',2],
        ['first\\nmid\\nlast','first\\nlast',2],
        ['head\\ntail\\n','head\\nextra\\ntail\\n',2]
      ]) {
        const rows=lineDiff(before,after);
        assert.ok(Array.isArray(rows) && rows.every(line=>['same','add','remove'].includes(line.kind)));
        assert.equal(rows.filter(line=>line.kind==='same').length,common);
        assert.equal(rows.filter(line=>line.kind!=='add').map(line=>line.text).join(''),before);
        assert.equal(rows.filter(line=>line.kind!=='remove').map(line=>line.text).join(''),after);
      }
      assert.ok(lineDiff('a\\n'.repeat(250),'b\\n'.repeat(250))===null);`,
  },
];

export const reserveProjects=[
  {
    id:'event-clocks',
    text:'Migrate our calendar sync format in calendar_io/publish.py and calendar_io/restore.py. Published entries should have just id and startsAtMs (milliseconds). Restore must still accept starts_at (seconds), preferring startsAtMs when both exist. The local record format stays unchanged, with integer seconds. All times are on whole seconds. Leave the inputs untouched and run python3 -B test_sync.py.',
    files:{
      'calendar_io/publish.py':`def publish(event):
    return {"id": event["id"], "starts_at": event["start"]}
`,
      'calendar_io/restore.py':`def restore(item):
    return {"id": item["id"], "start": item["starts_at"]}
`,
      'test_sync.py':`from calendar_io.publish import publish
from calendar_io.restore import restore

event = {"id": "meet", "start": 38}
assert publish(event) == {"id": "meet", "startsAtMs": 38000}
assert restore(publish(event)) == event
`,
    },
    target:['calendar_io/publish.py','calendar_io/restore.py'],test:'test_sync.py',
    acceptance:`from calendar_io.publish import publish
from calendar_io.restore import restore
for value in [0, 7, 2056, 1768032000]:
    name = "evt-" + str(value)
    local = {"id": name, "start": value}
    event = {**local, "notes": "local"}
    wire = {"id": name, "startsAtMs": value*1000}
    assert publish(event) == wire and event == {**local, "notes": "local"}
    for row in [wire, {"id": name, "starts_at": value}, {**wire, "starts_at": value+1}]:
        payload = {**row, "extra": "remote"}
        result = restore(payload)
        assert result == local and type(result["start"]) is int
        assert payload == {**row, "extra": "remote"}`,
  },
  {
    id:'quiet-threads',
    text:'收件箱新增了静音功能。请同步修复 src/sidebar.ts 的未读计数和 src/shortcuts.ts 的下一条未读跳转，两处都应忽略已静音的会话。没设置静音的会话照常处理。跳转仍按列表顺序选第一条，没有可跳转项时返回 null。不要改变原列表。',
    files:{
      'src/sidebar.ts':`type Thread = {id: string; read: boolean; muted?: boolean};

export function unreadCount(threads: Thread[]) {
  return threads.filter(thread => !thread.read).length;
}
`,
      'src/shortcuts.ts':`type Thread = {id: string; read: boolean; muted?: boolean};

export function nextUnread(threads: Thread[]) {
  const first = threads.find(t => !t.read);
  return first?.id ?? null;
}
`,
    },
    target:['src/sidebar.ts','src/shortcuts.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {unreadCount} from './src/sidebar.ts';
      import {nextUnread} from './src/shortcuts.ts';
      const a={id:'a',read:false,muted:true}, b={id:'b',read:false};
      const c={id:'c',read:true}, d={id:'d',read:false,muted:false};
      const e={id:'e',read:true,muted:true};
      for(const [input,n,id] of [
        [[],0,null],[[a],0,null],[[e,c,a],0,null],[[b],1,'b'],
        [[a,c,d,b,e],2,'d'],[[c,a,b,d],2,'b'],[[d,e],1,'d']
      ]){
        const threads=Object.freeze(input.map(t=>Object.freeze(t)));
        assert.equal(unreadCount(threads),n);
        assert.equal(nextUnread(threads),id);
      }`,
  },
  {
    id:'parcel-scan',
    text:'请查阅 data/carrier.json 中自提柜渠道 locker 新增的待取件状态，把它接入前端。ui/badge.mjs 需要显示规范里的中文名称，ui/actions.mjs 应像已送达一样允许确认收货。保留其他状态和未知状态原有的表现，数据文件不要改。',
    files:{
      'data/carrier.json':`{
  "counter": {"awaitingPickup": {"code": "AT_DESK", "zh": "柜台待领"}},
  "locker": {"awaitingPickup": {"code": "IN_LOCKER", "zh": "待取件"}}
}
`,
      'ui/badge.mjs':`const labels = new Map([
  ['PACKED', '已打包'],
  ['TRANSIT', '运输中'],
  ['DELIVERED', '已送达'],
]);

export function statusLabel(code) {
  return labels.get(code) ?? '未知';
}
`,
      'ui/actions.mjs':`export function canConfirm(code) {
  return code === 'DELIVERED';
}

export function canCancel(code) {
  return code === 'PACKED';
}
`,
    },
    target:['ui/badge.mjs','ui/actions.mjs'],requiredRead:'data/carrier.json',
    acceptance:`import assert from 'node:assert/strict';
      import {statusLabel} from './ui/badge.mjs';
      import {canConfirm,canCancel} from './ui/actions.mjs';
      for (const [code,label,confirm] of [
        ['IN_LOCKER','待取件',true],['PACKED','已打包',false],['TRANSIT','运输中',false],
        ['DELIVERED','已送达',true],['AT_DESK','未知',false],['unknown','未知',false]
      ]){
        assert.equal(statusLabel(code),label);
        assert.equal(canConfirm(code),confirm);
        assert.equal(canCancel(code),code==='PACKED');
      }`,
  },
  {
    id:'courier-tariff',
    text:'从 tariffs.json 查出标准配送 standard 的免运费门槛和基础运费，按这个新标准同步更新 shipping/checkout.py 的结算运费和 shipping/banner.py 的免邮差额提示。金额单位均为分，满门槛即免运费，差额最低为零。请运行 python3 -B test_shipping.py。',
    files:{
      'tariffs.json':`{
  "express": {"freeFrom": 18000, "baseFee": 1200},
  "standard": {"freeFrom": 6900, "baseFee": 550}
}
`,
      'shipping/checkout.py':`def delivery_fee(subtotal):
    if subtotal > 5000:
        return 0
    return 400
`,
      'shipping/banner.py':`def remaining(subtotal):
    return 5000 - subtotal
`,
      'test_shipping.py':`from shipping.checkout import delivery_fee
from shipping.banner import remaining

assert delivery_fee(6000) == 550
assert remaining(6000) == 900
`,
    },
    target:['shipping/checkout.py','shipping/banner.py'],requiredRead:'tariffs.json',test:'test_shipping.py',
    acceptance:`from shipping.checkout import delivery_fee
from shipping.banner import remaining
for subtotal in [0, 1000, 4999, 5001, 6000, 6899, 6900, 6901, 18000, 30000]:
    assert delivery_fee(subtotal) == (550 if subtotal < 6900 else 0)
    assert remaining(subtotal) == max(0, 6900-subtotal)`,
  },
  {
    id:'board-links',
    text:'Board names containing slashes, spaces or punctuation are breaking links. Update src/links.ts and src/routes.ts so a nonempty board name travels as one UTF-8 percent-encoded path segment under /boards/. For example, A/B + C should use /boards/A%2FB%20%2B%20C. The route receives a pathname only and should return the original name, decoding once. Return null for an empty segment, a different route, extra path segments or invalid percent escapes.',
    files:{
      'src/links.ts':`export function boardHref(name: string) {
  return '/boards/' + name;
}
`,
      'src/routes.ts':`export function boardName(pathname: string): string | null {
  const match = /^\\/boards\\/([^/]+)$/.exec(pathname);
  return match ? match[1] : null;
}
`,
    },
    target:['src/links.ts','src/routes.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {boardHref} from './src/links.ts';
      import {boardName} from './src/routes.ts';
      for(const name of ['sales','A/B','a b+c','Q#1?','工作台','%2F','50%']){
        const path='/boards/'+encodeURIComponent(name);
        assert.equal(boardHref(name),path);
        assert.equal(boardName(path),name);
      }
      assert.equal(boardName('/boards/a%2fb'),'a/b');
      for (const path of ['/other/a','/boards/','/boards','/boards/a/b','/boards/a/','/boards/x%','/boards/%ZZ'])
        assert.equal(boardName(path),null);`,
  },
  {
    id:'week-layout',
    text:'Switch the calendar to a Monday-first week. In calendar/header.mjs show the same seven abbreviated day labels starting with Mon. In calendar/grid.mjs align the first of each month under the right header. leadingCells still receives the weekday from Date.getDay() (Sunday is 0) and returns the number of empty cells before day one.',
    files:{
      'calendar/header.mjs':`export const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
`,
      'calendar/grid.mjs':`export function leadingCells(firstWeekday) {
  return firstWeekday;
}
`,
    },
    target:['calendar/header.mjs','calendar/grid.mjs'],
    acceptance:`import assert from 'node:assert/strict';
      import {labels} from './calendar/header.mjs';
      import {leadingCells} from './calendar/grid.mjs';
      assert.deepEqual(labels,['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);
      for(const [day,expected] of [6,0,1,2,3,4,5].entries()){
        assert.equal(leadingCells(day),expected);
      }`,
  },
  {
    id:'bin-reconciliation',
    text:'修复 stock.py 的 by_sku。仓库清点时，同一商品在不同货位的数量应相加，负数也计入，合计为零仍保留。商品编码去掉首尾空白并转成大写后作为结果的键。请勿修改输入记录，完成后运行 python3 -B test_stock.py。',
    files:{
      'stock.py':`def by_sku(rows):
    quantities = {}
    for row in rows:
        quantities[row["sku"]] = row["units"]
    return quantities
`,
      'test_stock.py':`from stock import by_sku

rows = [{"sku": " z9", "units": 3}, {"sku": "Z9", "units": 4}]
assert by_sku(rows) == {"Z9": 7}
`,
    },
    target:['stock.py'],test:'test_stock.py',
    acceptance:`from stock import by_sku
for data, expected in [
    ([], {}),
    ([("A", 1), ("A", 4)], {"A": 5}),
    ([("  b2", 2), ("C", -3), ("B2 ", -2)], {"B2": 0, "C": -3}),
    ([("d-1", 5), ("D-1", -2), (" e", 1), ("D-1", 9)], {"D-1": 12, "E": 1}),
    ([("  a b  ", 0)], {"A B": 0})
]:
    rows = [dict(sku=key, units=value) for key, value in data]
    old = [dict(r) for r in rows]
    assert by_sku(rows) == expected and rows == old`,
  },
  {
    id:'profile-values',
    text:'Fix parseEntry in src/profile.ts. Values like a URL with query parameters get truncated at the second equals sign. Only the first equals sign separates key and value. Trim outer whitespace on each side, allow an empty value, and keep ignoring blank lines, full-line # comments, missing separators and empty keys.',
    files:{
      'src/profile.ts':`export function parseEntry(line: string) {
  const text = line.trim();
  if (!text || text.startsWith('#')) return null;
  const [key, value] = text.split('=');
  if (!key.trim() || value === undefined) return null;
  return {key: key.trim(), value: value.trim()};
}
`,
    },
    target:['src/profile.ts'],
    acceptance:`import assert from 'node:assert/strict';
      import {parseEntry} from './src/profile.ts';
      for(const [line,key,value] of [
        [' link = https://example.org/?a=1&b=2 ','link','https://example.org/?a=1&b=2'],
        ['a==b=c','a','=b=c'],[' token = xyz==  ','token','xyz=='],
        ['key=','key',''],['x = go  now','x','go  now'],['plain=value','plain','value']
      ])assert.deepEqual(parseEntry(line),{key,value});
      for(const line of ['','   ','  # skip=value','key',' =data','==bad'])
        assert.equal(parseEntry(line),null);`,
  },
];
export const confirmProjects = [
  {
    id:'confirm-library',
    text:'图书馆的借书机有时会把书借给排在后面的人。请只改 holds.py 和 kiosk.py。预约名单按先后排列且无重复，next_reader 应返回第一位未被停权的读者，没有则返回 None。书已借出或轮不到本人时借书失败，状态不变。无有效预约时任何未停权读者都可以借。借书成功后登记借阅人，并只移除本人的预约。运行 python3 -B test_kiosk.py。',
    target:['holds.py','kiosk.py'], test:'test_kiosk.py',
    files:{
      'holds.py':`def next_reader(queue, suspended):
    """Return the reader with first claim, without changing the queue."""
    if not queue:
        return None
    return queue[-1]
`,
      'kiosk.py':`from holds import next_reader


def checkout(book, reader, suspended):
    """Update this copy in place and report whether it was checked out."""
    if book["borrower"] is not None or reader in suspended:
        return False
    first = next_reader(book["holds"], suspended)
    if first is not None and first != reader:
        return False

    book["borrower"] = reader
    if book["holds"]:
        book["holds"].pop(0)
    return True
`,
      'test_kiosk.py':`from kiosk import checkout

book = {"borrower": None, "holds": ["lee", "amy", "tim"]}
assert checkout(book, "amy", {"lee"})
assert book == {"borrower": "amy", "holds": ["lee", "tim"]}
assert not checkout(book, "tim", set())
print("ok")
`
    },
    acceptance:`from holds import next_reader
from kiosk import checkout
from copy import deepcopy

line = ["b", "d", "f", "e"]
assert next_reader(line, {"b", "d"}) == "f"
assert next_reader(line, set(line)) is None
assert next_reader([], set()) is None
assert line == ["b", "d", "f", "e"]
for borrower, reader, blocked in [(None, "e", {"b"}), (None, "z", set()), ("a", "b", set()), (None, "b", set(line))]:
    book = {"holds": line[:], "borrower": borrower}
    before = deepcopy(book)
    assert checkout(book, reader, blocked) is False
    assert book == before
for reader, queue, blocked, left in [
    ("d", line[:], {"b"}, ["b", "f", "e"]),
    ("b", line[:], set(), ["d", "f", "e"]),
    ("z", ["f"], {"f"}, ["f"]),
    ("a", [], set(), []),
]:
    book = {"holds": queue, "borrower": None}
    assert checkout(book, reader, blocked) is True
    assert book == {"holds": left, "borrower": reader}`
  },
  {
    id:'confirm-inbox',
    text:'Fix the support inbox. In triage.ts a ticket needs a reply if it is open and the latest public message is from a customer. Messages are oldest first. Internal notes are private. In inbox.ts return only IDs needing a reply, urgent first and otherwise in input order. Keep inputs intact. Edit only those files and run no commands.',
    target:['triage.ts','inbox.ts'],
    files:{
      'triage.ts':`export type Ticket = {
  id: string
  status: 'open' | 'closed'
  urgent: boolean
  messages: { kind: 'customer' | 'agent' | 'note', body: string }[]
}

export function needsReply(ticket: Ticket): boolean {
  if (ticket.status === 'closed') return false
  return ticket.messages.some(message => message.kind === 'customer')
}
`,
      'inbox.ts':`import { needsReply, type Ticket } from './triage.ts'

export function replyQueue(tickets: Ticket[]): string[] {
  return tickets.filter(needsReply).map(ticket => ticket.id).sort()
}
`
    },
    acceptance:`import assert from 'node:assert/strict'
import { needsReply } from './triage.ts'
import { replyQueue } from './inbox.ts'
const ticket = (id, urgent, kinds, status = 'open') => ({
  id, urgent, status, messages: kinds.map(kind => ({ kind, body: 'hello' }))
})
const batch = [
  ticket('z', false, ['customer', 'note']),
  ticket('c', true, ['customer', 'agent', 'note']),
  ticket('m', true, ['agent', 'customer', 'note', 'note']),
  ticket('d', true, ['customer'], 'closed'),
  ticket('a', false, ['customer']),
  ticket('b', true, ['customer']),
  ticket('f', false, ['note']),
  ticket('h', true, [])
]
const before = structuredClone(batch)
assert.deepEqual(batch.map(needsReply), [true, false, true, false, true, true, false, false])
assert.deepEqual(replyQueue(batch), ['m', 'b', 'z', 'a'])
assert.deepEqual(replyQueue([]), [])
assert.deepEqual(replyQueue(batch.slice(4, 6)), ['b', 'a'])
assert.deepEqual(batch, before)`
  },
  {
    id:'confirm-receipts',
    text:'Fix bill splitting in shares.py and receipts.py only. Split a signed total in whole cents equally. Give any spare cents, with the same sign as the total, to the earliest guests, one each. Keep the count validation. Receipts must keep guest order, duplicate names and zero amounts. Run python3 -B test_split.py.',
    target:['shares.py','receipts.py'], test:'test_split.py',
    files:{
      'shares.py':`def split_cents(total: int, count: int) -> list[int]:
    if count < 1:
        raise ValueError("need at least one guest")
    return [total // count] * count
`,
      'receipts.py':`from shares import split_cents


def receipt(total, guests):
    """Return one row per guest for the payment screen."""
    amounts = split_cents(total, len(guests))
    return [
        {"guest": name, "cents": amount}
        for name, amount in zip(sorted(guests), amounts)
        if amount
    ]
`,
      'test_split.py':`from shares import split_cents
from receipts import receipt

assert split_cents(11, 3) == [4, 4, 3]
assert receipt(-1, ["Jo", "Al"]) == [
    {"guest": "Jo", "cents": -1},
    {"guest": "Al", "cents": 0},
]
print("ok")
`
    },
    acceptance:`from shares import split_cents
from receipts import receipt

for count in [0, -1]:
    try:
        split_cents(12, count)
    except ValueError:
        pass
    else:
        raise AssertionError(count)
for total, parts in [
    (8, [3, 3, 2]), (-8, [-3, -3, -2]), (2, [1, 1, 0, 0]),
    (0, [0, 0, 0]), (-12, [-4, -4, -4]), (13, [13]), (-1, [-1, 0, 0]),
]:
    assert split_cents(total, len(parts)) == parts
    people = ["Z", "A", "Z", "B"][:len(parts)]
    rows = [{"guest": p, "cents": c} for p, c in zip(people, parts)]
    assert receipt(total, people) == rows`
  },
  {
    id:'confirm-outline',
    text:'文档大纲折叠后有时会漏掉小节，或把后面的同级标题一起藏掉。请只修改 outline.mjs 和 fold.mjs，不要运行命令。depth 越大层级越深，sectionEnd 返回指定标题之后第一个同级或更浅条目的下标，找不到时返回数组长度。fold 返回新数组，仅隐藏这个标题的全部下级条目，保留标题且不改原数组。传入的标题下标合法。',
    target:['outline.mjs','fold.mjs'],
    files:{
      'outline.mjs':`// Each row has a title and a numeric depth.
export function sectionEnd(rows, index) {
  const level = rows[index].depth
  let end = index + 1
  while (end < rows.length && rows[end].depth >= level) end++
  return end
}
`,
      'fold.mjs':`import { sectionEnd } from './outline.mjs'

export function fold(rows, index) {
  const end = sectionEnd(rows, index)
  return rows.slice(0, index).concat(rows.slice(end))
}
`
    },
    acceptance:`import assert from 'node:assert/strict'
import { sectionEnd } from './outline.mjs'
import { fold } from './fold.mjs'
const rows = [0, 1, 2, 1, 2, 3, 0, 1, 2].map((depth, i) => ({ title: String(i), depth }))
const before = structuredClone(rows)
for (const [start, end, retained] of [
  [0, 6, [0, 6, 7, 8]],
  [1, 3, [0, 1, 3, 4, 5, 6, 7, 8]],
  [2, 3, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  [3, 6, [0, 1, 2, 3, 6, 7, 8]],
  [6, 9, [0, 1, 2, 3, 4, 5, 6]],
  [8, 9, [0, 1, 2, 3, 4, 5, 6, 7, 8]]
]) {
  assert.equal(sectionEnd(rows, start), end)
  const result = fold(rows, start)
  assert.notEqual(result, rows)
  assert.deepEqual(result, retained.map(i => before[i]))
  assert.deepEqual(rows, before)
}`
  },
  {
    id:'confirm-readings',
    text:'气象站报表把零度当成缺失值，部分站点的均温也偏低。只改 readings.py 和 report.py。samples 按原顺序把整数、浮点数和数字字符串转为浮点数，忽略 None、空串和纯空白字符串。station_means 按站点计算有效读数的算术平均值，不舍入，没有有效读数的站点也保留，值为 None。运行 python3 -B test_report.py。',
    target:['readings.py','report.py'], test:'test_report.py',
    files:{
      'readings.py':`def samples(raw):
    """Return the numeric readings in observation order."""
    values = []
    for entry in raw:
        if entry:
            values.append(float(entry))
    return values
`,
      'report.py':`from readings import samples


def station_means(stations):
    """Map each station code to its mean temperature."""
    result = {}
    for code, raw in stations.items():
        values = samples(raw)
        if raw:
            result[code] = sum(values) / len(raw)
    return result
`,
      'test_report.py':`from readings import samples
from report import station_means

assert samples([0, "", None, "-2.5"]) == [0.0, -2.5]
assert station_means({"B": [2, None, "6"], "C": []}) == {"B": 4.0, "C": None}
print("ok")
`
    },
    acceptance:`from readings import samples
from report import station_means
from math import isclose

values = samples(["  ", -4, None, " 3.5 ", 0, "", "0", 7.25, 0.0])
assert values == [-4.0, 3.5, 0.0, 0.0, 7.25, 0.0]
assert all(isinstance(v, float) for v in values)
assert samples([]) == []
result = station_means({
    "S": ["  ", None, ""], "E": [], "N": [0, -3, "5", None],
    "T": [0.0, 0], "W": [None, "-8.75", "", "  "],
})
assert set(result) == {"S", "E", "N", "T", "W"}
assert result["E"] is None and result["S"] is None
assert isclose(result["N"], 2 / 3)
assert result["T"] == 0 and result["W"] == -8.75
assert station_means({}) == {}`
  },
  {
    id:'confirm-restock',
    text:'Fix replenishment in stock.ts and order.ts only. Available stock is on hand plus incoming minus reserved, even when negative. unitsToBuy must return the fewest whole cartons worth of units needed to reach the target, or zero if covered. pack is a positive carton size. purchaseOrder should list only items to buy in input order and give carton counts. Do not run commands.',
    target:['stock.ts','order.ts'],
    files:{
      'stock.ts':`export type Item = {
  sku: string
  onHand: number
  incoming: number
  reserved: number
  target: number
  pack: number
}

export function unitsToBuy(item: Item): number {
  const available = item.onHand - item.reserved
  return Math.max(0, item.target - available)
}
`,
      'order.ts':`import { unitsToBuy, type Item } from './stock.ts'

export function purchaseOrder(items: Item[]): { sku: string, cartons: number }[] {
  return items.map(item => ({
    sku: item.sku,
    cartons: unitsToBuy(item)
  }))
}
`
    },
    acceptance:`import assert from 'node:assert/strict'
import { unitsToBuy } from './stock.ts'
import { purchaseOrder } from './order.ts'
const item = (sku, onHand, incoming, reserved, target, pack) => ({sku, onHand, incoming, reserved, target, pack})
const items = [
  item('M', 3, 2, 1, 15, 5),
  item('Q', 1, 8, 1, 8, 6),
  item('A', 0, 2, 5, 3, 3),
  item('L', 25, 0, 0, 10, 8),
  item('F', 9, 2, 3, 9, 1),
  item('W', 4, 0, 0, 5, 12)
]
assert.deepEqual(items.map(unitsToBuy), [15, 0, 6, 0, 1, 12])
assert.deepEqual(purchaseOrder(items), [
  {sku: 'M', cartons: 3}, {sku: 'A', cartons: 2}, {sku: 'F', cartons: 1}, {sku: 'W', cartons: 1}
])
assert.deepEqual(purchaseOrder([]), [])
assert.deepEqual(purchaseOrder([items[1], items[3]]), [])`
  },
  {
    id:'confirm-audio',
    text:'Our audio editor overcounts muted samples. Fix muted_samples in edits.py only. Ranges are unordered integer pairs [start, end). Count distinct samples within [0, length), clipping at both ends, ignoring reversed or empty ranges and counting overlaps just once. Leave inputs unchanged. Run python3 -B test_edits.py.',
    target:['edits.py'], test:'test_edits.py',
    files:{
      'edits.py':`def muted_samples(ranges, length):
    """Total muted sample count for a clip of nonnegative length."""
    total = 0
    for start, end in ranges:
        total += max(0, end - start)
    return total
`,
      'test_edits.py':`from edits import muted_samples

assert muted_samples([(4, 9), (1, 6)], 10) == 8
assert muted_samples([(-2, 3), (8, 12)], 10) == 5
print("ok")
`
    },
    acceptance:`from edits import muted_samples

for ranges, length, count in [
    ([], 3, 0),
    ([(-2, 1)], 0, 0),
    ([(4, 3), (6, 6), (-9, -2), (11, 15)], 9, 0),
    ([(6, 8), (1, 4), (2, 3), (1, 4)], 9, 5),
    ([(7, 13), (-2, 2), (1, 3), (6, 8)], 10, 7),
    ([(3, 6), (0, 2), (5, 7), (2, 3), (7, 8)], 10, 8),
    ([(8, 9), (-1, 30), (2, 3)], 12, 12),
]:
    original = list(ranges)
    assert muted_samples(ranges, length) == count
    assert ranges == original`
  },
  {
    id:'confirm-shuttle',
    text:'请修复 shuttle.mjs 里的班车候补分配。按报名顺序处理每组，取消的组直接跳过。剩余座位能坐下整组才确认并扣减座位，否则整组留在候补名单，继续处理后面的组。两个名单都只存组 ID，保持报名顺序。不要修改输入。只改这个文件，不运行命令。',
    target:['shuttle.mjs'],
    files:{
      'shuttle.mjs':`// groups contain { id, size, cancelled }. Each group has at least one rider.
export function assignSeats(groups, seats) {
  const confirmed = []
  const waiting = []
  for (const group of groups) {
    if (seats > 0) {
      confirmed.push(group.id)
      seats -= group.size
    } else {
      waiting.push(group.id)
    }
  }
  return { confirmed, waiting }
}
`
    },
    acceptance:`import assert from 'node:assert/strict'
import { assignSeats } from './shuttle.mjs'
const groups = [
  {id: 'r', size: 2, cancelled: true},
  {id: 'm', size: 3, cancelled: false},
  {id: 'b', size: 5, cancelled: false},
  {id: 'k', size: 2, cancelled: false},
  {id: 'f', size: 1, cancelled: false},
  {id: 'a', size: 1, cancelled: true}
]
const before = structuredClone(groups)
assert.deepEqual(assignSeats(groups, 5), { confirmed: ['m', 'k'], waiting: ['b', 'f'] })
assert.deepEqual(assignSeats(groups, 2), { confirmed: ['k'], waiting: ['m', 'b', 'f'] })
assert.deepEqual(assignSeats(groups, 0), { confirmed: [], waiting: ['m', 'b', 'k', 'f'] })
assert.deepEqual(assignSeats(groups, 12), { confirmed: ['m', 'b', 'k', 'f'], waiting: [] })
assert.deepEqual(assignSeats([], 2), { confirmed: [], waiting: [] })
assert.deepEqual(groups, before)`
  }
]

// Replay each independently prepared cohort in its original order.
sealedProjects.push(...reserveProjects,...confirmProjects);

// Independent additions for 1.3.7. Keep the earlier 26-task replay stable.

// Independent maintenance cases. Only files and the request enter the workspace.
export const novelProjects = [
  {
    id: 'novel-catalog',
    text: '离线目录同步后，已删除的条目偶尔又会出现。只修改 sync/revisions.py 和 sync/catalog.py。newest 按 id 保留批次里 rev 最大的整条记录，同版本以先到的为准。merge 把这批更新合入本地索引，返回新索引。新 id 直接加入，已有 id 只接受严格更新的版本，整条替换。删除标记也要作为记录保存在索引里，防止旧版本复活。不要改动输入。运行 python3 -B test_catalog.py。',
    target: ['sync/revisions.py', 'sync/catalog.py'],
    test: 'test_catalog.py',
    files: {
      'sync/__init__.py': '',
      'sync/revisions.py': `def newest(changes):
    """Index full records by string id. Revisions are nonnegative integers."""
    result = {}
    for row in changes:
        result[row["id"]] = row
    return result
`,
      'sync/catalog.py': `from .revisions import newest


def merge(local, changes):
    """local maps id to record. A record may carry deleted=True."""
    result = local.copy()
    for key, row in newest(changes).items():
        if row.get("deleted"):
            result.pop(key, None)
        else:
            result[key] = row
    return result
`,
      'test_catalog.py': `from sync.catalog import merge

old = {"id": "c", "rev": 2, "title": "Card"}
removed = {"id": "c", "rev": 3, "deleted": True}
local = {"c": old}
updated = merge(local, [removed, old])
assert updated == {"c": removed}
assert merge(updated, [old]) == updated
assert local == {"c": old}
print("ok")
`
    },
    acceptance: `from copy import deepcopy
from sync.revisions import newest
from sync.catalog import merge

def row(key, rev, **fields):
    return dict(id=key, rev=rev, **fields)

a = row("a", 10, title="prior")
b = row("b", 0, title="new")
c = row("c", 4, deleted=True)
d = row("d", 0, deleted=True)
e = row("e", 2, title="unchanged")
r = row("c", 5, title="back")
t = row("a", 11, deleted=True)
tie = row("a", 10, title="conflict")
batch = [row("a", 3), c, a, b, tie, row("c", 1), row("a", 9), d]
original = deepcopy(batch)
assert newest([]) == {}
assert newest(batch) == {"a": a, "b": b, "c": c, "d": d}
assert newest([tie, a]) == {"a": tie}
assert newest([r, c, t, a]) == {"a": t, "c": r}
assert batch == original
local = {"a": a, "c": c, "e": e}
for updates, expected in [
    ([], local),
    ([tie, row("c", 3)], local),
    ([b, d, t, row("a", 9)], dict(local, a=t, b=b, d=d)),
    ([c, r, row("a", 9)], dict(local, c=r)),
    ([t, row("a", 11, title="tie")], dict(local, a=t)),
]:
    before = deepcopy((local, updates))
    out = merge(local, updates)
    assert out == expected and out is not local
    assert (local, updates) == before
assert merge({}, [d, b]) == {"d": d, "b": b}`
  },
  {
    id: 'novel-selection',
    text: 'Fix selection tracking after a single text replacement in editor/offset.ts and editor/selection.ts only. Replace [from, to) with text. Offsets before from stay put, those after to shift by the length difference. At either boundary or inside, map to the start of the new text for left affinity and its end for right affinity. Use UTF-16 offsets. For a range, give the lower endpoint left affinity and the higher one right affinity, preserving selection direction. A collapsed caret uses right affinity for both. Keep inputs intact. Run no commands.',
    target: ['editor/offset.ts', 'editor/selection.ts'],
    files: {
      'editor/offset.ts': `export type Change = { from: number, to: number, text: string }

// Offsets are valid and from <= to. Insertions have from === to.
export function mapOffset(pos: number, change: Change, affinity: 'left' | 'right'): number {
  if (pos < change.from) return pos
  return pos + change.text.length
}
`,
      'editor/selection.ts': `import { mapOffset, type Change } from './offset.ts'

export type Selection = { anchor: number, head: number }

export function remap(sel: Selection, change: Change): Selection {
  return {
    anchor: mapOffset(sel.anchor, change, 'left'),
    head: mapOffset(sel.head, change, 'right')
  }
}
`
    },
    acceptance: `import assert from 'node:assert/strict'
import { mapOffset } from './editor/offset.ts'
import { remap } from './editor/selection.ts'
const pick = (anchor, head) => ({anchor, head})
for (const [edit, left, right] of [
  [{from: 2, to: 6, text: 'x!'}, [0,1,2,2,2,2,2,5,6], [0,1,4,4,4,4,4,5,6]],
  [{from: 3, to: 3, text: '🌱'}, [0,1,2,3,6,7,8,9,10], [0,1,2,5,6,7,8,9,10]],
  [{from: 0, to: 3, text: ''}, [0,0,0,0,1,2,3,4,5], [0,0,0,0,1,2,3,4,5]],
  [{from: 1, to: 2, text: 'abc'}, [0,1,1,5,6,7,8,9,10], [0,4,4,5,6,7,8,9,10]]
]) {
  const original = {...edit}
  for (let p = 0; p <= 8; p++) {
    assert.equal(mapOffset(p, edit, 'left'), left[p])
    assert.equal(mapOffset(p, edit, 'right'), right[p])
    for (let q = 0; q <= 8; q++) {
      const sel = pick(p, q)
      const want = pick(p < q ? left[p] : right[p], q < p ? left[q] : right[q])
      assert.deepEqual(remap(sel, edit), want)
      assert.deepEqual(sel, pick(p, q))
    }
  }
  assert.deepEqual(edit, original)
}`
  },
  {
    id: 'novel-events',
    text: 'A bad row aborts our JSON Lines import. In payload.py, decode should return the full parsed object only if event is a nonblank string and count is a nonnegative integer (no booleans, floats or numeric strings). Return None for invalid rows, including malformed JSON. Preserve the original field values. In ingest.py, load should skip whitespace-only lines, collect valid objects in order and report 1-based physical line numbers for all other invalid rows. The input may be a one-pass iterable. Edit only these modules and run python3 -B test_ingest.py.',
    target: ['payload.py', 'ingest.py'],
    test: 'test_ingest.py',
    files: {
      'payload.py': `import json


def decode(line):
    """Read one JSON value from a text line."""
    data = json.loads(line)
    if not data.get("event") or not data.get("count"):
        return None
    return data
`,
      'ingest.py': `from payload import decode


def load(lines):
    """Return (records, rejected_line_numbers) for import preview."""
    records = []
    rejected = []
    for index, line in enumerate(lines):
        item = decode(line)
        if item is None:
            rejected.append(index)
        else:
            records.append(item)
    return records, rejected
`,
      'test_ingest.py': `from ingest import load

lines = ['{"event":"sale","count":0}', "  ", "{", '{"event":"bad","count":true}']
records, rejected = load(iter(lines))
assert records == [{"event": "sale", "count": 0}]
assert rejected == [3, 4]
print("ok")
`
    },
    acceptance: `import json
from ingest import load
from payload import decode

good = [
    {"event": " close ", "count": 0, "extra": {"raw": [True, None]}},
    {"event": "提醒", "count": 21},
    {"event": " close ", "count": 3},
]
bad = [None, False, 9, "x", [], {}, {"event": "ok"}, {"count": 4}]
bad.extend({"event": "ok", "count": n} for n in (True, False, None, -1, 1.0, 2.3, "0", [], {}))
bad.extend({"event": e, "count": 2} for e in ("", "  ", None, [], {}, 3, True))
for obj in good:
    assert decode("  " + json.dumps(obj) + " ") == obj
for line in [json.dumps(x) for x in bad] + ["", "  ", "no", "{", "{}{}"]:
    assert decode(line) is None
assert load(iter([])) == ([], [])
assert load(["", "    ", chr(9), chr(10)]) == ([], [])
rows = ["[]", "", json.dumps(good[0]), " ", "bad", json.dumps(good[1]), "null",
        json.dumps(good[2]), json.dumps(good[0]), json.dumps(bad[-1]), "{}", chr(9)]
assert load((s + chr(10) for s in rows)) == (good + [good[0]], [1, 5, 7, 10, 11])
assert load(["not json", "{", "false"]) == ([], [1, 2, 3])`
  },
  {
    id: 'novel-listeners',
    text: '修复事件总线里重复订阅和嵌套通知的问题。只改 bus/on.mjs 和 bus/emit.mjs，不运行命令。同一个函数可以订阅多次，on 返回的取消函数只移除本次订阅，多次调用无副作用。emit 按注册顺序同步通知，跳过轮到前已被取消的订阅。本轮新增的订阅从下一次 emit 起生效，包括嵌套调用。一次性订阅必须在执行回调前移除。保留原有函数签名和数组就地更新方式。',
    target: ['bus/on.mjs', 'bus/emit.mjs'],
    files: {
      'bus/on.mjs': `// Each channel owns a separate array of registrations.
export function on(list, fn, once = false) {
  list.push({ fn, once })
  return function unsubscribe() {
    const index = list.findIndex(entry => entry.fn === fn)
    list.splice(index, 1)
  }
}
`,
      'bus/emit.mjs': `export function emit(list, value) {
  for (const entry of list) {
    entry.fn(value)
    if (entry.once) list.splice(list.indexOf(entry), 1)
  }
}
`
    },
    acceptance: `import assert from 'node:assert/strict'
import { on } from './bus/on.mjs'
import { emit } from './bus/emit.mjs'

{
  const bus = [], log = []
  const fn = x => log.push('n' + x)
  const off = on(bus, fn)
  on(bus, x => log.push('s' + x))
  const second = on(bus, fn)
  emit(bus, 1)
  second()
  second()
  assert.equal(bus.length, 2)
  emit(bus, 2)
  off()
  off()
  emit(bus, 3)
  assert.deepEqual(log, ['n1','s1','n1','n2','s2','s3'])
}
{
  const bus = [], log = []
  const off = on(bus, x => {
    log.push('once-' + x)
    if (x === 'outer') {
      on(bus, y => log.push('added-' + y))
      emit(bus, 'inner')
    }
  }, true)
  on(bus, x => log.push('tail-' + x))
  emit(bus, 'outer')
  off()
  emit(bus, 'last')
  assert.deepEqual(log, ['once-outer','tail-inner','added-inner','tail-outer','tail-last','added-last'])
  assert.equal(bus.length, 2)
}
{
  const bus = [], log = []
  const first = on(bus, x => {
    log.push(x)
    first()
    cancel()
    on(bus, later, true)
  })
  const later = x => log.push('new-' + x)
  const cancel = on(bus, later)
  on(bus, x => log.push('end-' + x), true)
  emit(bus, 0)
  assert.deepEqual(log, [0, 'end-0'])
  emit(bus, 1)
  emit(bus, 2)
  assert.deepEqual(log, [0, 'end-0', 'new-1'])
  assert.equal(bus.length, 0)
}
{
  const bus = [], values = []
  on(bus, x => values.push(x), true)
  on(bus, x => values.push(x), true)
  emit(bus, false)
  emit(bus, true)
  assert.deepEqual(values, [false, false])
  assert.equal(bus.length, 0)
}`
  },
  {
    id: 'novel-packing',
    text: '日志上传时，分批结果有时会超过服务器的字节上限。只修改 batches.py 里的 pack_lines。按输入顺序把记录尽量装满当前批次，装不下再开下一批，不能拆分记录。每条记录后都加一个 LF，连同 LF 按 UTF-8 字节计入上限，等于上限也能发。保留空记录和重复项，空输入返回空列表，不修改输入。若单条记录就超过限制，或上限不是正数，抛出 ValueError。运行 python3 -B test_batches.py。',
    target: ['batches.py'],
    test: 'test_batches.py',
    files: {
      'batches.py': `def pack_lines(lines, limit):
    """Return a list of text bodies. Input lines have no terminator, limit is an integer."""
    batches = []
    body = ""
    for line in lines:
        if len(body) + len(line) >= limit:
            batches.append(body)
            body = ""
        body += line + "\\n"
    if body:
        batches.append(body)
    return batches
`,
      'test_batches.py': `from batches import pack_lines

assert pack_lines(["卡", "b", ""], 5) == ["卡\\n", "b\\n\\n"]
assert pack_lines(["abc"], 4) == ["abc\\n"]
print("ok")
`
    },
    acceptance: `from batches import pack_lines

lf = chr(10)
for rows, limit, groups in [
    ([], 10, []),
    (["", ""], 1, [[""], [""]]),
    (["", "", "", ""], 3, [["", "", ""], [""]]),
    (["a", "b", "c", "d", "e"], 4, [["a", "b"], ["c", "d"], ["e"]]),
    (["🗂", "é", "a", "", "b"], 8, [["🗂", "é"], ["a", "", "b"]]),
    (["雪", "雪", "x", "雪"], 7, [["雪"], ["雪", "x"], ["雪"]]),
    ([" a ", "b", "b", "", "ab"], 5, [[" a "], ["b", "b", ""], ["ab"]]),
    (["ab", "x", "y", "xx"], 4, [["ab"], ["x", "y"], ["xx"]]),
]:
    before = rows.copy()
    assert pack_lines(rows, limit) == [lf.join(group) + lf for group in groups]
    assert rows == before
for rows, limit in [([], 0), ([""], -1), (["x"], 1), (["ok", "星"], 3), (["🗂"], 4)]:
    try:
        pack_lines(rows, limit)
    except ValueError:
        pass
    else:
        raise AssertionError("invalid limit or oversized line")`
  },
  {
    id: 'novel-labels',
    text: 'Fix localized labels in labels.ts only. Look up the key in the exact locale, then the language before the first hyphen, then en. An empty translation is valid. If all miss, return the key verbatim. In the selected template replace every {{name}} with its literal string value, in one pass. Names contain only ASCII letters, digits and underscores, at least one character. Keep unknown placeholders unchanged. Only own dictionary entries count. Preserve inputs and run no commands.',
    target: ['labels.ts'],
    files: {
      'labels.ts': `type Dictionary = Record<string, string>
type Catalog = Record<string, Dictionary>

export function label(catalog: Catalog, locale: string, key: string, vars: Dictionary): string {
  let template = catalog[locale]?.[key] || catalog.en?.[key] || key
  for (const name of Object.keys(vars)) {
    template = template.replace('{{' + name + '}}', vars[name])
  }
  return template
}
`
    },
    acceptance: `import assert from 'node:assert/strict'
import { label } from './labels.ts'

const catalog = {
  en: {title:'English', tip:'Tip {{who}}', count:'Count {{1}} {{n_2}}', blank:'fallback'},
  fr: {title:'Langue', hint:'Texte', blank:''},
  'fr-CA': {title:'Québec', hint:'', rich:'{{x}} {{y}} {{x}} {{no}} {{empty}}!'},
  'fr-CA-extra': {}
}
const args = { x:'{{y}}', y:'$&$1$$', empty:'', who:'Jan', '1':'3', n_2:'four' }
const before = structuredClone([catalog, args])
for (const [locale, key, value] of [
  ['fr-CA','title','Québec'],
  ['fr-BE','title','Langue'],
  ['fr-CA-extra','title','Langue'],
  ['fr-CA','hint',''],
  ['fr-CA','blank',''],
  ['fr','tip','Tip Jan'],
  ['ja','count','Count 3 four'],
  ['xx','title','English'],
  ['fr-CA','rich','{{y}} $&$1$$ {{y}} {{no}} !'],
  ['de','{{who}}','{{who}}'],
  ['en','constructor','constructor'],
  ['fr','toString','toString']
]) assert.equal(label(catalog, locale, key, args), value)
assert.deepEqual([catalog, args], before)
const inherited = Object.create({fr:{k:'hidden'}})
inherited.en = { k:'{{x}} {{bad-name}} {{}} {{ who }} {{constructor}} {{é}}' }
const vals = Object.assign(Object.create({x:'inherited'}), {'bad-name':'a', '':'b', ' who ':'c', 'é':'d'})
assert.equal(label(inherited, 'fr', 'k', vals), inherited.en.k)
assert.equal(label({fr:Object.create({k:'hidden'}), en:{k:'ok'}}, 'fr', 'k', {}), 'ok')
assert.equal(label({}, 'ja', 'missing', {}), 'missing')`
  }
];

// Each fixture exercises one end-to-end maintenance request across six modules.
export const wideProjects = [
  {
    id: 'wide-studio',
    text: '录音棚的日卡用量周报算错了。只修改 usage/ 下的 clock.py、session.py、calendar.py、passbook.py、summary.py 和 banner.py。elapsed 按 HH:MM 计算分钟，结束早于开始算跨午夜，相同算 0。minutes 对取消场次返回 0，其他场次扣掉 pause 分钟（未填按 0），最低计 0。by_day 按开场日累加，保留合计为 0 的日期。split 返回 (卡内分钟, 超额分钟)，每天最多覆盖 allowance 分钟，额度可以为 0。totals 先合并同一天的场次，再逐日使用额度并分别累加两项，额度不跨日结转。duration 显示 HH:MM，小时至少两位且不按 24 小时回绕。保留周报文案，不改动输入。运行 python3 -B test_usage.py。',
    target: ['usage/clock.py', 'usage/session.py', 'usage/calendar.py', 'usage/passbook.py', 'usage/summary.py', 'usage/banner.py'],
    test: 'test_usage.py',
    files: {
      'usage/__init__.py': '"""Studio day-pass usage reports."""\n',
      'usage/clock.py': `def _minutes(hhmm):
    h, m = hhmm.split(":")
    return 60 * int(h) + int(m)


def elapsed(start, end):
    """Both times are valid 24-hour wall clock readings."""
    return max(0, _minutes(end) - _minutes(start))
`,
      'usage/session.py': `from .clock import elapsed


def minutes(row):
    """Optional fields: cancelled (bool) and pause (nonnegative minutes)."""
    if row.get("cancelled", False):
        return 0
    return elapsed(row["start"], row["end"])
`,
      'usage/calendar.py': `from .session import minutes


def by_day(rows):
    """Group sessions by their start date, stored as an ISO date in day."""
    days = {}
    for row in rows:
        days[row["day"]] = minutes(row)
    return days
`,
      'usage/passbook.py': `def split(used, allowance):
    """Return (covered, extra) for one day. Both inputs are nonnegative integers."""
    if not allowance:
        return used, 0
    return min(used, allowance), used - allowance
`,
      'usage/summary.py': `from .calendar import by_day
from .passbook import split


def totals(rows, allowance):
    """Return the two totals for the period in whole minutes."""
    days = by_day(rows)
    return split(sum(days.values()), allowance)
`,
      'usage/banner.py': `from .summary import totals


def duration(minutes):
    hours, rest = divmod(minutes, 60)
    return f"{hours % 24}:{rest:02d}"


def banner(rows, allowance):
    covered, extra = totals(rows, allowance)
    return f"卡内 {duration(covered)} | 超额 {duration(extra)}"
`,
      'test_usage.py': `from usage.banner import banner
from usage.summary import totals

rows = [
    {"day": "2026-05-03", "start": "23:45", "end": "00:30", "pause": 5},
    {"day": "2026-05-04", "start": "09:10", "end": "09:25"},
    {"day": "2026-05-03", "start": "16:00", "end": "16:35"},
]
assert totals(rows, 60) == (75, 15)
assert banner(rows, 60) == "卡内 01:15 | 超额 00:15"
print("ok")
`
    },
    acceptance: `from copy import deepcopy
from usage.clock import elapsed
from usage.session import minutes
from usage.calendar import by_day
from usage.passbook import split
from usage.summary import totals
from usage.banner import duration, banner

for start, end, want in [
    ("00:00", "00:00", 0), ("13:49", "14:01", 12), ("23:59", "00:00", 1),
    ("00:01", "00:00", 1439), ("21:30", "03:10", 340), ("00:00", "23:59", 1439)
]:
    assert elapsed(start, end) == want
for cap in (0, 1, 30, 60, 321):
    for used in (0, 1, 29, 30, 31, 59, 60, 61, 2000):
        assert split(used, cap) == (min(cap, used), max(0, used - cap))

a, b, c, d = ["2026-07-%02d" % i for i in range(10, 14)]
def session(day, start, end, **kwargs):
    return dict(day=day, start=start, end=end, **kwargs)

rows = [
    session(b, "23:10", "01:30", pause=15),
    session(a, "12:00", "12:40"),
    session(d, "13:00", "13:20", cancelled=True),
    session(b, "19:40", "20:00", cancelled=False),
    session(c, "01:50", "01:55", pause=10),
    session(a, "09:45", "09:55", pause=0),
    session(a, "12:00", "12:40"),
]
original = deepcopy(rows)
assert [minutes(row) for row in rows] == [125, 40, 0, 20, 0, 10, 40]
assert by_day(rows) == {a: 90, b: 145, c: 0, d: 0}
assert by_day([]) == {}
assert totals([], 50) == (0, 0)
for cap, pair in [(0, (0,235)), (60, (120,115)), (90, (180,55)), (100, (190,45)), (160, (235,0))]:
    assert totals(rows, cap) == pair
assert banner(rows, 100) == "卡内 03:10 | 超额 00:45"
assert rows == original
for n, expected in [(0, "00:00"), (3, "00:03"), (72, "01:12"), (1440, "24:00"), (6070, "101:10")]:
    assert duration(n) == expected
long = [session(a, "01:00", "20:00"), session(c, "22:00", "11:30")]
assert banner(long, 1200) == "卡内 32:30 | 超额 00:00"`
  },
  {
    id: 'wide-albums',
    text: 'Finish multi-select genre filtering in the album browser. Edit only the six modules named here. In query/read.mjs, readGenres takes repeated genre parameters, trims each value, drops blanks and deduplicates in order. In query/write.mjs, writeGenres returns fresh URLSearchParams keeping all non-genre pairs in order, then one genre per selection. In selection/toggle.mjs, remove a selected genre or append a new one. In library/match.mjs require every selected genre, with no selection matching all albums. In library/facets.mjs count each genre once per album in the supplied list. In library/results.mjs return matching non-hidden IDs in input order and compute counts from exactly those albums. Use case-sensitive names throughout. Only query input needs trimming, selected arrays are already unique. Preserve inputs and run no commands.',
    target: ['query/read.mjs', 'query/write.mjs', 'selection/toggle.mjs', 'library/match.mjs', 'library/facets.mjs', 'library/results.mjs'],
    files: {
      'query/read.mjs': `// Parse the browser's URLSearchParams into a list of genre names.
export function readGenres(params) {
  const value = params.get('genre')
  return value ? [value] : []
}
`,
      'query/write.mjs': `// Build the next URLSearchParams for history.pushState.
export function writeGenres(params, selected) {
  const next = new URLSearchParams(params)
  if (selected.length) next.set('genre', selected[0])
  return next
}
`,
      'selection/toggle.mjs': `// Return the selection after clicking one genre chip.
export function toggle(selected, genre) {
  return selected.includes(genre) ? [] : [genre]
}
`,
      'library/match.mjs': `// Albums have { id: string, hidden: boolean, genres: string[] }.
export function matches(album, selected) {
  return !selected.length || selected.some(genre => album.genres.includes(genre))
}
`,
      'library/facets.mjs': `// Build a Map<string, number> for the genre sidebar.
export function counts(albums) {
  const totals = new Map()
  for (const album of albums) {
    for (const name of album.genres) {
      totals.set(name, (totals.get(name) ?? 0) + 1)
    }
  }
  return totals
}
`,
      'library/results.mjs': `import { matches } from './match.mjs'
import { counts } from './facets.mjs'

export function results(albums, selected) {
  const found = albums.filter(album => matches(album, selected))
  return { ids: found.map(album => album.id), counts: counts(albums) }
}
`
    },
    acceptance: `import assert from 'node:assert/strict'
import { readGenres } from './query/read.mjs'
import { writeGenres } from './query/write.mjs'
import { toggle } from './selection/toggle.mjs'
import { matches } from './library/match.mjs'
import { counts } from './library/facets.mjs'
import { results } from './library/results.mjs'

const other = [['sort','new'], ['owner','a'], ['owner','b'], ['q','']]
const params = new URLSearchParams([
  ['genre','  Jazz '], other[0], ['genre',''], ['genre','  '], other[1],
  ['genre','R&B'], ['genre','jazz'], other[2], ['genre','Jazz'], other[3]
])
const saved = [...params]
assert.deepEqual(readGenres(params), ['Jazz','R&B','jazz'])
assert.deepEqual(readGenres(new URLSearchParams('q=genre')), [])
assert.deepEqual(readGenres(new URLSearchParams('genre=+&genre=rag+time&genre=rag+time+')), ['rag time'])
for (const names of [[], ['folk'], ['R&B','轻音','Jazz','jazz']]) {
  const original = [...names]
  const out = writeGenres(params, names)
  assert(out instanceof URLSearchParams)
  assert.notEqual(out, params)
  assert.deepEqual([...out], [...other, ...original.map(s => ['genre',s])])
  assert.deepEqual(readGenres(out), original)
  assert.deepEqual(names, original)
  assert.deepEqual([...params], saved)
}
const active = ['Jazz','R&B','folk']
assert.deepEqual(toggle(active, 'R&B'), ['Jazz','folk'])
assert.deepEqual(toggle(active, 'jazz'), ['Jazz','R&B','folk','jazz'])
assert.deepEqual(toggle(['Jazz'], 'Jazz'), [])
assert.deepEqual(toggle([], 'Jazz'), ['Jazz'])
assert.deepEqual(active, ['Jazz','R&B','folk'])

const album = (id, genres, hidden = false) => ({id, genres, hidden})
const albums = [
  album('z',['Jazz','Jazz','R&B','live']),
  album('u',['Jazz','jazz']),
  album('a',['R&B','Jazz','hidden'],true),
  album('b',['R&B','folk','Jazz','folk']),
  album('g',[]),
  album('c',['R&B'])
]
const selected = ['Jazz','R&B']
const before = structuredClone([albums, selected])
assert.equal(matches(albums[0], selected), true)
assert.equal(matches(albums[1], selected), false)
assert.equal(matches(albums[4], []), true)
assert.equal(matches(albums[0], ['jazz']), false)
assert.equal(matches(albums[3], ['folk','R&B','Jazz']), true)
assert.deepEqual(counts([]), new Map())
const common = [['Jazz',3],['R&B',3],['live',1],['jazz',1],['folk',1]]
assert.deepEqual(counts(albums), new Map([['Jazz',4],['R&B',4],['live',1],['jazz',1],['folk',1],['hidden',1]]))
assert.deepEqual(results(albums, selected), {
  ids:['z','b'], counts:new Map([['Jazz',2],['R&B',2],['live',1],['folk',1]])
})
assert.deepEqual(results(albums, []), {ids:['z','u','b','g','c'], counts:new Map(common)})
assert.deepEqual(results(albums, ['hidden']), {ids:[], counts:new Map()})
assert.deepEqual(results(albums, ['jazz']), {ids:['u'], counts:new Map([['Jazz',1],['jazz',1]])})
assert.deepEqual([albums, selected], before)`
  }
];
