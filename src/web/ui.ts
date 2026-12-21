import {err,lang,t} from './i18n.js';
import {coreFromLocation} from '../shared/core-routing.js';
import {activeDialog,focusDialog,showDialog} from './modal-focus.js';
import {fitSelects} from './select-content.js';
export const E=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const paths:Record<string,string>={
 play:'M7 4 20 12 7 20z',display:'M3 4h18v13H3zM8 21h8m-4-4v4',
 bell:'M5 17h14l-1.5-3V9a5.5 5.5 0 0 0-11 0v5L5 17ZM10 20a2.5 2.5 0 0 0 4 0',
 power:'M12 2v9M6 5a9 9 0 1 0 12 0',
 shield:'M12 3 4 6v6c0 4 4 8 8 10 4-2 8-6 8-10V6zM9 12l2 2 4-5',
 blocks:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 picture:'M3 4h18v16H3zM3 17l5-5 4 4 3-3 6 6M16 8h.01',
 speaker:'M3 9h4l5-4v14l-5-4H3zM16 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12',
 motion:'M3 8h4m-5 4h4m-3 4h4m3-4a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
 appearance:'M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
 lang:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3a16 16 0 0 1 0 18m0-18a16 16 0 0 0 0 18',
 plus:'M12 5v14M5 12h14',minus:'M5 12h14',work:'M3 4h18v16H3zM3 9h18M9 9v11',
 folder:'M3 7V5h6l2 2h10v12H3z',files:'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5',
 chat:'M4 4h16v12H9l-5 4z',keyboard:'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 9h.01M11 9h.01M15 9h.01M17 13h.01M7 13h.01M9 15h6',sliders:'M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m6 4v6',
 settings:'M3 8h7m4 0h7M3 16h3m4 0h11M10 5v6m-4 2v6',book:'M4 4h7l1 2 1-2h7v15h-7l-1 2-1-2H4z',
 arrow:'M5 12h14m-5-5 5 5-5 5',up:'M12 19V5m-6 6 6-6 6 6',chev:'m9 5 7 7-7 7',down:'m6 9 6 6 6-6',
 external:'M7 17 18 6M8 6h10v10',menu:'M3 6h18M3 12h18M3 18h18',
 tree:'M6 3v14h5M6 8h6m1-3h7v6h-7zm0 10h7v6h-7z',list:'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
 context:'m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',meter:'M3 19h18M6 15v-4m6 4V5m6 10V8',
 branch:'M7 7v10m1-4c8 0 9-3 9-6M7 3a2 2 0 1 0 .1 0M17 3a2 2 0 1 0 .1 0M7 17a2 2 0 1 0 .1 0',
 close:'M6 6l12 12m0-12L6 18',check:'m4 12 5 5L20 6',pin:'M9 3h6v6l3 4h-5v7l-2 1v-8H6l3-4z',
 attach:'m8 15 8-8a3 3 0 0 1 4 4L10 21a5 5 0 0 1-7-7L14 3',
 code:'m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',plan:'M4 4h5v5H4zM4 15h5v5H4zM13 6h8m-8 11h8',
 model:'M6 6h12v12H6zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4',
 more:'M4 12h2m5 0h2m5 0h2',refresh:'M20 10a8 8 0 1 0 0 6M20 4v6h-6',search:'M10 4a6 6 0 1 0 .1 0M15 15l5 5',
 stop:'M6 6h12v12H6z',copy:'M8 8h12v13H8zM16 8V3H3v13h5',settings2:'M3 6h18v14H3zM7 3v3m10-3v3',
 panel:'M3 4h18v16H3zM15 4v16',trash:'M4 6h16m-13 0 1 15h8l1-15M9 3h6',
 plugin:'M8 3v5m8-5v5M5 8h14v2h-2v3a5 5 0 0 1-10 0v-3H5zM12 18v3',
 pet:'M8 11a2 3 0 1 1-4 0 2 3 0 1 1 4 0Zm5-4a2 3 0 1 1-4 0 2 3 0 1 1 4 0Zm5 1a2 3 0 1 1-4 0 2 3 0 1 1 4 0Zm3 5a2 3 0 1 1-4 0 2 3 0 1 1 4 0Zm-9 1c-2 0-2 2-4 3-2 2-1 4 1 4 1 0 2-1 3-1s2 1 3 1c2 0 3-2 1-4-2-1-2-3-4-3Z',
 sync:'M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6m6 5a9 9 0 0 1-16 4l-2-3m0 6v-6h6',
 skill:'m12 3 7 4v10l-7 4-7-4V7zM8 10l4 2 4-2m-4 2v5',term:'M3 4h18v16H3zM6 9l3 3-3 3m6 1h5',clock:'M12 3a9 9 0 1 0 .1 0M12 6v6l4 2'
};
export function icon(id:string,size=18){
  if(id==='dualTrack')return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="2.5" y="4" width="15" height="5" rx="2.5"/><circle cx="12.5" cy="6.5" r="1.4" fill="currentColor" stroke="none"/><rect x="2.5" y="11" width="15" height="5" rx="2.5"/><circle cx="7.5" cy="13.5" r="1.4" fill="currentColor" stroke="none"/></svg>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[id]||paths.files}"/></svg>`;
}
export const logo=()=>'<img src="/icon.png" width="32" height="32" alt="">';
export const btn=(act:string,label:string,ic='',cl='btn',value='')=>`<button type="button" class="${E(cl)}" data-act="${E(act)}" data-v="${E(value)}">${ic?icon(ic):''}<span>${E(label)}</span></button>`;
export const ib=(act:string,label:string,ic:string,value='',cl='iconbtn')=>`<button type="button" class="${cl}" data-act="${E(act)}" data-v="${E(value)}" title="${E(label)}" aria-label="${E(label)}">${icon(ic)}</button>`;
export function opts(items:string[][],current:string){return items.map(([val,label])=>`<option value="${E(val)}" ${val===current?'selected':''}>${E(label)}</option>`).join('');}
export const size=(bytes:number)=>bytes<1024?bytes+' B':(bytes/1024).toFixed(bytes<10_240?1:0)+' KiB';
export const count=(v:number)=>new Intl.NumberFormat(lang()).format(v);
export const date=(ms:number,timeZone?:string)=>new Intl.DateTimeFormat(lang(),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone}).format(ms);
let toastTimer:ReturnType<typeof setTimeout>;
export function toast(msg:string){const el=document.getElementById('toast')!;el.textContent=msg;el.classList.add('on');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('on'),5500);}
export let projectId='';
export function setProject(id:string){projectId=id;}
export let core: 'daily'|'work'=coreFromLocation(location.pathname,location.search);
export let daily=core==='daily';
export function setCore(value:'daily'|'work'){core=value;daily=value==='daily';}
export function sessionName(session:{title:string;main:number}){return session.title||t(session.main?(daily?'main':'projectSession'):'untitled');}
export function headers(target=core, project=target===core?projectId:''){
  return {'X-Nuvora-Client':'workspace','X-Nuvora-Core':target,'X-Nuvora-Project':project,'Content-Type':'application/json'};
}
export function workspaceRequest(route:string,body?:unknown,target=core,signal?:AbortSignal,project?:string){
  return fetch('/api/'+route,{
    method:body===undefined?'GET':'POST',headers:headers(target,project),
    body:body===undefined?undefined:JSON.stringify(body),signal,
  });
}
export async function api<T=any>(route:string,body?:unknown,target=core,signal?:AbortSignal,project?:string):Promise<T>{
  const r=await workspaceRequest(route,body,target,signal,project);
  const data=await r.json();if(!r.ok)throw Error(err(data.code,data.detail));return data;
}
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = name;
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}
function inlineMarkdown(text: string) {
  return E(text).split(/(`[^`\n]+`)/g).map((part, index) => index % 2
    ? '<code>' + part.slice(1, -1) + '</code>'
    : part.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')).join('');
}

function markdownBlock(text: string) {
  const lines = text.split('\n');
  const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(lines[0]);
  let title = '';
  if (heading) {
    const tag = 'h' + heading[1].length;
    title = '<' + tag + '>' + inlineMarkdown(heading[2]) + '</' + tag + '>';
    lines.shift();
  }
  if (!lines.length) return title;

  const items = lines.map(line => /^ {0,3}([-+*]|\d{1,9}\.)[ \t]+(.+)$/.exec(line));
  const first = items[0];
  if (first && items.every(item => item && /^\d/.test(item[1]) === /^\d/.test(first[1]))) {
    const ordered = /^\d/.test(first[1]);
    const start = ordered ? Number.parseInt(first[1], 10) : 1;
    const tag = ordered ? 'ol' : 'ul';
    const opening = start === 1 ? '<' + tag + '>' : '<ol start="' + start + '">';
    return title + opening + items.map(item => '<li>' + inlineMarkdown(item![2]) + '</li>').join('') + '</' + tag + '>';
  }
  return title + '<p>' + lines.map(inlineMarkdown).join('<br>') + '</p>';
}

export function markdown(text:string, copyable = true) {
  const source = text.replace(/\r\n?/g,'\n');
  const blocks: string[] = [];
  const prose = (text:string) => {
    for (const part of text.split(/\n{2,}/)) if (part.trim()) blocks.push(markdownBlock(part));
  };
  const code = (value:string, label:string) => {
    const copy = copyable && value ? '<button class="code-copy" type="button">'+icon('copy',14)+E(t('copyCode'))+'</button>' : '';
    blocks.push('<div class="code-block"><div class="code-toolbar"><span>'+E(label)+'</span>'+copy+
      '</div><pre><code>'+E(value.replace(/\n$/,''))+'</code></pre></div>');
  };
  let start = 0, marker = '', language = '';
  for (const line of source.matchAll(/^ {0,3}(\x60{3,}|~{3,})([^\n]*)/gm)) {
    const [, fence, info] = line;
    if (marker) {
      if (fence[0] !== marker[0] || fence.length < marker.length || info.trim()) continue;
      code(source.slice(start,line.index), language);
      marker = '';
    } else {
      if (fence[0] === '\x60' && info.includes('\x60')) continue;
      prose(source.slice(start,line.index));
      marker = fence;
      const id = info.trim().split(/\s+/,1)[0];
      language = /^[a-z0-9_#+.-]{1,36}$/i.test(id) ? id : '';
    }
    start = line.index + line[0].length + 1;
  }
  if (marker) code(source.slice(start), language);
  else prose(source.slice(start));
  return blocks.join('');
}
const extMap:Record<string,string>={ts:'TypeScript',tsx:'TypeScript',js:'JavaScript',jsx:'JavaScript',mjs:'JavaScript',cjs:'JavaScript',md:'Markdown',mdx:'Markdown',json:'JSON',py:'Python',rs:'Rust',go:'Go',html:'HTML',css:'CSS',yml:'YAML',yaml:'YAML',java:'Java',c:'C',cpp:'C++',vue:'Vue',sh:'Shell',toml:'TOML'};
export function fileType(name:string){return extMap[name.split('.').pop()!.toLowerCase()]||'File';}
export function badge(name:string){const type=fileType(name);const tags:Record<string,string>={TypeScript:'TS',JavaScript:'JS',Markdown:'M↓',JSON:'{}',Python:'Py',Rust:'Rs',Go:'Go',CSS:'#',HTML:'<>'};return `<span class="filebadge k-${type.replace(/\W/g,'')}">${E(tags[type]??type.slice(0,2))}</span>`;}
export const modal=document.getElementById('modal') as HTMLDialogElement;
let disposeDialogContent:(()=>void)|undefined;
let dialogRevision=0;

export function guardDialogLoad() {
  const revision=++dialogRevision;
  const {open}=modal, target=core, project=projectId;
  return ()=>revision===dialogRevision&&modal.open===open&&core===target&&projectId===project;
}

modal?.addEventListener('close',()=>{
  if(modal.open)return;
  disposeDialogContent?.();
  disposeDialogContent=undefined;
  modal.setAttribute('aria-hidden','true');
});
export function dialog(body:string,wide=false,mount?:(content:HTMLElement)=>()=>void){
  dialogRevision++;
  const content=document.getElementById('modal-body')!;
  disposeDialogContent?.();
  const previousPage=modal.dataset.page;
  const wasOpen=modal.open;
  const wasLoading=Boolean(content.querySelector('.preferences-loading'));
  const wasPluginLoading=Boolean(content.querySelector('.plugin-loading'));
  const previousScroll=content.querySelector('.prefpage')?.scrollTop||0;
  const oldNav=content.querySelector('nav');
  const navScroll={left:oldNav?.scrollLeft||0,top:oldNav?.scrollTop||0};
  const focusTab=document.activeElement instanceof HTMLElement&&document.activeElement.matches('.preftab');
  const focusPluginTab=document.activeElement instanceof HTMLElement&&document.activeElement.matches('.plugin-tab');
  const pluginScroll=content.querySelector('.plugin-page-content')?.scrollTop??0;
  content.innerHTML=body;modal.classList.toggle('wide',wide);
  const preferences=content.querySelector('.prefs');
  if(preferences)fitSelects(preferences);
  disposeDialogContent=mount?.(content);
  const plugin=content.querySelector<HTMLElement>('[data-plugin-page]');
  const page=preferences?.querySelector<HTMLElement>('.preftab.active')?.dataset.v||plugin?.dataset.pluginPage||'';
  modal.dataset.layout=preferences?'preferences':plugin?'plugins':'content';
  modal.dataset.page=page;
  const heading=content.querySelector<HTMLElement>('.dialoghead h2');
  if(heading){
    heading.id ||= 'feature-dialog-title';
    modal.setAttribute('aria-labelledby',heading.id);
  }else modal.removeAttribute('aria-labelledby');
  const view=content.querySelector<HTMLElement>('.prefpage')||content;
  if(preferences&&previousPage===page)view.scrollTop=previousScroll;
  if(plugin){
    const panel=plugin.querySelector<HTMLElement>('.plugin-page-content')!;
    if(wasOpen&&previousPage===page)panel.scrollTop=pluginScroll;
    if(!wasOpen||previousPage!==page||wasPluginLoading)panel.classList.add('plugin-page-enter');
  }else if(wasOpen&&(previousPage!==page||!preferences||wasLoading)){
    const entering=preferences?.querySelector('.preferences-content')||view;
    entering.classList.add('view-enter');
  }
  modal.removeAttribute('aria-hidden');
  showDialog(modal);
  const nav=preferences?.querySelector('nav');
  const active=preferences?.querySelector<HTMLElement>('.preftab.active');
  if(nav&&active){
    nav.scrollLeft=navScroll.left;nav.scrollTop=navScroll.top;
    // The same navigation switches from a vertical list to a horizontal strip.
    // Keep its selection visible without scrolling the form or moving focus.
    const revealTab=()=>{
      const tab=nav.querySelector<HTMLElement>('.preftab:focus')??active;
      if(!tab.offsetWidth || !nav.offsetWidth || !nav.offsetHeight)return;
      const bounds=nav.getBoundingClientRect(),item=tab.getBoundingClientRect();
      const scaleX=bounds.width/nav.offsetWidth,scaleY=bounds.height/nav.offsetHeight;
      if(!scaleX||!scaleY)return;
      if(item.left<bounds.left)nav.scrollLeft+=(item.left-bounds.left)/scaleX;
      else if(item.right>bounds.right)nav.scrollLeft+=(item.right-bounds.right)/scaleX;
      if(item.top<bounds.top)nav.scrollTop+=(item.top-bounds.top)/scaleY;
      else if(item.bottom>bounds.bottom)nav.scrollTop+=(item.bottom-bounds.bottom)/scaleY;
    };
    revealTab();
    const observer=new ResizeObserver(revealTab);
    observer.observe(nav);
    const dispose=disposeDialogContent;
    disposeDialogContent=()=>{observer.disconnect();dispose?.();};
    if(focusTab)active.focus({preventScroll:true});
  }
  if(focusPluginTab)plugin?.querySelector<HTMLElement>('.plugin-tab[aria-current]')?.focus({preventScroll:true});
  if(wasOpen&&activeDialog()===modal&&!modal.contains(document.activeElement))focusDialog(modal);
}
export function titlebar(title:string){return `<div class="dialoghead"><h2>${E(title)}</h2>${ib('close',t('close'),'close')}</div>`;}
