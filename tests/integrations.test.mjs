import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createCipheriv, createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign, verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {serveSync} from '../dist/sync/service.js';

async function sync(t, options={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nuvora-integration-'));
  const admin=randomUUID(), invite='fixture-code';
  let service;
  const start=extra=>serveSync({dir,host:'127.0.0.1',port:0,admin,invite,integrationEnv:{},...options,...extra});
  service=await start();
  t.after(async()=>{await service.close();await fs.rm(dir,{force:true,recursive:true});});
  const raw=(route,init)=>fetch('http://127.0.0.1:'+service.port+route,init);
  const request=(action,body,token)=>raw('/v1/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Nuvora-Sync':'1',
    ...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  const api=async(action,body,token)=>{
    const response=await request(action,body,token), data=await response.json();
    assert.ok(response.ok,JSON.stringify(data));return data;
  };
  const register=email=>api('register',{email,password:'test-only password',invite});
  return {raw,request,api,register,admin,dir,restart:async extra=>{await service.close();service=await start(extra);}};
}
const dataPost=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

test('a conflicting live message identity rolls back the entire batch instead of acknowledging dropped text',async t=>{
  const f=await sync(t), {token}=await f.register('messages@example.test');
  const room={core:'work',id:randomUUID()};
  await f.api('live/create',{...room,title:'Test'},token);
  const entry={origin:randomUUID(),role:'user',text:'Original',created:Date.now()};
  const send=messages=>f.request('live/exchange',{...room,after:0,messages},token);
  assert.equal((await send([entry])).status,200);
  assert.equal((await send([{...entry,created:entry.created+1}])).status,200);
  for(const changed of [{text:'Different'},{role:'assistant'}]){
    const res=await send([{...entry,origin:randomUUID()},{...entry,...changed}]);
    assert.equal(res.status,409);
    assert.equal((await res.json()).code,'live_conflict');
  }
  const {entries}=await (await send([])).json();
  assert.deepEqual(entries.map(e=>e.message.text),['Original']);
});

test('sync never accepts a conversation name or message that cannot be round-tripped on the desktop',async t=>{
  const f=await sync(t), {token}=await f.register('text@example.test');
  const core='daily',id=randomUUID();
  await f.api('live/create',{core,id,title:'Original 🌱'},token);
  for(const text of ['start\0missing','bad\udfff']){
    const name=await f.request('live/create',{core,id:randomUUID(),title:text},token);
    assert.equal(name.status,400);
    const message={origin:randomUUID(),role:'user',text,created:1};
    const res=await f.request('live/exchange',{core,id,after:0,messages:[message]},token);
    assert.equal(res.status,400);
    assert.equal((await f.request('mobile/send',{core,id,text,request:randomUUID()},token)).status,400);
  }
  assert.equal((await f.api('live/info',{core,id},token)).thread.count,0);
  assert.equal((await f.api('live/list',{core},token)).threads.length,1);
});

test('mobile sessions sync by core and approved accounts can generate a daily reply once per request',async t=>{
  const f=await sync(t), owner=await f.register('mobile@example.test'), other=await f.register('other@example.test');
  let runs=0;
  const model=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.match(body.messages[0].content,/Narrow Signal Daily/);runs++;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:'Daily fixture reply'}}],
      usage:{prompt_tokens:20,prompt_tokens_details:{cached_tokens:12},completion_tokens:5}}));
  });
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{model.close(resolve);model.closeAllConnections();}));
  await f.restart({integrationEnv:{NUVORA_SYNC_DAILY_BASE:'http://127.0.0.1:'+model.address().port+'/v1',NUVORA_SYNC_DAILY_MODEL:'fixture',
    NUVORA_SYNC_DAILY_ACCOUNTS:owner.accountId}});
  assert.equal((await f.raw('/mobile')).status,200);
  assert.match(await (await f.raw('/mobile/')).text(),/移动会话/);
  assert.equal((await f.raw('/mobile/sw.js')).status,200);
  assert.equal((await f.raw('/mobile/app.js')).status,200);
  const id=randomUUID(),work=randomUUID();
  await f.api('live/create',{core:'daily',id,title:'Daily'},owner.token);
  await f.api('live/create',{core:'work',id:work,title:'Work'},owner.token);
  assert.equal((await f.api('live/list',{core:'work'},owner.token)).threads.length,1);
  assert.equal((await f.api('live/list',{core:'daily'},other.token)).threads.length,0);
  const input={core:'daily',id,request:randomUUID(),text:'Phone question'};
  assert.equal((await f.request('mobile/send',input,other.token)).status,404);
  assert.deepEqual(await f.api('mobile/send',input,owner.token),{stored:true,reply:'done'});
  assert.deepEqual(await f.api('mobile/send',input,owner.token),{stored:true,reply:'done'});
  assert.equal((await f.request('mobile/send',{...input,text:'Different'},owner.token)).status,409);
  const entries=(await f.api('live/exchange',{core:'daily',id,after:0,messages:[]},owner.token)).entries;
  assert.deepEqual(entries.map(row=>row.message.text),['Phone question','Daily fixture reply']);
  assert.deepEqual(entries[1].message.cache,{read:12,write:0});
  assert.deepEqual(await f.api('mobile/send',{...input,core:'work',id:work},owner.token),{stored:true,reply:'off'});
  assert.equal(runs,1);
});

