import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Parité FR/EN du catalogue : chaque fichier de `catalogue/en/` a exactement la structure de son original
 * (mêmes clés, mêmes longueurs de tableaux, mêmes nombres/booléens/null). Seuls les textes peuvent différer.
 * Un texte long resté identique au français (et contenant des accents) est signalé comme non traduit.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function compare(fr: unknown, en: unknown, where: string, issues: string[], untranslated: string[]): void {
  if (Array.isArray(fr)) {
    if (!Array.isArray(en) || en.length !== fr.length) { issues.push(`${where}: tableau de longueur différente`); return; }
    fr.forEach((v, i) => compare(v, en[i], `${where}[${i}]`, issues, untranslated));
  } else if (fr !== null && typeof fr === 'object') {
    if (en === null || typeof en !== 'object' || Array.isArray(en)) { issues.push(`${where}: objet attendu`); return; }
    const kf = Object.keys(fr as object), ke = Object.keys(en as object);
    if (kf.join('|') !== ke.join('|')) { issues.push(`${where}: clés différentes`); return; }
    for (const k of kf) compare((fr as Record<string, unknown>)[k], (en as Record<string, unknown>)[k], `${where}.${k}`, issues, untranslated);
  } else if (typeof fr === 'string') {
    if (typeof en !== 'string') { issues.push(`${where}: chaîne attendue`); return; }
    // Formules LaTeX et titres de références bibliographiques d'origine française : conservés tels quels.
    if (fr === en && fr.length > 60 && /[àâçéèêëîïôùûüœ]/i.test(fr) && !/\.latex$|sources\[\d+\]\.titre$/.test(where)) untranslated.push(where);
  } else if (fr !== en) issues.push(`${where}: valeur ${JSON.stringify(fr)} ≠ ${JSON.stringify(en)}`);
}

const PAIRS: Array<[string, string]> = [['catalogue/physiques.json', 'catalogue/en/physiques.json']];
for (const f of fs.readdirSync(path.join(ROOT, 'catalogue/verifications'))) {
  if (f.endsWith('.json')) PAIRS.push([`catalogue/verifications/${f}`, `catalogue/en/verifications/${f}`]);
}

describe('Catalogue anglais : parité de structure avec le français', () => {
  for (const [frRel, enRel] of PAIRS) {
    it(enRel, () => {
      expect(fs.existsSync(path.join(ROOT, enRel)), `fichier anglais manquant : ${enRel}`).toBe(true);
      const fr = JSON.parse(fs.readFileSync(path.join(ROOT, frRel), 'utf-8'));
      const en = JSON.parse(fs.readFileSync(path.join(ROOT, enRel), 'utf-8'));
      const issues: string[] = [];
      const untranslated: string[] = [];
      compare(fr, en, '$', issues, untranslated);
      expect(issues.slice(0, 10)).toEqual([]);
      expect(untranslated.slice(0, 10), 'longs textes restés en français').toEqual([]);
    });
  }
});
