import { err, lang, t } from './i18n.js';
import { btn, dialog, E, headers, modal, opts, size, titlebar } from './ui.js';
import type { DocumentPart } from '../shared/contracts.js';
import { isPlainText } from '../shared/contracts.js';
import { matchesRaster } from '../shared/customization.js';
import { documentLimit, documentTextLimit } from '../shared/documents.js';
import type { DocumentKind, DocumentText, WordParagraph, WordText } from '../shared/documents.js';
import {ocrLanguageFor,ocrLanguages,recognizeImage} from './ocr.js';
import {bindPdf,pdfDraft,pdfPanel} from './pdf-preview.js';
import type {PdfDraft} from './pdf-preview.js';
import {bindWordLayout,wordLayoutPanel} from './word-layout.js';

export const attachmentTypes='image/png,image/jpeg,image/webp,image/gif,text/*,.pdf,.docx,.md,.csv,.json,.ts,.tsx,.js,.py,.yaml,.toml,.xml,.log,.rs,.go,.cpp,.html,.css';
type WordPreview=Omit<WordText,'text'>;
export type DraftAttachment=DocumentPart&{
  size:number;document?:WordPreview;pdf?:PdfDraft;wordFile?:File;
  ocr?:{text:string;sendText:boolean;truncated:boolean};
};
const imageType=/^image\/(png|jpeg|webp|gif)$/;
const encoder=new TextEncoder();

async function extract(file:File,kind:DocumentKind):Promise<DraftAttachment> {
  if(file.size>documentLimit)throw Error(err('document_large'));
  const res=await fetch('/api/document?kind='+kind+(kind==='pdf'?'&allowScan=1':''),{
    method:'POST',headers:{...headers(),'Content-Type':'application/octet-stream'},body:file,
  });
  const reply=await res.json() as DocumentText&{code?:string;detail?:string};
  if(!res.ok)throw Error(err(reply.code??'document_invalid',reply.detail));
  const {text,code,detail,...document}=reply;
  return {name:file.name,type:'text',data:text,size:file.size,
    ...(document.kind==='pdf'?{pdf:pdfDraft(file,document)}:{document,wordFile:file})};
}

async function readAttachment(file:File):Promise<DraftAttachment> {
  if(file.name.length>200||!file.name.trim()||!isPlainText(file.name))throw Error(err('invalid_attachment'));
  if(/\.pdf$/i.test(file.name))return extract(file,'pdf');
  if(/\.docx$/i.test(file.name))return extract(file,'docx');
  if(/\.doc$/i.test(file.name))throw Error(err('document_format'));
  const imageExt=/\.(png|jpe?g|webp|gif)$/i.exec(file.name)?.[1].toLowerCase();
  const mime=imageExt && (!file.type || file.type==='application/octet-stream')
    ? 'image/'+(imageExt==='jpg'?'jpeg':imageExt) : file.type;
  if(imageType.test(mime)){
    if(file.size>2_097_152)throw Error(err('attachment_large'));
    if(!matchesRaster(mime,new Uint8Array(await file.slice(0,12).arrayBuffer())))throw Error(err('invalid_attachment'));
    const data=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(Error(err('invalid_attachment')));
      reader.readAsDataURL(file);
    });
    return {name:file.name,type:'image',mime,data,size:file.size};
  }
  if(file.size>documentTextLimit)throw Error(err('attachment_large'));
  try {
    const data=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    if(data.includes('\0'))throw Error();
    return {name:file.name,type:'text',data,size:file.size};
  } catch {throw Error(err('invalid_attachment'));}
}

export async function readAttachments(files:File[],existing:DraftAttachment[]) {
  if(files.length+existing.length>6)throw Error(t('limit')+' · 6');
  const added:DraftAttachment[]=[];
  for(const file of files)added.push(await readAttachment(file));
  outgoingAttachments([...existing,...added],true);
  return added;
}

export function attachmentSelection(item?: DraftAttachment) {
  if (item?.ocr?.sendText) return item.ocr.text.trim() ? t('ocrSendText') : err('ocr_empty');
  if (!item?.pdf) return '';
  const selected = item.pdf.selection.size;
  return selected ? t('pdfSendPages')+' '+selected : t('pdfNeedsText');
}

