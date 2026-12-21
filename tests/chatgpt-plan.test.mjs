import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChatGptPlan } from '../dist/server/chatgpt-plan.js';
import { generate } from '../dist/server/providers.js';
import { openAiApi } from '../dist/shared/chatgpt-plan.js';
import { startServer } from '../dist/server/http.js';

const issuer='https://auth.openai.com';
const grant='chatgpt.tokens.use.direct';
const client='oaiapp_test_registration';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'};
const nativeFetch=globalThis.fetch;

function signedIdentity(nonce,subject,audience) {
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat=Math.floor(Date.now()/1000);
  const unsigned=encode({alg:'RS256',kid:jwk.kid})+'.'+encode({nonce,iss:issuer,sub:subject,aud:audience,
    iat,exp:iat+3600,email:'example@example.invalid'});
  return unsigned+'.'+sign('RSA-SHA256',Buffer.from(unsigned),privateKey).toString('base64url');
}

function openAiFixture() {
  const codes=new Map(), requests=[];
  let refreshes=0, revocations=0, exchanges=0, quota=false, stallModels=false;
  const request=async (uri,init={})=>{
    const url=new URL(uri);
    if(url.hostname==='127.0.0.1') return nativeFetch(uri,init);
    assert.equal(init.redirect,'error');
    if(url.href===issuer+'/.well-known/jwks.json') return Response.json({keys:[jwk]});
    if(url.href===issuer+'/api/accounts/oauth/token') {
      const form=new URLSearchParams(init.body);
      assert.equal(form.get('resource'),openAiApi);
      assert.equal(form.get('client_id'),client);
      if(form.get('grant_type')==='refresh_token') {
        assert.equal(form.get('refresh_token'),'fixture-refresh');
        assert.equal(form.has('scope'),false);
        refreshes++;
        return Response.json({access_token:'fixture-access-refreshed',refresh_token:'fixture-refresh-rotated',token_type:'Bearer',expires_in:3600});
      }
      assert.equal(form.get('grant_type'),'authorization_code');
      const code=form.get('code'), entry=codes.get(code);
      assert.ok(entry);
      codes.delete(code);
      exchanges++;
      assert.equal(form.get('redirect_uri'),entry.auth.searchParams.get('redirect_uri'));
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),entry.auth.searchParams.get('code_challenge'));
      return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',token_type:'Bearer',expires_in:entry.expiresIn,
        scope:entry.sharing ? 'openid resource.invoke '+grant : 'openid profile',
        id_token:signedIdentity(entry.nonce??entry.auth.searchParams.get('nonce'),entry.subject,client)});
    }
    if(url.href===issuer+'/api/accounts/oauth/revoke') {
      const form=new URLSearchParams(init.body);
      assert.equal(form.get('client_id'),client);
      assert.equal(form.get('token_type_hint'),'refresh_token');
      assert.equal(form.get('token'),refreshes?'fixture-refresh-rotated':'fixture-refresh');
      revocations++;
      return new Response(null,{status:200});
    }
    assert.match(new Headers(init.headers).get('Authorization')??'',/^Bearer fixture-access(?:-refreshed)?$/);
    if(url.href===openAiApi+'/models') {
      if (stallModels) return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
      return Response.json({models:[
        {visibility:'hidden',slug:'hidden-model'},{visibility:'list',slug:'model-fixture',display_name:'Model Fixture',context_window:65536,supported_reasoning_levels:[{effort:'xhigh'},'medium']},
      ]});
    }
    assert.equal(url.href,openAiApi+'/responses');
    const payload=JSON.parse(init.body);
    assert.equal(payload.store,false);
    assert.equal(payload.stream,true);
    assert.equal(payload.model,'model-fixture');
    assert.equal(payload.input.some(item=>item.role==='system'),false);
    assert.equal(Object.hasOwn(payload,'previous_response_id'),false);
    assert.equal(Object.hasOwn(payload,'max_output_tokens'),false);
    const previous=requests.at(-1);
    const read=previous && previous.prompt_cache_key===payload.prompt_cache_key &&
      JSON.stringify(previous.input)===JSON.stringify(payload.input.slice(0,previous.input.length)) ? 1900 : 0;
    requests.push(payload);
    const frames=quota ? [{type:'response.failed',response:{error:{code:'subscription_sharing_usage_limit_exceeded'}}}] : [
      {type:'response.output_text.delta',delta:'fixture answer'},
      {type:'response.completed',response:{usage:{input_tokens:2400,output_tokens:12,input_tokens_details:{cached_tokens:read,cache_write_tokens:128}}}},
    ];
    return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
  };
  async function callback(value, options={}) {
    const auth=new URL(value);
    assert.equal(auth.origin,issuer);
    assert.equal(auth.pathname,'/api/accounts/authorize');
    assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
    assert.equal(auth.searchParams.get('resource'),openAiApi);
    assert.ok(auth.searchParams.get('scope').split(' ').includes(grant));
    const url=new URL(auth.searchParams.get('redirect_uri'));
    assert.equal(url.hostname,'127.0.0.1');
    assert.equal(url.pathname,'/auth/callback');
    const code=randomUUID();
    codes.set(code,{auth,expiresIn:3600,sharing:true,subject:'fixture-subject',...options});
    url.searchParams.set('state',options.stateOverride??auth.searchParams.get('state'));
    url.searchParams.set('code',code);
    if(auth.searchParams.get('client_id')==='dynamic_agent_client') url.searchParams.set('client_id',client);
    return nativeFetch(url);
  }
  return {request,callback,requests,exchanges:()=>exchanges,refreshes:()=>refreshes,revocations:()=>revocations,
    limit:()=>{quota=true;},stallModels:value=>{stallModels=value;}};
}

