import { createSignal } from 'solid-js';
import type { InstalledPlugin } from '../shared/plugins.js';
import { readTitlebar, type TitlebarExtension, type TitlebarItem } from '../shared/titlebar.js';

const key='nuvora.titlebar.grants.v1';
function stored(): Record<string,string> {
  try { const value=JSON.parse(localStorage.getItem(key) || '{}');
    if(value && typeof value==='object' && !Array.isArray(value))return value;
  }catch{}
  return {};
}
const [grants,setGrants]=createSignal(stored());
function save(next:Record<string,string>){localStorage.setItem(key,JSON.stringify(next));setGrants(next);}
const identity=(scope:string,p:InstalledPlugin)=>JSON.stringify([scope,p.manifest.id]);
export function permitted(scope:string,p:InstalledPlugin){return grants()[identity(scope,p)]===p.revision;}
export function authorize(scope:string,p:InstalledPlugin,allowed:boolean){
  if(!p.enabled || !p.manifest.titlebar)return;
  const next={...grants()},id=identity(scope,p);
  if(allowed)next[id]=p.revision;else delete next[id];
  save(next);
}
export function resetTitlebar(scope:string){
  const next={...grants()};
  for(const key of Object.keys(next)){
    try {if(JSON.parse(key)[0]===scope)delete next[key];}catch{delete next[key];}
  }
  save(next);
}
export function contributions(scope:string,plugins:InstalledPlugin[],theme:string,dark:boolean){
  const items:TitlebarItem[]=[];
  const style:NonNullable<TitlebarExtension['style']>={};
  try{
    for(const p of [...plugins].sort((a,b)=>a.manifest.id.localeCompare(b.manifest.id))){
      if(!p.enabled || !p.manifest.titlebar || !permitted(scope,p) || (p.manifest.theme && p.manifest.id!==theme))continue;
      const ext=readTitlebar(p.manifest.titlebar);
      items.push(...ext.items.filter(item=>!item.hidden));
      Object.assign(style,ext.style,dark?ext.darkStyle:undefined);
    }
    return {items:items.sort((a,b)=>(a.order??0)-(b.order??0)),style};
  }catch{return {items:[],style:{}};}
}
