import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { Problem } from '../shared/contracts.js';
import { same } from './auth.js';

const denied=()=>new Problem(403,'channel_auth');
export type WeChatConfig={ token:string; key:Buffer; app:string };

export function signature(config:WeChatConfig, timestamp:string, nonce:string, cipher?:string) {
  const fields=[config.token,timestamp,nonce];
  if(cipher!==undefined)fields.push(cipher);
  return createHash('sha1').update(fields.sort().join('')).digest('hex');
}

export function fields(source:string) {
  const values:Record<string,string>=Object.create(null);
  const parser=new SaxesParser();
  let depth=0, name='', text='';
  parser.on('doctype',()=>{throw denied();});
  parser.on('opentag',tag=>{
    depth++;
    if(depth>2||depth===1&&tag.name!=='xml'||Object.keys(tag.attributes).length)throw denied();
    if(depth===2){name=tag.name;text='';}
  });
  const collect=(value:string)=>{if(depth===2)text+=value;else if(value.trim())throw denied();};
  parser.on('text',collect);
  parser.on('cdata',collect);
  parser.on('closetag',()=>{
    if(depth===2){
      if(Object.hasOwn(values,name))throw denied();
      values[name]=text;
    }
    depth--;
  });
  try{parser.write(source).close();}
  catch{throw denied();}
  return values;
}

export function decrypt(config:WeChatConfig, value:string) {
  try {
    const bytes=Buffer.from(value,'base64');
    if(bytes.toString('base64')!==value||bytes.length%32!==0||!bytes.length)throw denied();
    const decryptor=createDecipheriv('aes-256-cbc',config.key,config.key.subarray(0,16)).setAutoPadding(false);
    const plain=Buffer.concat([decryptor.update(bytes),decryptor.final()]);
    const count=plain[plain.length-1], end=plain.length-count;
    if(count<1||count>32||end<20||!plain.subarray(end).every(byte=>byte===count))throw denied();
    const size=plain.readUInt32BE(16);
    if(20+size>end||!same(plain.subarray(20+size,end).toString('utf8'),config.app))throw denied();
    return new TextDecoder('utf-8',{fatal:true}).decode(plain.subarray(20,20+size));
  }catch{throw denied();}
}

const xml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export function receipt(config:WeChatConfig, message:Record<string,string>, now:number) {
  const timestamp=String(Math.floor(now/1000)), nonce=randomBytes(12).toString('hex');
  const reply=Buffer.from('<xml><ToUserName>'+xml(message.FromUserName)+'</ToUserName><FromUserName>'+
    xml(message.ToUserName)+'</FromUserName><CreateTime>'+timestamp+'</CreateTime><MsgType>text</MsgType>'+
    '<Content>已同步到 Narrow Signal 日常会话。</Content></xml>');
  const length=Buffer.alloc(4);
  length.writeUInt32BE(reply.length);
  const pad=32-(20+reply.length+Buffer.byteLength(config.app))%32;
  const cipher=createCipheriv('aes-256-cbc',config.key,config.key.subarray(0,16)).setAutoPadding(false);
  const encrypted=Buffer.concat([
    cipher.update(Buffer.concat([randomBytes(16),length,reply,Buffer.from(config.app),Buffer.alloc(pad,pad)])),cipher.final(),
  ]).toString('base64');
  return '<xml><Encrypt>'+encrypted+'</Encrypt><MsgSignature>'+signature(config,timestamp,nonce,encrypted)+
    '</MsgSignature><TimeStamp>'+timestamp+'</TimeStamp><Nonce>'+nonce+'</Nonce></xml>';
}
