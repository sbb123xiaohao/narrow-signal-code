import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import {generate} from '../dist/server/providers.js';

const prefix=Array.from({length:200},(_,index)=>createHash('sha256').update('Narrow Signal cache fixture '+index).digest('hex')).join('\n');
const system='Reply with the single word READY. These synthetic lines are a stable cache measurement fixture.\n'+prefix;
const input=(role,text)=>({role,text,parts:[]});

async function compare(name,base,model,key) {
  const provider={id:'cache-verification',name,base,model,kind:name==='anthropic'?'anthropic':'compatible',env:'',context:16384,inputRate:0,outputRate:0,
    ...(name==='anthropic'?{promptCache:true}:{})};
  const run=async messages=>{
    const now=performance.now();
    const result=await generate(provider,key,system,messages,()=>{},AbortSignal.timeout(45_000));
    return {...result,durationMs:Math.round(performance.now()-now)};
  };
  const first=input('user','Acknowledge cache measurement turn one.');
  const cold=await run([first]);
  const warm=await run([first,input('assistant',cold.text),input('user','Acknowledge cache measurement turn two.')]);
  const summary=result=>({input:result.input,output:result.output,read:result.cache?.read??null,write:result.cache?.write??null,
    hitRate:result.input>0&&result.cache?result.cache.read/result.input:null,durationMs:result.durationMs});
  return {provider:name,model,first:summary(cold),second:summary(warm)};
}

async function verifyFixture() {
  const previous=new Map(), violations=[];
  const server=http.createServer(async(req,res)=>{
    try{
      const bytes=[];for await(const chunk of req)bytes.push(chunk);
      const body=JSON.parse(Buffer.concat(bytes).toString('utf8')), anth=req.url==='/v1/messages';
      const provider=anth?'anthropic':'openai', prefix=anth?body.system[0].text:body.messages[0].content;
      const turns=anth?body.messages:body.messages.slice(1);
      if(anth){
        assert.deepEqual(body.cache_control,{type:'ephemeral'});
        assert.deepEqual(body.system,[{type:'text',text:system,cache_control:{type:'ephemeral'}}]);
      }
      else assert.equal(body.stream_options.include_usage,true);
      const state=previous.get(provider);
      if(state){assert.equal(prefix,state.prefix);assert.deepEqual(turns[0],state.first);}
      else previous.set(provider,{prefix,first:turns[0]});
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(anth?
        {content:[{type:'text',text:'READY'}],usage:{input_tokens:20,cache_creation_input_tokens:state?0:4500,cache_read_input_tokens:state?4500:0,output_tokens:2}}:
        {choices:[{message:{content:'READY'}}],usage:{prompt_tokens:4520,completion_tokens:2,prompt_tokens_details:{cached_tokens:state?4500:0}}}));
    }catch(error){violations.push(error);res.writeHead(400).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base='http://127.0.0.1:'+server.address().port+'/v1';
    const results=await Promise.all(['openai','anthropic'].map(name=>compare(name,base,'fixture','')));
    assert.deepEqual(violations,[]);
    for(const result of results){
      assert.equal(result.first.read,0);
      assert.equal(result.second.read,4500);
      assert.equal(result.second.hitRate,4500/4520);
    }
    assert.equal(results.find(row=>row.provider==='anthropic').first.write,4500);
    console.log(JSON.stringify({mode:'simulated',results},null,2));
  }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
}
const args=process.argv.slice(2);
try{
  if(!args.length)await verifyFixture();
  else {
    const official={openai:'https://api.openai.com/v1',anthropic:'https://api.anthropic.com/v1'};
    const model=process.env.NUVORA_CACHE_MODEL?.trim(), key=process.env.NUVORA_CACHE_API_KEY?.trim();
    if(args[0]!=='--live'||args.length!==2||!Object.hasOwn(official,args[1])||!model||!key)
      throw Error('Pass --live openai or --live anthropic and set NUVORA_CACHE_MODEL and NUVORA_CACHE_API_KEY.');
    const result=await compare(args[1],official[args[1]],model,key);
    console.log(JSON.stringify({mode:'live',...result},null,2));
  }
}catch(error){
  console.error(error.code??error.message);
  process.exitCode=1;
}