const workspace=()=>fs.mkdtemp(path.join(os.tmpdir(),'nuvora-chatgpt-test-'));

test('official account callback verifies state and identity, honors consent, renews once, then revokes the saved session',async t=>{
  const root=await workspace();
  const fake=openAiFixture();
  const protection=process.platform==='win32' ? {encrypt:value=>value,decrypt:value=>value} : undefined;
  const first=new ChatGptPlan(root,protection,fake.request), second=new ChatGptPlan(root,protection,fake.request);
  t.after(async()=>{first.close();second.close();await fs.rm(root,{force:true,recursive:true});});
  const login=await first.start();
  assert.equal(new URL(login).searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal((await fake.callback(login,{stateOverride:'unmatched'})).status,400);
  assert.equal(fake.exchanges(),0);
  assert.equal((await fake.callback(login,{sharing:false})).status,200);
  const [account]=first.view(false).accounts;
  assert.equal(account.signedIn,true);
  assert.equal(account.sharing,false);
  await assert.rejects(first.models(account.id,AbortSignal.timeout(3000)),error=>error.code==='chatgpt_scope');
  const retry=await first.start(account.id,true);
  assert.equal(new URL(retry).searchParams.get('client_id'),client);
  assert.equal(new URL(retry).searchParams.get('prompt'),'consent');
  assert.equal(new URL(retry).searchParams.get('ext_agent_host_id'),new URL(login).searchParams.get('ext_agent_host_id'));
  assert.equal((await fake.callback(retry,{nonce:'wrong-nonce'})).status,400);
  assert.equal(first.view(false).accounts[0].sharing,false);
  const wrongIdentity=await first.start(account.id,true);
  assert.equal((await fake.callback(wrongIdentity,{subject:'other-account'})).status,400);
  assert.equal(first.view(false).accounts[0].sharing,false);
  assert.equal((await fake.callback(await first.start(account.id,true),{expiresIn:30})).status,200);
  const models=await Promise.all([first,second].map(plan=>plan.models(account.id,AbortSignal.timeout(3000))));
  assert.equal(fake.refreshes(),1);
  assert.deepEqual(models,Array(2).fill([{slug:'model-fixture',name:'Model Fixture',context:65536,supportedEfforts:['medium','xhigh']}]));
  fake.stallModels(true);
  await assert.rejects(first.models(account.id,AbortSignal.timeout(40)),error=>error.code==='chatGptModelsTimeout');
  fake.stallModels(false);
  assert.deepEqual(await first.models(account.id,AbortSignal.timeout(3000)),models[0]);
  assert.doesNotMatch(JSON.stringify(second.view(false)),/fixture-(?:access|refresh)|oaiapp_/);
  assert.deepEqual(await second.signOut(account.id),{revoked:true});
  assert.equal(fake.revocations(),1);
  assert.equal(first.view(false).accounts[0].signedIn,false);
  await assert.rejects(first.models(account.id,AbortSignal.timeout(3000)),error=>error.code==='chatgpt_sign_in');
});

test('ChatGPT allowance drives real workbench routes, stable prompt prefixes, cache usage and quota pause',async t=>{
  const root=await workspace(), project=path.join(root,'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'AGENTS.md'),'Use the project’s established behavior.\n');
  await fs.writeFile(path.join(project,'first.ts'),'export const first = true;\n');
  const fake=openAiFixture();
  t.mock.method(globalThis,'fetch',fake.request);
  const service=await startServer({dir:path.join(root,'workspace'),root:project});
  t.after(async()=>{await service.close();await fs.rm(root,{force:true,recursive:true});});
  const headers={'X-Nuvora-Client':'workspace','X-Nuvora-Core':'work','Content-Type':'application/json'};
  const request=(route,body)=>nativeFetch(service.address+'/api/'+route,{headers,
    method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)});
  const login=await (await request('chatgpt-plan',{action:'login'})).json();
  assert.equal((await fake.callback(login.url)).status,200);
  const state=await (await request('chatgpt-plan')).json();
  const account=state.accounts[0].id;
  const models=await (await request('chatgpt-plan',{action:'models',account})).json();
  assert.equal(models.models[0].slug,'model-fixture');
  const provider={id:'chatgpt-fixture',kind:'chatgpt',name:'ChatGPT',base:openAiApi,model:'model-fixture',planAccount:account,
    env:'',context:65536,inputRate:99,outputRate:99,ratesKnown:true};
  assert.equal((await request('settings',{provider:{...provider,base:'https://example.invalid/v1'},active:provider.id})).status,400);
  assert.equal((await request('settings',{provider,key:'explicit-key',active:provider.id})).status,403);
  assert.equal((await request('settings',{provider,active:provider.id})).status,200);
  const {sessions}=await (await request('bootstrap')).json();
  const session=sessions[0].id;
  const send=(text,taskId)=>request('prompt',{id:randomUUID(),session,text,mode:'build',locale:'en',attachments:[],files:[],skillIds:[],taskId});
  const first=(await (await send('First request')).text()).trim().split('\n').map(JSON.parse);
  assert.equal(first.at(-1).event,'done');
  assert.equal(first.find(event=>event.event==='usage').data.cache.read,0);
  assert.equal((await request('task',{action:'add',session,text:'Second task fixture'})).status,200);
  const {tasks:[task]}=await (await request('session?id='+session)).json();
  await fs.writeFile(path.join(project,'second.ts'),'export const second = true;\n');
  const second=(await (await send('Second request',task.id)).text()).trim().split('\n').map(JSON.parse);
  assert.equal(second.at(-1).event,'done');
  const [cold,warm]=fake.requests;
  assert.equal(cold.prompt_cache_key,warm.prompt_cache_key);
  assert.equal(cold.input[0].role,'developer');
  assert.doesNotMatch(warm.input[0].content,/second\.ts|Second task fixture/);
  assert.match(cold.input.at(-1).content,/first\.ts/);
  assert.deepEqual(warm.input.slice(0,cold.input.length),cold.input);
  assert.match(warm.input.at(-1).content,/second\.ts/);
  assert.match(warm.input.at(-1).content,/Current user-selected TODO: "Second task fixture"/);
  assert.deepEqual(second.find(event=>event.event==='usage').data.cache,{read:1900,write:128});
  const view=await (await request('session?id='+session)).json();
  assert.equal(view.messages.at(-1).cost,null);
  assert.deepEqual(view.messages.at(-1).cache,{read:1900,write:128});
  assert.equal(view.messages.at(-2).text,'Second request');
  assert.equal(Object.hasOwn(view.messages.at(-2),'promptContext'),false);
  const unchanged=await send('Follow up with the same file index');
  assert.match(await unchanged.text(),/"event":"done"/);
  assert.deepEqual(fake.requests[2].input.slice(0,warm.input.length),warm.input);
  assert.doesNotMatch(fake.requests[2].input.at(-1).content,/Current workspace file index/);
  fake.limit();
  const limited=(await (await send('Third request')).text()).trim().split('\n').map(JSON.parse);
  assert.equal(limited.at(-1).data.code,'chatgpt_quota');
  const paused=await send('Fourth request');
  assert.equal(paused.status,429);
  assert.equal(fake.requests.length,4);
  assert.equal((await (await request('chatgpt-plan')).json()).accounts[0].quotaPaused,true);
  assert.equal((await (await request('chatgpt-plan',{action:'resume',account})).json()).accounts[0].quotaPaused,false);
});

test('both cores recover one early OAuth expiry, negotiate optional fields and commit terminal-only text once',async t=>{
  const dir = await workspace();
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  const fake = openAiFixture();
  let rejected = 0;
  const accepted = [];
  t.mock.method(globalThis, 'fetch', async (uri, init) => {
    if (String(uri) === openAiApi + '/models') return Response.json({data:[
      {id:'model-fixture',context_length:65536},{id:'model-fixture'},{id:'private',visibility:'hidden'},
      {id:'disabled',enabled:false},{id:' '},
    ]});
    if (String(uri) !== openAiApi + '/responses') return fake.request(uri, init);
    const auth = new Headers(init.headers).get('Authorization');
    if (auth === 'Bearer fixture-access') {
      rejected++;
      return Response.json({error:{code:'token_expired'}}, {status:401});
    }
    assert.equal(auth, 'Bearer fixture-access-refreshed');
    const body = JSON.parse(init.body);
    if (body.reasoning) {
      assert.equal(body.reasoning.effort, 'high');
      return Response.json({error:{code:'subscription_sharing_unsupported_capability',param:'reasoning.effort'}}, {status:400});
    }
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.input[0].role, 'developer');
    assert.ok(body.prompt_cache_key);
    accepted.push(body);
    const reply = {status:'completed', output:[{type:'message',content:[{type:'output_text',text:'完整回复'}]}],
      usage:{input_tokens:1200,output_tokens:4,input_tokens_details:{cached_tokens:1024}}};
    const frame = 'event: response.completed\r\ndata: '+JSON.stringify({response:reply})+'\r\n\r\n';
    const stream = new ReadableStream({start(controller) {
      for (const byte of new TextEncoder().encode(frame)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }});
    // The desktop network stack can deliver a valid SSE body without Content-Type.
    return new Response(stream);
  });
  const server = await startServer({dir,root});
  t.after(async()=>{await server.close();await fs.rm(dir,{force:true,recursive:true});});
  const api = async (core, route, body) => {
    const response = await nativeFetch(server.address+'/api/'+route, {
      method:body ? 'POST':'GET', headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':core,'Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
    assert.equal(response.status,200);
    if (route === 'prompt') return (await response.text()).trim().split('\n').map(JSON.parse);
    return response.json();
  };
  const login = await api('daily','chatgpt-plan',{action:'login'});
  assert.equal((await fake.callback(login.url)).status,200);
  const [account] = (await api('daily','chatgpt-plan')).accounts;
  assert.deepEqual((await api('daily','chatgpt-plan',{action:'models',account:account.id})).models,
    [{slug:'model-fixture',name:'model-fixture',context:65536}]);
  const provider = {id:'plan',kind:'chatgpt',name:'ChatGPT',base:openAiApi,model:'model-fixture',planAccount:account.id,
    env:'',context:65536,inputRate:0,outputRate:0,effort:'high'};
  await Promise.all(['daily','work'].map(async core=>{
    await api(core,'settings',{provider,active:provider.id});
    const session = (await api(core,'bootstrap')).sessions[0].id;
    const prompt = {id:randomUUID(),mode:core==='work'?'build':'chat',text:'Check',session,locale:'zh',files:[],attachments:[]};
    const frames = await api(core,'prompt',prompt);
    assert.deepEqual(frames.map(frame=>frame.event),['start','delta','usage','done']);
    assert.equal(frames[1].data.text,'完整回复');
    assert.equal(frames[2].data.cache.read,1024);
    assert.deepEqual((await api(core,'prompt',prompt)).map(frame=>frame.event),['done']);
    const view = await api(core,'session?id='+session);
    assert.equal(view.messages.length,2);
    assert.equal(view.messages[1].text,'完整回复');
  }));
  assert.ok(rejected >= 1);
  assert.equal(fake.refreshes(),1);
  assert.equal(accepted.length,2);
  assert.notEqual(accepted[0].prompt_cache_key,accepted[1].prompt_cache_key);
});

const planProvider = {kind:'chatgpt',id:'plan',model:'model-fixture'};
const answer = {status:'completed',output:[{type:'message',content:[{type:'output_text',text:'你好'}]}],
  usage:{input_tokens:42,output_tokens:2,input_tokens_details:{cached_tokens:12}}};
const prompt = [{role:'user',text:'hello',parts:[]}];

test('Responses streams before completion even with missing or incorrect Content-Type',async t=>{
  let calls=0, stream;
  const types=[undefined,'application/json','text/plain'];
  t.mock.method(globalThis,'fetch',async()=>{
    const type=types[calls++];
    return new Response(new ReadableStream({start(controller) {
      stream=controller;
      const first='\uFEFF \r\n: keepalive\r\n\r\nevent: response.output_text.delta\r\ndata: {"delta":"你"}\r\n\r\n';
      for(const byte of new TextEncoder().encode(first)) controller.enqueue(Uint8Array.of(byte));
    }}),{headers:type?{'Content-Type':type}:{}});
  });
  for(const type of types) {
    const pieces=[], first=Promise.withResolvers();
    const result=generate(planProvider,'fixture','',prompt,part=>{pieces.push(part);first.resolve();},AbortSignal.timeout(3000));
    await Promise.race([first.promise,result]);
    assert.deepEqual(pieces,['你'],type);
    stream.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:'response.completed',response:answer})+'\n\n'));
    stream.close();
    assert.deepEqual(await result,{text:'你好',input:42,output:2,cache:{read:12,write:0}});
    assert.deepEqual(pieces,['你','好']);
  }
  assert.equal(calls,types.length);
});