export function outgoingAttachments(items:DraftAttachment[],allowUnpreparedPdf=false):DocumentPart[] {
  let bytes=0;
  return items.map(({name,type,mime,data,ocr,size,pdf})=>{
    if(type==='image'&&!ocr?.sendText){
      bytes+=size;
      if(bytes>4_194_304)throw Error(err('attachment_large'));
      return {name,type,mime,data};
    }
    const text=type==='image'?ocr!.text:data;
    if(type==='image'&&!text.trim())throw Error(err('ocr_empty'));
    if(pdf&&!text.trim()&&!allowUnpreparedPdf)throw Error(err('pdf_pages_required'));
    const length=encoder.encode(text).length;
    if(pdf&&length>documentTextLimit)throw Error(err('pdf_selected_large'));
    bytes+=length;
    if(length>documentTextLimit||bytes>4_194_304||text.includes('\0'))throw Error(err('attachment_large'));
    return {name,type:'text',data:text};
  });
}

const plainPreview=(text:string)=>`<pre class="attachment-preview" tabindex="0">${E(text)}</pre>`;

function wordParagraph(block:WordParagraph){
  const tag=Number.isInteger(block.heading)&&block.heading!>=1&&block.heading!<=6?'h'+block.heading:'p';
  const places={
    'margin-top':block.before,'margin-bottom':block.after,'text-indent':block.indent,
  };
  const style=Object.entries(places).flatMap(([name,value])=>typeof value==='number'&&value>=0&&value<=120?[name+':'+value+'pt']:[]);
  if(['left','center','right','justify'].includes(block.align??''))style.push('text-align:'+block.align);
  const body=block.runs?.map(run=>{
    const properties=[];
    if(run.size&&run.size>=6&&run.size<=72)properties.push('font-size:'+run.size+'pt');
    if(run.color&&/^[a-f0-9]{6}$/i.test(run.color))properties.push('color:#'+run.color);
    let text=E(run.text);
    if(run.underline)text='<u>'+text+'</u>';
    if(run.italic)text='<em>'+text+'</em>';
    if(run.bold)text='<strong>'+text+'</strong>';
    return properties.length?'<span style="'+properties.join(';')+'">'+text+'</span>':text;
  }).join('')??E(block.text);
  return `<${tag}${block.pageBefore?' class="word-page-break"':''}${style.length?` style="${style.join(';')}"`:''}>${body}</${tag}>`;
}

