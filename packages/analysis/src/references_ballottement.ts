/**
 * Références INDÉPENDANTES du noyau pour le ballottement (fiche 51). Aucune importation du noyau, des specs ni du GNC.
 * Sources : H. N. Abramson (éd.), « The Dynamic Behavior of Liquids in Moving Containers », NASA SP-106, 1966 (V33) :
 *  - éq. (6.18) : ω_n² = (2ξ_n g/d)·tanh(2ξ_n h/d), d = 2R, ξ_n zéros de J₁' ; valeurs ξ₁..ξ₄ = 1,841 ; 5,331 ; 8,536 ; 11,706 (p. 57 du livre) ;
 *  - éq. (6.27) : m_n/m_T = tanh(2ξ_n h/d) / [ξ_n (h/d)(ξ_n² − 1)] ; éq. (6.28) : h_n/h = ½ − (d/(ξ_n h))·tanh(ξ_n h/d) (au-dessus du centre de gravité du liquide) ;
 *  - éq. (4.14) à (4.16) : γ = 0,473·e^{−5,52 d_s/R}·C₁·(z̄/R)·C_D ; C_D = 15[(2π/C₁)e^{−1,84 d_s/R}(z̄/R)]^{−1/2} ; donc γ = 2,83·e^{−4,6 d_s/R}·C₁^{3/2}·(z̄/R)^{1/2} ;
 *  - tableau 4.1 (p. 108) : amortissements MESURÉS d'un anneau plat dans un réservoir cylindrique (O'Neill, réf. 4.6), eau, C = 0,235.
 */

/**
 * Fonction de Bessel J_n(x) par l'intégrale de Bessel J_n(x) = (1/π)∫₀^π cos(nτ − x sin τ) dτ. L'intégrande est paire et 2π-périodique : la règle des
 * trapèzes sur [0, π] converge alors géométriquement (précision de l'ordre de 10⁻¹⁵ avec 2000 pas, recoupée avec scipy.special.jnp_zeros).
 */
export function besselJ(n: number, x: number, steps = 2000): number {
  const h = Math.PI / steps;
  let s = 0.5 * (Math.cos(0) + Math.cos(n * Math.PI));
  for (let i = 1; i < steps; i += 1) {
    const tau = i * h;
    s += Math.cos(n * tau - x * Math.sin(tau));
  }
  return (s * h) / Math.PI;
}

/** J₁'(x) = J₀(x) − J₁(x)/x. */
export const besselJ1Prime = (x: number): number => besselJ(0, x) - besselJ(1, x) / x;

/** Zéros ξ_n de J₁' (bissection sur des intervalles de changement de signe). */
export function sloshRoots(n: number): number[] {
  const roots: number[] = [];
  let x = 0.5;
  while (roots.length < n) {
    const a = x;
    const b = x + 0.1;
    if (besselJ1Prime(a) * besselJ1Prime(b) < 0) {
      let lo = a;
      let hi = b;
      for (let i = 0; i < 80; i += 1) {
        const mid = 0.5 * (lo + hi);
        if (besselJ1Prime(lo) * besselJ1Prime(mid) <= 0) hi = mid;
        else lo = mid;
      }
      roots.push(0.5 * (lo + hi));
    }
    x += 0.1;
  }
  return roots;
}

/** Valeurs imprimées dans NASA SP-106 (chapitre 2, p. 57 du livre, p. 63 du PDF) : ξ₁ = 1,841 ; ξ₂ = 5,331 ; ξ₃ = 8,536 ; ξ₄ = 11,706. */
export const XI_PRINTED = [1.841, 5.331, 8.536, 11.706] as const;

/** Pulsation du mode n : ω² = (ξ_n g/R)·tanh(ξ_n h/R). */
export const sloshOmega = (xi: number, g: number, r: number, h: number): number => Math.sqrt(((xi * g) / r) * Math.tanh((xi * h) / r));
/** Rapport de masse m_n/m_T (éq. 6.27 avec d = 2R). */
export const sloshMassRatio = (xi: number, r: number, h: number): number => Math.tanh((2 * xi * h) / (2 * r)) / (xi * (h / (2 * r)) * (xi * xi - 1));
/** Hauteur du ressort-masse AU-DESSUS DU FOND du réservoir : h/2 + h_n (éq. 6.28). */
export const sloshSpringHeightFromBottom = (xi: number, r: number, h: number): number => h / 2 + h * (0.5 - ((2 * r) / (xi * h)) * Math.tanh((xi * h) / (2 * r)));

/** Amortissement de Miles (SP-106, éq. 4.16) : γ = 2,83·e^{−4,6 d_s/R}·C₁^{3/2}·(z̄/R)^{1/2}. */
export const milesDamping = (dsOverR: number, c1: number, zOverR: number): number => 2.83 * Math.exp(-4.6 * dsOverR) * c1 ** 1.5 * Math.sqrt(zOverR);
/** Coefficient 2,83 recalculé par substitution de (4.15) dans (4.14) : 0,473·15/√(2π). */
export const milesPrefactorDerived = (): number => (0.473 * 15) / Math.sqrt(2 * Math.PI);

