import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { Problem } from '../shared/contracts.js';
import { json, readBody, readBytes } from '../server/net.js';
import { same } from './auth.js';
import { liveRequest } from './live.js';
import { validId } from './live-messages.js';
import { decrypt, fields, receipt, signature } from './wechat.js';
import { liveText } from './daily-engine.js';
import { qqSender, telegramSender, wechatSender } from './channel-delivery.js';
import type { ChatChannel } from './channel-delivery.js';
import type { ChannelReplies, ChannelScope } from './channel-replies.js';

const denied=()=>new Problem(403,'channel_auth');
function configError(channel:string):never { throw new Problem(503,'channel_configuration',channel); }
const safeId=/^[A-Za-z0-9_-]{1,160}$/;

function target(env:NodeJS.ProcessEnv, prefix:string):ChannelScope {
  const owner=env[prefix+'_ACCOUNT'],thread=env[prefix+'_THREAD'],sender=env[prefix+'_SENDER'];
  if(!validId(owner)||!validId(thread)||!sender||!safeId.test(sender))configError(prefix);
  return {owner,thread,sender};
}

function timestamp(value:string) {
  return /^\d{10}$/.test(value)&&Math.abs(Date.now()-Number(value)*1000)<=600_000;
}

function syncChannelMessage(db:DatabaseSync,replies:ChannelReplies,channel:ChatChannel,scope:ChannelScope,id:unknown,value:unknown,
  received:number,reference='') {
  if(typeof id!=='string'||!id||id.length>200||typeof value!=='string'||!value.trim()||value.length>16_000)return false;
  const origin=channel+':'+createHash('sha256').update(scope.sender+'\n'+id).digest('hex');
  const input={core:'daily',id:scope.thread};
  const info=liveRequest(db,'info',scope.owner,input) as {thread:{count:number}};
  let accepted=false,queued=false;
  liveRequest(db,'exchange',scope.owner,{...input,after:info.thread.count,messages:[liveText(origin,value)]},()=>{
    accepted=true;
    queued=replies.enqueue(channel,origin,channel==='qq'?id:reference,received);
  });
  return accepted?{queued}:false;
}

function eventSeconds(value:unknown,fallback:number) {
  return /^\d{10}$/.test(String(value))?Number(value)*1000:fallback;
}

function text(res:ServerResponse, value:string, type='text/plain') {
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'}).end(value);
}