function wordPanel(info:WordPreview,text:string){
  if(!info.blocks.length)return plainPreview(text);
  const body=info.blocks.map(block=>block.type==='paragraph'?wordParagraph(block):
    `<div class="word-table-scroll" tabindex="0" aria-label="${E(t('wordTable'))}"><table><tbody>${block.rows.map(row=>
      '<tr>'+row.map(cell=>`<td colspan="${cell.columns}">${E(cell.text)}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`).join('');
  return `${info.previewTruncated?`<p class="hint">${E(t('wordPreviewLimited'))}</p>`:''}
    <div id="word-preview" class="attachment-preview word-preview" tabindex="0">${body}</div>
    <details class="word-send"><summary>${E(t('docSendText'))}</summary>${plainPreview(text)}</details>`;
}

function imagePanel(item:DraftAttachment){
  const language=ocrLanguageFor(lang());
  return `<img class="attachment-image" src="data:${E(item.mime)};base64,${E(item.data)}" alt="${E(item.name)}">
    <div class="actions attachment-ocr-toolbar"><label class="field"><span>${E(t('ocrLanguages'))}</span>
      <select id="attachment-ocr-language">${opts(ocrLanguages.map(([id,key])=>[id,t(key)]),language)}</select></label>
      ${btn('attachment-ocr',t('ocrRead'),'search')}${btn('attachment-ocr-cancel',t('cancel'))}</div>
    <progress id="attachment-ocr-progress" max="1" aria-label="${E(t('ocrReading'))}" hidden></progress>
    <p id="attachment-ocr-status" class="hint" role="status"></p>
    <section id="attachment-ocr-result" ${item.ocr?'':'hidden'}>
      <label class="field"><span>${E(t('ocrText'))}</span><textarea rows="7" maxlength="${documentTextLimit}" spellcheck="false">${E(item.ocr?.text)}</textarea></label>
      <label class="checkrow"><input type="checkbox" ${item.ocr?.sendText?'checked':''}>${E(t('ocrSendText'))}</label></section>`;
}

function bindImage(view:HTMLElement,item:DraftAttachment,changed:()=>void){
  const image=view.querySelector('img')!;
  const language=view.querySelector<HTMLSelectElement>('#attachment-ocr-language')!;
  const start=view.querySelector<HTMLButtonElement>('[data-act=attachment-ocr]')!;
  const cancel=view.querySelector<HTMLButtonElement>('[data-act=attachment-ocr-cancel]')!;
  const result=view.querySelector<HTMLElement>('#attachment-ocr-result')!;
  const status=view.querySelector<HTMLElement>('#attachment-ocr-status')!;
  const progress=view.querySelector<HTMLProgressElement>('progress')!;
  const text=result.querySelector('textarea')!,use=result.querySelector('input')!;
  let job:AbortController|undefined;
  cancel.hidden=true;
  if(item.ocr?.truncated)status.textContent=t('attachmentTruncated');
  text.addEventListener('input',()=>{
    if(!item.ocr)return;
    const wasEmpty=!item.ocr.text.trim();
    item.ocr.text=text.value;
    const isEmpty=!text.value.trim();
    if(item.ocr.sendText && wasEmpty!==isEmpty)changed();
  });
  use.addEventListener('change',()=>{if(item.ocr){item.ocr.sendText=use.checked;changed();}});
  cancel.addEventListener('click',()=>job?.abort());
  modal.addEventListener('close',()=>job?.abort(),{once:true});
  start.addEventListener('click',async()=>{
    const attempt=new AbortController();job=attempt;
    start.disabled=true;cancel.hidden=false;language.disabled=true;text.disabled=true;use.disabled=true;
    progress.hidden=false;progress.removeAttribute('value');status.textContent=t('ocrReading');
    try{
      const recognized=await recognizeImage(image,language.value,attempt.signal,value=>{progress.value=value;});
      if(!view.isConnected||!modal.open||attempt.signal.aborted)return;
      if(!recognized.text){status.textContent=err('ocr_empty');return;}
      item.ocr={...recognized,sendText:item.ocr?.sendText??false};
      text.value=recognized.text;use.checked=item.ocr.sendText;result.hidden=false;
      status.textContent=recognized.truncated?t('attachmentTruncated'):'';
      changed();
    }catch(error){status.textContent=attempt.signal.aborted?t('ocrCanceled'):error instanceof Error?error.message:err('ocr_failed');}
    finally{job=undefined;start.disabled=false;cancel.hidden=true;language.disabled=false;text.disabled=false;use.disabled=false;progress.hidden=true;}
  });
}

export function previewAttachment(item:DraftAttachment,changed:()=>void) {
  const info=item.pdf?.info??item.document;
  const pages=info?.pages!=null?' · '+t('pdfReadPages')+' '+info.readPages+' / '+info.pages:'';
  const preview=item.type==='image'?imagePanel(item):item.pdf?pdfPanel(item.pdf):item.document?wordPanel(item.document,item.data):plainPreview(item.data);
  dialog(titlebar(t('attachmentPreview'))+`<div class="wide-tool" id="attachment-review"><div class="attachment-preview-meta"><h3>${E(item.name)}</h3>
    <span>${E(size(item.size)+(info?' · '+info.kind.toUpperCase():'')+pages)}</span></div>
    ${item.wordFile?wordLayoutPanel():''}${info?.truncated?'<p class="hint">'+E(t('attachmentTruncated'))+'</p>':''}${preview}</div>`,true);
  const view=document.getElementById('attachment-review')!;
  if(item.pdf)bindPdf(view,item.pdf,text=>{item.data=text;changed();});
  if(item.wordFile)bindWordLayout(view,item.wordFile);
  if(item.type==='image')bindImage(view,item,changed);
}
