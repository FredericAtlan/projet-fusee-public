/**
 * Internationalisation minimale : langue courante (fr par défaut) et fonction `tr(fr, en)`.
 * Le français est la langue de référence ; chaque texte affiché porte sa version anglaise à côté.
 * Détection (dans l'ordre) : paramètre d'URL `?lang=`, `localStorage['fusee-lang']`, nom du Worker
 * (le Web Worker du banc reçoit la langue par son nom), variable d'environnement FUSEE_LANG (CLI).
 * Changer de langue dans le navigateur recharge la page : la langue est donc fixe pendant la vie d'un module.
 */
export type Lang = 'fr' | 'en';

export const LANG_STORAGE_KEY = 'fusee-lang';

function detectLang(): Lang {
  const g = globalThis as Record<string, any>;
  try {
    const q = new URLSearchParams(g.location?.search ?? '').get('lang');
    if (q === 'en' || q === 'fr') {
      try { g.localStorage?.setItem(LANG_STORAGE_KEY, q); } catch { /* ignore */ }
      return q;
    }
  } catch { /* ignore */ }
  try {
    const s = g.localStorage?.getItem(LANG_STORAGE_KEY);
    if (s === 'en' || s === 'fr') return s;
  } catch { /* ignore */ }
  if (g.WorkerGlobalScope && (g.name === 'en' || g.name === 'fr')) return g.name as Lang;
  const e = g.process?.env?.FUSEE_LANG;
  if (e === 'en' || e === 'fr') return e;
  return 'fr';
}

let current: Lang = detectLang();

export function getLang(): Lang {
  return current;
}

/** Force la langue (tests, CLI). Dans le navigateur, préférer `switchLang` (apps/shared/i18n_dom.ts). */
export function setLang(lang: Lang): void {
  current = lang;
}

/** Texte selon la langue courante : `tr('Bibliothèque', 'Library')`. */
export function tr(fr: string, en: string): string {
  return current === 'en' ? en : fr;
}

/** Choisit entre deux valeurs quelconques (objets, tableaux) selon la langue. */
export function pick<T>(fr: T, en: T): T {
  return current === 'en' ? en : fr;
}
