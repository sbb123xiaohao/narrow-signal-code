export type ChatChannel='telegram'|'qq'|'wechat';
export type Delivery={state:'sent'|'refused'|'uncertain'|'gone'}|{state:'retry';delay:number};
export type Deliver=(text:string,reference:string,signal:AbortSignal,begin:()=>boolean)=>Promise<Delivery>;
export type ChannelSender={identity:string;send:Deliver};

type Fields=Record<string,unknown>;
type Reply={status:number;data:Fields;retry:number};

function limitText(text:string,limit:number,bytes=false) {
  const length=(value:string)=>bytes?Buffer.byteLength(value):value.length;
  if(length(text)<=limit)return text;
  let result='', size=length('…');
  for(const point of text){
    size+=length(point);
    if(size>limit)break;
    result+=point;
  }
  return result+'…';
}

async function post(request:typeof fetch,url:string,body:Fields,signal:AbortSignal,headers:Record<string,string>={}):Promise<Reply> {
  const response=await request(url,{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(9_000)]),
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body),
  });
  let data:Fields={};
  try{
    const value:unknown=await response.json();
    if(value&&typeof value==='object'&&!Array.isArray(value))data=value as Fields;
  }catch{/* A response without a success acknowledgement has an unknown result. */}
  const parameters=data.parameters as Fields|undefined;
  const seconds=Number(parameters?.retry_after??response.headers.get('retry-after'));
  return {status:response.status,data,retry:seconds>0?Math.min(seconds*1000,60_000):5000};
}

function tokenCache(load:(signal:AbortSignal)=>Promise<Reply>) {
  let token='', expires=0;
  return {
    reset:()=>{token='';expires=0;},
    async get(signal:AbortSignal) {
      if(token&&Date.now()<expires)return token;
      const result=await load(signal);
      const value=result.data.access_token, seconds=Number(result.data.expires_in);
      if(result.status!==200||typeof value!=='string'||!/^[!-~]{1,4096}$/.test(value)||!Number.isFinite(seconds)||seconds<=0)
        throw Error('Invalid access token');
      token=value;
      expires=Date.now()+Math.max(0,Math.min(7200,seconds)-90)*1000;
      return token;
    },
  };
}

function status(result:Reply,confirmed:boolean):Delivery {
  if(result.status===429)return {state:'retry',delay:result.retry};
  if(result.status>=400&&result.status<500&&result.status!==408)return {state:'refused'};
  return {state:result.status>=200&&result.status<300&&confirmed?'sent':'uncertain'};
}

export function telegramSender(token:string,sender:string,request:typeof fetch):ChannelSender {
  return {identity:token.split(':',1)[0],async send(text,reference,signal,begin){
    if(!begin())return {state:'gone'};
    try{
      const response=await post(request,'https://api.telegram.org/bot'+token+'/sendMessage',{
        chat_id:sender,text:limitText(text,4096),
        ...(/^\d{1,12}$/.test(reference)?{reply_parameters:{message_id:Number(reference),allow_sending_without_reply:true}}:{}),
      },signal);
      if(response.status===200&&response.data.ok===false)return {state:'refused'};
      return status(response,response.data.ok===true);
    }catch{return {state:'uncertain'};}
  }};
}

export function qqSender(appId:string,secret:string,sender:string,request:typeof fetch):ChannelSender {
  const origin='https://api.bot.qq.com';
  const token=tokenCache(signal=>post(request,origin+'/app/getAppAccessToken',{appId,clientSecret:secret},signal));
  const url=origin+'/v2/users/'+encodeURIComponent(sender)+'/messages';
  return {identity:appId,async send(text,reference,signal,begin){
    let key:string;
    try{key=await token.get(signal);}catch{return {state:'retry',delay:5000};}
    if(!begin())return {state:'gone'};
    try{
      const result=await post(request,url,{msg_type:0,msg_id:reference,msg_seq:1,content:limitText(text,2000,true)},
        signal,{Authorization:'QQBot '+key});
      if(result.status===401){token.reset();return {state:'retry',delay:1000};}
      if(result.data.code===22009)return {state:'retry',delay:result.retry};
      return status(result,typeof result.data.id==='string'&&Boolean(result.data.id));
    }catch{return {state:'uncertain'};}
  }};
}

export function wechatSender(appId:string,secret:string,sender:string,request:typeof fetch):ChannelSender {
  const origin='https://api.weixin.qq.com';
  const token=tokenCache(signal=>post(request,origin+'/cgi-bin/stable_token',{
    grant_type:'client_credential',appid:appId,secret,force_refresh:false,
  },signal));
  return {identity:appId,async send(text,_reference,signal,begin){
    let key:string;
    try{key=await token.get(signal);}catch{return {state:'retry',delay:5000};}
    if(!begin())return {state:'gone'};
    try{
      const result=await post(request,origin+'/cgi-bin/message/custom/send?'+new URLSearchParams({access_token:key}),{
        touser:sender,msgtype:'text',text:{content:limitText(text,2048,true)},
      },signal);
      if([40001,40014,42001].includes(Number(result.data.errcode))){
        token.reset();
        return {state:'retry',delay:1000};
      }
      if(result.status===200&&typeof result.data.errcode==='number'&&result.data.errcode!==0)
        return {state:'refused'};
      return status(result,result.data.errcode===0);
    }catch{return {state:'uncertain'};}
  }};
}
