import {lang,t} from './i18n.js';
import {api,btn,E} from './ui.js';
import type {SyncAccountState} from '../shared/account-security.js';

function field(label:string,name:string,attributes:string){
  return `<label class="field"><span>${E(t(label))}</span><input name="${name}" ${attributes}></label>`;
}
const oldPassword=()=>field('accountCurrentPassword','password','type="password" required autocomplete="current-password" maxlength="512"');
const nextPasswords=()=>['accountNewPassword','accountRepeatPassword'].map((label,i)=>
  field(label,i?'repeatPassword':'newPassword','type="password" required autocomplete="new-password" minlength="12" maxlength="512"')).join('');
const authCode=(required=true)=>field('otp','code',`inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" ${required?'required':''}`);
const emailCode=()=>field('accountMailCode','emailCode','inputmode="numeric" maxlength="8" pattern="[0-9]{8}" autocomplete="one-time-code" required');
const submit=(label:string)=>`<button class="btn primary">${E(t(label))}</button>`;
const send=(route:string,label='accountSendCode')=>`<div class="actions account-send">${btn('account-send',t(label),'','btn',route)}<small class="muted" role="status"></small></div>`;

export function emailLoginForm(email:string,codeLength?:6|8){
  const pattern=codeLength?`[0-9]{${codeLength}}`:'[0-9]{6}([0-9]{2})?';
  const code=field('accountMailCode','emailCode',`inputmode="numeric" maxlength="${codeLength??8}" pattern="${pattern}" autocomplete="one-time-code" required`);
  return `<form id="sync-email-login"><h3>${E(t('accountMailLogin'))}</h3>
    <p class="hint">${E(t('accountCodeSent'))} <b>${E(email)}</b></p>${code}
    <div class="actions">${submit('login')}${btn('account-login',t('accountBackToLogin'),'','textbtn')}</div></form>`;
}

export function recoveryForm(email:string){
  return `<form id="sync-recovery"><h3>${E(t('accountReset'))}</h3>
    ${field('email','email',`type="email" required autocomplete="username" value="${E(email)}"`)}
    ${send('password-reset-start','accountSendReset')}
    ${field('accountResetCode','resetCode','required maxlength="32" autocapitalize="off" spellcheck="false" autocomplete="one-time-code"')}
    ${authCode(false)}<p class="hint">${E(t('accountResetTotp'))}</p>
    ${nextPasswords()}<p class="hint">${E(t('accountSignInAgain'))}</p>
    <div class="actions">${submit('accountReset')}${btn('account-login',t('accountBackToLogin'),'','textbtn')}</div></form>`;
}

export function securityPanel(remote:SyncAccountState,seed:string){
  const security=remote.security;
  const totp=seed?`<form id="totp"><code class="seed">${E(seed)}</code>${authCode()}
    ${security?.emailFactor?`<p class="hint">${E(t('accountCodeSent'))}</p>${emailCode()}`:''}${submit('confirm')}</form>`:
    remote.totp?`<p class="hint">${E(t('accountTotpOn'))}</p>`:btn('totp-start',t('accountTotpEnable'));
  if(!security)return `<div class="actions">${totp}</div>`;
  const canVerify=security.mailConfigured&&!security.emailVerified;
  const email=canVerify?`<details><summary>${E(t('accountVerifyEmail'))}</summary><form id="sync-email-verify">
      ${send('email-verify-start')}${emailCode()}${submit('accountVerifyEmail')}</form></details>`:
    `<p class="hint">${E(t(security.emailVerified?'accountMailVerified':'accountMailNotVerified'))}</p>`;
  const factorLabel=security.emailFactor?'accountMailFactorOff':'accountMailFactorOn';
  const factor=security.emailVerified&&(security.mailConfigured||security.emailFactor)?
    `<details><summary>${E(t(factorLabel))}</summary><form id="sync-email-factor">${oldPassword()}${remote.totp?authCode():''}
      ${send('email-factor-start')}${emailCode()}${submit(factorLabel)}</form></details>`:'';
  const password=`<details><summary>${E(t('accountChangePassword'))}</summary><form id="sync-password-change">
    ${oldPassword()}${remote.totp?authCode():''}${security.emailFactor?send('password-change-start')+emailCode():''}${nextPasswords()}
    <p class="hint">${E(t('accountSignInAgain'))}</p>${submit('accountChangePassword')}</form></details>`;
  return `<section class="account-security"><h3>${E(t('accountSecurity'))}</h3>
    ${!security.mailConfigured?`<p class="hint">${E(t('accountNoSmtp'))}</p>`:''}
    ${email}${factor}<div class="account-totp">${totp}</div>${password}</section>`;
}

const sendRoutes:Record<string,string[]>={
  'email-verify-start':[], 'email-factor-start':['password','code'],
  'password-change-start':['password','code'], 'password-reset-start':['email'],
};
export async function sendAccountCode(route:string,button:HTMLButtonElement){
  const form=button.closest('form');
  const inputs=sendRoutes[route];
  if(!form||!Object.hasOwn(sendRoutes,route)||form.getAttribute('aria-busy')==='true')return;
  const data:Record<string,unknown>={locale:lang()};
  for(const name of inputs){
    const input=form.elements.namedItem(name);
    if(!(input instanceof HTMLInputElement))continue;
    if(!input.reportValidity())return;
    data[name]=input.value;
  }
  const status=button.parentElement?.querySelector('[role=status]');
  if(status)status.textContent='';
  document.getElementById('form-error')?.remove();
  form.setAttribute('aria-busy','true');button.disabled=true;
  try{
    await api('sync/'+route,data);
    if(status)status.textContent=t(route==='password-reset-start'?'accountResetRequested':'accountCodeSent');
  }finally{button.disabled=false;form.removeAttribute('aria-busy');}
}

const submitRoutes:Record<string,string>={
  'sync-email-login':'login-email-confirm','sync-email-verify':'email-verify-confirm','sync-email-factor':'email-factor-confirm',
  'sync-password-change':'password-change','sync-recovery':'password-reset','totp':'totp-confirm',
};
export const isAccountForm=(id:string|null)=>Boolean(id&&Object.hasOwn(submitRoutes,id));
export async function submitSecurityForm(form:HTMLFormElement,fields:Record<string,FormDataEntryValue>){
  const route=submitRoutes[form.id];
  if(!route||form.getAttribute('aria-busy')==='true')return '';
  const {repeatPassword,...data}=fields;
  if(repeatPassword!==undefined&&repeatPassword!==data.newPassword)throw Error(t('accountPasswordsDiffer'));
  const button=form.querySelector<HTMLButtonElement>('button[type=submit],button:not([type])');
  document.getElementById('form-error')?.remove();
  form.setAttribute('aria-busy','true');if(button)button.disabled=true;
  try{await api('sync/'+route,data);return route;}
  finally{form.removeAttribute('aria-busy');if(button)button.disabled=false;}
}
