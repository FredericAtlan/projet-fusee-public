import { G0, GAMMA_AIR, R_AIR, R_EARTH_STD } from '@projetfusee/specs';

export interface AtmosOut {
  temperatureK: number;
  pressurePa: number;
  densityKgM3: number;
  soundSpeedMS: number;
  dynamicViscosityPaS: number;
}

// 7 couches géopotentielles exactes US Standard Atmosphere 1976 / ICAO 1993 :
// [H_b (m), T_b (K), L_b (K/m), P_b (Pa)]
const US76_LAYERS: readonly (readonly [number, number, number, number])[] = [
  [0.0, 288.15, -0.0065, 101_325.0],
  [11_000.0, 216.65, 0.0, 22_632.06397346291],
  [20_000.0, 216.65, 0.001, 5_474.8886696777745],
  [32_000.0, 228.65, 0.0028, 868.0186847552279],
  [47_000.0, 270.65, 0.0, 110.90630555496608],
  [51_000.0, 270.65, -0.0028, 66.93887311868732],
  [71_000.0, 214.65, -0.002, 3.956420428040732],
];


/**
 * Au-dessus de 86 km géométriques, l'US Standard Atmosphere 1976 n'est plus une loi à couches : le document donne des
 * valeurs tabulées (tableau I, « Geometric Altitude, Metric Units », pages 68-69). On en reprend ici des lignes tous les 2 km de 86 à 150 km, puis tous
 * les 5 km jusqu'à 190 km et 200 km (lues sur les images du PDF numérisé, copie dans apps/public/preuves/noaa/) : Z [m], T cinétique [K],
 * P [Pa] (tableau en mb ×100), ρ [kg/m³]. Les lignes intermédiaires servent de contrôle de l'interpolation (fiche 45).
 * Interpolation : T linéaire en Z, ln P et ln ρ linéaires en Z. Au-delà de 200 km (dernière ligne lue) : extrapolation log-linéaire
 * de la dernière pente, T plafonnée à la dernière valeur — NON SOURCÉE, aucun véhicule du projet n'y monte.
 * L'ancien prolongement exponentiel (échelle 6 km, 186,946 K) était faux de +29 % (100 km) à −89 % (150 km) : fiche 45.
 */
const US76_TABLE_Z_MIN_M = 86_000.0;
const US76_HIGH: readonly (readonly [number, number, number, number])[] = [
  [86000, 186.87, 0.37338, 6.958e-6],
  [88000, 186.87, 0.26173, 4.875e-6],
  [90000, 186.87, 0.18359, 3.416e-6],
  [92000, 186.96, 0.12887, 2.393e-6],
  [94000, 187.74, 0.09056, 1.670e-6],
  [96000, 189.31, 0.063765, 1.162e-6],
  [98000, 191.72, 0.045057, 8.071e-7],
  [100000, 195.08, 0.032011, 5.604e-7],
  [102000, 199.53, 0.023144, 3.935e-7],
  [104000, 205.31, 0.016882, 2.769e-7],
  [106000, 212.89, 0.012454, 1.954e-7],
  [108000, 223.29, 0.0093188, 1.381e-7],
  [110000, 240.00, 0.0071042, 9.708e-8],
  [112000, 264.00, 0.0055547, 6.838e-8],
  [114000, 288.00, 0.0044473, 4.975e-8],
  [116000, 312.00, 0.0036312, 3.720e-8],
  [118000, 336.00, 0.0030144, 2.847e-8],
  [120000, 360.00, 0.0025382, 2.222e-8],
  [122000, 383.55, 0.0021635, 1.767e-8],
  [124000, 406.22, 0.0018635, 1.428e-8],
  [126000, 428.04, 0.0016194, 1.171e-8],
  [128000, 449.04, 0.0014183, 9.717e-9],
  [130000, 469.27, 0.0012505, 8.152e-9],
  [132000, 488.74, 0.0011092, 6.904e-9],
  [134000, 507.48, 0.00098907, 5.897e-9],
  [136000, 525.53, 0.00088617, 5.074e-9],
  [138000, 542.90, 0.00079739, 4.396e-9],
  [140000, 559.63, 0.00072028, 3.831e-9],
  [142000, 575.73, 0.00065294, 3.358e-9],
  [144000, 591.24, 0.0005938, 2.958e-9],
  [146000, 606.17, 0.00054162, 2.618e-9],
  [148000, 620.55, 0.00049538, 2.326e-9],
  [150000, 634.39, 0.00045422, 2.076e-9],
  [155000, 666.80, 0.0003693, 1.585e-9],
  [160000, 696.29, 0.00030395, 1.233e-9],
  [165000, 723.13, 0.00025278, 9.750e-10],
  [170000, 747.57, 0.0002121, 7.815e-10],
  [175000, 769.81, 0.00017936, 6.339e-10],
  [180000, 790.07, 0.00015271, 5.194e-10],
  [185000, 808.51, 0.00013081, 4.295e-10],
  [190000, 825.31, 0.00011266, 3.581e-10],
  [200000, 854.56, 8.4736e-05, 2.541e-10],
];

