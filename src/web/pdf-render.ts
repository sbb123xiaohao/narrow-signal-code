import type {PDFDocumentLoadingTask} from 'pdfjs-dist';

export function localPdf(file:File){
  let task:PDFDocumentLoadingTask|undefined;
  let closed=false;
  let opening:ReturnType<typeof open>|undefined;

  async function open(){
    const base=new URL('/pdf-assets/',location.href);
    const [pdf,bytes]=await Promise.all([
      import(new URL('pdf.min.mjs',base).href) as Promise<typeof import('pdfjs-dist')>,file.arrayBuffer(),
    ]);
    if(closed)throw new DOMException('PDF closed','AbortError');
    pdf.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',base).href;
    task=pdf.getDocument({
      data:new Uint8Array(bytes),enableXfa:false,verbosity:0,stopAtErrors:true,useWorkerFetch:true,
      cMapUrl:new URL('cmaps/',base).href,standardFontDataUrl:new URL('standard_fonts/',base).href,
      iccUrl:new URL('iccs/',base).href,wasmUrl:new URL('wasm/',base).href,
      maxImageSize:50_000_000,canvasMaxAreaInBytes:64*1024*1024,
    });
    return {document:await task.promise,annotations:pdf.AnnotationMode.ENABLE};
  }

  async function render(number:number,forOcr:boolean,signal:AbortSignal){
    signal.throwIfAborted();
    const {document:pdf,annotations}=await (opening??=open());
    signal.throwIfAborted();
    const page=await pdf.getPage(number);
    try{
      signal.throwIfAborted();
      const {width,height}=page.getViewport({scale:1});
      if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw Error('Invalid PDF page dimensions');
      const longSide=forOcr?2_600:1_500,pixels=forOcr?4_000_000:2_000_000;
      const scale=Math.min(longSide/Math.max(width,height),Math.sqrt(pixels/(width*height)));
      const viewport=page.getViewport({scale});
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.ceil(viewport.width));
      canvas.height=Math.max(1,Math.ceil(viewport.height));
      const painting=page.render({canvas,viewport,annotationMode:annotations,background:'#fff'});
      const cancel=()=>painting.cancel();
      signal.addEventListener('abort',cancel,{once:true});
      try{await painting.promise;signal.throwIfAborted();return canvas;}
      finally{signal.removeEventListener('abort',cancel);}
    }finally{page.cleanup();}
  }

  function close(){
    closed=true;
    void task?.destroy().catch(()=>{});
  }

  const pageCount=async()=> (await (opening??=open())).document.numPages;
  return {render,close,pageCount};
}
