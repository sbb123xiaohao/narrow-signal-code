const byId = id => document.getElementById(id);
let token = '', plans = [], users = [], offset = 0, next = null, search = '', member = null, older = null;
let session = 0;

async function request(route, body = {}) {
  const response = await fetch('/v1/admin' + route, {
    method: 'POST', headers: {'Content-Type':'application/json', 'X-Nuvora-Sync':'1', Authorization:'Bearer ' + token},
    body: JSON.stringify(body), cache:'no-store',
  });
  const data = await response.json();
  if (!response.ok) throw Error({sync_auth:'管理令牌无效。', billing_plan:'请选择仍接受分配的方案。',
    billing_reference:'该交易编号已登记，内容与原记录不同。', invalid_input:'请检查表单内容。',
    missing:'该记录不存在。',update_configuration:'请配置发布地址和签名公钥。',update_verification:'校验失败，请核对发布包和签名。',
    update_unavailable:'暂时无法访问发布地址。',update_busy:'升级正在进行，请稍后重试。'}[data.code] || '操作失败，请刷新后重试。');
  return data;
}
const billing = (action, body) => request('/billing/' + action, body);
const textNode = (tag, value) => Object.assign(document.createElement(tag), {textContent: String(value ?? '—')});
const localTime = epoch => new Date(epoch - new Date(epoch).getTimezoneOffset() * 60_000).toISOString().slice(0,16);
const displayTime = epoch => new Date(epoch).toLocaleString();
function money(minor, currency) {
  const format = new Intl.NumberFormat('zh-CN', {style:'currency',currency,currencyDisplay:'code'});
  return format.format(minor / 10 ** format.resolvedOptions().maximumFractionDigits);
}
function row(values, action, perform) {
  const node = document.createElement('tr');
  node.append(...values.map(value => textNode('td', value)));
  if (action) {
    const cell = document.createElement('td'), button = textNode('button', action);
    button.type = 'button';
    button.addEventListener('click', () => run(button, perform));
    cell.append(button);
    node.append(cell);
  }
  return node;
}
async function run(button, work) {
  if (button) button.disabled = true;
  byId('status').textContent = '';
  try { await work(); }
  catch (error) { byId('status').textContent = error.message; }
  finally { if (button) button.disabled = false; }
}
function form(id, work) {
  byId(id).addEventListener('submit', event => {
    event.preventDefault();
    const element = event.currentTarget, data = Object.fromEntries(new FormData(element));
    void run(event.submitter, () => work(data, element));
  });
}
function click(id, work) {
  byId(id).addEventListener('click', event => void run(event.currentTarget, work));
}
function populatePlans() {
  const select = byId('assign').elements.plan;
  select.replaceChildren(new Option('选择方案',''),...plans.filter(plan => plan.active).map(plan => new Option(plan.name,plan.id)));
}
async function overview() {
  const id = session;
  const [stats, finance] = await Promise.all([request(''),billing('overview')]);
  if (id !== session) return;
  plans = finance.plans;
  byId('stats').replaceChildren(...Object.entries({users:'用户',backups:'会话备份',bytes:'备份字节数',activeTokens:'有效登录凭证'})
    .flatMap(([key,label]) => [textNode('dt',label),textNode('dd',stats[key])]));
  byId('totals').textContent = ['有效订阅 ' + finance.active,...finance.ledger.map(total => '净收款 ' + money(total.net,total.currency))].join(' · ');
  byId('plans').replaceChildren(...plans.map(plan => row([plan.name + ' · ' + plan.id,money(plan.price,plan.currency),
    plan.backup_limit,plan.active?'可分配':'已停用'],'编辑',() => {
      const fields = byId('plan').elements;
      for (const key of ['id','name','price','currency']) fields[key].value = plan[key];
      fields.backupLimit.value = plan.backup_limit;
      fields.active.checked = Boolean(plan.active);
      fields.name.focus();
    })));
  populatePlans();
}
async function channelOverview() {
  const id=session, data=await request('/channels');
  if(id!==session)return;
  const names={telegram:'Telegram',qq:'QQ',wechat:'微信公众号'};
  const states={queued:'等待',sending:'发送中',sent:'已送达接口',failed:'失败',uncertain:'送达状态未知'};
  const reasons={binding:'绑定已变更',model:'模型暂不可用',delivery:'平台未接受',expired:'已超过回复时限',
    conversation:'会话不可用',restarted:'发送时服务重启',storage:'送达记录写入失败'};
  byId('channels').hidden=!data.enabled.length&&!data.totals.length;
  byId('channel-enabled').textContent=data.enabled.length?'已配置自动回复 · '+data.enabled.map(name=>names[name]).join('、'):'当前无已配置的自动回复渠道';
  byId('channel-totals').replaceChildren(...data.totals.map(item=>row([
    names[item.channel],states[item.state],reasons[item.reason],item.count,
  ])));
}
async function release(action) {
  const id=session;
  const data=await request('/update',action?{action}:{});
  if(id!==session)return;
  byId('updates').hidden=!data;
  if(!data)return;
  byId('release-status').textContent='运行版本 '+data.current+(data.failed?' · 已回退或恢复 '+data.failed:'')+
    (data.staged?' · 已校验 '+data.staged:data.available?' · 可用 '+data.available:
      data.configured?data.checked?' · 已检查':'':' · 请配置发布地址和签名公钥');
  byId('release-check').hidden=!data.configured;
  byId('release-download').hidden=!data.available||data.available===data.staged;
  byId('release-restart').hidden=!data.staged;
  byId('release-rollback').hidden=!data.canRollback;
  return data;
}
async function switchRelease(action) {
  if(!window.confirm(action==='rollback'?'回滚到上一个版本？':'应用已校验的升级？'))return;
  const id=session;
  const prior=await release(action);
  if(!prior||id!==session)return;
  byId('status').textContent='服务正重新启动…';
  for(let attempt=0;attempt<45&&id===session;attempt++){
    await new Promise(resolve=>setTimeout(resolve,1000));
    const next=await release().catch(()=>undefined);
    if(!next)continue;
    if(next.current!==prior.current||next.failed!==prior.failed||action==='restart'&&!next.staged){
      byId('status').textContent='服务已恢复，运行版本 '+next.current+'。';
      await overview();
      return;
    }
  }
  if(id===session)byId('status').textContent='服务响应超时，请检查服务日志。';
}
async function list(position) {
  const id = session;
  const result = await billing('users',{search,offset:position});
  if (id !== session) return;
  ({users,next} = result);
  offset = position;
  byId('users').replaceChildren(...users.map(user => row([user.email,user.plan_name ?
    user.plan_name + ' · ' + (user.expires <= Date.now()?'已到期': displayTime(user.expires)) : '默认额度',user.backups],
  '查看',() => selectMember(user))));
  byId('previous').hidden = !offset;
  byId('next').hidden = next === null;
  if (!users.length) { const empty=textNode('td','暂无匹配账号'); empty.colSpan=4; const line=document.createElement('tr'); line.append(empty); byId('users').append(line); }
}
async function ledger(user, before = null) {
  const result = await billing('ledger',{user,...(before ? {before} : {})});
  if (member?.id !== user) return;
  older = result.next;
  const entries = result.events.map(entry => row([displayTime(entry.created),{payment:'收款',refund:'退款',assign:'订阅变更',revoke:'撤销订阅'}[entry.kind],
    entry.reference,entry.currency ? money(entry.amount,entry.currency) : null,entry.note]));
  if (before) byId('ledger').append(...entries);
  else byId('ledger').replaceChildren(...entries);
  byId('more').hidden = older === null;
}
async function selectMember(user) {
  member = user;
  byId('member').textContent = user.email;
  byId('membership').hidden = false;
  byId('entitlement').textContent = user.plan_name ? user.plan_name + ' · ' + displayTime(user.expires) : '默认备份额度';
  byId('revoke').hidden = !user.plan;
  byId('assign').elements.plan.value = user.plan ?? '';
  byId('assign').elements.expires.value = localTime(user.expires > Date.now() ? user.expires : Date.now() + 30 * 86_400_000);
  byId('ledger').replaceChildren();
  byId('more').hidden = true;
  byId('record').reset();
  await ledger(user.id);
}
async function membershipChange(body) {
  if (!member) return;
  const user = member;
  const result = await billing('subscription',{user:user.id,...body});
  await overview();
  await list(offset);
  if (member?.id === user.id) await selectMember({...user,plan:result.membership?.plan,
    plan_name:result.membership?.name,expires:result.membership?.expires});
}
form('auth', async ({token: value}, element) => {
  element.reset();
  token = value;
  session++;
  try { await overview(); await Promise.all([list(0),release(),channelOverview()]); }
  catch (error) { token = ''; throw error; }
  byId('auth').hidden = true;
  byId('console').hidden = false;
});
click('logout', () => {
  session++;
  token = ''; member = null; plans = []; users = []; search = ''; older = null; offset = 0;
  byId('search').reset(); byId('plan').reset(); byId('record').reset();
  for (const id of ['users','ledger','plans','stats','channel-totals','channel-enabled']) byId(id).replaceChildren();
  byId('channels').hidden=true;
  byId('member').textContent = ''; byId('entitlement').textContent = ''; byId('totals').textContent = '';
  byId('membership').hidden = true; byId('console').hidden = true; byId('auth').hidden = false;
  byId('auth').elements.token.focus();
});
form('plan', async data => {
  await billing('plan',{...data,price:Number(data.price),backupLimit:Number(data.backupLimit),active:data.active==='on'});
  await overview(); await list(offset);
  if (member) await selectMember(users.find(user => user.id === member.id) ?? member);
  byId('status').textContent = '已保存方案。';
});
form('search', async data => {search = data.search; await list(0);});
click('previous', () => list(Math.max(0,offset - 50)));
click('next', () => list(next));
form('assign', data => membershipChange({plan:data.plan,expires:new Date(data.expires).getTime()}));
click('revoke', () => { if (member && window.confirm('撤销 ' + member.email + ' 的订阅？')) return membershipChange({plan:null}); });
form('record', async (data, element) => {
  if (!member) return;
  const user = member.id;
  await billing('record',{...data,user,amount:Number(data.amount)});
  await overview();
  if (member?.id === user) { element.reset(); await ledger(user); }
  byId('status').textContent = '已登记交易。';
});
click('more', () => member && older && ledger(member.id,older));
click('release-check', () => release('check'));
click('release-download', () => release('download'));
click('release-restart', () => switchRelease('restart'));
click('release-rollback', () => switchRelease('rollback'));
click('channel-refresh',channelOverview);
