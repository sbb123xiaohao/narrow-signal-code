import {err,lang,t} from './i18n.js';
import {btn,E,ib,modal,opts} from './ui.js';
import {documentTextLimit,selectedPdfText} from '../shared/documents.js';
import type {PdfText} from '../shared/documents.js';
import {canvasBytes,localOcr,ocrLanguageFor,ocrLanguages} from './ocr.js';
import type {Recognition} from './ocr.js';
import {localPdf} from './pdf-render.js';

export interface PdfDraft {
  file:File;
  info:Omit<PdfText,'text'>;
  selection:Set<number>;
  recognized:Map<number,Recognition>;
  page:number;
  original:boolean;
}

export function pdfDraft(file:File,info:Omit<PdfText,'text'>):PdfDraft {
  const selection=new Set(info.pageTexts.filter(page=>page.text).map(page=>page.number));
  return {file,info,selection,recognized:new Map(),page:1,original:!selection.size};
}

export function pdfPanel(pdf:PdfDraft){
  return `<div class="pdf-review-toolbar"><div class="actions">
    ${ib('pdf-preview-prev',t('pdfPrevPage'),'arrow','','iconbtn pdf-prev')}
    <label class="field"><span>${E(t('pdfPage'))}</span><select id="pdf-preview-page">
      ${opts(pdf.info.pageTexts.map(page=>[String(page.number),t('pdfPage')+' '+page.number]),String(pdf.page))}
    </select></label>${ib('pdf-preview-next',t('pdfNextPage'),'arrow')}
    <label class="checkrow"><input id="pdf-preview-include" type="checkbox">${E(t('pdfIncludePage'))}</label></div>
    <div class="actions">${btn('pdf-preview-only',t('pdfOnlyPage'))}${btn('pdf-preview-all',t('pdfAllPages'))}
      <span class="attachment-selection" role="status" id="pdf-send-count"></span></div></div>
    <div class="actions pdf-preview-mode">
      <button type="button" class="btn" id="pdf-show-original">${E(t('pdfOriginal'))}</button>
      <button type="button" class="btn" id="pdf-show-text">${E(t('pdfText'))}</button></div>
    <section class="pdf-original" id="pdf-original" hidden><p role="status" class="hint" id="pdf-preview-status"></p><div id="pdf-canvas"></div></section>
    <div id="pdf-text-view"><pre class="attachment-preview" tabindex="0"></pre>
      <label id="pdf-ocr-editor" class="field" hidden><span>${E(t('ocrText'))}</span><textarea rows="8" maxlength="${documentTextLimit}" spellcheck="false"></textarea></label>
      <p class="hint" id="pdf-ocr-limit" hidden>${E(t('attachmentTruncated'))}</p></div>
    <div class="actions attachment-ocr-toolbar"><label class="field"><span>${E(t('ocrLanguages'))}</span>
      <select id="pdf-ocr-language">${opts(ocrLanguages.map(([id,key])=>[id,t(key)]),ocrLanguageFor(lang()))}</select></label>
      ${btn('pdf-ocr-page',t('pdfOcrPage'))}${btn('pdf-ocr-batch',t('pdfOcrBatch'))}${btn('pdf-ocr-cancel',t('cancel'))}</div>
    <progress id="pdf-ocr-progress" aria-label="${E(t('ocrReading'))}" hidden></progress>
    <p class="hint" id="pdf-ocr-status" role="status"></p>`;
}

const encoder=new TextEncoder();

