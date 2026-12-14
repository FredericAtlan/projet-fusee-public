/**
 * Références INDÉPENDANTES des campagnes Monte Carlo (fiche 68) : propriétés exactes de l'hypercube latin (une valeur par strate, bornes, moments, fonction de répartition),
 * moyenne et écart-type de population ou d'échantillon, corrélation. N'importe rien du noyau ni du GNC.
 */

/** Pour chaque colonne : nombre de strates [i/n, (i+1)/n[ contenant exactement une valeur ; renvoie le nombre de colonnes NON stratifiées. */
export function nonStratifiedColumns(sample: readonly (readonly number[])[]): number {
  const n = sample.length;
  const dims = sample[0]?.length ?? 0;
  let bad = 0;
  for (let d = 0; d < dims; d += 1) {
    const seen = new Array<number>(n).fill(0);
    for (const row of sample) { const k = Math.floor(row[d]! * n); if (k >= 0 && k < n) seen[k]! += 1; else seen[0]! += 1000; }
    if (seen.some((c) => c !== 1)) bad += 1;
  }
  return bad;
}

export const meanRef = (x: readonly number[]): number => x.reduce((a, b) => a + b, 0) / x.length;
/** Variance de population (division par n). */
export const popVarRef = (x: readonly number[]): number => { const m = meanRef(x); return x.reduce((a, b) => a + (b - m) ** 2, 0) / x.length; };
/** Écart-type d'échantillon (division par n − 1). */
export const sampleSigmaRef = (x: readonly number[]): number => Math.sqrt((popVarRef(x) * x.length) / (x.length - 1));
export function corrRef(a: readonly number[], b: readonly number[]): number {
  const ma = meanRef(a);
  const mb = meanRef(b);
  let c = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { c += (a[i]! - ma) * (b[i]! - mb); va += (a[i]! - ma) ** 2; vb += (b[i]! - mb) ** 2; }
  return c / Math.sqrt(va * vb);
}
/** Écart maximal entre la fonction de répartition empirique et celle de la loi uniforme (statistique de Kolmogorov-Smirnov). */
export function ksUniform(x: readonly number[]): number {
  const s = [...x].sort((a, b) => a - b);
  let d = 0;
  for (let i = 0; i < s.length; i += 1) d = Math.max(d, Math.abs(s[i]! - i / s.length), Math.abs(s[i]! - (i + 1) / s.length));
  return d;
}
