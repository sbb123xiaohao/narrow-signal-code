import { For, Show, createEffect, createMemo, createSignal, on } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { Check, ChevronRight, Search, X } from 'lucide-solid';
import { Modal } from './modal.js';
import { shortcutIsComposing } from './shortcut-input.js';
import { formatShortcut } from './shortcut-labels.js';
import { shortcutPreferences } from './shortcut-preferences.js';

export interface CommandItem {
  kind: string;
  label: string;
  icon: typeof Search;
  slug?: string;
  keywords?: string;
  shortcut?: string;
  current?: boolean;
  action(): void;
}

const fold = (value: string) => value.normalize('NFKC').toLowerCase().trim();
export function matchingCommands(rows: CommandItem[], search: string) {
  const value = fold(search);
  if (!value) return rows;
  const terms = value.split(/\s+/);
  return rows.flatMap(item => {
    const title = fold(item.label);
    const slug = item.slug ? '/' + item.slug : '';
    const index = [title,slug,fold(item.kind),fold(item.keywords ?? ''),fold(item.shortcut ?? '')].join(' ');
    if (!terms.every(term => index.includes(term))) return [];
    const score = title === value || slug === value || item.slug === value ? 0
      : title.startsWith(value) || slug.startsWith(value) || item.slug?.startsWith(value) ? 1
      : title.includes(value) ? 2 : 3;
    return [{item,score}];
  }).sort((a,b) => a.score - b.score).map(row => row.item);
}

export function CommandPalette(props: {
  open: boolean;
  close(): void;
  label: string;
  commands(): CommandItem[];
  tr(key: string, fallback: string): string;
}) {
  const [query, setQuery] = createSignal('');
  const [kind, setKind] = createSignal('');
  const [index, setIndex] = createSignal(0);
  let results!: HTMLDivElement;
  let search!: HTMLInputElement;
  const rows = createMemo(() => props.open ? props.commands() : []);
  const kinds = createMemo(() => Array.from(new Set(rows().map(item => item.kind))));
  const commands = createMemo(() => matchingCommands(rows().filter(item => !kind() || kind() === item.kind),query()));
  const selected = () => Math.min(index(), Math.max(0,commands().length - 1));
  createEffect(on(() => props.open, open => {
    if (open) {
      setQuery('');
      setKind('');
      setIndex(0);
    }
  }));
  createEffect(on([query,kind,() => props.open],() => {
    if (results) results.scrollTop = 0;
  }));

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || shortcutIsComposing(event) ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const count = commands().length;
    if (!count) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex((selected() + (event.key === 'ArrowDown' ? 1 : count-1)) % count);
    } else if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault();
      commands()[selected()]?.action();
      return;
    } else return;
    results.children[selected()]?.scrollIntoView({ block:'nearest', behavior:'instant' });
  }

  return (
    <Modal open={props.open} close={props.close} class="command-palette" label={props.label}>
      <div class="palette-search">
        <Search size={18} aria-hidden="true"/>
        <input ref={search}
          id="command-search"
          autofocus
          value={query()}
          aria-label={props.label}
          aria-controls="command-results"
          placeholder={props.label}
          onInput={(event) => {setQuery(event.currentTarget.value); setIndex(0);}}
          onKeyDown={keyboard}
        />
        <kbd aria-hidden="true">{formatShortcut(shortcutPreferences.binding('closeDialog'), shortcutPreferences.platform())}</kbd>
        <button class="icon-button" title={props.tr('close','关闭')} aria-label={props.tr('close','关闭')}
          aria-keyshortcuts={shortcutPreferences.binding('closeDialog') ?? undefined} onClick={props.close}>
          <X size={16} />
        </button>
      </div>
      <Show when={kinds().length > 1 && (commands().length || kind())}>
        <div class="command-categories" role="group" aria-label={props.label}>
          <For each={['', ...kinds()]}>{category =>
            <button type="button" aria-pressed={kind() === category} onClick={() => {
              setKind(category); setIndex(0); search.focus();
            }}>{category || props.tr('commandAll','全部')}</button>
          }</For>
        </div>
      </Show>
      <span class="screen-reader-text" role="status" aria-atomic="true">
        {commands().length ? [commands()[selected()]?.label, (selected()+1)+' / '+commands().length].join(' · ') :
          props.tr('commandNoMatches','没有匹配项')}
      </span>
      <div id="command-results" class="palette-results" ref={results}>
        <Show when={commands().length} fallback={<p class="palette-empty">{props.tr('commandNoMatches','没有匹配项')}</p>}>
          <For each={commands()}>{(item,row) =>
            <button type="button" class="command-row" classList={{active: selected() === row()}}
              aria-current={selected() === row() ? 'true' : undefined} title={item.label}
              onMouseMove={() => setIndex(row())} onFocus={() => setIndex(row())} onClick={item.action}>
              <Dynamic component={item.icon} size={16} aria-hidden="true"/>
              <span class="command-label">{item.label}</span>
              <Show when={item.current}><Check size={14} aria-hidden="true"/></Show>
              <Show when={!item.slug && item.kind !== item.label && !kind()}><span class="command-kind">{item.kind}</span></Show>
              <Show when={item.shortcut} fallback={
                <Show when={item.slug} fallback={<ChevronRight class="command-enter" size={14} aria-hidden="true"/>}>
                  <code>/{item.slug}</code>
                </Show>
              }>{keys => <kbd>{keys()}</kbd>}</Show>
            </button>
          }</For>
        </Show>
      </div>
      <footer>
        <span class="command-help">{props.tr('commandSlashHint','在输入框里键入 / 也能打开快捷操作')}</span>
        <span><kbd>↑↓</kbd>{props.tr('commandMove','切换选项')}</span>
        <span><kbd>↵</kbd>{props.tr('commandSelect','选择')}</span>
      </footer>
    </Modal>
  );
}
