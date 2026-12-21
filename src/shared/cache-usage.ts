import type { CacheUsage } from './contracts.js';

export function cacheHitRate(read:number,input:number|null,locale:string) {
  if (!input || !Number.isFinite(input) || !Number.isFinite(read) || input<0 || read<0 || read>input) return '';
  const format=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:1});
  return read>0 && read/input<0.001 ? '<'+format.format(0.001) : format.format(read/input);
}

export function readCache(value:unknown,input:number|null):CacheUsage|undefined {
  if(!value||typeof value!=='object'||input===null)return;
  const {read,write}=value as Partial<CacheUsage>;
  if(typeof read==='number'&&typeof write==='number'&&Number.isSafeInteger(read)&&read>=0&&
      Number.isSafeInteger(write)&&write>=0&&read+write<=input)return {read,write};
}