function tabulatedAbove86(zM: number, out: AtmosOut): void {
  const n = US76_HIGH.length;
  let i = n - 2;
  for (let k = 0; k < n - 1; k += 1) {
    if (zM < US76_HIGH[k + 1]![0]) {
      i = k;
      break;
    }
  }
  const lo = US76_HIGH[i]!;
  const hi = US76_HIGH[i + 1]!;
  const f = (zM - lo[0]) / (hi[0] - lo[0]);
  const t = zM > US76_HIGH[n - 1]![0] ? hi[1] : lo[1] + (hi[1] - lo[1]) * f;
  const p = Math.exp(Math.log(lo[2]) + (Math.log(hi[2]) - Math.log(lo[2])) * f);
  const rho = Math.exp(Math.log(lo[3]) + (Math.log(hi[3]) - Math.log(lo[3])) * f);
  out.temperatureK = t;
  out.pressurePa = p;
  out.densityKgM3 = rho;
  out.soundSpeedMS = Math.sqrt((GAMMA_AIR * p) / rho);
  out.dynamicViscosityPaS = (1.458e-6 * Math.pow(t, 1.5)) / (t + 110.4);
}

/**
 * Atmosphère standard US 1976 (0 à 86 km : sept couches ; au-delà : valeurs tabulées du document, voir tabulatedAbove86).
 * Zéro allocation : écrit le résultat dans `out`.
 */
export function us76Atmosphere(altGeometricM: number, out: AtmosOut): void {
  const hGeom = altGeometricM > 0.0 ? altGeometricM : 0.0;
  const hGeop = (R_EARTH_STD * hGeom) / (R_EARTH_STD + hGeom);

  if (hGeom > US76_TABLE_Z_MIN_M) {
    tabulatedAbove86(hGeom, out);
    return;
  }

  let layer = US76_LAYERS[0]!;
  for (let i = US76_LAYERS.length - 1; i >= 0; i -= 1) {
    const candidate = US76_LAYERS[i]!;
    if (hGeop >= candidate[0]) {
      layer = candidate;
      break;
    }
  }

  const hB = layer[0];
  const tB = layer[1];
  const lB = layer[2];
  const pB = layer[3];
  const dh = hGeop - hB;
  const t = tB + lB * dh;
  const p =
    Math.abs(lB) < 1e-12
      ? pB * Math.exp((-G0 * dh) / (R_AIR * tB))
      : pB * Math.pow(t / tB, -G0 / (R_AIR * lB));

  out.temperatureK = t;
  out.pressurePa = p;
  out.densityKgM3 = p / (R_AIR * t);
  out.soundSpeedMS = Math.sqrt(GAMMA_AIR * R_AIR * t);
  out.dynamicViscosityPaS = (1.458e-6 * Math.pow(t, 1.5)) / (t + 110.4);
}
