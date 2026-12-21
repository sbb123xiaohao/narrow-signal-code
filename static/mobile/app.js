const node=id=>document.getElementById(id);
const login=node('login'), challenge=node('challenge'), compose=node('compose'), threads=node('threads');
const work=node('workspace'), status=node('status');
const create=node('create'), historyList=node('messages'), earlier=node('earlier');
let token='', proof='', core='daily', conversation='', busy=false, draftRequest;
// These drafts and the retry keys belong to this login in this tab only.
const newSpace=()=>({selected:'',title:'',creation:null,drafts:new Map()});
let spaces={daily:newSpace(),work:newSpace()}, firstSeq=0;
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
    cache:'no-store',keepalive:action==='logout',signal:AbortSignal.timeout(35_000)});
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

async function readRange(target,id,after,through) {
  const fragment=document.createDocumentFragment();
  // Sync pages are bounded by bytes as well as count. Read a fixed snapshot
  // through the requested sequence, regardless of later appends.
  while(after<through){
    const data=await send('live/exchange',{core:target,id,after,messages:[]});
    if(!Array.isArray(data.entries)||!data.entries.length)throw Error('消息未加载完整，请重试。');
    for(const entry of data.entries){
      if(entry.seq!==after+1)throw Error('会话记录有变化，请刷新。');
      const msg=entry.message, item=document.createElement('li'), label=document.createElement('b');
      item.dataset.role=msg.role;
      label.textContent=msg.role==='user'?'我':(target==='work'?'Narrow Signal 工作':'Narrow Signal 日常');
      item.append(label,document.createTextNode(msg.text));
      fragment.append(item);
      if(++after===through)break;
    }
    if(after<through&&!data.more)throw Error('消息未加载完整，请重试。');
  }
  return fragment;
}
function remember() {
  const space=spaces[core];
  space.title=create.elements.title.value;
  space.selected=conversation;
  if(!conversation)return;
  const text=compose.elements.text.value;
  if(text)space.drafts.set(conversation,{text,request:draftRequest,title:threads.selectedOptions[0]?.text});
  else space.drafts.delete(conversation);
}
function showEarlier() {
  earlier.hidden=firstSeq<=1;
  node('history-note').textContent=earlier.hidden?'':'前面还有 '+(firstSeq-1)+' 条消息';
}
function showUnlinkedDrafts() {
  const list=node('draft-texts');
  list.replaceChildren();
  for(const [id,draft] of spaces[core].drafts){
    if([...threads.options].some(item=>item.value===id))continue;
    const title=document.createElement('strong'),text=document.createElement('pre');
    title.textContent=draft.title;
    text.textContent=draft.text;
    list.append(title,text);
  }
  node('saved-drafts').hidden=!list.childElementCount;
}
async function openThread(target,id,rows) {
  const count=id?(await send('live/info',{core:target,id})).thread.count:0;
  if(!Number.isSafeInteger(count)||count<0)throw Error('会话信息无效，请刷新。');
  const after=Math.max(0,count-96);
  const items=await readRange(target,id,after,count);
  // Change the visible core, selection and editor together only after the
  // last page arrived. A failed request leaves the original view intact.
  remember();
  if(core!==target)node('saved-drafts').open=false;
  core=target;
  conversation=id;
  const space=spaces[core];
  space.selected=id;
  for(const button of document.querySelectorAll('[data-core]'))button.setAttribute('aria-pressed',String(button.dataset.core===core));
  if(rows)threads.replaceChildren(...(rows.length?rows.map(item=>option(item.title,item.id)):[option('暂无云端会话','')]));
  threads.value=conversation;
  create.elements.title.value=space.title;
  const draft=space.drafts.get(id);
  compose.elements.text.value=draft?.text??'';
  draftRequest=draft?.request;
  showUnlinkedDrafts();
  historyList.replaceChildren(items);
  node('conversation').hidden=!id;
  firstSeq=after+1;
  showEarlier();
  historyList.scrollTop=historyList.scrollHeight;
}
async function reload(target=core,preferred=spaces[target].selected) {
  const {threads:rows}=await send('live/list',{core:target});
  const id=rows.some(item=>item.id===preferred)?preferred:rows[0]?.id??'';
  await openThread(target,id,rows);
}
earlier.onclick=()=>void run(async()=>{
  const through=firstSeq-1;
  if(through<=0)return;
  const after=Math.max(0,through-32);
  const items=await readRange(core,conversation,after,through);
  const previous=historyList.scrollHeight;
  historyList.prepend(items);
  historyList.scrollTop+=historyList.scrollHeight-previous;
  firstSeq=after+1;
  showEarlier();
});
async function loadBilling() {
  const session=token;
  const data=await send('payments/plans').catch(()=>null);
  if(!data||token!==session)return;
  node('billing').hidden=!data.portal&&!data.plans.length;
  node('portal').hidden=!data.portal;
  node('checkout').hidden=!data.plans.length;
  node('checkout').elements.plan.replaceChildren(...data.plans.map(row=>option(row.name,row.id)));
}
async function loggedIn(data) {
  if(!data.token)throw Error('无效的登录响应。');
  token=data.token;proof='';login.hidden=true;challenge.hidden=true;work.hidden=false;node('logout').hidden=false;
  challenge.reset();
  void loadBilling();
  await reload();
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
node('logout').onclick=()=>{
  if(busy)return;
  setStatus();
  // Send using this login's token. A later response must not affect another login.
  void send('logout').catch(()=>{});
  token='';proof='';conversation='';draftRequest=undefined;firstSeq=0;core='daily';
  spaces={daily:newSpace(),work:newSpace()};
  login.reset();challenge.reset();compose.reset();create.reset();
  historyList.replaceChildren();threads.replaceChildren();node('conversation').hidden=true;
  node('saved-drafts').open=false;showUnlinkedDrafts();showEarlier();
  for(const item of document.querySelectorAll('[data-core]'))item.setAttribute('aria-pressed',String(item.dataset.core===core));
  node('checkout').elements.plan.replaceChildren();
  node('billing').hidden=true;node('billing').open=false;
  login.hidden=false;work.hidden=true;node('logout').hidden=true;
  login.elements.email.focus();
};
for(const button of document.querySelectorAll('[data-core]'))button.onclick=()=>void run(async()=>{
  if(core===button.dataset.core)return;
  await reload(button.dataset.core);
});
node('reload').onclick=()=>void run(reload);
threads.onchange=()=>{
  const id=threads.value;
  threads.value=conversation;
  if(id!==conversation)void run(()=>openThread(core,id));
};
create.onsubmit=event=>{
  event.preventDefault();
  void run(async()=>{
    const title=create.elements.title.value.trim(),space=spaces[core];
    if(!title)throw Error('请输入会话名称。');
    const id=space.creation?.title===title?space.creation.id:crypto.randomUUID();
    space.creation={id,title};
    await send('live/create',{core,id,title});
    create.reset();space.creation=null;
    try{await reload(core,id);}
    catch{setStatus('会话已创建，刷新后可查看。',true);}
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
    compose.reset();draftRequest=undefined;spaces[core].drafts.delete(conversation);
    try{await openThread(core,conversation);}
    catch{setStatus('消息已发送，刷新后可查看。',true);return;}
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
