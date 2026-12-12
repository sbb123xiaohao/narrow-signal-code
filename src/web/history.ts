import { t, err } from './i18n.js';
import { date, dialog, E, headers, icon, modal, titlebar ,sessionName} from './ui.js';
import type { HistoryMatch } from '../shared/contracts.js';

function result(value:HistoryMatch) {
  const title=sessionName(value);
  return `<button type="button" class="history-result" data-act="history-open" data-v="${E(value.session+'|'+(value.message??''))}">
    <span class="history-result-heading">${icon(value.attachment?'attach':value.message?'chat':'book',14)} <b>${E(title)}</b><time>${E(date(value.time))}</time></span>
    ${value.attachment?'<span class="history-attachment">'+E(value.attachment)+'</span>':''}
    ${value.snippet?'<span class="history-snippet">'+E(value.snippet)+'</span>':''}</button>`;
}

export function historyDialog() {
  dialog(titlebar(t('historySearch'))+
    `<div class="wide-tool"><form id="history-search"><label class="searchbox">${icon('search')}
      <input type="search" autofocus maxlength="100" name="q" aria-label="${E(t('historyQuery'))}" placeholder="${E(t('historyQuery'))}" autocomplete="off">
    </label><label class="checkrow"><input type="checkbox" name="attachments-only">${E(t('historyAttachmentsOnly'))}</label>
    </form><p id="history-status" class="hint" role="status"></p><div id="history-results"></div></div>`,true);
  const form=document.querySelector<HTMLFormElement>('#history-search')!;
  const field=form.querySelector<HTMLInputElement>('[name=q]')!;
  const attachments=form.querySelector<HTMLInputElement>('[name=attachments-only]')!;
  const status=document.getElementById('history-status')!;
  const list=document.getElementById('history-results')!;
  let timeout:ReturnType<typeof setTimeout>;
  let current:AbortController|undefined;
  async function run() {
    if(!modal.open||!form.isConnected)return;
    const query=field.value.trim();
    if(!query){status.textContent='';list.textContent='';return;}
    const request=new AbortController();
    current?.abort();
    current=request;
    status.textContent=t('historySearching');
    try {
      const scope=attachments.checked?'&scope=attachments':'';
      const reply=await fetch('/api/history/search?q='+encodeURIComponent(query)+scope,{headers:headers(),signal:request.signal});
      const data=await reply.json() as {matches:HistoryMatch[];code?:string;detail?:string};
      if(!reply.ok)throw Error(err(data.code??'invalid_input',data.detail));
      if(current!==request||!modal.open||!form.isConnected)return;
      status.textContent=data.matches.length?'':t('historyEmpty');
      list.innerHTML=data.matches.map(result).join('');
    } catch (e) {
      if(!request.signal.aborted&&current===request&&modal.open&&form.isConnected) {
        status.textContent=e instanceof Error?e.message:t('error');
      }
    }
  }
  field.addEventListener('input',()=>{
    clearTimeout(timeout);current?.abort();list.textContent='';status.textContent='';
    timeout=setTimeout(()=>void run(),180);
  });
  attachments.addEventListener('change',()=>{clearTimeout(timeout);current?.abort();list.textContent='';void run();});
  form.addEventListener('submit',e=>{e.preventDefault();clearTimeout(timeout);void run();});
  field.focus();
}
