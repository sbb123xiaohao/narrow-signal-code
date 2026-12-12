import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Minus, Square, Copy, X, Search, Settings2, Star, Maximize, Minimize } from 'lucide-solid';
import type { InstalledPlugin } from '../shared/plugins.js';
import type { Slot } from '../shared/titlebar.js';
import type { WindowState } from '../shared/window-controller.js';
import { foreground } from '../web/appearance.js';
import { activeDialog } from '../web/modal-focus.js';
import { contributions } from './titlebar-extensions.js';
import './titlebar.css';
import { ComponentWidget, useComponentStyle } from './component-widgets.js';

interface Props {
  start: JSX.Element; actions: JSX.Element; scope:string; plugins: InstalledPlugin[]; theme:string;
  label:(key:string)=>string; search:()=>void; settings:()=>void;
}
export function Titlebar(props:Props){
  const host=window.nuvoraWindow;
  const component = useComponentStyle();
  const [state,setState]=createSignal<WindowState>({maximized:false,fullscreen:false,minimized:false,focused:true});
  const [dark,setDark]=createSignal(document.documentElement.dataset.theme==='dark');
  const [nativeInk,setNativeInk]=createSignal('#505050');
  const model=createMemo(()=> host && !host.safeMode ? contributions(props.scope,props.plugins,props.theme,dark()) : {items:[],style:{}});
  const height=()=>model().style.height??52;
  const ink=()=>{
    const {foreground: color,background}=model().style;
    return color ?? (background ? foreground(background) : 'var(--ink-soft)');
  };
  const native=host?.platform==='win32';
  const appearance=()=>({
    '--bar-height':height()+'px',
    '--bar-ink':ink(),
    '--bar-bg':model().style.background??'var(--surface-soft)',
    '--bar-radius':model().style.buttons==='round'?'var(--radius-pill)':'var(--radius-xs)',
  });
  let controls:HTMLDivElement|undefined;
  onMount(()=>{
    if(!host)return;
    const stop=host.observe(setState);
    const updatePalette=()=>{
      setDark(document.documentElement.dataset.theme==='dark');
      if(native) setNativeInk(getComputedStyle(document.documentElement).getPropertyValue('--ink').trim());
    };
    const themeObserver=new MutationObserver(updatePalette);
    themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','style']});
    updatePalette();
    onCleanup(()=>themeObserver.disconnect());
    onCleanup(stop);
    if(!controls)return;
    const buttons=controls;
    const header=buttons.parentElement!;
    const placeControls=()=>{
      const parent=activeDialog() ?? header;
      // Elements outside a modal dialog are inert, including popovers in the top layer.
      if(buttons.parentElement!==parent){
        buttons.hidePopover();
        parent.append(buttons);
      }
      if(!buttons.matches(':popover-open'))buttons.showPopover();
    };
    placeControls();
    const dialogs=new MutationObserver(records=>{
      if(records.some(record=>record.target instanceof HTMLDialogElement ||
        [...record.addedNodes,...record.removedNodes].some(node=>node instanceof Element &&
          (node.matches('dialog') || node.querySelector('dialog')))))placeControls();
    });
    dialogs.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
    onCleanup(()=>{
      dialogs.disconnect();
      buttons.remove();
    });
  });
  createEffect(()=>{
    if(!host)return;
    document.documentElement.style.setProperty('--desktop-titlebar-height',height()+'px');
    if(native)host.appearance(ink()==='var(--ink-soft)' ? nativeInk() : ink(),height());
  });
  onCleanup(()=>{if(host)document.documentElement.style.removeProperty('--desktop-titlebar-height');});
  function slot(name:Slot){
    const content=()=>model().items.filter(i=>i.slot===name);
    return <Show when={content().length}><div class={'extension-slot slot-'+name}><For each={content()}>{i=>{
      if(i.widget){
        const widget=i.widget;
        return <iframe class="titlebar-widget" title={i.label} sandbox="allow-scripts"
          src="/titlebar-widget.html" style={{width:(widget.width??120)+'px',height:(height()-8)+'px'}}
          onLoad={event=>event.currentTarget.contentWindow?.postMessage(widget,'*')}/>;
      }
      const body=<><Show when={i.icon==='search'}><Search size={14}/></Show><Show when={i.icon==='settings'}><Settings2 size={14}/></Show><Show when={i.icon==='star'}><Star size={14}/></Show><span>{i.label}</span></>;
      return i.action?<button aria-label={i.label} title={i.label} onClick={()=>i.action==='search'?props.search():props.settings()}>{body}</button>:<span title={i.label}>{body}</span>;
    }}</For></div></Show>;
  }
  return <header class="topbar" data-platform={host?.platform} data-fullscreen={state().fullscreen} data-layout={model().style.layout}
    style={{...appearance(), ...component('titlebar')}}>
    {props.start}<ComponentWidget name="titlebar" label={props.label('appearance')} />{slot('left')}{slot('center')}{slot('right')}{props.actions}
    <Show when={host}><button class="bar-fullscreen" title={props.label('windowFullscreen')} aria-label={props.label('windowFullscreen')} aria-pressed={state().fullscreen} onClick={()=>host!.command('fullscreen')}>{state().fullscreen?<Minimize size={15}/>:<Maximize size={15}/>}</button></Show>
    <Show when={host && !native}><div ref={controls} class="window-buttons" style={appearance()} popover="manual" role="group" aria-label={props.label('windowControls')}>
      <button title={props.label('windowMinimize')} aria-label={props.label('windowMinimize')} onClick={()=>host!.command('minimize')}><Minus size={15}/></button>
      <button title={props.label(state().maximized?'windowRestore':'windowMaximize')} aria-label={props.label(state().maximized?'windowRestore':'windowMaximize')} onClick={()=>host!.command('maximize')}>{state().maximized?<Copy size={14}/>:model().style.icons==='corners'?<Maximize size={14}/>:<Square size={14}/>}</button>
      <button class="window-close" title={props.label('close')} aria-label={props.label('close')} onClick={()=>host!.command('close')}><X size={16}/></button>
    </div></Show>
  </header>;
}