test('chat callbacks validate provenance, scope private senders and deduplicate synced text',async t=>{
  const f=await sync(t), owner=await f.register('hooks@example.test'), id=randomUUID();
  await f.api('live/create',{core:'daily',id,title:'Private channel'},owner.token);
  const telegram='localfixture_telegram-secret', qq='fakeQQSecretForTests1234', token='LocalFixtureToken', key=randomBytes(32), app='wx1234567890abcdef';
  const vars={NUVORA_TELEGRAM_SECRET:telegram,NUVORA_QQ_SECRET:qq,NUVORA_WECHAT_TOKEN:token,
    NUVORA_WECHAT_AES_KEY:key.toString('base64').slice(0,-1),NUVORA_WECHAT_APP_ID:app};
  for(const [channel,sender] of Object.entries({TELEGRAM:'901',QQ:'bound-qq',WECHAT:'bound-wechat'})){
    vars['NUVORA_'+channel+'_SENDER']=sender;
    vars['NUVORA_'+channel+'_ACCOUNT']=owner.accountId;
    vars['NUVORA_'+channel+'_THREAD']=id;
  }
  await f.restart({integrationEnv:vars});
  const telegramBody={update_id:10,message:{from:{id:901},chat:{type:'private',id:901},text:'Telegram text'}};
  assert.equal((await f.raw('/hooks/telegram',dataPost(telegramBody))).status,403);
  const signedTelegram=body=>{
    const req=dataPost(body);req.headers['X-Telegram-Bot-Api-Secret-Token']=telegram;
    return f.raw('/hooks/telegram',req);
  };
  assert.equal((await (await signedTelegram(telegramBody)).json()).method,'sendMessage');
  assert.deepEqual(await (await signedTelegram(telegramBody)).json(),{ok:true});
  await signedTelegram({...telegramBody,update_id:11,message:{...telegramBody.message,chat:{type:'group',id:901}}});

  const time=String(Math.floor(Date.now()/1000));
  const secret=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),
    Buffer.from(qq.repeat(2)).subarray(0,32)]),format:'der',type:'pkcs8'});
  const challenge=await (await f.raw('/hooks/qq',dataPost({op:13,d:{event_ts:time,plain_token:'fixture_challenge'}}))).json();
  assert.ok(verify(null,Buffer.from(time+'fixture_challenge'),createPublicKey(secret),Buffer.from(challenge.signature,'hex')));
  const qqBody={op:0,t:'C2C_MESSAGE_CREATE',d:{id:'qq-m1',author:{user_openid:'bound-qq'},content:'QQ text'}};
  const validQQ=dataPost(qqBody);
  Object.assign(validQQ.headers,{'X-Signature-Timestamp':time,'X-Signature-Ed25519':sign(null,Buffer.from(time+validQQ.body),secret).toString('hex')});
  assert.equal((await f.raw('/hooks/qq',{...validQQ,body:validQQ.body+' '})).status,403);
  assert.deepEqual(await (await f.raw('/hooks/qq',validQQ)).json(),{op:12,d:0});
  assert.equal((await f.raw('/hooks/qq',validQQ)).status,200);

  const nonce='1234';
  const wxSign=(...values)=>createHash('sha1').update([token,time,nonce,...values].sort().join('')).digest('hex');
  const wxBase='/hooks/wechat?timestamp='+time+'&nonce='+nonce;
  const echo=await f.raw(wxBase+'&echostr=challenge&signature='+wxSign());
  assert.equal(await echo.text(),'challenge');
  const body=Buffer.from('<xml><ToUserName>official-01</ToUserName><FromUserName>bound-wechat</FromUserName>'+
    '<MsgType>text</MsgType><Content><![CDATA[WeChat text]]></Content><MsgId>123456789</MsgId></xml>');
  const length=Buffer.alloc(4);length.writeUInt32BE(body.length);
  const payload=Buffer.concat([randomBytes(16),length,body,Buffer.from(app)]),pad=32-payload.length%32;
  const cipher=createCipheriv('aes-256-cbc',key,key.subarray(0,16)).setAutoPadding(false);
  const encrypted=Buffer.concat([cipher.update(Buffer.concat([payload,Buffer.alloc(pad,pad)])),cipher.final()]).toString('base64');
  const wx={method:'POST',body:'<xml><Encrypt>'+encrypted+'</Encrypt></xml>'};
  assert.equal((await f.raw(wxBase+'&msg_signature='+wxSign('wrong'),wx)).status,403);
  const wxRoute=wxBase+'&msg_signature='+wxSign(encrypted);
  assert.match(await (await f.raw(wxRoute,wx)).text(),/<MsgSignature>/);
  assert.equal(await (await f.raw(wxRoute,wx)).text(),'success');

  const page=await f.api('live/exchange',{core:'daily',id,after:0,messages:[]},owner.token);
  assert.deepEqual(page.entries.map(row=>row.message.text),['Telegram text','QQ text','WeChat text']);
  assert.equal((await f.request('live/exchange',{core:'work',id,after:0,messages:[]},owner.token)).status,404);
});

