import { For, Show, batch, createMemo, createSignal } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { matchingCommands, type CommandItem } from './command-palette.js';
import { shortcutIsComposing } from './shortcut-input.js';

export function createComposerCommands(options: {
  commands(): CommandItem[];
  draft(): string;
  edit(text:string): void;
  tr(key:string, fallback:string): string;
}) {
  const [active, setActive] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  const [composing, setComposing] = createSignal(false);
  // Only complete the first token. Paths, pasted paragraphs and commands
  // dismissed with Escape remain ordinary editable text.
  const rows = createMemo(() => {
    if (!active() || composing()) return [];
    const match = /^\/([^\s/\\]{0,48})$/u.exec(options.draft());
    return match ? matchingCommands(options.commands().filter(item => item.slug), match[1]) : [];
  });
  const visible = () => rows().length > 0;
  const current = () => Math.min(index(), rows().length - 1);
  const rowId = (position:number) => 'composer-command-' + position;
  const hide = () => setActive(false);
  const edit = (value:string) => batch(() => {
    options.edit(value);
    setIndex(0);
    setActive(value.startsWith('/'));
    if (value.startsWith('/')) document.getElementById('composer-commands')?.scrollTo(0,0);
  });
  function choose(item:CommandItem) {
    if (!rows().includes(item)) return;
    hide();
    options.edit('');
    item.action();
  }
  function keyboard(event: KeyboardEvent) {
    if (!visible() || event.defaultPrevented || shortcutIsComposing(event) ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      hide();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const count = rows().length;
      setIndex((current() + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
      document.getElementById(rowId(current()))?.scrollIntoView({block:'nearest',behavior:'instant'});
    } else if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault();
      choose(rows()[current()]);
    }
  }
  const label = () => options.tr('commandActions','快捷操作');
  const Menu = () => <Show when={visible()}>
    <div class="slash-menu">
      <div class="slash-heading"><strong>{label()}</strong>
        <small>{options.tr('commandSlashHelp','用 ↑↓ 选择，回车打开，Esc 收起')}</small>
      </div>
      <div class="slash-results" role="listbox" id="composer-commands" aria-label={label()}>
        <For each={rows()}>{(item,i) =>
          <button id={rowId(i())} role="option" aria-selected={i() === current()} type="button" tabindex={-1}
            onMouseMove={() => setIndex(i())} onMouseDown={event => event.preventDefault()}
            onClick={() => choose(item)}>
            <Dynamic component={item.icon} size={16} aria-hidden="true"/>
            <span>{item.label}</span><code>/{item.slug}</code>
          </button>
        }</For>
      </div>
    </div>
  </Show>;
  return {Menu, edit, hide, keyboard, setComposing, visible, selected: () => visible() ? rowId(current()) : undefined};
}
