import { tr } from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  simulateClosedLoopGust,
  type ClosedLoopGustGains,
  type EmaParams,
} from '@projetfusee/kernel';
import { assembleOpenLoop17, evaluateExactMargins17, linearizePlant15, type ExactMarginsReport } from './margins.js';
import { eigenvaluesQR } from './linalg.js';

export interface ConcordanceCaseResult {
  readonly label: string;
  readonly expectedStable: boolean;
  readonly observedStable: boolean;
  readonly agreed: boolean;
  readonly peakEarlyDeg: number;
  readonly peakLateDeg: number;
  readonly maxEigRe?: number;
}

export interface ConcordanceC4Report {
  readonly margins: ExactMarginsReport;
  readonly cases: readonly ConcordanceCaseResult[];
  readonly allAgreed: boolean;
}

/**
 * Détecte si une réponse libre (petites amplitudes, sans butée) est amortie ou divergente
 * en comparant l'enveloppe |theta| sur la fenêtre [1, 3] s vs [5, 8] s (ou [4, 7] s).
 */
function classifyTimeStability(
  thetaDeg: readonly number[],
  betaDeg: readonly number[],
  eta1: readonly number[],
  eta2: readonly number[],
  t: readonly number[],
): {
  stable: boolean;
  peakEarlyDeg: number;
  peakLateDeg: number;
} {
  let peakEarly = 0.0;
  let peakLate = 0.0;
  let exploded = false;
  for (let i = 0; i < t.length; i += 1) {
    const ti = t[i]!;
    // Norme combinée rigide + actionneur + modes souples (détecte toute divergence modale)
    const a = Math.hypot(thetaDeg[i]!, betaDeg[i]!, eta1[i]! * 50.0, eta2[i]! * 50.0);
    if (!Number.isFinite(a) || a > 25.0) {
      exploded = true;
      peakLate = Math.max(peakLate, Number.isFinite(a) ? a : 999.0);
      continue;
    }
    if (ti >= 6.0 && ti <= 10.0 && a > peakEarly) peakEarly = a;
    if (ti >= 16.0 && ti <= 22.0 && a > peakLate) peakLate = a;
  }
  const stable = !exploded && peakLate < peakEarly * 0.95;
  return { stable, peakEarlyDeg: peakEarly, peakLateDeg: peakLate };
}

/**
 * Preuve n° 4 (Concordance C4 : marges fréquentielles <-> simulation temporelle couplée).
 *
 * Vérifie sur le modèle 17 états couplé (petite perturbation initiale 0,15° pour rester hors butée) :
 * - retard pur 0,88 * DM (stable) vs 1,12 * DM (divergent) ;
 * - gain haut 0,90 * k_crit_high (stable) vs 1,10 * k_crit_high (divergent) ;
 * - gain bas  1,10 * k_crit_low  (stable) vs 0,90 * k_crit_low  (divergent).
 */
export function runConcordanceC4(
  vehicle: CoupledFlexibleRocket,
  gains: ClosedLoopGustGains,
  emaParams: EmaParams = DEFAULT_EMA_PARAMS,
): ConcordanceC4Report {
  const ema = new EmaActuator5thOrder(emaParams);
  const margins = evaluateExactMargins17(vehicle, ema, gains, true);
  if (!margins.stable || margins.kCritLow === null || margins.kCritHigh === null) {
    throw new Error(tr('runConcordanceC4 exige un point nominal stable avec LFGM et HFGM finies', 'runConcordanceC4 requires a stable nominal point with finite LFGM and HFGM'));
  }

  const dmS = margins.delayMarginMs * 1e-3;
  const specs: Array<{
    label: string;
    expectedStable: boolean;
    loopGainMultiplier: number;
    extraDelayS: number;
  }> = [
    { label: 'DM x 0.88 (stable)', expectedStable: true, loopGainMultiplier: 1.0, extraDelayS: 0.88 * dmS },
    { label: 'DM x 1.12 (divergent)', expectedStable: false, loopGainMultiplier: 1.0, extraDelayS: 1.12 * dmS },
    {
      label: 'HFGM: 0.90 * k_high (stable)',
      expectedStable: true,
      loopGainMultiplier: 0.9 * margins.kCritHigh,
      extraDelayS: 0.0,
    },
    {
      label: 'HFGM: 1.10 * k_high (divergent)',
      expectedStable: false,
      loopGainMultiplier: 1.1 * margins.kCritHigh,
      extraDelayS: 0.0,
    },
    {
      label: 'LFGM: 1.10 * k_low (stable)',
      expectedStable: true,
      loopGainMultiplier: 1.1 * margins.kCritLow,
      extraDelayS: 0.0,
    },
    {
      label: 'LFGM: 0.90 * k_low (divergent)',
      expectedStable: false,
      loopGainMultiplier: 0.9 * margins.kCritLow,
      extraDelayS: 0.0,
    },
  ];

  const plant = linearizePlant15(vehicle, ema);
  const ol = assembleOpenLoop17(plant, gains);

  const cases: ConcordanceCaseResult[] = [];
  for (const s of specs) {
    // Valeur propre dominante linéaire au gain k (pour diagnostic exact)
    let maxEigRe: number | undefined;
    if (s.extraDelayS === 0.0) {
      const mat16 = Array.from({ length: 16 }, (_, i) =>
        Array.from({ length: 16 }, (_, j) => ol.a17[i + 1]![j + 1]! - s.loopGainMultiplier * ol.b17[i + 1]! * ol.c17[j + 1]!),
      );
      const eigs = eigenvaluesQR(mat16);
      maxEigRe = Math.max(...eigs.map((e) => e.re));
    }

    // Petites amplitudes (1e-4 rad) pour rester strictement dans le régime linéaire de tanh(x4/1.5) et hors butée ;
    // fenêtre 22 s pour laisser les transitoires amortis s'effacer face aux pôles lents (Re ~ ±0.07 s^-1).
    const sim = simulateClosedLoopGust(vehicle, gains, {
      emaParams,
      useNotch: true,
      windGustMS: 0.0,
      initialThetaRad: 1e-4,
      initialEta1: 1e-4,
      tEndS: 22.0,
      dtOutS: 0.02,
      dtInternalS: 0.0005,
      loopGainMultiplier: s.loopGainMultiplier,
      extraDelayS: s.extraDelayS,
    });
    const cls = classifyTimeStability(sim.thetaDeg, sim.betaDeg, sim.eta1, sim.eta2, sim.t);
    cases.push({
      label: s.label,
      expectedStable: s.expectedStable,
      observedStable: cls.stable,
      agreed: cls.stable === s.expectedStable,
      peakEarlyDeg: cls.peakEarlyDeg,
      peakLateDeg: cls.peakLateDeg,
      maxEigRe,
    });
  }

  return {
    margins,
    cases,
    allAgreed: cases.every((c) => c.agreed),
  };
}