test('Stripe checkout, renewal, invoice ledger and portal work with a verified webhook',async t=>{
  let owner, current=[], checkouts=0;
  const webhookSecret='whsec_localfixture0123456789';
  const integrationEnv={NUVORA_STRIPE_KEY:'sk_test_localfixture0123456789',NUVORA_STRIPE_WEBHOOK_SECRET:webhookSecret,
    NUVORA_SYNC_PUBLIC_ORIGIN:'https://nuvora.example.test',NUVORA_STRIPE_PRICES:'{"plus":"price_fixture"}'};
  const stripeFetch=async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://api.stripe.com');
    if(url.pathname==='/v1/customers'){
      assert.equal(init.body.get('metadata[nuvora_user]'),owner.accountId);
      return Response.json({id:'cus_fixture'});
    }
    if(url.pathname==='/v1/subscriptions'){
      assert.equal(url.searchParams.get('customer'),'cus_fixture');
      return Response.json({data:current,has_more:false});
    }
    if(url.pathname==='/v1/checkout/sessions'){
      checkouts++;
      assert.equal(init.body.get('line_items[0][price]'),'price_fixture');
      assert.equal(init.body.get('mode'),'subscription');
      assert.equal(init.body.get('success_url'),'https://nuvora.example.test/mobile/?billing=complete');
      return Response.json({id:'cs_test_fixture',url:'https://checkout.stripe.com/c/pay/cs_test_fixture',
        expires_at:Number(init.body.get('expires_at')),customer:'cus_fixture'});
    }
    if(url.pathname==='/v1/billing_portal/sessions')return Response.json({url:'https://billing.stripe.com/p/session/fixture'});
    throw Error('Unexpected Stripe route '+url.pathname);
  };
  const f=await sync(t,{integrationEnv,stripeFetch});
  owner=await f.register('billing@example.test');
  await f.api('admin/billing/plan',{id:'plus',name:'Plus',currency:'USD',price:500,backupLimit:250,active:true},f.admin);
  assert.equal((await f.request('payments/checkout',{plan:'plus'})).status,401);
  const opened=await f.api('payments/checkout',{plan:'plus'},owner.token);
  assert.match(opened.url,/^https:\/\/checkout.stripe.com/);
  assert.deepEqual(await f.api('payments/checkout',{plan:'plus'},owner.token),opened);
  assert.equal(checkouts,1);
  assert.match((await f.api('payments/portal',{},owner.token)).url,/^https:\/\/billing.stripe.com/);
  const hook=(id,type,object,valid=true)=>{
    const event=dataPost({id,type,livemode:false,data:{object:{customer:'cus_fixture',...object}}});
    const seconds=Math.floor(Date.now()/1000), hmac=createHmac('sha256',webhookSecret).update(seconds+'.'+event.body).digest('hex');
    event.headers['Stripe-Signature']='t='+seconds+',v1='+(valid?hmac:'invalid');
    return f.raw('/hooks/stripe',event);
  };
  const expires=Math.floor(Date.now()/1000)+86400;
  const invoice={id:'in_fixture',amount_paid:500,currency:'usd'};
  current=[{status:'active',customer:'cus_fixture',metadata:{nuvora_user:owner.accountId},items:{has_more:false,data:[
    {current_period_end:expires,price:{id:'price_fixture'}},
  ]}}];
  assert.equal((await hook('evt_invoice','invoice.paid',invoice,false)).status,403);
  assert.equal((await f.api('subscription',{},owner.token)).membership,null);
  assert.equal((await hook('evt_invoice','invoice.paid',invoice)).status,200);
  const paid=await f.api('subscription',{},owner.token);
  assert.deepEqual(paid,{membership:{plan:'plus',name:'Plus',expires:expires*1000,active:true},backupLimit:250});
  assert.equal((await f.request('payments/checkout',{plan:'plus'},owner.token)).status,409);
  assert.equal((await hook('evt_invoice','invoice.paid',invoice)).status,200);
  assert.equal((await f.api('admin/billing/ledger',{user:owner.accountId},f.admin)).events.length,1);
  current[0].items.data[0].current_period_end=expires+86400;
  assert.equal((await hook('evt_renew','customer.subscription.updated',{})).status,200);
  assert.equal((await f.api('subscription',{},owner.token)).membership.expires,(expires+86400)*1000);
  assert.equal((await hook('evt_invoice_copy','invoice.paid',invoice)).status,200);
  assert.equal((await f.api('admin/billing/ledger',{user:owner.accountId},f.admin)).events.length,1);
  current[0].status='past_due';
  assert.equal((await hook('evt_payment_failed','invoice.payment_failed',{})).status,200);
  assert.equal((await f.api('subscription',{},owner.token)).membership,null);
  current[0].status='active';
  assert.equal((await hook('evt_payment_recovered','invoice.paid',{...invoice,id:'in_recovered'})).status,200);
  assert.equal((await f.api('subscription',{},owner.token)).membership.active,true);
  assert.equal((await hook('evt_stale_cancellation','customer.subscription.deleted',{})).status,200);
  assert.equal((await f.api('subscription',{},owner.token)).membership.active,true);
  current=[];
  assert.equal((await hook('evt_deleted','customer.subscription.deleted',{})).status,200);
  assert.equal((await f.api('subscription',{},owner.token)).membership,null);
});

