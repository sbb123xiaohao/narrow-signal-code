import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifest } from '../dist/server/plugins.js';
const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/titlebar-focus.json',import.meta.url)));
test('title bar example round-trips as an ordinary declarative plugin',()=>{
  assert.deepEqual(manifest(JSON.stringify(sample)),sample);
});
test('title bar capabilities reject unsupported versions, commands, hostile styles and external services',()=>{
  for(const change of [
    p=>p.titlebar.api=2, p=>p.titlebar.permission='window.control',
    p=>p.titlebar.items[0].action='close',p=>p.titlebar.items[0].html='<script>',
    p=>p.titlebar.style.height=1000,p=>p.titlebar.style.background='url(file:///tmp)',
    p=>p.titlebar.items.push(p.titlebar.items[0]),
  ]){
    const p=structuredClone(sample);change(p);assert.throws(()=>manifest(p));
  }
});

test('malformed slot data is rejected as an invalid plugin manifest',()=>{
  const plugin=structuredClone(sample);
  plugin.titlebar.items[0].slot={toString:null};
  assert.throws(()=>manifest(JSON.stringify(plugin)),{status:400,code:'plugin_manifest'});
});
test('titlebar widgets can coexist with externally mapped tools',()=>{
  const plugin=structuredClone(sample);
  plugin.titlebar.items[0].widget={html:'<button>Test</button>',css:'button{color:teal}',script:'document.title="Ready"',width:140};
  plugin.tools.push({id:'x',description:'External tool',openClaw:'test',files:'none',parameters:{}});
  assert.deepEqual(manifest(JSON.stringify(plugin)),plugin);
});
