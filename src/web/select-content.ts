// An explicit selectedcontent gives long values a shrinkable box of their own.
// Browsers without customizable selects keep their regular native value.
export function selectContent() {
  if (!CSS.supports('appearance', 'base-select')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.tabIndex = -1;
  button.append(document.createElement('selectedcontent'));
  return button;
}

export function fitSelects(container: ParentNode) {
  for (const select of container.querySelectorAll<HTMLSelectElement>('select:not([multiple], [size]:not([size="1"]))')) {
    if (select.firstElementChild?.tagName === 'BUTTON') continue;
    const face = selectContent();
    if (face) select.prepend(face);
  }
}
