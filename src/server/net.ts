import type { IncomingMessage, ServerResponse } from 'node:http';
import { Problem } from '../shared/contracts.js';
export function json(res:ServerResponse,data:unknown,status=200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data));
}
export async function readBytes(req:IncomingMessage, limit:number, code='attachment_large') {
  if(Number(req.headers['content-length'])>limit)throw new Problem(413,code);
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw new Problem(413,code);chunks.push(chunk);}
  return Buffer.concat(chunks,size);
}
export async function readBody(req:IncomingMessage,limit=6_000_000,limitCode?:string):Promise<Record<string,any>> {
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')) throw new Problem(415,'json_required');
  const bytes=await readBytes(req,limit,limitCode);
  // Accept an optional leading UTF-8 BOM from Windows editors. Invalid byte
  // sequences must not turn into replacement characters in a saved record.
  try { const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); if(!data||Array.isArray(data)||typeof data!=='object') throw Error(); return data; }
  catch { throw new Problem(400,'invalid_input'); }
}
export function failure(e:unknown) {
  if(e instanceof Problem) return {status:e.status,code:e.code,detail:e.message===e.code?'':e.message};
  if(e instanceof Error && ['AbortError','TimeoutError'].includes(e.name)) return {status:408,code:'cancelled',detail:''};
  return {status:500,code:'internal_error',detail:''};
}