function modelFixture(t,onPrompt) {
  const model=http.createServer(async(req,res)=>{
    try{
      const parts=[];for await(const chunk of req)parts.push(chunk);
      const prompt=JSON.parse(Buffer.concat(parts).toString('utf8'));
      const answer=await onPrompt(prompt);
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        choices:[{message:{content:answer}}],usage:{prompt_tokens:31,prompt_tokens_details:{cached_tokens:12},completion_tokens:5},
      }));
    }catch{res.writeHead(500).end();}
  });
  t.after(()=>new Promise(resolve=>{model.close(resolve);model.closeAllConnections();}));
  return new Promise(resolve=>model.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+model.address().port+'/v1')));
}
async function until(fn,check,limit=8000) {
  const end=Date.now()+limit;
  let value;
  while(Date.now()<end){
    value=await fn();
    if(check(value))return value;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail('Timed out waiting for '+JSON.stringify(value));
}
function telegramEvent(secret,id,input={}) {
  const body={update_id:id,message:{from:{id:901},chat:{type:'private',id:901},
    message_id:id,date:Math.floor(Date.now()/1000),text:'Telegram question',...input}};
  const req=dataPost(body);
  req.headers['X-Telegram-Bot-Api-Secret-Token']=secret;
  return req;
}
function qqEvent(secret,id) {
  const time=String(Math.floor(Date.now()/1000));
  const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),
    Buffer.from(secret.repeat(2)).subarray(0,32)]),format:'der',type:'pkcs8'});
  const req=dataPost({op:0,t:'C2C_MESSAGE_CREATE',d:{id,author:{user_openid:'bound-qq'},content:'QQ question'}});
  Object.assign(req.headers,{'X-Signature-Timestamp':time,
    'X-Signature-Ed25519':sign(null,Buffer.from(time+req.body),key).toString('hex')});
  return req;
}
function wechatEvent(token,key,app,id) {
  const time=String(Math.floor(Date.now()/1000)), nonce='1234';
  const body=Buffer.from('<xml><ToUserName>official-01</ToUserName><FromUserName>bound-wechat</FromUserName>'+
    '<MsgType>text</MsgType><Content><![CDATA[WeChat question]]></Content><MsgId>'+id+'</MsgId><CreateTime>'+time+'</CreateTime></xml>');
  const length=Buffer.alloc(4);length.writeUInt32BE(body.length);
  const payload=Buffer.concat([randomBytes(16),length,body,Buffer.from(app)]), pad=32-payload.length%32;
  const cipher=createCipheriv('aes-256-cbc',key,key.subarray(0,16)).setAutoPadding(false);
  const encrypted=Buffer.concat([cipher.update(Buffer.concat([payload,Buffer.alloc(pad,pad)])),cipher.final()]).toString('base64');
  const signature=createHash('sha1').update([token,time,nonce,encrypted].sort().join('')).digest('hex');
  return ['/hooks/wechat?timestamp='+time+'&nonce='+nonce+'&msg_signature='+signature,
    {method:'POST',body:'<xml><Encrypt>'+encrypted+'</Encrypt></xml>'}];
}
const bind=(prefix,owner,id,sender)=>({
  ['NUVORA_'+prefix+'_ACCOUNT']:owner.accountId,['NUVORA_'+prefix+'_THREAD']:id,['NUVORA_'+prefix+'_SENDER']:sender,
});

