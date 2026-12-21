import {Problem,storedText} from '../shared/contracts.js';
import type {LiveMessage} from '../shared/live-sync.js';
import {readCache} from '../shared/cache-usage.js';

export const liveBatchCount=32;
export const liveBatchBytes=3_100_000;
export const validId=(value:unknown):value is string=>typeof value==='string'&&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function threadId(value:unknown) {
  if(!validId(value))throw new Problem(400,'invalid_input');
  return value;
}
export function sequence(value:unknown) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw new Problem(400,'invalid_input');
  return value;
}
const integer=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;

export function readLiveMessage(value:unknown):LiveMessage {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Problem(400,'invalid_input');
  const raw=value as Record<string,unknown>;
  const origin=storedText(raw.origin,80);
  const created=integer(raw.created);
  if(!origin||created===null||created>8_640_000_000_000_000||
    (raw.role!=='user'&&raw.role!=='assistant'))throw new Problem(400,'invalid_input');
  const cost=raw.cost;
  const input=integer(raw.input),cache=readCache(raw.cache,input);
  return {
    origin,created,role:raw.role,text:storedText(raw.text,500_000),
    input,output:integer(raw.output),duration:integer(raw.duration),...(cache?{cache}:{}),
    cost:typeof cost==='number'&&Number.isFinite(cost)&&cost>=0?cost:null,
    model:typeof raw.model==='string'&&raw.model.length<=160?storedText(raw.model,160):null,
  };
}

// Retried sends can have a different timestamp or updated usage information.
export function verifyLiveContent(stored:{role:unknown;text:unknown},message:LiveMessage) {
  if(stored.role!==message.role||stored.text!==message.text)throw new Problem(409,'live_conflict');
}

export function messageBatch<T>(rows:Iterable<T>) {
  const batch:T[]=[];
  let bytes=2;
  for(const row of rows){
    const size=Buffer.byteLength(JSON.stringify(row))+1;
    if(batch.length>=liveBatchCount||bytes+size>liveBatchBytes){
      if(!batch.length)throw new Problem(413,'live_message_large');
      return {batch,more:true};
    }
    batch.push(row);
    bytes+=size;
  }
  return {batch,more:false};
}
