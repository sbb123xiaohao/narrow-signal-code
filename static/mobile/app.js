const node=id=>document.getElementById(id);
const login=node('login'), challenge=node('challenge'), compose=node('compose'), threads=node('threads');
const work=node('workspace'), status=node('status');
let token='', proof='', core='daily', conversation='', busy=false, draftRequest;
const messages={
  sync_auth:'请检查邮箱、密码或重新登录。', otp_required:'请输入动态验证码。', email_code_invalid:'邮件验证码无效或已过期。',
  sync_limit:'操作过于频繁，请稍后重试。', live_quota:'会话存储已达上限。', live_missing:'会话已被移除。',
  stripe_subscription_exists:'已有订阅，请在账单页管理。', stripe_checkout_open:'已有待完成的付款页，请先处理原付款页。',
  stripe_busy:'账单正在更新，请稍后重试。', stripe_unavailable:'暂时无法连接账单服务。', missing:'服务暂未配置此功能。',
};
const setStatus=(text='',error=false)=>{status.textContent=text;status.toggleAttribute('data-error',error);};
async function send(action, body={}) {
  const headers={'Content-Type':'application/json','X-Nuvora-Sync':'1'};
  if(token)headers.Authorization='Bearer '+token;
  const response=await fetch('/v1/'+action,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',
    cache:'no-store',signal:AbortSignal.timeout(35_000)});
  const data=await response.json();
  if(!response.ok)throw Error(messages[data.code]??'请求失败（'+response.status+'）');
  return data;
}
async function run(operation) {
  if(busy)return;
  busy=true;setStatus();
  const controls=document.querySelectorAll('button,select');
  const fields=document.querySelectorAll('input,textarea');
  controls.forEach(el=>{el.disabled=true;});
  fields.forEach(el=>{el.readOnly=true;});
  try{await operation();}
  catch(error){setStatus(error.name==='TimeoutError'?'连接超时，重试可继续同步。':error.name==='TypeError'?'无法连接同步服务。':error.message,true);}
  finally{busy=false;controls.forEach(el=>{el.disabled=false;});fields.forEach(el=>{el.readOnly=false;});}
}
const option=(label,value)=>new Option(label,value);

async function readConversation() {
  const current=conversation;
  node('conversation').hidden=!current;
  node('messages').replaceChildren();
  node('history-note').textContent='';
  if(!current)return;
  const {thread}=await send('live/info',{core,id:current});
  let after=Math.max(0,thread.count-96);
  if(after)node('history-note').textContent='显示最近的消息';
  for(let page=0;page<4;page++){
    const data=await send('live/exchange',{core,id:current,after,messages:[]});
    for(const entry of data.entries){
      const msg=entry.message, item=document.createElement('li'), label=document.createElement('b');
      item.dataset.role=msg.role;
      label.textContent=msg.role==='user'?'我':(core==='work'?'Narrow Signal 工作':'Narrow Signal 日常');
      item.append(label,document.createTextNode(msg.text));
      node('messages').append(item);after=entry.seq;
    }
    if(!data.more)break;
  }
  node('messages').scrollTop=node('messages').scrollHeight;
}
async function reload() {
  const data=await send('live/list',{core});
  if(!data.threads.some(item=>item.id===conversation))conversation=data.threads[0]?.id??'';
  threads.replaceChildren(...(data.threads.length?data.threads.map(item=>option(item.title,item.id)):[option('暂无云端会话','')]));
  threads.value=conversation;
  await readConversation();
}
async function loadBilling() {
  const data=await send('payments/plans').catch(()=>null);
  if(!data)return;
  node('billing').hidden=!data.portal&&!data.plans.length;
  node('portal').hidden=!data.portal;
  node('checkout').hidden=!data.plans.length;
  node('checkout').elements.plan.replaceChildren(...data.plans.map(row=>option(row.name,row.id)));
}
async function loggedIn(data) {
  if(!data.token)throw Error('无效的登录响应。');
  token=data.token;proof='';login.hidden=true;challenge.hidden=true;work.hidden=false;node('logout').hidden=false;
  await Promise.all([reload(),loadBilling()]);
}

login.addEventListener('submit',event=>{
  event.preventDefault();
  const body=Object.fromEntries(new FormData(login));
  login.elements.password.value='';
  void run(async()=>{
    const data=await send('login',{...body,locale:'zh-CN'});
    if(data.step==='email'){proof=data.challenge;login.hidden=true;challenge.hidden=false;challenge.elements.emailCode.focus();}
    else await loggedIn(data);
  });
});
challenge.addEventListener('submit',event=>{
  event.preventDefault();
  void run(async()=>await loggedIn(await send('login-email-confirm',{challenge:proof,emailCode:challenge.elements.emailCode.value})));
});
node('back-login').onclick=()=>{proof='';challenge.reset();challenge.hidden=true;login.hidden=false;};
node('logout').onclick=()=>void run(async()=>{
  await send('logout').catch(()=>{});
  token='';proof='';conversation='';draftRequest=undefined;login.reset();challenge.reset();compose.reset();
  node('messages').replaceChildren();threads.replaceChildren();node('billing').hidden=true;
  login.hidden=false;work.hidden=true;node('logout').hidden=true;
});
for(const button of document.querySelectorAll('[data-core]'))button.onclick=()=>void run(async()=>{
  if(core===button.dataset.core)return;
  core=button.dataset.core;conversation='';compose.reset();draftRequest=undefined;
  for(const item of document.querySelectorAll('[data-core]'))item.setAttribute('aria-pressed',String(item===button));
  await reload();
});
node('reload').onclick=()=>void run(reload);
threads.onchange=()=>void run(async()=>{conversation=threads.value;compose.reset();draftRequest=undefined;await readConversation();});
node('create').onsubmit=event=>{
  event.preventDefault();
  void run(async()=>{
    const id=crypto.randomUUID();
    await send('live/create',{core,id,title:node('create').elements.title.value});
    node('create').reset();compose.reset();draftRequest=undefined;conversation=id;await reload();
  });
};
compose.onsubmit=event=>{
  event.preventDefault();
  void run(async()=>{
    const text=compose.elements.text.value.trim();
    if(!text||!conversation)return;
    const request=draftRequest?.text===text?draftRequest.id:crypto.randomUUID();
    draftRequest={text,id:request};
    const result=await send('mobile/send',{core,id:conversation,request,text});
    compose.reset();draftRequest=undefined;await readConversation();
    if(result.reply==='busy'||result.reply==='failed')setStatus('已同步。日常模型未能生成回复。');
  });
};
function billingLink(value,host){
  const url=new URL(value);
  if(url.origin!=='https://'+host||url.username||url.password)throw Error('无效的账单地址。');
  location.assign(url.href);
}
node('checkout').onsubmit=event=>{
  event.preventDefault();
  void run(async()=>billingLink((await send('payments/checkout',{plan:node('checkout').elements.plan.value})).url,'checkout.stripe.com'));
};
node('portal').onclick=()=>void run(async()=>billingLink((await send('payments/portal')).url,'billing.stripe.com'));
if('serviceWorker' in navigator)void navigator.serviceWorker.register('/mobile/sw.js').catch(()=>{});
