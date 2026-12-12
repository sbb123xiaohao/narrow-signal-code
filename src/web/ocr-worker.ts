import {clipDocumentText} from '../shared/documents.js';

type OcrRequest={bytes:ArrayBuffer;languages:string[]};
type OcrReply={type:'progress';value:number}|{type:'done';text:string;truncated:boolean}|{type:'error'};
const port=self as unknown as {onmessage:((message:MessageEvent<OcrRequest>)=>void)|null;postMessage(data:OcrReply):void};
let engine:ReturnType<typeof initialize>|undefined;

async function initialize(languages:string[]) {
  const base=new URL('/ocr/',self.location.href);
  const {default:library}=await import(new URL('tesseract.esm.min.js',base).href) as {default:typeof import('tesseract.js')};
  return library.createWorker(languages,1,{
    workerPath:new URL('worker.min.js',base).href,corePath:base.href,langPath:base.href,
    workerBlobURL:false,cacheMethod:'none',
    logger:entry=>{if(entry.status==='recognizing text')port.postMessage({type:'progress',value:entry.progress});},
    errorHandler:()=>port.postMessage({type:'error'}),
  });
}

async function recognize({bytes,languages}:OcrRequest) {
  const worker=await (engine??=initialize(languages));
  const {data}=await worker.recognize(new Blob([bytes],{type:'image/png'}));
  const text=data.text.replace(/\0/g,'').replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu,'$1').trim();
  port.postMessage({type:'done',...clipDocumentText(text)});
}

port.onmessage=event=>{void recognize(event.data).catch(()=>port.postMessage({type:'error'}));};
