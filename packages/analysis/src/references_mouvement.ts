/**
 * Références INDÉPENDANTES du noyau pour le mouvement 6-DOF (fiche 46). Aucune importation du noyau, des specs ni du GNC.
 *
 * Conventions écrites ici une fois pour toutes (elles sont celles de Shuster 1993, « A survey of attitude representations »,
 * et de tout manuel de dynamique du vol : Etkin, Stevens & Lewis) :
 *  - C est la matrice de passage du repère de référence vers le repère corps : v_corps = C v_ref ;
 *  - ses lignes sont les axes du corps exprimés dans le repère de référence ;
 *  - la cinématique est Ċ = −[ω×] C (ω = vitesse angulaire du corps, exprimée dans le corps) ;
 *  - la dynamique est I ω̇ = M − ω × (I ω).
 * Le quaternion q = (w, x, y, z) est lié à C par C = (w² − |v|²) I + 2 v vᵀ − 2 w [v×], v = (x, y, z).
 */

export type V3 = [number, number, number];
export type M3 = [number, number, number, number, number, number, number, number, number];

export const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
export const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const norm = (a: readonly number[]): number => Math.hypot(a[0]!, a[1]!, a[2]!);

/** Produit de deux matrices 3×3 (row-major). */
export function mul(a: readonly number[], b: readonly number[]): M3 {
  const o = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) for (let k = 0; k < 3; k += 1) o[3 * i + j]! += a[3 * i + k]! * b[3 * k + j]!;
  return o as M3;
}
export const transpose = (a: readonly number[]): M3 => [a[0]!, a[3]!, a[6]!, a[1]!, a[4]!, a[7]!, a[2]!, a[5]!, a[8]!];
export const apply = (m: readonly number[], v: readonly number[]): V3 => [dot(m.slice(0, 3), v), dot(m.slice(3, 6), v), dot(m.slice(6, 9), v)];

/** Rotations élémentaires passives (le repère tourne de a autour de son axe). */
export const rotX = (a: number): M3 => [1, 0, 0, 0, Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a)];
export const rotY = (a: number): M3 => [Math.cos(a), 0, -Math.sin(a), 0, 1, 0, Math.sin(a), 0, Math.cos(a)];
export const rotZ = (a: number): M3 => [Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 1];

/** C_{corps/NED} pour la séquence 3-2-1 (lacet ψ, tangage θ, roulis φ) : C = Rx(φ) Ry(θ) Rz(ψ). */
export const dcmFromEuler321 = (phi: number, theta: number, psi: number): M3 => mul(rotX(phi), mul(rotY(theta), rotZ(psi)));

/** C depuis le quaternion (w, x, y, z) : forme de Shuster 1993, écrite autrement que dans le noyau (terme en 2vvᵀ et produit vectoriel). */
export function dcmFromQuat(q: readonly number[]): M3 {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
  const w = q[0]! / n;
  const v: V3 = [q[1]! / n, q[2]! / n, q[3]! / n];
  const s = w * w - dot(v, v);
  const sk = [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0]; // [v×]
  const c = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) c[3 * i + j] = (i === j ? s : 0) + 2 * v[i]! * v[j]! - 2 * w * sk[3 * i + j]!;
  }
  return c as M3;
}

/** Angle de la rotation entre deux orientations C1 et C2 : arccos((tr(C2 C1ᵀ) − 1)/2). */
export function rotationAngle(c1: readonly number[], c2: readonly number[]): number {
  const d = mul(c2, transpose(c1));
  return Math.acos(Math.max(-1, Math.min(1, (d[0] + d[4] + d[8] - 1) / 2)));
}

/** Distance de Frobenius entre deux matrices. */
export const frob = (a: readonly number[], b: readonly number[]): number => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]!) ** 2, 0));

/** Solide libre (couple nul) à inertie principale diagonale : état [C (9), ω (3)], intégré par RK4 en DCM (sans quaternion). */
export function freeBodyDerivative(inertia: readonly [number, number, number], y: readonly number[]): number[] {
  const c = y.slice(0, 9);
  const w: V3 = [y[9]!, y[10]!, y[11]!];
  const iw: V3 = [inertia[0] * w[0], inertia[1] * w[1], inertia[2] * w[2]];
  const wxIw = cross(w, iw);
  const dw: V3 = [-wxIw[0] / inertia[0], -wxIw[1] / inertia[1], -wxIw[2] / inertia[2]];
  const skw = [0, -w[2], w[1], w[2], 0, -w[0], -w[1], w[0], 0];
  const dc = mul(skw, c).map((x) => -x); // Ċ = −[ω×] C
  return [...dc, ...dw];
}

export function freeBodyRk4(inertia: readonly [number, number, number], y0: readonly number[], h: number, steps: number): number[] {
  let y = [...y0];
  for (let s = 0; s < steps; s += 1) {
    const f = (u: number[]) => freeBodyDerivative(inertia, u);
    const add = (u: number[], v: number[], k: number) => u.map((x, i) => x + k * v[i]!);
    const k1 = f(y);
    const k2 = f(add(y, k1, h / 2));
    const k3 = f(add(y, k2, h / 2));
    const k4 = f(add(y, k3, h));
    y = y.map((x, i) => x + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
  }
  return y;
}

/**
 * Solution EXACTE du solide de révolution libre autour de l'axe x (I_x ≠ I_t = I_y = I_z) : ω_x constant ;
 * (ω_y, ω_z) tourne à la vitesse λ = (I_t − I_x)/I_t · ω_x (Euler 1758 ; Goldstein, § 5.6).
 */
export function symmetricTopOmega(ix: number, it: number, w0: readonly number[], t: number): V3 {
  const lam = ((it - ix) / it) * w0[0]!;
  const c = Math.cos(lam * t);
  const s = Math.sin(lam * t);
  return [w0[0]!, w0[1]! * c + w0[2]! * s, -w0[1]! * s + w0[2]! * c];
}

/** Invariants d'un solide libre : moment cinétique dans le repère de référence (Cᵀ I ω) et énergie cinétique de rotation. */
export function freeBodyInvariants(inertia: readonly [number, number, number], c: readonly number[], w: readonly number[]): { L: V3; T: number } {
  const iw: V3 = [inertia[0] * w[0]!, inertia[1] * w[1]!, inertia[2] * w[2]!];
  return { L: apply(transpose(c), iw), T: 0.5 * dot(w, iw) };
}

/** Poussée constante dans la direction n (vecteur unitaire inertiel), masse décroissante à débit constant, gravité newtonienne sphérique. */
export function thrustedPointMass(mu: number, y0: readonly number[], thrustN: number, mdot: number, dir: readonly number[], h: number, steps: number): number[] {
  const f = (y: number[]) => {
    const r = Math.hypot(y[0]!, y[1]!, y[2]!);
    const a = thrustN / y[6]!;
    return [y[3]!, y[4]!, y[5]!, -(mu * y[0]!) / r ** 3 + a * dir[0]!, -(mu * y[1]!) / r ** 3 + a * dir[1]!, -(mu * y[2]!) / r ** 3 + a * dir[2]!, -mdot];
  };
  let y = [...y0];
  for (let s = 0; s < steps; s += 1) {
    const add = (u: number[], v: number[], k: number) => u.map((x, i) => x + k * v[i]!);
    const k1 = f(y);
    const k2 = f(add(y, k1, h / 2));
    const k3 = f(add(y, k2, h / 2));
    const k4 = f(add(y, k3, h));
    y = y.map((x, i) => x + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
  }
  return y;
}
