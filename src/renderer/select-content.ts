// An explicit selectedcontent gives long values a shrinkable box of their own.
// Browsers without customizable selects keep their regular native value.
export function selectContent() {
  if (!CSS.supports('appearance', 'base-select')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.append(document.createElement('selectedcontent'));
  return button;
}
