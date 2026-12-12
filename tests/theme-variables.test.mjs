import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCustomization } from '../dist/shared/customization.js';
import { themeOverrides, themeVariableNames, validThemeVariables } from '../dist/shared/theme-variables.js';

const read = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
const example = JSON.parse(read('docs/examples/workbench-theme.json')).customization;

test('appearance variables apply per variant and restore prior inline styles when switching or disabling', () => {
  const stored = new Map([['--accent',['#555555','important']]]);
  const style = {
    setProperty: (key, value, priority='') => stored.set(key,[value,priority]),
    getPropertyValue: key => stored.get(key)?.[0] ?? '',
    getPropertyPriority: key => stored.get(key)?.[1] ?? '',
    removeProperty: key => stored.delete(key),
  };
  const hooks = themeOverrides();
  const profile = readCustomization(example);
  const variables = structuredClone(profile.variables);
  variables.common['--accent'] = '#ff0000';
  variables.light['--text-chat'] = '15px';
  hooks.apply(style, variables, false);
  assert.equal(style.getPropertyValue('--text-chat'),'15px');
  assert.equal(style.getPropertyValue('--accent'),variables.light['--accent']);
  assert.equal(style.getPropertyValue('--radius-composer'),'18px');
  hooks.reset(style);
  hooks.apply(style, variables, true);
  assert.equal(style.getPropertyValue('--accent'),variables.dark['--accent']);
  assert.equal(style.getPropertyValue('--text-chat'),'17px');
  hooks.reset(style);
  assert.deepEqual([...stored],[['--accent',['#555555','important']]]);
});

test('variable manifests allow local fonts and typed values only', () => {
  assert.ok(validThemeVariables({common:{'--sans':'"思源黑体", sans-serif','--shadow-overlay':'none','--reading-width':'100%'}}));
  for (const variables of [null, [], {global:{}}, {light:[]}, {common:{'--display':'url(https://example.org/a)'}},
    {dark:{'--canvas':'red; display:none'}},{common:{'--radius-md':'1000px'}},{common:{'--weight-label':600}},
    {light:{'--text-body':'0px'}},{common:{'--sidebar-width':'100vw'}},{dark:{'--unknown':'#112233'}},
    {common:{'--shadow-overlay':'0 0 -12px #345678'}},{common:{'--mono':'var(--font-chat)'}},
    JSON.parse('{"common":{"__proto__":"#ffffff"}}')]) {
    assert.throws(()=>readCustomization({...example,variables}), e=>e.code==='plugin_manifest');
  }
  assert.throws(()=>readCustomization({...example,permission:'ui.titlebar'}), e=>e.code==='plugin_manifest');
});

test('every public variable has a CSS definition and a consumer, with no hardcoded desktop typography or radii', () => {
  const css=['theme','workbench','features','preferences','titlebar','motion'].map(f=>read('src/renderer/'+f+'.css')).join('\n');
  for (const name of themeVariableNames) {
    assert.ok(css.includes(name+':'),name+' lacks a default');
    assert.ok(css.includes('var('+name+')') || css.includes('var('+name+','),name+' is unused');
  }
  for (const [,prop,value] of css.matchAll(/(?:[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/g)) {
    if (prop.startsWith('--')) continue;
    if (/^(?:font(?:-size|-weight|-family)?|line-height|letter-spacing|border-radius)$/.test(prop))
      assert.match(value.trim(),/var\(--|^(?:normal|inherit|initial|unset)$/,prop+' '+value);
    if (/^(?:color|background|border|fill|stroke|outline)/.test(prop)) assert.doesNotMatch(value,/#[a-f0-9]{3,8}\b/i);
  }
});