export interface DampingPoint {
  readonly dsOverR: number;
  readonly zOverR: number;
  readonly gamma: number;
}
/** Tableau 4.1 de NASA SP-106 (p. 108) : anneau plat, (h − d_s)/R = 2,11, C₁ = 0,235, R = 15,1 cm, eau. Valeurs imprimées (pas lues sur une courbe). */
function pts(d: number, z: number[], g: number[]): DampingPoint[] {
  return z.map((zz, i) => ({ dsOverR: d, zOverR: zz, gamma: g[i]! }));
}
export const TABLE_4_1: Record<'ring' | 'drive' | 'decay' | 'anchor', DampingPoint[]> = {
  ring: [...pts(0.168, [0.05, 0.082, 0.11, 0.09, 0.064], [0.019, 0.024, 0.027, 0.023, 0.024]), ...pts(0.253, [0.15, 0.12, 0.11], [0.026, 0.027, 0.026]), ...pts(0.505, [0.19, 0.17, 0.16, 0.14, 0.13], [0.0085, 0.0071, 0.0075, 0.0064, 0.0061])],
  drive: [...pts(0.168, [0.05, 0.082, 0.11, 0.09, 0.064], [0.029, 0.025, 0.026, 0.021, 0.027]), ...pts(0.253, [0.15, 0.12, 0.11], [0.027, 0.031, 0.031]), ...pts(0.505, [0.19, 0.17, 0.16, 0.14, 0.13], [0.012, 0.0093, 0.0091, 0.0094, 0.0079])],
  decay: [
    ...pts(0.168, [0.044, 0.029, 0.042, 0.024, 0.015, 0.036, 0.027, 0.017, 0.012, 0.0085, 0.006], [0.02, 0.015, 0.026, 0.019, 0.014, 0.03, 0.03, 0.021, 0.019, 0.017, 0.015]),
    ...pts(0.253, [0.052, 0.04, 0.031, 0.022, 0.017, 0.051, 0.039, 0.026, 0.02, 0.015], [0.016, 0.014, 0.013, 0.01, 0.009, 0.012, 0.012, 0.015, 0.011, 0.0087]),
    ...pts(0.505, [0.032, 0.023, 0.017, 0.013, 0.034, 0.028, 0.024, 0.021], [0.0055, 0.0052, 0.0052, 0.0044, 0.0065, 0.0047, 0.0044, 0.0047]),
  ],
  anchor: [
    ...pts(0.168, [0.042, 0.024, 0.015, 0.036, 0.027, 0.017, 0.012, 0.0085, 0.006], [0.017, 0.017, 0.012, 0.026, 0.02, 0.022, 0.015, 0.014, 0.014]),
    ...pts(0.253, [0.052, 0.04, 0.031, 0.022, 0.051, 0.039, 0.026, 0.02, 0.015], [0.025, 0.016, 0.014, 0.011, 0.022, 0.015, 0.011, 0.01, 0.01]),
    ...pts(0.505, [0.032, 0.023, 0.017, 0.013, 0.034, 0.028, 0.024, 0.021], [0.0079, 0.0059, 0.0047, 0.0039, 0.0062, 0.0052, 0.0058, 0.0041]),
  ],
};
export const TABLE_4_1_C1 = 0.235;

/**
 * Tank + masse de ballottement, SANS force extérieure, avec la dynamique EXACTE de deux corps (la réaction du ressort accélère le réservoir et la masse de ballottement
 * voit l'accélération du réservoir) : (M − m_s)·a_t = K ρ + c ρ̇ ; ρ̈ = −ω²ρ − 2ζωρ̇ − a_t. M = masse totale (réservoir + masse de ballottement).
 */
export function exactTwoBody(mTotal: number, mSlosh: number, omega: number, zeta: number, rho0: number, h: number, steps: number): { rho: number; rhoDot: number; vTank: number } {
  const K = mSlosh * omega * omega;
  const c = 2 * zeta * omega * mSlosh;
  let s = [rho0, 0, 0]; // ρ, ρ̇, v_tank
  const f = (u: number[]): number[] => {
    const at = (K * u[0]! + c * u[1]!) / (mTotal - mSlosh);
    return [u[1]!, -omega * omega * u[0]! - 2 * zeta * omega * u[1]! - at, at];
  };
  for (let i = 0; i < steps; i += 1) {
    const add = (a: number[], b: number[], k: number) => a.map((x, j) => x + k * b[j]!);
    const k1 = f(s);
    const k2 = f(add(s, k1, h / 2));
    const k3 = f(add(s, k2, h / 2));
    const k4 = f(add(s, k3, h));
    s = s.map((x, j) => x + (h / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!));
  }
  return { rho: s[0]!, rhoDot: s[1]!, vTank: s[2]! };
}
