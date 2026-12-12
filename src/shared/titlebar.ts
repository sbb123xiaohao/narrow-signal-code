import { Problem } from './contracts.js';

export type Slot = 'left' | 'center' | 'right';
export interface TitlebarItem {
  id: string;
  label: string;
  slot: Slot;
  order?: number;
  hidden?: boolean;
  icon?: 'search' | 'settings' | 'star';
  action?: 'search' | 'settings';
  widget?: { html: string; css?: string; script?: string; width?: number };
}
export interface TitlebarExtension {
  api: 1;
  permission: 'ui.titlebar';
  items: TitlebarItem[];
  style?: TitlebarStyle;
  darkStyle?: TitlebarStyle;
}
export interface TitlebarStyle {
  background?: string; foreground?: string; height?: number;
  buttons?: 'round' | 'square'; icons?: 'outline' | 'corners';
  layout?: 'default' | 'center-start' | 'extensions';
}

function invalid(): never { throw new Problem(400,'plugin_manifest','ui.titlebar v1'); }
function record(value: unknown, allowed: string[]): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k=>!allowed.includes(k))) invalid();
  return value as Record<string,unknown>;
}
function optionalChoice(value: unknown, choices: readonly string[]) {
  return value === undefined || (typeof value === 'string' && choices.includes(value));
}
function integer(value: unknown, min: number, max: number) {
  return typeof value==='number' && Number.isInteger(value) && value>=min && value<=max;
}
export function readTitlebar(value: unknown): TitlebarExtension {
  const ext=record(value,['api','permission','items','style','darkStyle']);
  if(ext.api!==1 || ext.permission!=='ui.titlebar' || !Array.isArray(ext.items) || ext.items.length>6) invalid();
  const seen=new Set<string>();
  for(const raw of ext.items){
    const item=record(raw,['id','label','slot','order','hidden','icon','action','widget']);
    if(typeof item.id!=='string' || !/^[a-z][a-z0-9-]{0,31}$/.test(item.id) || seen.has(item.id) ||
       typeof item.label!=='string' || !item.label.trim() || item.label.length>48 ||
       typeof item.slot!=='string' || !['left','center','right'].includes(item.slot) ||
       (item.order!==undefined && !integer(item.order,-100,100)) ||
       (item.hidden!==undefined && typeof item.hidden!=='boolean') ||
       !optionalChoice(item.icon,['search','settings','star']) || !optionalChoice(item.action,['search','settings'])) invalid();
    if(item.widget!==undefined){
      const widget=record(item.widget,['html','css','script','width']);
      if(item.action!==undefined || typeof widget.html!=='string' || widget.html.length>12000 ||
         [widget.css,widget.script].some(value=>value!==undefined && (typeof value!=='string' || value.length>12000)) ||
         (widget.width!==undefined && !integer(widget.width,32,320))) invalid();
    }
    seen.add(item.id);
  }
  for(const style of [ext.style,ext.darkStyle]){
    if(style===undefined)continue;
    const s=record(style,['background','foreground','height','buttons','layout','icons']);
    if([s.background,s.foreground].some(v=>v!==undefined && (typeof v!=='string' || !/^#[\da-f]{6}$/i.test(v))) ||
       (s.height!==undefined && !integer(s.height,40,64)) || !optionalChoice(s.buttons,['round','square']) ||
       !optionalChoice(s.icons,['outline','corners']) || !optionalChoice(s.layout,['default','center-start','extensions'])) invalid();
  }
  return value as TitlebarExtension;
}
