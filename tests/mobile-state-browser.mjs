import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright-core';
import { serveSync } from '../dist/sync/service.js';

let browser;
after(async()=>browser?.close());

async function phone(t,total=1) {
  const executablePath=process.env.NUVORA_CHROMIUM;
  browser??=await chromium.launch(executablePath?{executablePath}:{channel:'chrome'});
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'signal-phone-'));
  const invite='phone-local-fixture';
  const service=await serveSync({dir,host:'127.0.0.1',port:0,admin:'',invite,integrationEnv:{}});
  const base='http://127.0.0.1:'+service.port;
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:360,height:740},serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  t.after(async()=>{
    await page.close();
    await service.close();
    await fs.rm(dir,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  let token;
  const api=async(route,body)=>{
    const res=await fetch(base+'/v1/'+route,{method:'POST',body:JSON.stringify(body),
      headers:{'Content-Type':'application/json','X-Nuvora-Sync':'1',...(token?{Authorization:'Bearer '+token}:{})}});
    assert.equal(res.status,200,route);
    return res.json();
  };
  const email='phone@example.invalid',password='mobile only local fixture';
  ({token}=await api('register',{email,password,invite}));
  const seed=async (title,core='daily',size=1)=>{
    const id=randomUUID();
    await api('live/create',{id,core,title});
    for(let offset=0;offset<size;offset+=32) {
      const messages=Array.from({length:Math.min(32,size-offset)},(_,i)=>({
        text:title+' #'+(i+offset+1),role:'user',created:Date.now(),origin:randomUUID(),
      }));
      await api('live/exchange',{id,core,after:offset,messages});
    }
    return id;
  };
  const other=await seed('另一条'),work=await seed('项目','work'),first=await seed('当前','daily',total);
  const wait=async()=>page.locator('#logout:enabled').waitFor();
  const select=async id=>{await page.selectOption('#threads',id);await wait();};
  const click=async selector=>{await page.click(selector);await wait();};
  const login=async()=>{
    await page.fill('#login [name=email]',email);
    await page.fill('#login [name=password]',password);
    await page.click('#login button');
    await wait();
  };
  await page.goto(base+'/mobile/');
  await login();
  if(await page.inputValue('#threads')!==first)await select(first);
  return {page,first,other,work,api,select,click,login,compose:page.locator('#compose textarea')};
}

test('phone drafts and unsaved titles follow each conversation and core, then clear on logout',async t=>{
  const {page,other,first,select,click,login,compose}=await phone(t);
  const title=page.locator('#create input');
  await compose.fill('日常草稿 🌱');
  await title.fill('尚未提交的名称');
  await select(other);
  assert.equal(await compose.inputValue(),'');
  await compose.fill('另一份');
  await select(first);
  assert.equal(await compose.inputValue(),'日常草稿 🌱');
  await click('[data-core=work]');
  assert.equal(await compose.inputValue(),'');
  assert.equal(await title.inputValue(),'');
  await compose.fill('工作草稿');
  await click('[data-core=daily]');
  assert.equal(await title.inputValue(),'尚未提交的名称');
  assert.equal(await compose.inputValue(),'日常草稿 🌱');
  await page.click('#logout');
  await login();
  assert.equal(await title.inputValue(),'');
  assert.equal(await compose.inputValue(),'');
  await select(other);
  assert.equal(await compose.inputValue(),'');
});

test('a slow phone sign-out cannot lock the next login form or leave messages visible',async t=>{
  const {page,login,compose}=await phone(t);
  const gate=Promise.withResolvers();
  const intercepted=Promise.withResolvers();
  await page.route('**/v1/logout',async route=>{
    intercepted.resolve();
    await gate.promise;
    await route.continue().catch(()=>{});
  });
  await compose.fill('旧会话');
  try {
    await page.click('#logout');
    await intercepted.promise;
    assert.equal(await page.innerText('#messages'),'');
    assert.equal(await compose.inputValue(),'');
    await page.locator('#login [name=email]:read-write').waitFor({timeout:1800});
    await login();
    assert.equal(await compose.inputValue(),'');
  } finally { gate.resolve(); }
});

test('a phone refresh cannot carry the draft of a deleted thread into its replacement',async t=>{
  const {page,first,other,api,click,compose}=await phone(t);
  await compose.fill('只属于被删除会话');
  await api('live/delete',{id:first,core:'daily'});
  await click('#reload');
  assert.equal(await page.inputValue('#threads'),other);
  assert.equal(await compose.inputValue(),'');
  assert.match(await page.innerText('#messages'),/另一条/);
  await page.click('#saved-drafts summary');
  assert.equal(await page.innerText('#draft-texts pre'),'只属于被删除会话');
  await click('[data-core=work]');
  assert.equal(await page.locator('#saved-drafts').isVisible(),false);
  await click('[data-core=daily]');
  assert.equal(await page.textContent('#draft-texts pre'),'只属于被删除会话');
  await page.click('#logout');
  assert.equal(await page.textContent('#draft-texts'),'');
});

test('a failed switch on the phone keeps the previous core, selection, history and draft together',async t=>{
  const {page,first,other,select,click,compose}=await phone(t);
  await compose.fill('当前草稿');
  await page.route('**/v1/live/list',route=>route.abort(),{times:1});
  await click('[data-core=work]');
  assert.equal(await page.getAttribute('[data-core=daily]','aria-pressed'),'true');
  assert.equal(await page.inputValue('#threads'),first);
  assert.equal(await compose.inputValue(),'当前草稿');
  await page.route('**/v1/live/exchange',route=>route.abort(),{times:1});
  await select(other);
  assert.equal(await page.inputValue('#threads'),first);
  assert.equal(await compose.inputValue(),'当前草稿');
  assert.match(await page.innerText('#messages'),/当前/);
});

test('the phone retains the last complete history if loading a later page fails',async t=>{
  const {page,click}=await phone(t,70);
  await page.route('**/v1/live/exchange',route=>route.request().postDataJSON().after>0?route.abort():route.continue());
  await click('#reload');
  assert.equal(await page.locator('#messages li').count(),70);
  assert.match(await page.innerText('#messages'),/#70/);
  assert.equal(await page.locator('#status[data-error]').count(),1);
});

test('retrying phone creation after a lost response creates only one remote conversation',async t=>{
  const {page,click,api}=await phone(t);
  await page.fill('#create input','单次创建');
  await page.route('**/v1/live/create',async route=>{await route.fetch();await route.abort();},{times:1});
  await click('#create button');
  await click('#create button');
  const matches=(await api('live/list',{core:'daily'})).threads.filter(row=>row.title==='单次创建');
  assert.equal(matches.length,1);
  assert.equal(await page.inputValue('#threads'),matches[0].id);
});

test('a phone retry remains idempotent after switching away from an uncertain send',async t=>{
  const {page,first,other,api,click,compose,select}=await phone(t);
  await compose.fill('只发送一次');
  await page.route('**/v1/mobile/send',async route=>{await route.fetch();await route.abort();},{times:1});
  await click('#compose button');
  assert.equal(await compose.inputValue(),'只发送一次');
  await select(other);
  await select(first);
  await compose.fill('只发送一次');
  await click('#compose button');
  assert.equal((await api('live/info',{core:'daily',id:first})).thread.count,2);
  assert.equal(await compose.inputValue(),'');
});

test('short sync pages on the phone still reach the newest message',async t=>{
  const {page,click}=await phone(t,12);
  await page.route('**/v1/live/exchange',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    if(data.entries.length>2){data.entries.length=2;data.more=true;}
    await route.fulfill({response,json:data});
  });
  await click('#reload');
  assert.equal(await page.locator('#messages li').count(),12);
  assert.match(await page.innerText('#messages'),/#12/);
});

test('earlier phone messages load without duplicates or moving the reading position',async t=>{
  const {page,click}=await phone(t,129);
  const count=()=>page.locator('#messages li').count();
  assert.equal(await count(),96);
  const top=()=>page.locator('#messages li').filter({hasText:'当前 #34'}).evaluate(item=>
    item.getBoundingClientRect().top-item.parentElement.getBoundingClientRect().top);
  await page.locator('#messages').evaluate(node=>node.scrollTop=0);
  const before=await top();
  await click('#earlier');
  assert.equal(await count(),128);
  assert.ok(Math.abs(await top()-before)<=1);
  await click('#earlier');
  assert.equal(await count(),129);
  assert.equal(await page.locator('#earlier').isVisible(),false);
  const labels=await page.locator('#messages li').evaluateAll(items=>items.map(item=>item.lastChild.textContent));
  assert.deepEqual(labels,Array.from({length:129},(_,i)=>'当前 #'+(i+1)));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

test('a successful phone send followed by a refresh failure keeps the transcript and reports delivery',async t=>{
  const {page,click,compose,first,api}=await phone(t);
  await compose.fill('已成功发送');
  await page.route('**/v1/live/info',route=>route.abort(),{times:1});
  await click('#compose button');
  assert.equal(await compose.inputValue(),'');
  assert.match(await page.innerText('#messages'),/当前/);
  assert.match(await page.innerText('#status'),/已发送/);
  await click('#reload');
  assert.match(await page.innerText('#messages'),/已成功发送/);
  assert.equal((await api('live/info',{core:'daily',id:first})).thread.count,2);
});
