import { For, Show, createEffect, createMemo, createSignal, on } from 'solid-js';
import { Search, X } from 'lucide-solid';
import { Modal } from './modal.js';
import { shortcutIsComposing } from './shortcut-input.js';
import { formatShortcut } from './shortcut-labels.js';
import { shortcutPreferences } from './shortcut-preferences.js';

export interface CommandItem {
  kind: string;
  label: string;
  shortcut?: string;
  action(): void;
}

export function CommandPalette(props: {
  open: boolean;
  close(): void;
  label: string;
  commands(query: string): CommandItem[];
  tr(key: string, fallback: string): string;
}) {
  const [query, setQuery] = createSignal('');
  const [index, setIndex] = createSignal(0);
  let results!: HTMLDivElement;
  const commands = createMemo(() => (props.open ? props.commands(query().trim().toLowerCase()) : []));
  createEffect(
    on(
      () => props.open,
      () => {
        setQuery('');
        setIndex(0);
      },
    ),
  );

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || shortcutIsComposing(event) ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex((value) => Math.min(value + 1, Math.max(commands().length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex((value) => Math.max(value - 1, 0));
    } else if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault();
      commands()[index()]?.action();
      return;
    } else {
      return;
    }
    results.children[index()]?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  return (
    <Modal open={props.open} close={props.close} class="command-palette" label={props.label}>
      <div class="palette-search">
        <Search size={18} />
        <input
          id="command-search"
          autofocus
          value={query()}
          aria-label={props.label}
          placeholder={props.label}
          onInput={(event) => {
            setQuery(event.currentTarget.value);
            setIndex(0);
          }}
          onKeyDown={keyboard}
        />
        <kbd aria-hidden="true">{formatShortcut(shortcutPreferences.binding('closeDialog'), shortcutPreferences.platform())}</kbd>
        <button
          class="icon-button"
          title={props.tr('close', '关闭')}
          aria-label={props.tr('close', '关闭')}
          aria-keyshortcuts={shortcutPreferences.binding('closeDialog') ?? undefined}
          onClick={props.close}
        >
          <X size={16} />
        </button>
      </div>
      <div class="palette-results" ref={results}>
        <Show when={commands().length} fallback={<p class="palette-empty">{props.tr('noResults', '没有匹配结果')}</p>}>
          <For each={commands()}>
            {(item, row) => (
              <button
                class="command-row"
                classList={{ active: index() === row() }}
                aria-current={index() === row() ? 'true' : undefined}
                onMouseMove={() => setIndex(row())}
                onClick={item.action}
              >
                <span class="command-kind">{item.kind}</span>
                <span>{item.label}</span>
                <Show when={item.shortcut} fallback={<span class="command-enter" aria-hidden="true">↵</span>}>
                  {keys => <kbd>{keys()}</kbd>}
                </Show>
              </button>
            )}
          </For>
        </Show>
      </div>
      <footer>
        <span><kbd>↑↓</kbd>{props.tr('navigate', '浏览')}</span>
        <span><kbd>↵</kbd>{props.tr('open', '打开')}</span>
      </footer>
    </Modal>
  );
}
