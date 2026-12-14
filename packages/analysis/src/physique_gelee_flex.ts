import { DEFAULT_FLEX_PARAMS } from '@projetfusee/kernel';
import { DEFAULT_GENERIQUE_ASCENT_PARAMS } from './artifacts_builder.js';
import { runMonteCarloFlexCorners, runMonteCarloFlexMargins } from './monte_carlo.js';
import type { BenchVehicleData } from './tuning_bench.js';

export const MonteCarloFlexSummaryKeys = ['nCompliant', 'minHfgmDb', 'minPhaseMarginDeg', 'minDelayMarginMs'] as const;

/** Campagnes de marges (8 coins et 81 tirages) avec les gains par défaut de l'application pour le micro-lanceur. */
export function computeFlexFingerprint(_micro: BenchVehicleData): Record<string, number> {
  const P = DEFAULT_GENERIQUE_ASCENT_PARAMS;
  const g = { kp: P.kp, kd: P.kd, notchF0Hz: P.notchF0Hz ?? 3.95, notchZetaNum: P.notchZetaNum ?? 0.02, notchZetaDen: P.notchZetaDen ?? 1.05 };
  const c = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, g);
  const l = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, g, { nSamples: 81, seed: 2026 });
  return { 'marges.coins.conformes': c.nCompliant, 'marges.coins.hfgmMin': c.minHfgmDb, 'marges.coins.phaseMin': c.minPhaseMarginDeg, 'marges.coins.retardMin': c.minDelayMarginMs, 'marges.lhs81.conformes': l.nCompliant, 'marges.lhs81.hfgmMin': l.minHfgmDb, 'marges.lhs81.phaseMin': l.minPhaseMarginDeg, 'marges.lhs81.retardMin': l.minDelayMarginMs };
}