test('all three verified private channels generate and deliver a Daily reply once',async t=>{
  const f=await sync(t);
  const owners={}, threads={};
  for(const channel of ['telegram','qq','wechat']){
    owners[channel]=await f.register(channel+'@reply.example.test');
    threads[channel]=randomUUID();
    await f.api('live/create',{core:'daily',id:threads[channel],title:'Daily '+channel},owners[channel].token);
  }
  const seenModel=[], seenSend=[], prompts={};
  const base=await modelFixture(t,prompt=>{
    const message=prompt.messages.at(-1).content;
    assert.match(prompt.messages[0].content,/Narrow Signal Daily/);
    seenModel.push(message);
    prompts[message]=prompt.messages.map(item=>item.content);
    return '回答 '+message;
  });
  const telegram='localfixture_telegram-secret', bot='123456:fixture_telegram_bot_secret_1234';
  const qq='fakeQQSecretForTests1234', qqId='123456789';
  const token='LocalFixtureToken', wxKey=randomBytes(32), app='wx1234567890abcdef', wechatSecret='fakeWeChatAppSecret123456';
  const env={NUVORA_SYNC_DAILY_BASE:base,NUVORA_SYNC_DAILY_MODEL:'fixture',
    NUVORA_SYNC_DAILY_ACCOUNTS:Object.values(owners).map(item=>item.accountId).join(','),
    NUVORA_TELEGRAM_SECRET:telegram,NUVORA_TELEGRAM_BOT_TOKEN:bot,
    NUVORA_QQ_APP_ID:qqId,NUVORA_QQ_SECRET:qq,NUVORA_WECHAT_TOKEN:token,
    NUVORA_WECHAT_APP_SECRET:wechatSecret,NUVORA_WECHAT_AES_KEY:wxKey.toString('base64').slice(0,-1),NUVORA_WECHAT_APP_ID:app,
    ...bind('TELEGRAM',owners.telegram,threads.telegram,'901'),...bind('QQ',owners.qq,threads.qq,'bound-qq'),
    ...bind('WECHAT',owners.wechat,threads.wechat,'bound-wechat')};
  const channelFetch=async(input,init)=>{
    const url=new URL(input), body=JSON.parse(init.body);
    assert.equal(init.redirect,'error');
    switch(url.origin){
      case 'https://api.telegram.org':
        assert.equal(url.pathname,'/bot'+bot+'/sendMessage');
        assert.equal(body.chat_id,'901');
        assert.equal(body.reply_parameters.message_id,body.text.includes('Follow')?431:430);
        seenSend.push(body.text);
        return Response.json({ok:true,result:{message_id:99}});
      case 'https://api.bot.qq.com':
        if(url.pathname==='/app/getAppAccessToken'){
          assert.deepEqual(body,{appId:qqId,clientSecret:qq});
          return Response.json({access_token:'fixture-qq-access',expires_in:'7200'});
        }
        assert.equal(url.pathname,'/v2/users/bound-qq/messages');
        assert.equal(init.headers.Authorization,'QQBot fixture-qq-access');
        assert.equal(body.msg_id,'qq-reply-001');
        assert.equal(body.msg_type,0);
        assert.equal(body.msg_seq,1);
        seenSend.push(body.content);
        return Response.json({id:'qq-answered',timestamp:Date.now()});
      case 'https://api.weixin.qq.com':
        if(url.pathname==='/cgi-bin/stable_token'){
          assert.deepEqual(body,{grant_type:'client_credential',appid:app,secret:wechatSecret,force_refresh:false});
          return Response.json({access_token:'fixture-wx-access',expires_in:7200});
        }
        assert.equal(url.pathname,'/cgi-bin/message/custom/send');
        assert.equal(url.searchParams.get('access_token'),'fixture-wx-access');
        assert.equal(body.touser,'bound-wechat');
        assert.equal(body.msgtype,'text');
        seenSend.push(body.text.content);
        return Response.json({errcode:0,errmsg:'ok'});
      default:throw Error('Unexpected provider route');
    }
  };
  await f.restart({integrationEnv:env,channelFetch});
  assert.equal((await f.request('admin/channels',{},owners.telegram.token)).status,403);
  const telegramRequest=telegramEvent(telegram,430), qqRequest=qqEvent(qq,'qq-reply-001');
  const wxRequest=wechatEvent(token,wxKey,app,1234001);
  await f.raw('/hooks/telegram',telegramEvent(telegram,429,{from:{id:999}}));
  for(let replay=0;replay<2;replay++){
    assert.deepEqual(await (await f.raw('/hooks/telegram',telegramRequest)).json(),{ok:true});
    assert.deepEqual(await (await f.raw('/hooks/qq',qqRequest)).json(),{op:12,d:0});
    assert.equal(await (await f.raw(...wxRequest)).text(),'success');
  }
  const stats=()=>f.api('admin/channels',{},f.admin);
  await f.raw('/hooks/telegram',telegramEvent(telegram,431,{text:'Follow up'}));
  const delivered=await until(stats,value=>value.totals.filter(item=>item.state==='sent').reduce((n,item)=>n+item.count,0)===4,12_000);
  assert.equal(delivered.enabled.length,3);
  assert.deepEqual(seenModel.sort(),['Follow up','QQ question','Telegram question','WeChat question']);
  assert.deepEqual(seenSend.sort(),['回答 Follow up','回答 QQ question','回答 Telegram question','回答 WeChat question']);
  assert.ok(prompts['Follow up'].includes('回答 Telegram question'));
  assert.ok(!prompts['Follow up'].includes('QQ question'));
  for(const channel of Object.keys(owners)){
    const messages=(await f.api('live/exchange',{core:'daily',id:threads[channel],after:0,messages:[]},owners[channel].token)).entries;
    assert.equal(messages.filter(item=>item.message.role==='assistant').length,channel==='telegram'?2:1);
    assert.deepEqual(messages.at(-1).message.cache,{read:12,write:0});
  }
});