export function bindPdf(view:HTMLElement,pdf:PdfDraft,changed:(text:string)=>void){
  const byId=<T extends HTMLElement>(id:string)=>view.querySelector<T>('#'+id)!;
  const action=(name:string)=>view.querySelector<HTMLButtonElement>('[data-act='+name+']')!;
  const select=byId<HTMLSelectElement>('pdf-preview-page'),checked=byId<HTMLInputElement>('pdf-preview-include');
  const previous=action('pdf-preview-prev'),next=action('pdf-preview-next'),only=action('pdf-preview-only'),allPages=action('pdf-preview-all');
  const original=byId('pdf-original'),textView=byId('pdf-text-view');
  const showOriginal=byId<HTMLButtonElement>('pdf-show-original'),showText=byId<HTMLButtonElement>('pdf-show-text');
  const container=byId('pdf-canvas'),previewStatus=byId('pdf-preview-status');
  const editor=byId('pdf-ocr-editor'),field=editor.querySelector('textarea')!,plain=textView.querySelector('pre')!;
  const truncated=byId('pdf-ocr-limit'),count=byId('pdf-send-count');
  const language=byId<HTMLSelectElement>('pdf-ocr-language'),status=byId('pdf-ocr-status'),progress=byId<HTMLProgressElement>('pdf-ocr-progress');
  const recognizePage=action('pdf-ocr-page'),recognizeBatch=action('pdf-ocr-batch'),cancel=action('pdf-ocr-cancel');
  const render=localPdf(pdf.file),source=pdf.info.pageTexts;
  let painting:AbortController|undefined,job:AbortController|undefined;
  const current=()=>source[select.selectedIndex];
  const textFor=(number:number)=>pdf.recognized.get(number)?.text??source[number-1].text;
  const selectedText=()=>selectedPdfText(source.map(page=>({number:page.number,text:textFor(page.number)})),pdf.selection);
  let selectionTooLarge=encoder.encode(selectedText()).length>documentTextLimit;
  const available=()=>source.filter(page=>textFor(page.number).trim());
  const pending=()=>source.filter(page=>!page.text&&!textFor(page.number).trim());

  function controls(){
    const page=current();
    const active=pdf.selection.has(page.number),hasText=Boolean(textFor(page.number).trim());
    checked.checked=active;checked.disabled=!hasText||active&&pdf.selection.size===1;
    only.disabled=!hasText;
    const ready=available().length;
    allPages.disabled=!ready;
    previous.disabled=select.selectedIndex===0;
    next.disabled=select.selectedIndex===source.length-1;
    const batch=pending().length;
    count.textContent=t('pdfSendPages')+' '+pdf.selection.size+' / '+ready;
    if(!pdf.selection.size)count.textContent+=' · '+t('pdfNeedsText');
    if(selectionTooLarge)count.textContent+=' · '+err('pdf_selected_large');
    recognizePage.disabled=Boolean(job)||Boolean(page.text);
    recognizeBatch.disabled=Boolean(job)||!batch;
    recognizeBatch.querySelector('span')!.textContent=t('pdfOcrBatch')+' ('+batch+')';
    language.disabled=Boolean(job);cancel.hidden=!job;field.disabled=Boolean(job);
  }

  function update(){
    const text=selectedText();
    selectionTooLarge=encoder.encode(text).length>documentTextLimit;
    controls();
    changed(text);
  }

  function textPanel(){
    const page=current(),recognized=pdf.recognized.get(page.number);
    editor.hidden=!recognized;
    field.value=recognized?.text??'';
    truncated.hidden=!recognized?.truncated;
    plain.hidden=Boolean(recognized);
    plain.textContent=page.text||t('pdfEmptyPage');
    plain.scrollTop=0;
  }

  async function paintPage(){
    painting?.abort();
    if(!pdf.original)return;
    const request=new AbortController();painting=request;
    const page=current().number;
    container.replaceChildren();previewStatus.textContent=t('pdfRendering');
    try{
      const canvas=await render.render(page,false,request.signal);
      if(!view.isConnected||request.signal.aborted)return;
      canvas.setAttribute('role','img');canvas.setAttribute('aria-label',t('pdfPage')+' '+page);
      canvas.dataset.page=String(page);
      container.replaceChildren(canvas);previewStatus.textContent='';
    }catch{if(!request.signal.aborted)previewStatus.textContent=err('pdf_render_failed');}
  }

  function show(){
    pdf.page=current().number;
    original.hidden=!pdf.original;textView.hidden=pdf.original;
    showOriginal.setAttribute('aria-pressed',String(pdf.original));
    showText.setAttribute('aria-pressed',String(!pdf.original));
    textPanel();controls();void paintPage();
  }

  async function scan(numbers:number[]){
    if(job||!numbers.length)return;
    const attempt=new AbortController();job=attempt;
    let reader:ReturnType<typeof localOcr>|undefined,recognized=0,failed=0;
    progress.hidden=false;progress.max=numbers.length;progress.value=0;controls();
    try{
      for(const [offset,number] of numbers.entries()){
        attempt.signal.throwIfAborted();
        status.textContent=t('ocrReading')+' · '+t('pdfPage')+' '+number+' · '+(offset+1)+' / '+numbers.length;
        let bytes:ArrayBuffer;
        try{
          const canvas=await render.render(number,true,attempt.signal);
          try{bytes=await canvasBytes(canvas);}finally{canvas.width=1;canvas.height=1;}
        }catch{
          attempt.signal.throwIfAborted();failed++;progress.value=offset+1;continue;
        }
        reader??=localOcr(language.value,attempt.signal);
        const result=await reader.recognize(bytes,fraction=>{progress.value=offset+fraction;});
        attempt.signal.throwIfAborted();
        if(!view.isConnected)return;
        if(result.text||!pdf.recognized.has(number))pdf.recognized.set(number,result);
        if(result.text)recognized++;
        if(current().number===number)textPanel();
        update();progress.value=offset+1;
      }
      status.textContent=t('pdfOcrFound')+' '+recognized+' / '+numbers.length+(failed?' · '+t('pdfOcrSkipped')+' '+failed:'');
      if(numbers.length===1&&!failed&&current().number===numbers[0]){pdf.original=false;show();}
    }catch(error){
      status.textContent=attempt.signal.aborted?t('ocrCanceled'):error instanceof Error?error.message:err('ocr_failed');
    }finally{reader?.close();job=undefined;progress.hidden=true;controls();}
  }

  select.addEventListener('change',show);
  previous.addEventListener('click',()=>{select.selectedIndex--;show();});
  next.addEventListener('click',()=>{select.selectedIndex++;show();});
  showOriginal.addEventListener('click',()=>{pdf.original=true;show();});
  showText.addEventListener('click',()=>{pdf.original=false;show();});
  checked.addEventListener('change',()=>{
    if(checked.checked)pdf.selection.add(current().number);else pdf.selection.delete(current().number);
    update();
  });
  only.addEventListener('click',()=>{pdf.selection.clear();pdf.selection.add(current().number);update();});
  allPages.addEventListener('click',()=>{for(const page of available())pdf.selection.add(page.number);update();});
  field.addEventListener('input',()=>{
    const number=current().number,recognized=pdf.recognized.get(number)!;
    recognized.text=field.value;
    if(!field.value.trim())pdf.selection.delete(number);
    update();
  });
  recognizePage.addEventListener('click',()=>void scan([current().number]));
  recognizeBatch.addEventListener('click',()=>void scan(pending().map(page=>page.number)));
  cancel.addEventListener('click',()=>job?.abort());
  modal.addEventListener('close',()=>{painting?.abort();job?.abort();render.close();},{once:true});
  show();
}
