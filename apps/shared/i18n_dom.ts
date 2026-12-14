/**
 * Aides DOM pour l'anglais/français : bascule FR/EN, textes statiques `data-en*`.
 * Un texte statique du HTML garde le français en contenu et porte l'anglais dans un attribut :
 *   <a data-en="Library">Bibliothèque</a>            → remplace le texte
 *   <p data-en-html="Some <b>bold</b>">…</p>         → remplace le HTML
 *   <input data-en-placeholder="Search" …>           → remplace placeholder ; data-en-title → title ; data-en-aria → aria-label
 */
import { getLang, LANG_STORAGE_KEY, tr, type Lang } from '@projetfusee/specs';

/** Applique les attributs data-en* du document (sans effet en français). Appelé automatiquement. */
export function applyStaticI18n(root: ParentNode = document): void {
  const lang = getLang();
  document.documentElement.lang = lang;
  if (lang !== 'en') return;
  root.querySelectorAll<HTMLElement>('[data-en]').forEach((el) => { el.textContent = el.dataset.en ?? ''; });
  root.querySelectorAll<HTMLElement>('[data-en-html]').forEach((el) => { el.innerHTML = el.dataset.enHtml ?? ''; });
  root.querySelectorAll<HTMLElement>('[data-en-placeholder]').forEach((el) => el.setAttribute('placeholder', el.dataset.enPlaceholder ?? ''));
  root.querySelectorAll<HTMLElement>('[data-en-title]').forEach((el) => el.setAttribute('title', el.dataset.enTitle ?? ''));
  root.querySelectorAll<HTMLElement>('[data-en-aria]').forEach((el) => el.setAttribute('aria-label', el.dataset.enAria ?? ''));
  const t = document.querySelector<HTMLTitleElement>('title[data-en]');
  if (t) document.title = t.dataset.en ?? document.title;
}

/** Change la langue, la mémorise, puis recharge la fenêtre (et le shell parent s'il y en a un). */
export function switchLang(lang: Lang): void {
  try { localStorage.setItem(LANG_STORAGE_KEY, lang); } catch { /* ignore */ }
  try {
    // Le shell recharge toute la page : header et iframe repartent dans la nouvelle langue.
    // Un éventuel `?lang=` de l'URL l'emporterait sur le choix mémorisé : on le retire.
    const top = window.top ?? window;
    const u = new URL(top.location.href);
    if (u.searchParams.has('lang')) {
      u.searchParams.delete('lang');
      top.location.replace(u.href);
    } else {
      top.location.reload();
    }
  } catch {
    window.location.reload();
  }
}

/** Monte les deux boutons FR / EN dans `host` (ou dans `.topbar`). */
export function mountLangSwitch(host?: HTMLElement | null): void {
  const target = host ?? document.querySelector<HTMLElement>('header.topbar');
  if (!target || target.querySelector('.lang-switch')) return;
  const box = document.createElement('div');
  box.className = 'lang-switch';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', getLang() === 'en' ? 'Language' : 'Langue');
  const cur = getLang();
  for (const lang of ['fr', 'en'] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = lang.toUpperCase();
    b.className = `lang-btn${cur === lang ? ' active' : ''}`;
    b.setAttribute('aria-pressed', String(cur === lang));
    b.addEventListener('click', () => { if (lang !== getLang()) switchLang(lang); });
    box.appendChild(b);
  }
  target.appendChild(box);
}

/** Initialisation standard d'une page : textes statiques + boutons de langue. */
export function initI18n(opts: { switcher?: boolean } = {}): void {
  applyStaticI18n();
  if (opts.switcher !== false) mountLangSwitch();
}

/**
 * Menu mobile du header : sur petit écran, les onglets, la langue et le lecteur audio se replient derrière
 * un bouton. Le bouton rappelle la section active. Sans effet sur grand écran (le CSS le masque).
 */
export function mountMobileNav(header: HTMLElement): void {
  if (header.querySelector('.nav-toggle')) return;
  const nav = header.querySelector<HTMLElement>('nav.tabs');
  const brand = header.querySelector<HTMLElement>('.brand');
  if (!nav || !brand) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-toggle';
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', tr('Ouvrir le menu', 'Open menu'));
  btn.innerHTML = '<span class="nav-toggle-label"></span><svg class="nav-toggle-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path class="bars" d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path class="cross" d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  brand.insertAdjacentElement('afterend', btn);
  const label = btn.querySelector<HTMLElement>('.nav-toggle-label')!;
  const refreshLabel = (): void => {
    const active = nav.querySelector<HTMLElement>('a.active');
    label.textContent = active?.textContent?.replace(/^\d+\.\s*/, '').trim() ?? '';
  };
  const setOpen = (open: boolean): void => {
    header.classList.toggle('nav-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? tr('Fermer le menu', 'Close menu') : tr('Ouvrir le menu', 'Open menu'));
  };
  btn.addEventListener('click', () => setOpen(!header.classList.contains('nav-open')));
  nav.addEventListener('click', (ev) => { if ((ev.target as HTMLElement).closest('a')) setOpen(false); });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') setOpen(false); });
  new MutationObserver(refreshLabel).observe(nav, { attributes: true, subtree: true, attributeFilter: ['class'] });
  refreshLabel();
}
