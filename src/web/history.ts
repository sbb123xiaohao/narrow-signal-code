import { t } from './i18n.js';
import { api, dialog, E, icon, titlebar, toast } from './ui.js';
import type { DocumentPart } from '../shared/contracts.js';
import { indexHistory } from '../shared/history-match.js';

function textPreview(body:HTMLElement,item:DocumentPart,query:string,signal:AbortSignal) {
  const navigation=(label:string)=>`<button type="button" class="icon-button" title="${E(label)}" aria-label="${E(label)}">${icon('down',16)}</button>`;
  body.innerHTML=`<div class="source-find">${icon('search',15)}
    <input type="search" maxlength="160" placeholder="${E(t('sourceSearch'))}" aria-label="${E(t('sourceSearch'))}">
    <small role="status"></small>${navigation(t('sourcePrevious'))}${navigation(t('sourceNext'))}</div>
    <pre class="document-preview" tabindex="0"></pre><button type="button" class="btn">${E(t('copy'))}</button>`;
  const field=body.querySelector('input')!;
  const [previous,next,copy]=body.querySelectorAll('button');
  const status=body.querySelector('small')!;
  const preview=body.querySelector('pre')!;
  preview.setAttribute('aria-label',item.name);
  field.value=query;
  const find=indexHistory(item.data);
  let matches=find(query),position=0;
  function paint(){
    const hit=matches.at(position);
    status.textContent=field.value ? (hit?position+1:0)+'/'+matches.length : '';
    previous.disabled=next.disabled=!hit;
    if(!hit){preview.textContent=item.data;return;}
    const marker=document.createElement('mark');
    marker.textContent=item.data.slice(hit.start,hit.end);
    preview.replaceChildren(item.data.slice(0,hit.start),marker,item.data.slice(hit.end));
    requestAnimationFrame(()=>{if(marker.isConnected)marker.scrollIntoView({block:'center'});});
  }
  function search(){
    matches=find(field.value);
    position=0;
    paint();
  }
  function step(delta:number){
    if(!matches.length)return;
    position=(position+delta+matches.length)%matches.length;
    paint();
  }
  previous.onclick=()=>step(-1);
  next.onclick=()=>step(1);
  field.oninput=search;
  body.closest('dialog')?.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
      event.preventDefault();
      field.focus();
      field.select();
    }else if(event.target===field && event.key==='Enter'){
      event.preventDefault();
      step(event.shiftKey?-1:1);
    }else if(event.target===field && event.key==='Escape' && field.value){
      event.preventDefault();
      field.value='';
      search();
    }
  },{signal});
  copy.onclick=async()=>{
    try {await navigator.clipboard.writeText(item.data);toast(t('copied'));}
    catch {toast(t('copyFailed'));}
  };
  paint();
}

// Open the stored message part without putting it back into the composer.
export function sentAttachment(session:string,message:string,part:number,name:string,query='') {
  const params=new URLSearchParams({session,message,part:String(part)});
  dialog(titlebar(t('sentAttachment'))+
    '<div class="wide-tool sent-attachment"><h3><bdi>'+E(name)+'</bdi></h3><div class="sent-content" aria-busy="true">'+
    '<p class="hint" role="status">'+E(t('loading'))+'</p></div></div>',true,content=>{
    const body=content.querySelector<HTMLElement>('.sent-content')!;
    const request=new AbortController();
    void api<DocumentPart>('history/attachment?'+params,undefined,undefined,request.signal).then(item=>{
      if(request.signal.aborted)return;
      body.replaceChildren();
      if(item.type==='image'){
        if(!['image/png','image/jpeg','image/webp','image/gif'].includes(item.mime??''))throw Error(t('error'));
        const image=document.createElement('img');
        image.className='attachment-image';
        image.alt=item.name;
        image.onerror=()=>{body.textContent=t('error');};
        image.src='data:'+item.mime+';base64,'+item.data;
        body.append(image);
        return;
      }
      textPreview(body,item,query,request.signal);
    }).catch(error=>{
      if(request.signal.aborted)return;
      const retry=document.createElement('button');
      retry.type='button';
      retry.className='btn';
      retry.textContent=t('retry');
      retry.onclick=()=>sentAttachment(session,message,part,name,query);
      const feedback=document.createElement('p');
      feedback.setAttribute('role','alert');
      feedback.textContent=error instanceof Error?error.message:t('error');
      body.replaceChildren(feedback,retry);
    }).finally(()=>{body.setAttribute('aria-busy','false');});
    return ()=>{request.abort();body.replaceChildren();};
  });
}
