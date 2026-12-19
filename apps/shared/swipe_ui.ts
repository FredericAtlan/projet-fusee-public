/**
 * Briques tactiles partagées : rangée de cartes balayables (scroll-snap) avec bords qui clignotent
 * tant que l'utilisateur n'a pas balayé, et points de position.
 *
 * Utilisation : donner la classe `card-rail` au conteneur et `rail-card` à chaque carte, puis `enhanceRail(rail)`.
 * Le CSS est dans theme.css (section « Cartes balayables »). Sur grand écran, la rangée reste une liste normale.
 */
import { tr } from '@projetfusee/specs';

const HINT_KEY = 'fusee-swipe-hint-seen';

function hintSeen(): boolean {
  try { return sessionStorage.getItem(HINT_KEY) === '1'; } catch { return false; }
}
function markHintSeen(): void {
  try { sessionStorage.setItem(HINT_KEY, '1'); } catch { /* ignore */ }
}

export interface RailController {
  /** À rappeler après avoir ajouté ou retiré des cartes. */
  refresh(): void;
  /** Fait défiler jusqu'à la carte d'indice i. */
  scrollToIndex(i: number): void;
  destroy(): void;
}

export function enhanceRail(rail: HTMLElement): RailController {
  let wrap = rail.parentElement;
  if (!wrap?.classList.contains('rail-wrap')) {
    wrap = document.createElement('div');
    wrap.className = 'rail-wrap';
    rail.parentElement?.insertBefore(wrap, rail);
    wrap.appendChild(rail);
    wrap.insertAdjacentHTML('beforeend', '<div class="edge-glow left" aria-hidden="true"></div><div class="edge-glow right" aria-hidden="true"></div>');
    const dots = document.createElement('div');
    dots.className = 'rail-dots';
    dots.setAttribute('role', 'group');
    dots.setAttribute('aria-label', tr('Position dans la liste', 'Position in the list'));
    wrap.appendChild(dots);
  }
  const dots = wrap.querySelector<HTMLElement>('.rail-dots')!;
  const root = wrap;

  const cards = (): HTMLElement[] => Array.from(rail.querySelectorAll<HTMLElement>(':scope > .rail-card'));

  const activeIndex = (): number => {
    const list = cards();
    if (!list.length) return 0;
    const mid = rail.scrollLeft + rail.clientWidth / 2;
    let best = 0, bestD = Infinity;
    list.forEach((c, i) => {
      const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  };

  const update = (): void => {
    const max = rail.scrollWidth - rail.clientWidth;
    root.dataset.canLeft = String(rail.scrollLeft > 4);
    root.dataset.canRight = String(rail.scrollLeft < max - 4);
    const list = cards();
    if (dots.childElementCount !== list.length) {
      // Boutons simples (un role="tab" exigerait aria-selected et un panneau associé, absents ici).
      dots.innerHTML = list.map((_, i) => `<button type="button" class="rail-dot" aria-label="${tr(`Carte ${i + 1} sur ${list.length}`, `Card ${i + 1} of ${list.length}`)}" data-i="${i}"></button>`).join('');
    }
    const a = activeIndex();
    dots.querySelectorAll('.rail-dot').forEach((d, i) => {
      d.classList.toggle('active', i === a);
      if (i === a) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current');
    });
    root.classList.toggle('single', list.length < 2);
  };

  const onScroll = (): void => {
    if (root.classList.contains('hint')) { root.classList.remove('hint'); markHintSeen(); }
    update();
  };
  const onDot = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('.rail-dot');
    if (b) controller.scrollToIndex(Number(b.dataset.i));
  };
  rail.addEventListener('scroll', onScroll, { passive: true });
  dots.addEventListener('click', onDot);
  window.addEventListener('resize', update);
  if (!hintSeen()) root.classList.add('hint');

  const controller: RailController = {
    refresh: update,
    scrollToIndex(i) {
      const c = cards()[i];
      if (c) rail.scrollTo({ left: c.offsetLeft - (rail.clientWidth - c.offsetWidth) / 2, behavior: 'smooth' });
    },
    destroy() {
      rail.removeEventListener('scroll', onScroll);
      dots.removeEventListener('click', onDot);
      window.removeEventListener('resize', update);
    },
  };
  update();
  return controller;
}
