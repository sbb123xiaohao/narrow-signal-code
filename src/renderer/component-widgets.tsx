import { createContext, Show, useContext, type JSX } from 'solid-js';
import { componentNames, type ComponentMap, type ComponentName } from '../shared/component-customization.js';
import type { Overview } from '../shared/contracts.js';

export const ComponentWidgets = createContext<() => ComponentMap | undefined>(() => undefined);

export function selectedAppearance(overview?: Overview) {
  return overview?.plugins.find(plugin => plugin.enabled && plugin.manifest.id === overview.themePlugin)?.manifest;
}

export function resolveComponents(overview?: Overview): ComponentMap {
  const components = {...selectedAppearance(overview)?.customization?.components};
  for (const name of componentNames) {
    const id = overview?.componentPlugins?.[name];
    const entry = id && overview?.plugins.find(plugin => plugin.enabled && plugin.manifest.id === id)?.manifest.customization?.components?.[name];
    if (entry) components[name] = entry;
  }
  if (window.nuvoraWindow?.safeMode) {
    delete components.titlebar;
    delete components.brand;
  }
  return components;
}

export function componentStyle(components: ComponentMap | undefined, name: ComponentName): JSX.CSSProperties {
  const style = components?.[name]?.style;
  if (!style) return {};
  return {
    background: style.background,
    color: style.foreground,
    'border-color': style.border,
    'border-radius': style.radius === undefined ? undefined : style.radius + 'px',
    '--ink': style.foreground,
    '--ink-soft': style.foreground,
    '--line': style.border,
  };
}

export function useComponent(name: ComponentName) {
  const components = useContext(ComponentWidgets);
  return () => components()?.[name];
}

export function useComponentStyle() {
  const components = useContext(ComponentWidgets);
  return (name: ComponentName) => componentStyle(components(), name);
}

export function ComponentWidget(props: {name: ComponentName; label: string; fallback?: JSX.Element}) {
  const components = useContext(ComponentWidgets);
  return <Show when={components()?.[props.name]?.widget} keyed fallback={props.fallback}>{widget =>
    <iframe data-component-widget={props.name} class="component-widget" title={props.label}
      tabindex={-1} sandbox="allow-scripts" src="/component-widget.html"
      style={{height: (widget.height ?? (props.name === 'brand' || props.name === 'titlebar' ? 32 : 64)) + 'px'}}
      onLoad={event => event.currentTarget.contentWindow?.postMessage({html: widget.html, css: widget.css}, '*')} />
  }</Show>;
}
