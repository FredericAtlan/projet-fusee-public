/**
 * Chargement des traductions du catalogue (overlays EN).
 *
 * Les fichiers `catalogue/en/...` ont la même structure que leurs originaux français (mêmes ids, symboles, nombres).
 * En anglais, l'overlay sert uniquement au rendu : quand il existe, ses clés recouvrent celles du français ;
 * sinon (fichier absent, clé absente) on retombe silencieusement sur le français. Un glob vide est valide.
 */
import { getLang } from '@projetfusee/specs';

export type GlobModules = Record<string, { default: unknown }>;

/** Nom de fichier (sans dossier) d'un chemin issu d'`import.meta.glob`. */
function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Overlay EN du fichier `fileName` (ex. `physiques.json`, `atmosphere.json`), ou `undefined` (langue FR ou fichier absent). */
export function overlayFor<T>(overlays: GlobModules, fileName: string): Partial<T> | undefined {
  if (getLang() !== 'en') return undefined;
  for (const [path, mod] of Object.entries(overlays)) {
    if (baseName(path) === fileName) return mod.default as Partial<T>;
  }
  return undefined;
}

/**
 * Document à afficher : le français, recouvert (clés de premier niveau) par l'overlay EN s'il existe et si la langue est 'en'.
 * Ne modifie pas l'objet français.
 */
export function localizedDoc<T extends object>(fr: T, overlays: GlobModules, fileName: string): T {
  const ov = overlayFor<T>(overlays, fileName);
  if (!ov || typeof ov !== 'object') return fr;
  return { ...fr, ...ov };
}
