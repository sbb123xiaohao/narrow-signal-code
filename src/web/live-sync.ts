import {err,t} from './i18n.js';
import {E,btn,count,date,ib} from './ui.js';
import type {LiveStatus,SharedConversation} from '../shared/live-sync.js';

const stateKey:Record<LiveStatus['state'],string>={
  local:'liveLocal',paused:'livePaused',signin:'liveSignin',pending:'livePending',
  syncing:'liveSyncing',synced:'liveSynced',offline:'liveOffline',error:'error',
};

function statusText(status:LiveStatus) {
  return `<strong>${E(t(stateKey[status.state]))}</strong>
    ${status.lastSynced?'<small>'+E(t('liveChecked'))+' · '+E(date(status.lastSynced))+'</small>':''}
    ${status.error&&status.state==='error'?'<small>'+E(err(status.error))+'</small>':''}`;
}

export function paintLiveStatus(status:LiveStatus) {
  const node=document.getElementById('live-sync-status');
  if(!node)return;
  const content=statusText(status);
  if(node.dataset.status!==content){
    node.innerHTML=content;
    node.dataset.status=content;
  }
}

export function livePanel(connected:boolean,supported:boolean,status:LiveStatus,threads:SharedConversation[],hasSession:boolean) {
  if(!connected&&!status.thread)return '';
  const signed=connected&&supported;
  const statusBlock=hasSession?`<div id="live-sync-status" class="live-sync-status">${statusText(status)}</div>`:'';
  const actions=status.thread?
    (status.enabled?btn('live-toggle',t('livePause'),'','btn','pause'):
      signed?btn('live-toggle',t('liveResume'),'','btn','resume'):'')+
    (signed&&status.enabled&&status.state!=='signin'?btn('live-now',t('liveNow'),'refresh'):'')+
    btn('live-detach',t('liveDetach'),'','textbtn'):
    signed&&hasSession?btn('live-start',t('liveStart'),'sync','btn primary'):'';
  return `<section class="live-sync-panel">
    <h3>${E(t('liveSection'))}</h3>
    <p class="hint">${E(t(connected&&!supported?'liveUpgrade':'liveCopyHelp'))}</p>
    ${statusBlock}<div class="actions">${actions}</div>
    ${signed?`<div class="sectitle subsect"><h3>${E(t('liveShared'))}</h3>${ib('sync-refresh',t('refresh'),'refresh')}</div>
      <div class="backups live-sync-threads">${threads.map(row=>`<div>
        <span><b>${E(row.title)}</b><small>${count(row.count)} ${E(t('liveMessageCount'))} · ${E(date(row.updated))}</small></span>
        ${hasSession?btn('live-open',t('liveOpen'),'','textbtn',row.id):''}${ib('live-remove',t('liveRemove'),'trash',row.id)}</div>`).join('')||
        '<p class="hint">'+E(t('liveEmpty'))+'</p>'}</div>`:''}
  </section>`;
}
