/**
 * Références INDÉPENDANTES du noyau pour la flexion (fiche 50) : poutre libre-libre d'Euler-Bernoulli (solution exacte), oscillateur amorti, et mesures publiées
 * du lanceur Saturn SA-1 (NASA TN D-1956). Aucune importation du noyau, des specs ni du GNC.
 */

/** Racines β_n·L de cos(βL)·cosh(βL) = 1 (poutre uniforme libre-libre), par bissection : 4,7300 ; 7,8532 ; 10,9956 ; 14,1372. */
export function freeFreeRoots(n: number): number[] {
  const f = (x: number) => Math.cos(x) * Math.cosh(x) - 1;
  const roots: number[] = [];
  let x = 1;
  while (roots.length < n) {
    const a = x;
    const b = x + 0.05;
    if (f(a) * f(b) < 0) {
      let lo = a;
      let hi = b;
      for (let i = 0; i < 200; i += 1) {
        const mid = 0.5 * (lo + hi);
        if (f(lo) * f(mid) <= 0) hi = mid;
        else lo = mid;
      }
      roots.push(0.5 * (lo + hi));
    }
    x += 0.05;
  }
  return roots;
}

/** Déformée Y(ξ) et pente dY/dξ (ξ = x/L depuis l'une des extrémités) du mode de racine βL, avant normalisation. */
export function freeFreeShape(bL: number, xi: number): { y: number; dy: number } {
  const s = (Math.cosh(bL) - Math.cos(bL)) / (Math.sinh(bL) - Math.sin(bL));
  const y = Math.cosh(bL * xi) + Math.cos(bL * xi) - s * (Math.sinh(bL * xi) + Math.sin(bL * xi));
  const dy = bL * (Math.sinh(bL * xi) - Math.sin(bL * xi) - s * (Math.cosh(bL * xi) + Math.cos(bL * xi)));
  return { y, dy };
}

/** Norme ∫₀¹ Y² dξ par quadrature de Simpson (n pairs). */
export function shapeNorm(bL: number, n = 4000): number {
  const h = 1 / n;
  let s = 0;
  for (let i = 0; i <= n; i += 1) {
    const y = freeFreeShape(bL, i * h).y;
    s += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * y * y;
  }
  return Math.sqrt((s * h) / 3);
}

/** ∫₀¹ Y_a·Y_b dξ (orthogonalité des modes). */
export function shapeInner(bA: number, bB: number, n = 4000): number {
  const h = 1 / n;
  let s = 0;
  for (let i = 0; i <= n; i += 1) {
    s += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * freeFreeShape(bA, i * h).y * freeFreeShape(bB, i * h).y;
  }
  return (s * h) / 3;
}

/** Réponse libre exacte d'un oscillateur amorti η̈ + 2ζωη̇ + ω²η = 0 avec η(0) = η₀, η̇(0) = 0. */
export function freeDecay(eta0: number, zeta: number, omega: number, t: number): number {
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return eta0 * Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
}

/**
 * Lanceur Saturn SA-1 (NASA TN D-1956, Hanson & Doggett 1963, tableau I et figure 5, p. 8 et 15) : valeurs PLEIN ÉCHELLE lues dans le rapport.
 * Longueur déduite de la maquette (3,238 ft à l'échelle 0,02). Le diamètre N'EST PAS dans le rapport : 6,52 m (premier étage du Saturn I) est une valeur
 * connue du domaine public, NON lue dans le rapport.
 */
export const SATURN_SA1 = {
  weightLb: 6.44e5,
  massKg: 6.44e5 * 0.45359237,
  lengthM: (3.238 / 0.02) * 0.3048,
  diameterM: 6.52,
  cgFromRearM: 729 * 0.0254,
  firstBendingHzTable: 2.9, // tableau I
  firstBendingHzFigure: 2.83, // figure 5 (cas à 1,3 de Mach)
  /** Nœuds de la première déformée mesurée (maquette, figure 5), x/L : lus à l'œil ±0,03. */
  nodesMeasured: [0.28, 0.78],
} as const;
