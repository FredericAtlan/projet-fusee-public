/**
 * Références INDÉPENDANTES du noyau pour l'atmosphère (fiche 45). Aucune importation du noyau, des specs ni du GNC.
 *
 * Source primaire : « U.S. Standard Atmosphere, 1976 » (NOAA / NASA / USAF, NASA-TM-X-74335), copie conservée dans
 * apps/public/preuves/noaa/. Les constantes viennent du tableau 2 (p. 2), du tableau 3 (p. 3) et du tableau 4 (p. 3) ; les lignes de
 * comparaison viennent du tableau I « Geometric Altitude, Metric Units » (pages 51 à 69 du document, lues sur les images numérisées).
 */

/** Tableau 3 : masses molaires [kg/kmol] et fractions volumiques de l'air sec au niveau de la mer (p. 3). */
export const US76_AIR_COMPOSITION: readonly { gas: string; m: number; f: number }[] = [
  { gas: 'N2', m: 28.0134, f: 0.78084 },
  { gas: 'O2', m: 31.9988, f: 0.209476 },
  { gas: 'Ar', m: 39.948, f: 0.00934 },
  { gas: 'CO2', m: 44.00995, f: 0.000314 },
  { gas: 'Ne', m: 20.183, f: 0.00001818 },
  { gas: 'He', m: 4.0026, f: 0.00000524 },
  { gas: 'Kr', m: 83.8, f: 0.00000114 },
  { gas: 'Xe', m: 131.3, f: 0.000000087 },
  { gas: 'CH4', m: 16.04303, f: 0.000002 },
  { gas: 'H2', m: 2.01594, f: 0.0000005 },
];

/** Constantes adoptées (tableau 2 et texte de la p. 3). */
export const US76_CONSTANTS = {
  g0: 9.80665, // m/s² (tableau 2)
  p0: 1.01325e5, // Pa (tableau 2 : « 1.013250 × 10⁵ N/m² »)
  t0: 288.15, // K
  gamma: 1.4,
  rStar: 8.31432e3, // N·m/(kmol·K) — texte p. 3 ; la ligne du tableau 2 imprime « ×10⁻³ » : coquille signalée dans l'erratum joint au PDF
  r0: 6356766.0, // m — tableau 2 imprime « 6.356766×10⁶ km » (unité fausse, valeur 6356,766 km ; erratum joint au PDF)
} as const;

/** Tableau 4 (p. 3) : niveaux de référence H_b [m'] et gradients L_b [K/m'] ; le niveau 7 s'arrête à 84,8520 km. */
export const US76_LAYERS: readonly { hb: number; lb: number }[] = [
  { hb: 0, lb: -0.0065 },
  { hb: 11_000, lb: 0 },
  { hb: 20_000, lb: 0.001 },
  { hb: 32_000, lb: 0.0028 },
  { hb: 47_000, lb: 0 },
  { hb: 51_000, lb: -0.0028 },
  { hb: 71_000, lb: -0.002 },
];
export const US76_H_TOP = 84_852.0;

/** Masse molaire moyenne de l'air sec au niveau de la mer, calculée depuis le tableau 3 (≈ 28,9644). */
export function us76MeanMolarMass(): number {
  const sumF = US76_AIR_COMPOSITION.reduce((a, g) => a + g.f, 0);
  return US76_AIR_COMPOSITION.reduce((a, g) => a + g.f * g.m, 0) / sumF;
}

/** Constante spécifique de l'air R = R* / M₀ [J/(kg·K)]. */
export function us76SpecificGasConstant(): number {
  return US76_CONSTANTS.rStar / us76MeanMolarMass();
}

/** Altitude géopotentielle H = r₀ Z / (r₀ + Z) [m'] pour une altitude géométrique Z [m]. */
export function geopotentialFromGeometric(zM: number): number {
  const { r0 } = US76_CONSTANTS;
  return (r0 * zM) / (r0 + zM);
}

export interface Us76State {
  readonly temperatureK: number;
  readonly pressurePa: number;
  readonly densityKgM3: number;
  readonly soundSpeedMS: number;
}

/**
 * Atmosphère US 1976 de 0 à 86 km géométriques (équations du document : température linéaire par couche, pression par
 * l'équation hydrostatique, ρ = P M₀ / (R* T)). Les pressions de base sont RECALCULÉES de proche en proche depuis P₀.
 * Hors du domaine (≥ 86 km) : renvoie null — le document utilise alors d'autres équations (diffusion), non reprises ici.
 */
