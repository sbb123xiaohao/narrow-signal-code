import type { CacheUsage } from './contracts.js';

export function readCache(value:unknown,input:number|null):CacheUsage|undefined {
  if(!value||typeof value!=='object'||input===null)return;
  const {read,write}=value as Partial<CacheUsage>;
  if(typeof read==='number'&&typeof write==='number'&&Number.isSafeInteger(read)&&read>=0&&
      Number.isSafeInteger(write)&&write>=0&&read+write<=input)return {read,write};
}