test('channel replies survive restart and retry only a confirmed refusal without regenerating',async t=>{
  const f=await sync(t), owner=await f.register('queue@example.test'), id=randomUUID();
  await f.api('live/create',{core:'daily',id,title:'Outbound queue'},owner.token);
  const secret='fixture_telegram_token_secret_987654', bot='123456:fixture_telegram_bot_secret_4321';
  let delayModel, entered, generates=0, delivered=0;
  const enteredModel=new Promise(resolve=>{entered=resolve;});
  const base=await modelFixture(t,async()=>{
    generates++;
    if(generates===1){entered();await new Promise(resolve=>{delayModel=resolve;});}
    return 'Saved response';
  });
  const fixtures={integrationEnv:{
    NUVORA_SYNC_DAILY_BASE:base,NUVORA_SYNC_DAILY_MODEL:'fixture',NUVORA_SYNC_DAILY_ACCOUNTS:owner.accountId,
    NUVORA_TELEGRAM_SECRET:secret,NUVORA_TELEGRAM_BOT_TOKEN:bot,...bind('TELEGRAM',owner,id,'901'),
  },channelFetch:async()=>{
    delivered++;
    if(delivered===1)return Response.json({ok:false,parameters:{retry_after:1}},{status:429});
    return Response.json({ok:true,result:{message_id:99}});
  }};
  t.after(()=>delayModel?.());
  await f.restart(fixtures);
  assert.deepEqual(await (await f.raw('/hooks/telegram',telegramEvent(secret,440))).json(),{ok:true});
  await enteredModel;
  const stats=()=>f.api('admin/channels',{},f.admin);
  assert.equal((await stats()).totals[0].state,'queued');
  await f.restart(fixtures);
  delayModel();
  await until(stats,value=>value.totals[0]?.state==='sent');
  assert.equal(generates,2);
  assert.equal(delivered,2);
  const messages=await f.api('live/exchange',{core:'daily',id,after:0,messages:[]},owner.token);
  assert.deepEqual(messages.entries.map(item=>item.message.text),['Telegram question','Saved response']);
  assert.deepEqual(await (await f.raw('/hooks/telegram',telegramEvent(secret,440))).json(),{ok:true});
  assert.equal((await stats()).totals[0].count,1);

  await f.restart({...fixtures,channelFetch:async()=>{delivered++;throw Error('Simulated missing acknowledgement');}});
  await f.raw('/hooks/telegram',telegramEvent(secret,441));
  await until(stats,value=>value.totals.some(item=>item.state==='uncertain'));
  assert.equal(delivered,3);
  assert.equal(generates,3);
  const db=new DatabaseSync(path.join(f.dir,'sync.sqlite'));
  try{db.prepare("UPDATE channel_replies SET state='sending' WHERE state='uncertain'").run();}
  finally{db.close();}
  await f.restart(fixtures);
  const recovered=await stats();
  assert.equal(recovered.totals.find(item=>item.state==='uncertain').reason,'restarted');
  await f.raw('/hooks/telegram',telegramEvent(secret,441));
  assert.equal(delivered,3);
  assert.equal((await stats()).totals.reduce((count,item)=>count+item.count,0),2);
});
