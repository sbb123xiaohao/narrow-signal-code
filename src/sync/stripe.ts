import { createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { Problem, nonempty } from '../shared/contracts.js';
import { json, readBytes } from '../server/net.js';
import { same } from './auth.js';
import { billingTransaction } from './billing.js';

type User={id:string;email:string};
type Attempt={key:string;plan:string;price:string;url:string|null;expires:number};
const valid=(value:unknown,prefix:string):value is string=>typeof value==='string'&&value.startsWith(prefix)&&/^[A-Za-z0-9_]{4,140}$/.test(value);
const failure=()=>new Problem(502,'stripe_unavailable');
const denied=()=>new Problem(403,'stripe_signature');
const configuredOrigin=(raw:string)=>{
  const url=new URL(raw);
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error();
  return url.origin;
};
const links={checkout:'checkout.stripe.com',portal:'billing.stripe.com'};
function stripeUrl(value:unknown, type:keyof typeof links) {
  if(typeof value!=='string'||value.length>4096)throw failure();
  const url=new URL(value);
  if(url.origin!=='https://'+links[type]||url.username||url.password)throw failure();
  return url.href;
}

export function stripeBilling(db:DatabaseSync, env:NodeJS.ProcessEnv, request=fetch) {
  const secret=env.NUVORA_STRIPE_KEY;
  if(!secret)return;
  const webhookSecret=env.NUVORA_STRIPE_WEBHOOK_SECRET??'';
  const live=secret.startsWith('sk_live_')||secret.startsWith('rk_live_');
  let returnTo:string, prices:Map<string,string>;
  try {
    if(!/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.test(secret)||!/^whsec_[A-Za-z0-9]{16,}$/.test(webhookSecret))throw Error();
    returnTo=configuredOrigin(env.NUVORA_SYNC_PUBLIC_ORIGIN??'')+'/mobile/';
    const entries=Object.entries(JSON.parse(env.NUVORA_STRIPE_PRICES??'{}'));
    if(!entries.length||entries.length>40||
      entries.some(([plan,price])=>!(/^[a-z][a-z0-9_-]{0,39}$/).test(plan)||!valid(price,'price_')))throw Error();
    prices=new Map(entries as [string,string][]);
    if(new Set(prices.values()).size!==prices.size)throw Error();
  }catch{throw new Problem(503,'stripe_configuration');}

  db.exec(`
    CREATE TABLE IF NOT EXISTS stripe_customers (
      user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, customer TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS stripe_checkouts (
      user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL, plan TEXT NOT NULL, price TEXT NOT NULL, url TEXT, session TEXT, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stripe_events (
      id TEXT PRIMARY KEY, created INTEGER NOT NULL
    );`);
  const pending=new Set<string>();
  async function account<T>(owner:string, operation:()=>Promise<T>) {
    if(pending.has(owner)||pending.size>=16)throw new Problem(409,'stripe_busy');
    pending.add(owner);
    try{return await operation();}finally{pending.delete(owner);}
  }

  async function stripe(resource:string, body?:Record<string,string>, idempotency?:string) {
    let response:Response;
    try{
      response=await request('https://api.stripe.com/v1/'+resource,{
        method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(8500),
        headers:{Authorization:'Bearer '+secret,'Stripe-Version':'2025-03-31.basil',
          ...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{}),
          ...(idempotency?{'Idempotency-Key':idempotency}:{})},
        ...(body?{body:new URLSearchParams(body)}:{}),
      });
      if(!response.ok){await response.body?.cancel();throw failure();}
      return await response.json();
    }catch{throw failure();}
  }

  function customerFor(owner:string) {
    return db.prepare('SELECT customer FROM stripe_customers WHERE user=?').get(owner)?.customer as string|undefined;
  }

  async function getCustomer(user:User) {
    const current=customerFor(user.id);
    if(current)return current;
    const created=await stripe('customers',{email:user.email,'metadata[nuvora_user]':user.id},'nuvora-customer-'+user.id);
    if(!valid(created?.id,'cus_'))throw failure();
    db.prepare('INSERT OR IGNORE INTO stripe_customers(user,customer) VALUES(?,?)').run(user.id,created.id);
    const customer=customerFor(user.id);
    if(!customer)throw failure();
    return customer;
  }

  async function subscriptions(customer:string) {
    const result=await stripe('subscriptions?'+new URLSearchParams({customer,status:'all',limit:'100'}).toString());
    if(!Array.isArray(result?.data)||result.has_more!==false||
      result.data.some((item:Record<string,unknown>)=>item?.customer!==customer))throw failure();
    return result.data;
  }

  function availablePlans() {
    return db.prepare('SELECT id,name FROM billing_plans WHERE active=1 ORDER BY name,id').all().filter(plan=>prices.has(String(plan.id)));
  }

  async function checkout(user:User, plan:string) {
    const price=prices.get(plan);
    if(!price||!availablePlans().some(value=>value.id===plan))throw new Problem(400,'billing_plan');
    const customer=await getCustomer(user);
    const existing=await subscriptions(customer);
    if(existing.some((row:Record<string,unknown>)=>!['canceled','incomplete_expired'].includes(String(row.status))))
      throw new Problem(409,'stripe_subscription_exists');
    const now=Date.now();
    const attempt=billingTransaction(db,()=>{
      const previous=db.prepare('SELECT key,plan,price,url,expires FROM stripe_checkouts WHERE user=?').get(user.id) as Attempt|undefined;
      if(previous&&previous.expires>now){
        if(previous.plan!==plan||previous.price!==price)throw new Problem(409,'stripe_checkout_open');
        return previous;
      }
      const key=randomUUID(), expires=Math.floor(now/1000+3600)*1000;
      db.prepare(`INSERT INTO stripe_checkouts(user,key,plan,price,expires) VALUES(?,?,?,?,?)
        ON CONFLICT(user) DO UPDATE SET key=excluded.key,plan=excluded.plan,price=excluded.price,
        url=NULL,session=NULL,expires=excluded.expires`).run(user.id,key,plan,price,expires);
      return {key,plan,price,url:null,expires};
    });
    if(attempt.url&&attempt.expires&&attempt.expires>now)return {url:stripeUrl(attempt.url,'checkout')};
    const session=await stripe('checkout/sessions',{
      mode:'subscription', customer, client_reference_id:user.id, success_url:returnTo+'?billing=complete',
      cancel_url:returnTo+'?billing=cancel', expires_at:String(attempt.expires/1000), 'line_items[0][price]':attempt.price, 'line_items[0][quantity]':'1',
      'subscription_data[metadata][nuvora_user]':user.id,
    },'nuvora-checkout-'+attempt.key);
    const url=stripeUrl(session?.url,'checkout'), expires=Number(session?.expires_at)*1000;
    if(!valid(session.id,'cs_')||!Number.isSafeInteger(expires)||expires<=now||session.customer!==customer)throw failure();
    db.prepare('UPDATE stripe_checkouts SET url=?,session=?,expires=? WHERE user=? AND key=?').run(url,session.id,expires,user.id,attempt.key);
    return {url};
  }

  async function userAction(action:string,user:User,body:Record<string,unknown>) {
    if(action==='plans')return {plans:availablePlans(),portal:Boolean(customerFor(user.id))};
    if(action==='checkout')return account(user.id,()=>checkout(user,nonempty(body.plan,40)));
    if(action==='portal'){
      return account(user.id,async()=>{
        const customer=customerFor(user.id);
        if(!customer)throw new Problem(404,'missing');
        const result=await stripe('billing_portal/sessions',{customer,return_url:returnTo});
        return {url:stripeUrl(result?.url,'portal')};
      });
    }
    throw new Problem(404,'missing');
  }

  async function webhook(req:IncomingMessage,res:ServerResponse) {
    if(req.method!=='POST')throw denied();
    const raw=await readBytes(req,512*1024), header=String(req.headers['stripe-signature']??'').split(',');
    const timestamp=header.find(value=>value.startsWith('t='))?.slice(2)??'';
    if(!/^\d{10}$/.test(timestamp)||Math.abs(Date.now()-1000*Number(timestamp))>300_000)throw denied();
    const digest=createHmac('sha256',webhookSecret).update(timestamp+'.').update(raw).digest('hex');
    if(!header.some(value=>value.startsWith('v1=')&&same(digest,value.slice(3))))throw denied();
    let event;
    try{event=JSON.parse(raw.toString('utf8'));}catch{throw denied();}
    if(!event||!valid(event.id,'evt_')||event.livemode!==live||typeof event.type!=='string')throw denied();
    const triggers=['checkout.session.completed','customer.subscription.created','customer.subscription.updated',
      'customer.subscription.deleted','invoice.paid','invoice.payment_failed'];
    const object=event.data?.object, customer=object?.customer;
    if(!triggers.includes(event.type)||!valid(customer,'cus_')){json(res,{ok:true});return;}
    const row=db.prepare('SELECT user FROM stripe_customers WHERE customer=?').get(customer);
    if(!row){json(res,{ok:true});return;}
    const owner=String(row.user);
    await account(owner,async()=>{
      if(db.prepare('SELECT 1 FROM stripe_events WHERE id=?').get(event.id))return;
      const current=await subscriptions(customer);
      let entitlement:{plan:string;expires:number}|undefined;
      for(const sub of current){
        if(!['active','trialing'].includes(sub.status)||sub.metadata?.nuvora_user!==owner||sub.items?.has_more!==false)continue;
        for(const item of sub.items?.data??[]){
          const plan=[...prices].find(([,price])=>price===item?.price?.id)?.[0];
          const expires=Number(item?.current_period_end)*1000;
          if(plan&&Number.isSafeInteger(expires)&&expires>Date.now()&&(!entitlement||expires>entitlement.expires)&&
            db.prepare('SELECT 1 FROM billing_plans WHERE id=?').get(plan))entitlement={plan,expires};
        }
      }
      billingTransaction(db,()=>{
        const now=Date.now();
        if(!db.prepare('INSERT OR IGNORE INTO stripe_events(id,created) VALUES(?,?)').run(event.id,now).changes)return;
        db.prepare('DELETE FROM stripe_events WHERE created<?').run(now-30*86_400_000);
        if(entitlement)db.prepare(`INSERT INTO stripe_memberships(user,plan,expires) VALUES(?,?,?)
          ON CONFLICT(user) DO UPDATE SET plan=excluded.plan,expires=excluded.expires`).run(owner,entitlement.plan,entitlement.expires);
        else db.prepare('DELETE FROM stripe_memberships WHERE user=?').run(owner);
        if(event.type==='checkout.session.completed'&&valid(object.id,'cs_')){
          db.prepare('DELETE FROM stripe_checkouts WHERE user=? AND session=?').run(owner,object.id);
        }
        if(event.type==='invoice.paid'&&valid(object.id,'in_')&&Number.isSafeInteger(object.amount_paid)&&object.amount_paid>0&&
          typeof object.currency==='string'&&/^[a-z]{3}$/.test(object.currency)){
          db.prepare(`INSERT OR IGNORE INTO billing_events(user,kind,reference,amount,currency,note,created)
            VALUES(?,'payment',?,?,?,?,?)`).run(owner,'Stripe '+object.id,object.amount_paid,object.currency.toUpperCase(),'Stripe invoice',now);
        }
      });
    });
    json(res,{ok:true});
  }

  return {userAction,webhook};
}
