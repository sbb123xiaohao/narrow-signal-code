/** The same vocabulary is used by the installer, editor and workbench. No raw CSS. */
export type ThemeVariables = Partial<Record<'common' | 'light' | 'dark', Record<string, string>>>;
type Rule = (value: string) => boolean;
const rules = new Map<string, Rule>();
function group(names: string, validate: Rule) {
  for (const name of names.trim().split(/\s+/)) rules.set('--' + name, validate);
}
function range(unit: string, min: number, max: number): Rule {
  const match = new RegExp('^(-?(?:\\d{1,5}(?:\\.\\d{1,4})?|\\.\\d{1,4}))' + unit + '$');
  return value => {
    const n = Number(match.exec(value)?.[1]);
    return n >= min && n <= max;
  };
}
const color: Rule = value => /^#[\da-f]{6}$/i.test(value);
const family: Rule = value => value.split(',').every(part => {
  const name = part.trim();
  return /^(?:[\p{L}_][\p{L}\p{N}_ -]*|"[\p{L}\p{N}_ .-]+"|'[\p{L}\p{N}_ .-]+')$/u.test(name) &&
    !/^(?:inherit|initial|unset|revert|revert-layer|default)$/i.test(name);
});
group('canvas surface surface-soft surface-hover ink ink-soft muted faint line line-strong ' +
  'accent accent-strong accent-text accent-ink accent-soft warning warning-soft error error-soft error-ink ' +
  'success success-soft focus selection brand-surface brand-ink diff-add diff-remove paper pet-body pet-edge pet-eye ' +
  'bubble-bg bubble-ink bubble-border composer-bg composer-ink composer-border chat-ink send-bg send-ink send-hover ' +
  'error-border error-hover warning-border warning-border-soft warning-border-strong', color);
group('overlay-bg scrim-bg backdrop-bg', value => /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value));
group('sans mono display font-chat font-composer', family);
group('text-xs text-sm text-md text-lg text-xl text-2xl text-meta text-label text-body text-chat text-composer ' +
  'text-code text-h1 text-h2 text-heading text-welcome text-intro', range('px', 9, 56));
group('weight-regular weight-medium weight-label weight-semibold weight-strong weight-bold', range('', 100, 900));
group('leading-flat leading-tight leading-heading leading-label leading-control leading-compact leading-body ' +
  'leading-copy leading-composer leading-code leading-block leading-prose leading-pre leading-chat', range('', 1, 2.6));
group('tracking-tight tracking-heading tracking-label tracking-body tracking-wide tracking-caps tracking-kicker', range('em', -.1, .3));
group('radius-none radius-xs radius-sm radius-md radius-lg radius-control radius-panel radius-tail ' +
  'radius-bubble radius-composer radius-avatar radius-send radius-count radius-indicator', range('px', 0, 80));
group('radius-pill radius-full', value => value === '50%' || range('px', 0, 999)(value));
group('stroke stroke-strong stroke-marker', range('px', 0, 5));
group('space-1 space-2 space-3 space-4 space-5 space-6', range('px', 0, 64));
group('row-h control-h control-h-lg control-h-sm send-size window-bar-height', range('px', 24, 64));
group('avatar-size', range('px', 16, 44));
group('model-width', range('px', 128, 400));
group('effort-width', range('px', 80, 156));
group('icon-size', range('px', 12, 28));
group('activity-width', range('px', 44, 88));
group('sidebar-width', range('px', 200, 360));
group('inspector-width', range('px', 300, 720));
group('reading-gutter', range('px', 0, 100));
group('reading-width conversation-width', value => value === '100%' || range('px', 320, 2560)(value));
group('opacity-disabled opacity-action opacity-muted opacity-hint opacity-brand opacity-preview', range('', .2, 1));
group('opacity-background opacity-daily opacity-banner', range('', 0, 1));
group('motion-fast motion-base motion-slow motion-nod motion-arrive motion-wave motion-stretch', range('ms', 0, 2000));
group('motion-loop motion-idle', range('ms', 100, 20000));
group('ease motion-enter motion-slide motion-exit', value => /^(?:linear|ease|ease-in|ease-out|ease-in-out)$/.test(value));
group('shadow-popover shadow-overlay focus-ring composer-focus', value => {
  if (value === 'none') return true;
  const parts = value.split(/ +/);
  const ink = parts.pop();
  return !!ink && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(ink) && parts.length >= 2 && parts.length <= 4 &&
    parts.every((part, i) => part === '0' || range('px', i === 2 ? 0 : -64, 96)(part));
});

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function validThemeVariables(value: unknown): value is ThemeVariables {
  return object(value) && Object.entries(value).every(([section, entries]) =>
    ['common', 'light', 'dark'].includes(section) && object(entries) &&
    Object.entries(entries).every(([name, v]) => typeof v === 'string' && v.length <= 200 &&
      !/[\x00-\x1f\x7f]/.test(v) && rules.get(name)?.(v)));
}
export const themeVariableNames = Object.freeze([...rules.keys()].sort());

type Style = Pick<CSSStyleDeclaration, 'getPropertyValue' | 'getPropertyPriority' | 'setProperty' | 'removeProperty'>;
/** Restore the previous inline values before rebuilding the legacy palette or switching projects. */
export function themeOverrides() {
  const saved = new Map<string, [string, string]>();
  return {
    reset(style: Style) {
      for (const [key, [value, priority]] of saved) {
        if (value) style.setProperty(key, value, priority);
        else style.removeProperty(key);
      }
      saved.clear();
    },
    apply(style: Style, values: ThemeVariables | undefined, dark: boolean) {
      if (!validThemeVariables(values)) return;
      for (const [name, value] of Object.entries({...values.common, ...(dark ? values.dark : values.light)})) {
        saved.set(name, [style.getPropertyValue(name), style.getPropertyPriority(name)]);
        style.setProperty(name, value);
      }
    },
  };
}
