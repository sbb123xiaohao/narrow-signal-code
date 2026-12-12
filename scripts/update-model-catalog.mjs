import fs from 'node:fs';
import {isIP} from 'node:net';

const source='https://models.dev/api.json';
const overrides={
  openai:{kind:'compatible',base:'https://api.openai.com/v1'},
  anthropic:{kind:'anthropic',base:'https://api.anthropic.com/v1'},
  openrouter:{kind:'compatible',base:'https://openrouter.ai/api/v1'},
  groq:{kind:'compatible',base:'https://api.groq.com/openai/v1'},
  google:{kind:'compatible',base:'https://generativelanguage.googleapis.com/v1beta/openai'},
  mistral:{kind:'compatible',base:'https://api.mistral.ai/openai/v1'},
  togetherai:{kind:'compatible',base:'https://api.together.ai/v1'},
  xai:{kind:'compatible',base:'https://api.x.ai/v1'},
};
const sdkKinds={'@ai-sdk/openai-compatible':'compatible','@ai-sdk/anthropic':'anthropic'};
const controls=/[\u0000-\u001f\u007f]/;
const clean=(value,max)=>typeof value==='string'&&value.trim()&&value.length<=max&&!controls.test(value)?value.trim():undefined;
const rate=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=10_000;

function connection(id,provider){
  if(Object.hasOwn(overrides,id))return overrides[id];
  const kind=Object.hasOwn(sdkKinds,provider.npm)?sdkKinds[provider.npm]:undefined;
  const address=clean(provider.api,1000);
  if(!kind||!address)return undefined;
  try{
    const url=new URL(address);
    const host=url.hostname;
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
      !host.includes('.')||isIP(host)||/\.(local|localhost|internal)$/.test(host)||
      /[{}]|%7[BD]/i.test(address)||/\/(chat\/completions|messages|responses|models)\/?$/.test(url.pathname))return undefined;
    return {kind,base:url.href.replace(/\/+$/,'')};
  }catch{return undefined;}
}

function textModel(model){
  if(model.type&&model.type!=='chat')return false;
  const {input,output}=model.modalities??{};
  return (!Array.isArray(input)||input.includes('text'))&&(!Array.isArray(output)||output.includes('text'));
}

function modelRow(model){
  if(!model||typeof model!=='object'||!textModel(model))return undefined;
  const id=clean(model.id,160);
  if(!id)return undefined;
  const context=model.limit?.context;
  const cost=model.cost;
  return {
    id,name:clean(model.name,160)??id,
    ...(Number.isSafeInteger(context)&&context>0?{context}:{}),
    ...(rate(cost?.input)&&rate(cost?.output)?{rates:[cost.input,cost.output]}:{}),
    ...(model.status==='deprecated'?{deprecated:true}:{}),
  };
}

async function readSource(){
  if(process.argv[2])return fs.readFileSync(process.argv[2],'utf8');
  const response=await fetch(source,{redirect:'error',signal:AbortSignal.timeout(20_000)});
  if(!response.ok)throw Error('Models.dev returned HTTP '+response.status);
  return response.text();
}

const sourceText=await readSource();
if(sourceText.length>24_000_000)throw Error('Model catalog is too large');
const raw=JSON.parse(sourceText);
if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid model catalog');
const providers=Object.entries(raw).flatMap(([id,provider])=>{
  if(!/^[a-z0-9_-]{1,100}$/i.test(id)||!provider||typeof provider!=='object')return [];
  const name=clean(provider.name,80);
  if(!name||!provider.models||typeof provider.models!=='object')return [];
  const models=Object.values(provider.models).map(modelRow).filter(Boolean)
    .sort((a,b)=>Number(Boolean(a.deprecated))-Number(Boolean(b.deprecated))||a.name.localeCompare(b.name,'en')||a.id.localeCompare(b.id,'en'));
  if(!models.length)return [];
  const preset=connection(id,provider);
  return [{id,name,...(preset?{connection:preset}:{}),models}];
}).sort((a,b)=>a.name.localeCompare(b.name,'en')||a.id.localeCompare(b.id,'en'));
if(!providers.length)throw Error('Model catalog has no text models');
const catalog={updated:new Date().toISOString(),providers};
fs.writeFileSync(new URL('../static/model-catalog.json',import.meta.url),JSON.stringify(catalog)+'\n');
console.log(providers.length+' providers, '+providers.reduce((total,p)=>total+p.models.length,0)+' text model entries, '+
  providers.filter(p=>p.connection).length+' endpoint presets');