export function us76Reference(zM: number, rOverride?: number): Us76State | null {
  const { g0, p0, t0, gamma } = US76_CONSTANTS;
  const r = rOverride ?? us76SpecificGasConstant();
  const h = geopotentialFromGeometric(Math.max(zM, 0));
  if (h > US76_H_TOP + 1e-9) return null;
  let tb: number = t0;
  let pb: number = p0;
  for (let i = 0; i < US76_LAYERS.length; i += 1) {
    const { hb, lb } = US76_LAYERS[i]!;
    const hNext = i + 1 < US76_LAYERS.length ? US76_LAYERS[i + 1]!.hb : US76_H_TOP;
    const hTop = Math.min(h, hNext);
    const dh = hTop - hb;
    const tTop = tb + lb * dh;
    const pTop = Math.abs(lb) < 1e-12 ? pb * Math.exp((-g0 * dh) / (r * tb)) : pb * Math.pow(tTop / tb, -g0 / (r * lb));
    if (h <= hNext || i === US76_LAYERS.length - 1) {
      return { temperatureK: tTop, pressurePa: pTop, densityKgM3: pTop / (r * tTop), soundSpeedMS: Math.sqrt(gamma * r * tTop) };
    }
    tb = tTop;
    pb = pTop;
  }
  return null;
}

/**
 * Lignes du tableau I du document primaire (« Geometric Altitude, Metric Units »), lues sur les images numérisées de la copie conservée.
 * Z [m], T [K], P [mb] (1 mb = 100 Pa), ρ [kg/m³] ; `page` = numéro de page imprimé du document.
 */
export const US76_TABLE_I: readonly { z: number; t: number; pMb: number; rho: number; page: number }[] = [
  { z: 0, t: 288.15, pMb: 1.01325e3, rho: 1.225, page: 53 },
  { z: 1000, t: 281.651, pMb: 8.9876e2, rho: 1.1117, page: 53 },
  { z: 2000, t: 275.154, pMb: 7.9501e2, rho: 1.0066, page: 53 },
  { z: 11000, t: 216.774, pMb: 2.2699e2, rho: 3.648e-1, page: 59 },
  { z: 12000, t: 216.65, pMb: 1.9399e2, rho: 3.1194e-1, page: 59 },
  { z: 15000, t: 216.65, pMb: 1.2111e2, rho: 1.9476e-1, page: 59 },
  { z: 18000, t: 216.65, pMb: 7.5652e1, rho: 1.2165e-1, page: 59 },
  { z: 20000, t: 216.65, pMb: 5.5293e1, rho: 8.891e-2, page: 61 },
  { z: 25000, t: 221.552, pMb: 2.5492e1, rho: 4.0084e-2, page: 61 },
  { z: 30000, t: 226.509, pMb: 1.197e1, rho: 1.841e-2, page: 63 },
  { z: 32000, t: 228.49, pMb: 8.8908, rho: 1.3555e-2, page: 63 },
  { z: 40000, t: 250.35, pMb: 2.8714, rho: 3.9957e-3, page: 65 },
  { z: 45000, t: 264.164, pMb: 1.491, rho: 1.9663e-3, page: 65 },
  { z: 50000, t: 270.65, pMb: 7.9779e-1, rho: 1.0269e-3, page: 65 },
  { z: 55000, t: 260.771, pMb: 4.2525e-1, rho: 5.681e-4, page: 65 },
  { z: 60000, t: 247.021, pMb: 2.1958e-1, rho: 3.0968e-4, page: 67 },
  { z: 65000, t: 233.292, pMb: 1.0929e-1, rho: 1.6321e-4, page: 67 },
  { z: 70000, t: 219.585, pMb: 5.2209e-2, rho: 8.2829e-5, page: 67 },
  { z: 75000, t: 208.399, pMb: 2.3881e-2, rho: 3.9921e-5, page: 67 },
  { z: 80000, t: 198.639, pMb: 1.0524e-2, rho: 1.8458e-5, page: 67 },
  { z: 85000, t: 188.893, pMb: 4.4568e-3, rho: 8.2196e-6, page: 67 },
];

/**
 * Lignes du même tableau de 86 à 200 km (températures cinétiques ; la composition change, la loi n'est plus celle de 0–86 km), lues sur les images
 * des pages 68 et 69 (PDF 83 et 84) : pas de 1 km (2 km de 86 à 100 km, 5 km de 160 à 190 km, puis 200 km). Contrôle de lecture : P/(ρT) varie lentement et sans à-coup d'une ligne à l'autre.
 */