test('ChatGPT recognizes complete Responses JSON and rejects invalid or incomplete replies without replay',async t=>{
  let current, calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return current;});
  const cases=[
    [Response.json(answer)],
    [new Response(JSON.stringify(answer),{headers:{'Content-Type':'text/event-stream'}})],
    [new Response(new TextEncoder().encode(JSON.stringify(answer)))],
    [Response.json({...answer,status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),'provider_truncated'],
    [Response.json({...answer,status:'failed',error:{code:'subscription_sharing_usage_limit_exceeded'}}),'chatgpt_quota'],
    [Response.json({error:{code:'chatpass_v2_scope_not_authorized'}}),'chatgpt_scope'],
    [Response.json({status:'completed',output:[]}),'provider_empty'],
    [Response.json({output_text:'not confirmed'}),'provider_format'],
    [new Response('<html>sign in</html>'),'provider_format'],
    [new Response('data: {not-json}\n\n'),'provider_format'],
    [new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'),'provider_stream'],
  ];
  for(const [response,code] of cases) {
    current=response;
    const pieces=[];
    const result=generate(planProvider,'fixture','',prompt,part=>pieces.push(part),AbortSignal.timeout(3000));
    if(code) {
      await assert.rejects(result,{code});
      assert.deepEqual(pieces,code==='provider_stream'?['partial']:[]);
    } else {
      assert.deepEqual(await result,{text:'你好',input:42,output:2,cache:{read:12,write:0}});
      assert.deepEqual(pieces,['你好']);
    }
  }
  assert.equal(calls,cases.length);
});

