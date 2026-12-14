import { tr } from '@projetfusee/specs';
/**
 * Ballottement des ergols en réservoir cylindrique :
 * - AIAA JSR 2021 (DOI 10.2514/1.A35098) : correction de hauteur SP-106 à faible remplissage (h/R < 2.24).
 * - J. W. Miles (1958) : amortissement des cloisons annulaires (préfacteur nominal recalé 2.23 ; SP-106 : 2.83).
 */

/**
 * Préfacteur de Miles retenu par le noyau. NASA SP-106 (éq. 4.16) imprime 2,83 ; les 81 mesures du tableau 4.1 (eau, anneau plat) donnent un préfacteur
 * implicite de médiane 2,23 (fiche 51) : valeur RECALÉE le 2026-12-12 sur ces mesures, à la demande de Fred. C'est un ajustement sur une seule expérience
 * à échelle réduite, pas une validation. Valeur imprimée de SP-106 : MILES_PREFACTOR_SP106.
 */
export const MILES_PREFACTOR_SP106 = 2.83;
export const MILES_PREFACTOR_NOMINAL = 2.23;

export const SLOSH_XI_MODES: readonly number[] = [
  1.841183781340659,
  5.331442773525033,
  8.536316366346285,
  11.706004902592064, // corrigé le 2026-12-12 : l'ancienne valeur 11.705995679… annulait J₁' à 2e-6 près (fiche 51)
];

export interface SloshModeParams {
  readonly mode: number;
  readonly omegaRadS: number;
  readonly massKg: number;
  readonly pendulumLengthM: number;
  readonly heightFromBottomAiaa2021M: number;
  readonly heightFromBottomSp106SpringM: number;
  readonly zetaMiles: number;
}

export interface SloshModeInput {
  radiusM: number;
  fillHeightM: number;
  liquidMassKg: number;
  aAxialMS2: number;
  mode?: number;
  baffleWidthM?: number;
  baffleDepthM?: number;
  waveAmpM?: number;
  /** Préfacteur expérimental NASA de Miles (nominal MILES_PREFACTOR_NOMINAL = 2.23 recalé sur SP-106 tab. 4.1 ; SP-106 imprime 2.83 ; ancienne plage de dispersion [2.25, 4.50]). */
  milesPrefactor?: number;
}

export interface SloshModeParamsMutable {
  mode: number;
  omegaRadS: number;
  massKg: number;
  pendulumLengthM: number;
  heightFromBottomAiaa2021M: number;
  heightFromBottomSp106SpringM: number;
  zetaMiles: number;
}

/** Version zéro-allocation de `computeCylindricalSloshMode` pour la boucle chaude RK4. */
export function computeCylindricalSloshModeOut(
  radiusM: number,
  fillHeightM: number,
  liquidMassKg: number,
  aAxialMS2: number,
  baffleWidthM: number,
  baffleDepthM: number,
  waveAmpM: number,
  milesPrefactor: number,
  out: SloshModeParamsMutable,
  mode = 1,
): void {
  const xi = SLOSH_XI_MODES[mode - 1];
  if (xi === undefined) {
    throw new Error(tr(`Mode de ballottement invalide : ${mode} (attendu 1..4)`, `Invalid slosh mode: ${mode} (expected 1..4)`));
  }
  const r = Math.max(radiusM, 1e-3);
  const h = Math.max(fillHeightM, 1e-4);
  const hOverR = Math.max(h / r, 1e-4);
  const thFull = Math.tanh(xi * hOverR);
  const thHalf = Math.tanh(0.5 * xi * hOverR);

  out.mode = mode;
  out.omegaRadS = Math.sqrt(((Math.max(aAxialMS2, 0.1) * xi) / r) * thFull);
  out.pendulumLengthM = r / (xi * thFull);
  out.massKg = liquidMassKg * ((2.0 * r) / (xi * (xi * xi - 1.0) * h)) * thFull;
  out.heightFromBottomAiaa2021M = h - (r / xi) * thHalf;
  out.heightFromBottomSp106SpringM = h - ((2.0 * r) / xi) * thHalf;

  let zeta = 0.002;
  if (baffleWidthM > 0.0) {
    const wR = baffleWidthM / r;
    const alpha = wR * (2.0 - wR);
    const wave = Math.max(waveAmpM, 1e-5);
    zeta = milesPrefactor * Math.exp(-4.6 * (baffleDepthM / r)) * Math.pow(alpha, 1.5) * Math.sqrt(wave / r);
  }
  out.zetaMiles = zeta;
}

export function computeCylindricalSloshMode(inp: SloshModeInput): SloshModeParams {
  const out: SloshModeParamsMutable = {
    mode: 1,
    omegaRadS: 0,
    massKg: 0,
    pendulumLengthM: 0,
    heightFromBottomAiaa2021M: 0,
    heightFromBottomSp106SpringM: 0,
    zetaMiles: 0.002,
  };
  computeCylindricalSloshModeOut(
    inp.radiusM,
    inp.fillHeightM,
    inp.liquidMassKg,
    inp.aAxialMS2,
    inp.baffleWidthM ?? 0.0,
    inp.baffleDepthM ?? 0.1,
    inp.waveAmpM ?? 0.05,
    inp.milesPrefactor ?? MILES_PREFACTOR_NOMINAL,
    out,
    inp.mode ?? 1,
  );
  return out;
}
