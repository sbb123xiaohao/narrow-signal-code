import {err} from './i18n.js';

export const ocrLanguages=[['eng','ocrEnglish'],['chi_sim+eng','ocrSimplified'],['chi_tra+eng','ocrTraditional']] as const;
export const ocrLanguageFor=(locale:string)=>locale==='zh-CN'?'chi_sim+eng':locale==='zh-TW'?'chi_tra+eng':'eng';
export type Recognition={text:string;truncated:boolean};

async function imageBytes(image:HTMLImageElement) {
  await image.decode().catch(()=>{throw Error(err('ocr_image'));});
  const {naturalWidth:width,naturalHeight:height}=image;
  if(!width||!height)throw Error(err('ocr_image'));
  const scale=Math.min(1,2_600/Math.max(width,height),Math.sqrt(4_000_000/(width*height)));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(width*scale));
  canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error(err('ocr_image'));
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return canvasBytes(canvas);
}

export async function canvasBytes(canvas:HTMLCanvasElement){
  const blob=await new Promise<Blob>((resolve,reject)=>{
    canvas.toBlob(value=>value?resolve(value):reject(Error(err('ocr_image'))),'image/png');
  });
  return blob.arrayBuffer();
}

export function localOcr(language:string,signal:AbortSignal){
  if(!ocrLanguages.some(([id])=>id===language))throw Error(err('invalid_input'));
  signal.throwIfAborted();
  const worker=new Worker('/app/ocr-worker.js',{type:'module'});
  let closed=false;
  function close(){
    if(closed)return;
    closed=true;worker.terminate();
  }
  async function recognize(bytes:ArrayBuffer,progress:(ratio:number)=>void){
    signal.throwIfAborted();
    if(closed)throw Error(err('ocr_failed'));
    return await new Promise<Recognition>((resolve,reject)=>{
      const abort=()=>fail(signal.reason);
      const timer=setTimeout(()=>fail(Error(err('ocr_timeout'))),45_000);
      const settled=(callback:()=>void)=>{
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        worker.onmessage=null;worker.onerror=null;callback();
      };
      const fail=(reason:unknown)=>settled(()=>{close();reject(reason);});
      signal.addEventListener('abort',abort,{once:true});
      worker.onmessage=({data})=>{
        if(data.type==='progress'){progress(data.value);return;}
        if(data.type==='done')settled(()=>resolve({text:String(data.text),truncated:Boolean(data.truncated)}));
        else fail(Error(err('ocr_failed')));
      };
      worker.onerror=()=>fail(Error(err('ocr_failed')));
      worker.postMessage({bytes,languages:language.split('+')},[bytes]);
    });
  }
  return {recognize,close};
}

export async function recognizeImage(image:HTMLImageElement,language:string,signal:AbortSignal,progress:(ratio:number)=>void) {
  const bytes=await imageBytes(image);
  const reader=localOcr(language,signal);
  try{return await reader.recognize(bytes,progress);}
  finally{reader.close();}
}
