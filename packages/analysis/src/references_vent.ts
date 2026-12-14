/**
 * Références INDÉPENDANTES du vent (fiche 65) : rafale 1-cosinus, loi puissance de couche limite, jet-stream gaussien avec rotation d'azimut, turbulence de Dryden latérale
 * (variance et autocorrélation théoriques, variance exacte du schéma discret), statistiques d'une suite gaussienne. N'importe rien du noyau.
 */

/** Rafale 1-cosinus de MIL-F-8785C (d = durée totale = deux fois la « longueur de rafale » d_m du texte) : w = (w_m/2)(1 − cos(2π s/d)) sur ]0, d[. */
export function gustRef(s: number, wPeak: number, d: number): number {
  if (!(d > 0) || s <= 0 || s >= d) return 0;
  return 0.5 * wPeak * (1 - Math.cos((2 * Math.PI * s) / d));
}

/** Vent moyen : loi puissance (Hellmann) V10·(h/10)^α jusqu'à 15 km, puis décroissance exponentielle d'échelle 8 km ; h plancher 1 m. */
export function meanWindRef(hM: number, v10: number, alpha: number): number {
  const h = Math.max(hM, 1);
  return h <= 15000 ? v10 * Math.pow(h / 10, alpha) : v10 * Math.pow(1500, alpha) * Math.exp(-(h - 15000) / 8000);
}

/** Jet-stream : amplitude gaussienne exp(−((h − h_j)/W)²), azimut = azimut du cœur + rotation (deg/km) × (h − h_j). Renvoie [N, E]. */
export function jetRef(hM: number, peak: number, hJ: number, w: number, azDeg: number, veerDegPerKm: number): [number, number] {
  const h = Math.max(hM, 1);
  const z = (h - hJ) / w;
  const mag = peak * Math.exp(-z * z);
  const az = ((azDeg + veerDegPerKm * ((h - hJ) / 1000)) * Math.PI) / 180;
  return [mag * Math.cos(az), mag * Math.sin(az)];
}

/** Autocorrélation théorique du filtre de Dryden latéral normalisé : ρ(t) = (1 − t/(2τ)) e^{−t/τ}, τ = L/V (MIL-HDBK-1797, R(ξ) = σ²(1 − ξ/2L)e^{−ξ/L}, ξ = V t). */
export const drydenAcfRef = (t: number, tau: number): number => (1 - t / (2 * tau)) * Math.exp(-t / tau);

/**
 * Variance de sortie EXACTE du schéma discret du noyau, écrite d'après sa définition (Heun/RK2 sur la forme compagne z'' τ² + 2τ z' + z = u, bruit gardé constant sur le pas, variance π/dt),
 * par l'équation de Lyapunov discrète P = Φ P Φᵀ + Γ Γᵀ q, résolue par itération ; sortie y = g (z + √3 τ ż), g = σ√(L/(πV)). Vaut σ² quand dt → 0.
 */
export function drydenDiscreteVariance(sigma: number, L: number, V: number, dt: number): number {
  const tau = L / V;
  const a = [[0, 1], [-1 / (tau * tau), -2 / tau]]; // ż = A z + B u
  const b = [0, 1 / (tau * tau)];
  const mm = (x: number[][], y: number[][]) => x.map((r) => [0, 1].map((j) => r[0]! * y[0]![j]! + r[1]! * y[1]![j]!));
  const a2 = mm(a, a);
  const phi = [[1 + dt * a[0]![0]! + 0.5 * dt * dt * a2[0]![0]!, dt * a[0]![1]! + 0.5 * dt * dt * a2[0]![1]!], [dt * a[1]![0]! + 0.5 * dt * dt * a2[1]![0]!, 1 + dt * a[1]![1]! + 0.5 * dt * dt * a2[1]![1]!]];
  const ab = [a[0]![0]! * b[0]! + a[0]![1]! * b[1]!, a[1]![0]! * b[0]! + a[1]![1]! * b[1]!];
  const gam = [dt * b[0]! + 0.5 * dt * dt * ab[0]!, dt * b[1]! + 0.5 * dt * dt * ab[1]!];
  const q = Math.PI / dt;
  let p = [[0, 0], [0, 0]];
  for (let it = 0; it < 200000; it += 1) {
    const fp = mm(mm(phi, p), [[phi[0]![0]!, phi[1]![0]!], [phi[0]![1]!, phi[1]![1]!]]);
    const np = [[fp[0]![0]! + gam[0]! * gam[0]! * q, fp[0]![1]! + gam[0]! * gam[1]! * q], [fp[1]![0]! + gam[1]! * gam[0]! * q, fp[1]![1]! + gam[1]! * gam[1]! * q]];
    const d = Math.abs(np[0]![0]! - p[0]![0]!) + Math.abs(np[1]![1]! - p[1]![1]!);
    p = np;
    if (d < 1e-15 * (Math.abs(np[0]![0]!) + 1e-30)) break;
  }
  const g = sigma * Math.sqrt(L / (Math.PI * V));
  const c1 = Math.sqrt(3) * tau;
  return g * g * (p[0]![0]! + 2 * c1 * p[0]![1]! + c1 * c1 * p[1]![1]!);
}

/** Moments d'une suite : moyenne, variance, kurtosis excédentaire, corrélation de décalage 1. */
export function sampleMoments(x: ArrayLike<number>): { mean: number; variance: number; excessKurtosis: number; lag1: number } {
  const n = x.length;
  let m = 0;
  for (let i = 0; i < n; i += 1) m += x[i]!;
  m /= n;
  let v = 0, k = 0, c1 = 0;
  for (let i = 0; i < n; i += 1) { const d = x[i]! - m; v += d * d; k += d * d * d * d; if (i + 1 < n) c1 += d * (x[i + 1]! - m); }
  v /= n; k /= n; c1 /= n - 1;
  return { mean: m, variance: v, excessKurtosis: k / (v * v) - 3, lag1: c1 / v };
}

/** Autocorrélation empirique au décalage de `lag` échantillons. */
export function sampleAcf(x: ArrayLike<number>, lag: number): number {
  const n = x.length;
  let m = 0;
  for (let i = 0; i < n; i += 1) m += x[i]!;
  m /= n;
  let c = 0, v = 0;
  for (let i = 0; i < n; i += 1) { const d = x[i]! - m; v += d * d; if (i + lag < n) c += d * (x[i + lag]! - m); }
  return (c / (n - lag)) / (v / n);
}
