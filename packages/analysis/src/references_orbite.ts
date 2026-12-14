/**
 * Références INDÉPENDANTES de la mécanique orbitale et du bilan de vitesse (fiche 71) : état (r, v) construit À PARTIR des éléments orbitaux (repère périfocal, trois rotations),
 * éléments déduits de l'énergie et du moment cinétique (sans le vecteur excentricité), bilan de Tsiolkovsky par morceaux. N'importe rien du noyau ni du GNC.
 */
export interface OrbitSpec { aM: number; e: number; iDeg: number; raanDeg: number; argpDeg: number; nuDeg: number }

const rad = (d: number) => (d * Math.PI) / 180;
type V3 = [number, number, number];

/** Paramètre p = a(1 − e²) (a < 0 pour l'hyperbole ; p donné directement pour la parabole). */
export const semiLatusRectum = (o: OrbitSpec): number => o.aM * (1 - o.e * o.e);

/** État (r, v) inertiel de l'orbite : périfocal puis rotations R3(−Ω) R1(−i) R3(−ω). */
export function stateFromElements(mu: number, o: OrbitSpec): { r: V3; v: V3 } {
  const p = semiLatusRectum(o);
  const nu = rad(o.nuDeg);
  const rMag = p / (1 + o.e * Math.cos(nu));
  const rp: V3 = [rMag * Math.cos(nu), rMag * Math.sin(nu), 0];
  const k = Math.sqrt(mu / p);
  const vp: V3 = [-k * Math.sin(nu), k * (o.e + Math.cos(nu)), 0];
  const w = rad(o.argpDeg), i = rad(o.iDeg), O = rad(o.raanDeg);
  const rot = (x: V3): V3 => {
    // R3(ω)
    const x1: V3 = [Math.cos(w) * x[0] - Math.sin(w) * x[1], Math.sin(w) * x[0] + Math.cos(w) * x[1], x[2]];
    // R1(i)
    const x2: V3 = [x1[0], Math.cos(i) * x1[1] - Math.sin(i) * x1[2], Math.sin(i) * x1[1] + Math.cos(i) * x1[2]];
    // R3(Ω)
    return [Math.cos(O) * x2[0] - Math.sin(O) * x2[1], Math.sin(O) * x2[0] + Math.cos(O) * x2[1], x2[2]];
  };
  return { r: rot(rp), v: rot(vp) };
}

/** Éléments attendus par construction : énergie, moment cinétique, périgée et apogée (rayons), inclinaison. */
export function expectedElements(mu: number, o: OrbitSpec): { energy: number; h: number; rPeri: number; rApo: number; incDeg: number } {
  const p = semiLatusRectum(o);
  return { energy: o.e === 1 ? 0 : -mu / (2 * o.aM), h: Math.sqrt(mu * p), rPeri: p / (1 + o.e), rApo: o.e < 1 ? p / (1 - o.e) : Infinity, incDeg: o.iDeg };
}

/** Éléments déduits de (r, v) par une AUTRE voie que le vecteur excentricité : e = √(1 + 2 ε h²/µ²), a = −µ/(2ε), r_p = p/(1 + e), r_a = p/(1 − e). */
export function elementsFromEnergyMomentum(mu: number, r: V3, v: V3): { energy: number; h: number; e: number; aM: number; rPeri: number; rApo: number; incDeg: number } {
  const rm = Math.hypot(...r);
  const energy = 0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) - mu / rm;
  const hv: V3 = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]];
  const h = Math.hypot(...hv);
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h * h) / (mu * mu)));
  const p = (h * h) / mu;
  return { energy, h, e, aM: -mu / (2 * energy), rPeri: p / (1 + e), rApo: e < 1 ? p / (1 - e) : Infinity, incDeg: (Math.acos(hv[2] / h) * 180) / Math.PI };
}

/** Vitesse caractéristique idéale par morceaux : Σ vₑ,i · ln(mᵢ/mᵢ₊₁), avec vₑ = poussée/débit relevés à chaque image. */
export function piecewiseTsiolkovsky(ve: readonly number[], m: readonly number[]): number {
  let dv = 0;
  for (let i = 0; i + 1 < m.length; i += 1) dv += ve[i]! * Math.log(m[i]! / m[i + 1]!);
  return dv;
}

/** Position ECEF d'un point géodésique (WGS-84, a et f donnés) : N = a/√(1 − e² sin²φ), r = ((N + h) cosφ cosλ, (N + h) cosφ sinλ, (N(1 − e²) + h) sinφ). */
export function geodeticToEcef(latDeg: number, lonDeg: number, hM: number, a: number, f: number): V3 {
  const e2 = f * (2 - f);
  const phi = rad(latDeg), lam = rad(lonDeg);
  const n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  return [(n + hM) * Math.cos(phi) * Math.cos(lam), (n + hM) * Math.cos(phi) * Math.sin(lam), (n * (1 - e2) + hM) * Math.sin(phi)];
}
