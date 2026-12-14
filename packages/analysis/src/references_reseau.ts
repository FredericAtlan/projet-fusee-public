/**
 * Références INDÉPENDANTES du réseau de neurones (fiche 73) : propagation avant écrite avec une indexation propre (matrices par couche), générateur congruentiel pour des poids et entrées
 * reproductibles. N'importe rien du noyau ni du GNC.
 */
export interface MlpLike { inputSize: number; hiddenSizes: readonly number[]; outputSize: number; weights: readonly number[]; outputScale: readonly number[] }

/** Propagation avant : couches tanh puis couche de sortie LINÉAIRE, mise à l'échelle par sortie. */
export function forwardRef(spec: MlpLike, x: readonly number[]): number[] {
  const sizes = [spec.inputSize, ...spec.hiddenSizes, spec.outputSize];
  let a = Array.from({ length: spec.inputSize }, (_, i) => x[i] ?? 0);
  let off = 0;
  for (let l = 0; l + 1 < sizes.length; l += 1) {
    const nIn = sizes[l]!;
    const nOut = sizes[l + 1]!;
    // matrice W (nOut lignes × nIn colonnes) rangée ligne par ligne, puis biais b (nOut)
    const W: number[][] = Array.from({ length: nOut }, (_, j) => Array.from({ length: nIn }, (_, i) => spec.weights[off + j * nIn + i]!));
    const b = Array.from({ length: nOut }, (_, j) => spec.weights[off + nIn * nOut + j]!);
    const z = W.map((row, j) => row.reduce((s, w, i) => s + w * a[i]!, b[j]!));
    a = l + 2 === sizes.length ? z : z.map(Math.tanh);
    off += nIn * nOut + nOut;
  }
  return a.map((v, j) => v * (spec.outputScale[j] ?? 1));
}

/** Générateur congruentiel linéaire (Numerical Recipes) : uniforme dans [0, 1). */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/** Nombre de paramètres d'un perceptron : Σ (n_in·n_out + n_out). */
export const mlpParamCount = (nIn: number, hidden: readonly number[], nOut: number): number => { const s = [nIn, ...hidden, nOut]; let n = 0; for (let l = 0; l + 1 < s.length; l += 1) n += s[l]! * s[l + 1]! + s[l + 1]!; return n; };
