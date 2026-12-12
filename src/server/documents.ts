import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { Problem } from '../shared/contracts.js';
import type { DocumentKind, DocumentText } from '../shared/documents.js';

const bundledWorker = fileURLToPath(new URL('./document-worker.mjs',import.meta.url));
const unpackedWorker = bundledWorker.replace(/app\.asar[/\\]/, 'app.asar.unpacked'+path.sep);
const workerPath = process.versions.electron && fs.existsSync(unpackedWorker)?unpackedWorker:bundledWorker;
let running=0;

export async function extractDocument(kind: unknown, bytes: Buffer, signal: AbortSignal, allowScannedPdf=false): Promise<DocumentText> {
  if (kind!=='pdf' && kind!=='docx') throw new Problem(415,'document_format');
  const pdfHeader=bytes.subarray(0,1024).includes('%PDF-');
  const wordHeader=bytes.length>=4 && bytes.readUInt32LE(0)===0x04034b50;
  if (kind==='pdf' ? !pdfHeader : !wordHeader) throw new Problem(415,'document_format');
  if (running>=2) throw new Problem(429,'document_busy');
  signal.throwIfAborted();
  running++;
  let worker:Worker|undefined;
  try {
    worker=new Worker(workerPath,{
      workerData:{kind:kind as DocumentKind,bytes:new Uint8Array(bytes),allowScannedPdf},
      execArgv:[],
      resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:32},
    });
    return await new Promise<DocumentText>((resolve,reject)=>{
      const active=worker!;
      const abort=()=>reject(new Problem(408,'cancelled'));
      const timeout=setTimeout(()=>reject(new Problem(408,'document_timeout')),15_000);
      const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener('abort',abort);};
      signal.addEventListener('abort',abort,{once:true});
      active.once('message',(value:{document?:DocumentText;error?:string})=>{
        cleanup();
        if(value.document)resolve(value.document);else reject(new Problem(422,value.error??'document_invalid'));
      });
      active.once('error',(error:NodeJS.ErrnoException)=>{
        cleanup();reject(new Problem(422,error.code==='ERR_WORKER_OUT_OF_MEMORY'?'document_content_large':'document_invalid'));
      });
      active.once('exit',()=>{cleanup();reject(new Problem(422,'document_invalid'));});
      if (signal.aborted) {cleanup();abort();}
    });
  } finally {
    try {await worker?.terminate();} finally {running--;}
  }
}
