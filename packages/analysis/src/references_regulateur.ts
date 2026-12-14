/**
 * Références INDÉPENDANTES du noyau et du GNC pour le régulateur d'ascension et son coupe-bande (fiche 61). Aucune importation du noyau, des specs ni du GNC.
 */
const TWO_PI = 2 * Math.PI;

/** Réponse en fréquence CONTINUE exacte du coupe-bande : H(s) = (s² + 2ζ_n ω₀ s + ω₀²)/(s² + 2ζ_d ω₀ s + ω₀²). */
export function notchContinuous(f0Hz: number, zetaNum: number, zetaDen: number, fHz: number): { gain: number; phaseDeg: number } {
  const w0 = TWO_PI * f0Hz;
  const w = TWO_PI * fHz;
  const re = w0 * w0 - w * w;
  const nIm = 2 * zetaNum * w0 * w;
  const dIm = 2 * zetaDen * w0 * w;
  const num = Math.hypot(re, nIm);
  const den = Math.hypot(re, dIm);
  return { gain: num / den, phaseDeg: ((Math.atan2(nIm, re) - Math.atan2(dIm, re)) * 180) / Math.PI };
}

/** Profondeur du creux à f₀ : |H(jω₀)| = ζ_n/ζ_d. */
export const notchDepth = (zetaNum: number, zetaDen: number): number => zetaNum / zetaDen;

/** Gain et phase du fondamental de y(t) par rapport à x(t) = amp·sin(ωt), par moindres carrés sur la seconde moitié du signal. */
export function fitHarmonicTransfer(ts: readonly number[], ys: readonly number[], w: number, amp: number): { gain: number; phaseDeg: number } {
  let ss = 0, cc = 0, sc = 0, ysn = 0, yc = 0;
  for (let i = Math.floor(ts.length / 2); i < ts.length; i += 1) {
    const sn = Math.sin(w * ts[i]!);
    const cs = Math.cos(w * ts[i]!);
    ss += sn * sn; cc += cs * cs; sc += sn * cs; ysn += ys[i]! * sn; yc += ys[i]! * cs;
  }
  const det = ss * cc - sc * sc;
  const a = (ysn * cc - yc * sc) / det;
  const b = (yc * ss - ysn * sc) / det;
  return { gain: Math.hypot(a, b) / amp, phaseDeg: (Math.atan2(b, a) * 180) / Math.PI };
}

/** Loi de poussée en creux de Max-Q : 1 en dessous de q_début, décroît linéairement jusqu'à la poussée minimale à q_limite. */
export function bucketThrottle(q: number, qStart: number, qLimit: number, thrMin: number): number {
  if (q <= qStart) return 1;
  const frac = (q - qStart) / (qLimit - qStart);
  return Math.max(1 - frac * (1 - thrMin), thrMin);
}

/** Loi PD+I du régulateur : u = −(kp·e + ki·∫e − kd·ω), bornée à ±β_max. */
export function pdLaw(kp: number, kd: number, ki: number, e: number, omega: number, integral: number, betaMax: number): number {
  const u = -(kp * e + ki * integral - kd * omega);
  return Math.max(-betaMax, Math.min(betaMax, u));
}

/** Matrice C_{B/NED} d'un véhicule vertical dont l'axe est écarté de ε en TANGAGE de la cible verticale (ePitch = ε, eYaw = 0), à plat row-major. */
export function dcmPitchError(eps: number): Float64Array {
  const s = Math.sin(eps);
  const c = Math.cos(eps);
  return Float64Array.from([s, 0, -c, 0, 1, 0, c, 0, s]);
}
/** Idem en LACET (eYaw = ε, ePitch = 0). */
export function dcmYawError(eps: number): Float64Array {
  const s = Math.sin(eps);
  const c = Math.cos(eps);
  return Float64Array.from([s, 0, -c, -c, 0, -s, 0, 1, 0]);
}
