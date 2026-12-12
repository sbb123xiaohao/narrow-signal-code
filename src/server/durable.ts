import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function syncFile(file:string) {
  const fd=fs.openSync(file,'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function syncDirectory(dir:string) {
  // Node cannot open directory handles for flushing on Windows.
  if(process.platform==='win32')return;
  const fd=fs.openSync(dir,'r');
  try { fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

export function durableJson(file:string, value:unknown) {
  const dir=path.dirname(file);
  fs.mkdirSync(dir,{mode:0o700,recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true});
    fs.renameSync(temp,file);
    syncDirectory(dir);
  }finally{fs.rmSync(temp,{force:true});}
}

export function fileDigest(file:string) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile())throw Error('Expected a regular file.');
  const fd=fs.openSync(file,'r');
  const chunk=Buffer.allocUnsafe(64*1024);
  const hash=createHash('sha256');
  let size=0;
  try{
    for(;;){
      const read=fs.readSync(fd,chunk,0,chunk.length,null);
      if(!read)break;
      size+=read;
      hash.update(chunk.subarray(0,read));
    }
  }finally{fs.closeSync(fd);}
  if(size!==stat.size)throw Error('File changed while checking its contents.');
  return {size,sha256:hash.digest('hex')};
}