test('ChatGPT plan search uses the signed-in model and public query, verifies citations, and stops on sign-out',async t=>{
  const root=await workspace(), fake=openAiFixture(), opened=[], requests=[];
  let searchCount=0, answers=0, next='ok';
  const stream=(...events)=>new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),
    {headers:{'Content-Type':'text/event-stream'}});
  const query='Public library documentation';
  const search={plugin:'nuvora-web-search',tool:'search',args:{query}};
  t.mock.method(globalThis,'fetch',async (uri,init)=>{
    if (String(uri)!==openAiApi+'/responses') return fake.request(uri,init);
    const body=JSON.parse(init.body);
    assert.equal(init.redirect,'error');
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer fixture-access');
    assert.equal(body.model,'model-fixture');
    assert.equal(body.store,false);
    assert.equal(body.stream,true);
    if (body.tools?.some(tool=>tool.type==='web_search')) {
      searchCount++;
      assert.deepEqual(body.tools,[{type:'web_search'}]);
      assert.equal(body.input.length,2);
      assert.deepEqual(body.input[1],{role:'user',content:query});
      assert.doesNotMatch(init.body,/fixture-access|private transcript|private attachment/);
      if (next==='blocked') return Response.json({error:{code:'subscription_sharing_unsupported_capability',param:'tools'}},{status:400});
      if (next==='interrupted') return stream({type:'response.output_text.delta',delta:'Only a fragment'});
      const input=next==='unknown-total'?{}:{input_tokens:100};
      const details=next==='ok'?{input_tokens_details:{cached_tokens:80,cache_write_tokens:5}}:{};
      return stream({type:'response.in_progress',response:{usage:{...input,...details}}},
        {type:'response.completed',response:{status:'completed',usage:{output_tokens:50},output:[
        {type:'web_search_call',status:'completed'},
        {type:'message',content:[{type:'output_text',text:'The docs explain this.',annotations:[
          {type:'url_citation',url:'https://example.org/guide',title:'Guide'},
          {type:'url_citation',url:'https://example.org/guide',title:'Duplicate'},
          {type:'url_citation',url:'javascript:alert(1)',title:'Bad'},
          {type:'url_citation',url:'https://user:password@localhost/',title:'Credentials'},
        ]}]},
      ]}});
    }
    requests.push(body);
    const fence = '```';
    const text = answers++===1 ? 'Answer using the recorded source.' :
      'Searching.\n\n' + fence + 'nuvora\n' + JSON.stringify({plugins:[search]}) + '\n' + fence;
    return stream({type:'response.output_text.delta',delta:text},{type:'response.completed',response:{status:'completed',
      usage:{input_tokens:20,output_tokens:10,input_tokens_details:{cached_tokens:12,cache_write_tokens:2}}}});
  });
  const service=await startServer({dir:root,openExternal:async url=>{opened.push(url);}});
  t.after(async()=>{await service.close();await fs.rm(root,{force:true,recursive:true});});
  const api=async(route,body,status=200)=>{
    const response=await nativeFetch(service.address+'/api/'+route,{method:body?'POST':'GET',
      headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':'daily','Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined});
    const text=await response.text();
    assert.equal(response.status,status,text);
    return route==='prompt' ? text.trim().split('\n').map(JSON.parse) : JSON.parse(text);
  };
  assert.equal((await api('web-search')).active,undefined);
  await api('chatgpt-plan',{action:'login'});
  assert.equal((await fake.callback(opened.shift())).status,200);
  const account=(await api('chatgpt-plan')).accounts[0].id;
  const provider={id:'plan',kind:'chatgpt',name:'ChatGPT',base:openAiApi,model:'model-fixture',planAccount:account,
    env:'',context:65536,inputRate:0,outputRate:0};
  await api('settings',{provider,active:provider.id,approval:'auto'});
  assert.equal((await api('web-search')).active,'chatgpt');
  const session=(await api('bootstrap')).sessions[0].id;
  const send=()=>api('prompt',{id:randomUUID(),session,mode:'chat',text:'Find the documentation. private transcript',
    locale:'en',attachments:[{type:'text',name:'local.txt',data:'private attachment'}],files:[],skillIds:[]});
  const view=()=>api('session?id='+session);
  const first=await send();
  assert.equal(first.at(-1).event,'done',JSON.stringify(first));
  assert.equal(searchCount,1);
  assert.equal(requests.length,2);
  assert.match(JSON.stringify(requests[1]),/example.org\/guide/);
  const initial=await view();
  assert.deepEqual(initial.messages.filter(item=>item.role==='assistant').map(item=>[item.input,item.output]),[[120,60],[20,10]]);
  assert.deepEqual(initial.messages.filter(item=>item.role==='assistant').map(item=>item.cache),
    [{read:92,write:7},{read:12,write:2}]);
  const call=initial.pluginCalls[0];
  assert.equal(call.status,'done',JSON.stringify(call));
  assert.equal(call.target,'web:chatgpt');
  assert.equal(call.runtime,undefined);
  assert.deepEqual(JSON.parse(call.output).results,[{url:'https://example.org/guide',title:'Guide',snippet:''}]);
  assert.equal(initial.messages.at(-1).text,'Answer using the recorded source.');
  await api('web-search/open',{session,id:call.id,index:1},404);
  await api('web-search/open',{session,id:call.id,index:0,url:'https://ignored.invalid'});
  assert.deepEqual(opened,['https://example.org/guide']);
  await api('settings',{approval:'manual'});
  const approve=async()=>{
    const id=(await view()).pluginCalls.at(-1).id;
    return api('plugin/call',{session,id,action:'once'});
  };
  for (const [mode,total] of [['unknown-cache',120],['unknown-total',null]]) {
    next=mode;
    await send();
    assert.equal((await approve()).status,'done');
    const row=(await view()).messages.at(-1);
    assert.equal(row.input,total);
    assert.equal(row.output,60);
    assert.equal(row.cache,undefined);
  }
  assert.deepEqual((await api('bootstrap')).usage.cache,{read:104,write:9,input:140,turns:2});
  for (const [mode,code] of [['blocked','chatgpt_capability'],['interrupted','chatgpt_incomplete']]) {
    next=mode;
    await send();
    assert.equal((await approve()).error,code);
  }
  await send();
  assert.equal(searchCount,5);
  await api('chatgpt-plan',{action:'signout',account});
  assert.equal((await api('web-search')).active,undefined);
  assert.equal((await approve()).error,'web_search_changed');
  assert.equal(searchCount,5);
});