export function channelHandlers(db:DatabaseSync, env:NodeJS.ProcessEnv,replies:ChannelReplies,request=fetch) {
  type Handler=(req:IncomingMessage,res:ServerResponse,url:URL)=>Promise<void>;
  const handlers = new Map<string,Handler>();
  const telegramSecret=env.NUVORA_TELEGRAM_SECRET;
  if(telegramSecret){
    const scope=target(env,'NUVORA_TELEGRAM');
    if(!/^[A-Za-z0-9_-]{24,256}$/.test(telegramSecret)||!/^\d{1,16}$/.test(scope.sender))configError('Telegram');
    const botToken=env.NUVORA_TELEGRAM_BOT_TOKEN;
    if(botToken){
      if(!/^\d{4,16}:[A-Za-z0-9_-]{20,128}$/.test(botToken))configError('Telegram bot token');
      replies.register('telegram',scope,telegramSender(botToken,scope.sender,request));
    }
    handlers.set('/hooks/telegram',async(req,res)=>{
      if(req.method!=='POST'||!same(String(req.headers['x-telegram-bot-api-secret-token']??''),telegramSecret))throw denied();
      const update=await readBody(req,64*1024),message=update.message;
      const allowed=message?.chat?.type==='private'&&!message?.from?.is_bot&&
        String(message?.chat?.id)===scope.sender&&String(message?.from?.id)===scope.sender;
      const reference=Number.isSafeInteger(message?.message_id)?String(message.message_id):'';
      const accepted=allowed&&Number.isSafeInteger(update.update_id)&&syncChannelMessage(db,replies,'telegram',scope,
        String(update.update_id),message.text,eventSeconds(message.date,Date.now()),reference);
      json(res,accepted&&!accepted.queued?{method:'sendMessage',chat_id:scope.sender,text:'已同步到 Narrow Signal 日常会话。'}:{ok:true});
    });
  }

  const qqSecret=env.NUVORA_QQ_SECRET;
  if(qqSecret){
    const scope=target(env,'NUVORA_QQ');
    if(Buffer.byteLength(qqSecret)<16)configError('QQ');
    const appId=env.NUVORA_QQ_APP_ID;
    if(appId){
      if(!/^\d{4,24}$/.test(appId))configError('QQ AppID');
      replies.register('qq',scope,qqSender(appId,qqSecret,scope.sender,request));
    }
    const seed=Buffer.from(qqSecret.repeat(Math.ceil(32/Buffer.byteLength(qqSecret)))).subarray(0,32);
    const privateKey=createPrivateKey({
      key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]),format:'der',type:'pkcs8',
    });
    const publicKey=createPublicKey(privateKey);
    handlers.set('/hooks/qq',async(req,res)=>{
      if(req.method!=='POST')throw denied();
      const raw=await readBytes(req,64*1024);
      let envelope;
      try{envelope=JSON.parse(raw.toString('utf8'));}
      catch{throw new Problem(400,'invalid_input');}
      if(!envelope||typeof envelope!=='object'||Array.isArray(envelope))throw denied();
      const d=envelope.d;
      if(envelope.op===13){
        if(typeof d?.event_ts!=='string'||!timestamp(d.event_ts)||typeof d.plain_token!=='string'||!safeId.test(d.plain_token))throw denied();
        json(res,{plain_token:d.plain_token,signature:sign(null,Buffer.from(d.event_ts+d.plain_token),privateKey).toString('hex')});
        return;
      }
      const time=String(req.headers['x-signature-timestamp']??''), sig=String(req.headers['x-signature-ed25519']??'');
      if(!timestamp(time)||!/^([0-9a-f]{128})$/i.test(sig)||
        !verify(null,Buffer.concat([Buffer.from(time),raw]),publicKey,Buffer.from(sig,'hex')))throw denied();
      if(envelope.op===0&&envelope.t==='C2C_MESSAGE_CREATE'&&d?.author?.user_openid===scope.sender){
        const sent=typeof d.timestamp==='string'?Date.parse(d.timestamp):NaN;
        syncChannelMessage(db,replies,'qq',scope,d.id,d.content,Number.isFinite(sent)?sent:Number(time)*1000);
      }
      json(res,{op:12,d:0});
    });
  }

  const token=env.NUVORA_WECHAT_TOKEN;
  if(token){
    const scope=target(env,'NUVORA_WECHAT');
    const encoded=env.NUVORA_WECHAT_AES_KEY, app=env.NUVORA_WECHAT_APP_ID;
    if(!/^[A-Za-z0-9]{3,32}$/.test(token)||!encoded||!(/^[A-Za-z0-9+/]{43}$/).test(encoded)||!app||!/^wx[0-9a-f]{16}$/.test(app))configError('WeChat');
    const key=Buffer.from(encoded+'=','base64');
    if(key.length!==32||key.toString('base64')!==encoded+'=')configError('WeChat');
    const options={token,key,app};
    const secret=env.NUVORA_WECHAT_APP_SECRET;
    if(secret){
      if(!/^[A-Za-z0-9_-]{16,128}$/.test(secret))configError('WeChat AppSecret');
      replies.register('wechat',scope,wechatSender(app,secret,scope.sender,request));
    }
    handlers.set('/hooks/wechat',async(req,res,url)=>{
      const time=url.searchParams.get('timestamp')??'', nonce=url.searchParams.get('nonce')??'';
      if(!timestamp(time)||!safeId.test(nonce))throw denied();
      if(req.method==='GET'){
        const echo=url.searchParams.get('echostr')??'', supplied=url.searchParams.get('signature')??'';
        if(!safeId.test(echo)||!same(signature(options,time,nonce),supplied))throw denied();
        text(res,echo);return;
      }
      if(req.method!=='POST')throw denied();
      const encrypted=fields((await readBytes(req,96*1024)).toString('utf8')).Encrypt;
      if(!encrypted||!same(signature(options,time,nonce,encrypted),url.searchParams.get('msg_signature')??''))throw denied();
      const message=fields(decrypt(options,encrypted));
      const accepted=message.MsgType==='text'&&message.FromUserName===scope.sender&&safeId.test(message.ToUserName??'')&&
        syncChannelMessage(db,replies,'wechat',scope,message.MsgId,message.Content,eventSeconds(message.CreateTime,Number(time)*1000));
      if(accepted&&!accepted.queued){
        text(res,receipt(options,message,Date.now()),'application/xml');return;
      }
      text(res,'success');
    });
  }
  return handlers;
}
