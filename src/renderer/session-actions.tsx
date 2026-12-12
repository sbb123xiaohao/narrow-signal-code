import { Show } from 'solid-js';
import { Archive, Ellipsis, Pencil, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-solid';
import type { Session } from '../shared/contracts.js';

export function SessionActions(props: {
  session: Session;
  title: string;
  disabled: boolean;
  label(key: string): string;
  choose(action: string): void;
}) {
  let menu!: HTMLDivElement;
  const id = () => 'session-actions-' + props.session.id;
  const label = () => props.label('controls') + ' · ' + props.title;
  const choose = (action: string) => {
    menu.hidePopover();
    props.choose(action);
  };

  return <>
    <button type="button" class="icon-button session-action-trigger" popovertarget={id()}
      title={label()} aria-label={label()} disabled={props.disabled}>
      <Ellipsis size={16} />
    </button>
    <div ref={menu} id={id()} popover="auto" class="session-action-menu" role="group" aria-label={label()}>
      <button type="button" onClick={() => choose('session-rename')}><Pencil size={15} />{props.label('sessionRename')}</button>
      <Show when={!props.session.main}>
        <button type="button" onClick={() => choose('session-pin')}>
          {props.session.pinned ? <PinOff size={15} /> : <Pin size={15} />}
          {props.label(props.session.pinned ? 'sessionUnpin' : 'sessionPin')}
        </button>
      </Show>
      <button type="button" onClick={() => choose('session-local-archive')}><Archive size={15} />{props.label('sessionArchive')}</button>
      <hr />
      <button type="button" onClick={() => choose('confirm-clear')}><RotateCcw size={15} />{props.label('clear')}</button>
      <button type="button" class="danger" onClick={() => choose('confirm-delete')}><Trash2 size={15} />{props.label('delete')}</button>
    </div>
  </>;
}