export const US76_TABLE_I_HIGH: readonly { z: number; t: number; pMb: number; rho: number; page: number }[] = [
  { z: 86000, t: 186.87, pMb: 3.7338e-3, rho: 6.958e-6, page: 68 },
  { z: 87000, t: 186.87, pMb: 3.1259e-3, rho: 5.824e-6, page: 68 },
  { z: 88000, t: 186.87, pMb: 2.6173e-3, rho: 4.875e-6, page: 68 },
  { z: 89000, t: 186.87, pMb: 2.1919e-3, rho: 4.081e-6, page: 68 },
  { z: 90000, t: 186.87, pMb: 1.8359e-3, rho: 3.416e-6, page: 68 },
  { z: 92000, t: 186.96, pMb: 1.2887e-3, rho: 2.393e-6, page: 68 },
  { z: 93000, t: 187.25, pMb: 1.0801e-3, rho: 2.000e-6, page: 68 },
  { z: 94000, t: 187.74, pMb: 9.0560e-4, rho: 1.670e-6, page: 68 },
  { z: 95000, t: 188.42, pMb: 7.5966e-4, rho: 1.393e-6, page: 68 },
  { z: 96000, t: 189.31, pMb: 6.3765e-4, rho: 1.162e-6, page: 68 },
  { z: 98000, t: 191.72, pMb: 4.5057e-4, rho: 8.071e-7, page: 68 },
  { z: 99000, t: 193.28, pMb: 3.7948e-4, rho: 6.725e-7, page: 68 },
  { z: 100000, t: 195.08, pMb: 3.2011e-4, rho: 5.604e-7, page: 68 },
  { z: 101000, t: 197.16, pMb: 2.7192e-4, rho: 4.695e-7, page: 68 },
  { z: 102000, t: 199.53, pMb: 2.3144e-4, rho: 3.935e-7, page: 68 },
  { z: 103000, t: 202.23, pMb: 1.9742e-4, rho: 3.300e-7, page: 68 },
  { z: 104000, t: 205.31, pMb: 1.6882e-4, rho: 2.769e-7, page: 68 },
  { z: 105000, t: 208.84, pMb: 1.4477e-4, rho: 2.325e-7, page: 68 },
  { z: 106000, t: 212.89, pMb: 1.2454e-4, rho: 1.954e-7, page: 68 },
  { z: 107000, t: 217.63, pMb: 1.0751e-4, rho: 1.643e-7, page: 68 },
  { z: 108000, t: 223.29, pMb: 9.3188e-5, rho: 1.381e-7, page: 68 },
  { z: 109000, t: 230.33, pMb: 8.1142e-5, rho: 1.161e-7, page: 68 },
  { z: 110000, t: 240.00, pMb: 7.1042e-5, rho: 9.708e-8, page: 68 },
  { z: 111000, t: 252.00, pMb: 6.2614e-5, rho: 8.111e-8, page: 68 },
  { z: 112000, t: 264.00, pMb: 5.5547e-5, rho: 6.838e-8, page: 68 },
  { z: 113000, t: 276.00, pMb: 4.9570e-5, rho: 5.811e-8, page: 68 },
  { z: 114000, t: 288.00, pMb: 4.4473e-5, rho: 4.975e-8, page: 68 },
  { z: 115000, t: 300.00, pMb: 4.0096e-5, rho: 4.289e-8, page: 68 },
  { z: 116000, t: 312.00, pMb: 3.6312e-5, rho: 3.720e-8, page: 68 },
  { z: 117000, t: 324.00, pMb: 3.3022e-5, rho: 3.246e-8, page: 68 },
  { z: 118000, t: 336.00, pMb: 3.0144e-5, rho: 2.847e-8, page: 68 },
  { z: 119000, t: 348.00, pMb: 2.7615e-5, rho: 2.509e-8, page: 68 },
  { z: 120000, t: 360.00, pMb: 2.5382e-5, rho: 2.222e-8, page: 68 },
  { z: 121000, t: 371.89, pMb: 2.3401e-5, rho: 1.977e-8, page: 68 },
  { z: 122000, t: 383.55, pMb: 2.1635e-5, rho: 1.767e-8, page: 68 },
  { z: 123000, t: 394.99, pMb: 2.0055e-5, rho: 1.585e-8, page: 68 },
  { z: 124000, t: 406.22, pMb: 1.8635e-5, rho: 1.428e-8, page: 68 },
  { z: 125000, t: 417.23, pMb: 1.7354e-5, rho: 1.291e-8, page: 68 },
  { z: 126000, t: 428.04, pMb: 1.6194e-5, rho: 1.171e-8, page: 68 },
  { z: 127000, t: 438.64, pMb: 1.5141e-5, rho: 1.065e-8, page: 68 },
  { z: 128000, t: 449.04, pMb: 1.4183e-5, rho: 9.717e-9, page: 68 },
  { z: 129000, t: 459.25, pMb: 1.3307e-5, rho: 8.889e-9, page: 68 },
  { z: 130000, t: 469.27, pMb: 1.2505e-5, rho: 8.152e-9, page: 68 },
  { z: 131000, t: 479.09, pMb: 1.1769e-5, rho: 7.494e-9, page: 68 },
  { z: 132000, t: 488.74, pMb: 1.1092e-5, rho: 6.904e-9, page: 68 },
  { z: 133000, t: 498.20, pMb: 1.0468e-5, rho: 6.374e-9, page: 68 },
  { z: 134000, t: 507.48, pMb: 9.8907e-6, rho: 5.897e-9, page: 68 },
  { z: 135000, t: 516.59, pMb: 9.3568e-6, rho: 5.465e-9, page: 68 },
  { z: 136000, t: 525.53, pMb: 8.8617e-6, rho: 5.074e-9, page: 68 },
  { z: 137000, t: 534.29, pMb: 8.4018e-6, rho: 4.719e-9, page: 68 },
  { z: 138000, t: 542.90, pMb: 7.9739e-6, rho: 4.396e-9, page: 68 },
  { z: 139000, t: 551.34, pMb: 7.5751e-6, rho: 4.101e-9, page: 68 },
  { z: 140000, t: 559.63, pMb: 7.2028e-6, rho: 3.831e-9, page: 68 },
  { z: 141000, t: 567.76, pMb: 6.8550e-6, rho: 3.584e-9, page: 68 },
  { z: 142000, t: 575.73, pMb: 6.5294e-6, rho: 3.358e-9, page: 68 },
  { z: 143000, t: 583.56, pMb: 6.2243e-6, rho: 3.150e-9, page: 68 },
  { z: 144000, t: 591.24, pMb: 5.9380e-6, rho: 2.958e-9, page: 68 },
  { z: 145000, t: 598.78, pMb: 5.6691e-6, rho: 2.781e-9, page: 68 },
  { z: 146000, t: 606.17, pMb: 5.4162e-6, rho: 2.618e-9, page: 68 },
  { z: 147000, t: 613.43, pMb: 5.1781e-6, rho: 2.466e-9, page: 68 },
  { z: 148000, t: 620.55, pMb: 4.9538e-6, rho: 2.326e-9, page: 68 },
  { z: 149000, t: 627.54, pMb: 4.7421e-6, rho: 2.196e-9, page: 68 },
  { z: 150000, t: 634.39, pMb: 4.5422e-6, rho: 2.076e-9, page: 69 },
  { z: 151000, t: 641.12, pMb: 4.3533e-6, rho: 1.963e-9, page: 69 },
  { z: 152000, t: 647.72, pMb: 4.1746e-6, rho: 1.859e-9, page: 69 },
  { z: 153000, t: 654.20, pMb: 4.0054e-6, rho: 1.761e-9, page: 69 },
  { z: 154000, t: 660.56, pMb: 3.8451e-6, rho: 1.670e-9, page: 69 },
  { z: 155000, t: 666.80, pMb: 3.6930e-6, rho: 1.585e-9, page: 69 },
  { z: 156000, t: 672.92, pMb: 3.5487e-6, rho: 1.505e-9, page: 69 },
  { z: 157000, t: 678.93, pMb: 3.4116e-6, rho: 1.431e-9, page: 69 },
  { z: 158000, t: 684.83, pMb: 3.2813e-6, rho: 1.361e-9, page: 69 },
  { z: 159000, t: 690.61, pMb: 3.1574e-6, rho: 1.295e-9, page: 69 },
  { z: 160000, t: 696.29, pMb: 3.0395e-6, rho: 1.233e-9, page: 69 },
  { z: 165000, t: 723.13, pMb: 2.5278e-6, rho: 9.750e-10, page: 69 },
  { z: 170000, t: 747.57, pMb: 2.1210e-6, rho: 7.815e-10, page: 69 },
  { z: 175000, t: 769.81, pMb: 1.7936e-6, rho: 6.339e-10, page: 69 },
  { z: 180000, t: 790.07, pMb: 1.5271e-6, rho: 5.194e-10, page: 69 },
  { z: 185000, t: 808.51, pMb: 1.3081e-6, rho: 4.295e-10, page: 69 },
  { z: 190000, t: 825.31, pMb: 1.1266e-6, rho: 3.581e-10, page: 69 },
  { z: 200000, t: 854.56, pMb: 8.4736e-7, rho: 2.541e-10, page: 69 },
];

/** Conversions exactes des unités des fichiers NASA (US) vers le SI. */
export const NASA_UNITS = { ft: 0.3048, slugFt3: 515.378818393, lbfFt2: 47.8802589804 } as const;
