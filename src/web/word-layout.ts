import { err, t } from './i18n.js';
import { E, headers, modal } from './ui.js';
import { localPdf } from './pdf-render.js';

export function wordLayoutPanel() {
  return '<div class="word-layout"><button type="button" class="btn" id="word-render">' + E(t('wordRender')) +
    '</button><p class="muted" id="word-layout-status" role="status"></p>' +
    '<div class="word-rendered" hidden><div class="list-actions">' +
    '<button class="btn" id="word-prev" type="button" aria-label="' + E(t('pdfPrevPage')) + '">‹</button>' +
    '<span id="word-page" aria-live="polite"></span>' +
    '<button class="btn" id="word-next" type="button" aria-label="' + E(t('pdfNextPage')) + '">›</button>' +
    '</div><div class="pdf-canvas" id="word-canvas"></div></div></div>';
}

export function bindWordLayout(view: HTMLElement, file: File) {
  const launch = view.querySelector<HTMLButtonElement>('#word-render')!;
  const status = view.querySelector<HTMLElement>('#word-layout-status')!;
  const result = view.querySelector<HTMLElement>('.word-rendered')!;
  const label = view.querySelector<HTMLElement>('#word-page')!;
  const area = view.querySelector<HTMLElement>('#word-canvas')!;
  const previous = view.querySelector<HTMLButtonElement>('#word-prev')!;
  const next = view.querySelector<HTMLButtonElement>('#word-next')!;
  const controller = new AbortController();
  let pdf: ReturnType<typeof localPdf> | undefined;
  let page = 1, pages = 1, painting = false;
  modal.addEventListener('close', () => { controller.abort(); pdf?.close(); }, { once: true });

  async function show(number: number) {
    if (!pdf || painting) return;
    painting = true;
    previous.disabled = true;
    next.disabled = true;
    try {
      const canvas = await pdf.render(number, false, controller.signal);
      area.replaceChildren(canvas);
      page = number;
      label.textContent = page + ' / ' + pages;
    } finally {
      painting = false;
      previous.disabled = page <= 1;
      next.disabled = page >= pages;
    }
  }
  const presentError = (error: unknown) => {
    if (!controller.signal.aborted && view.isConnected) status.textContent = error instanceof Error ? error.message : err('word_layout_failed');
  };
  previous.addEventListener('click', () => void show(page - 1).catch(presentError));
  next.addEventListener('click', () => void show(page + 1).catch(presentError));
  launch.addEventListener('click', async () => {
    launch.disabled = true;
    status.textContent = t('wordRendering');
    try {
      const reply = await fetch('/api/document/render-word', {
        method: 'POST', headers: { ...headers(), 'Content-Type': 'application/octet-stream' }, body: file, signal: controller.signal,
      });
      if (!reply.ok) {
        const body = await reply.json();
        throw Error(err(body.code));
      }
      const output = await reply.blob();
      pdf = localPdf(new File([output], 'document.pdf', { type: 'application/pdf' }));
      pages = await pdf.pageCount();
      await show(1);
      if (!view.isConnected || controller.signal.aborted) return;
      result.hidden = false;
      status.textContent = '';
      launch.hidden = true;
    } catch (error) {
      pdf?.close();
      pdf = undefined;
      presentError(error);
    } finally { launch.disabled = false; }
  });
}
