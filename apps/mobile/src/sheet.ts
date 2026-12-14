/** Feuille basse (dialogue modal) et toast. S'appuie sur #scrim, #sheet, #sheet-body, #shell et #toast du HTML. */
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let opener: HTMLElement | null = null;
let closeTimer = 0;
const listeners: Array<(open: boolean) => void> = [];
export const onSheetChange = (cb: (open: boolean) => void): void => { listeners.push(cb); };
export const isSheetOpen = (): boolean => !$('sheet').hidden && $('sheet').classList.contains('on');

export function openSheet(html: string, bind?: (root: HTMLElement) => void, label?: string): void {
  window.clearTimeout(closeTimer);
  opener = document.activeElement as HTMLElement | null;
  const body = $('sheet-body');
  body.innerHTML = html;
  if (label) $('sheet').setAttribute('aria-label', label);
  $('scrim').hidden = false; $('sheet').hidden = false;
  ($('shell') as HTMLElement & { inert: boolean }).inert = true;
  requestAnimationFrame(() => { $('scrim').classList.add('on'); $('sheet').classList.add('on'); });
  body.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => b.addEventListener('click', closeSheet));
  bind?.(body);
  body.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true });
  listeners.forEach((l) => l(true));
}

export function closeSheet(): void {
  if ($('sheet').hidden) return;
  $('scrim').classList.remove('on'); $('sheet').classList.remove('on');
  ($('shell') as HTMLElement & { inert: boolean }).inert = false;
  window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(() => { if (!$('sheet').classList.contains('on')) { $('scrim').hidden = true; $('sheet').hidden = true; } }, 320);
  opener?.focus?.({ preventScroll: true });
  listeners.forEach((l) => l(false));
}

$('scrim').addEventListener('click', closeSheet);
window.addEventListener('keydown', (e) => {
  if ($('sheet').hidden) return;
  if (e.key === 'Escape') { closeSheet(); return; }
  if (e.key === 'Tab') { // le focus reste dans la feuille
    const f = [...$('sheet').querySelectorAll<HTMLElement>('button, a[href], input')].filter((x) => !x.hasAttribute('disabled'));
    if (!f.length) return;
    const first = f[0]!, last = f[f.length - 1]!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
{
  // Poignée : tirer vers le bas ferme la feuille (le bouton Fermer reste l'alternative visible).
  const sh = $('sheet'); let y0 = 0; let dy = 0; let drag = false;
  sh.querySelector('.grab')!.addEventListener('pointerdown', (e) => { drag = true; y0 = (e as PointerEvent).clientY; dy = 0; sh.style.transition = 'none'; (e.target as HTMLElement).setPointerCapture((e as PointerEvent).pointerId); });
  sh.addEventListener('pointermove', (e) => { if (!drag) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)`; });
  const end = (): void => { if (!drag) return; drag = false; sh.style.transition = ''; sh.style.transform = ''; if (dy > 80) closeSheet(); };
  sh.addEventListener('pointerup', end); sh.addEventListener('pointercancel', end);
}

let toastTimer = 0;
export function toast(text: string): void {
  const t = $('toast');
  t.textContent = text; t.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('on'), 2600);
}
