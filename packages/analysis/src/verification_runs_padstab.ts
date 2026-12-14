/**
 * Stabilité linéaire du pas de tir à 9 états (fiche 75) : cohérence du champ « stable », cas du Diagnostic A, balayage de gain.
 * Pas de seconde réécriture de la linéarisation : épreuve de niveau C (cohérence interne et cas de référence), déclarée comme telle.
 */
import { DEFAULT_EMA_PARAMS, EmaActuator5thOrder, derivePadParamsFromVehicle } from '@projetfusee/kernel';
import type { VerifResult, VerifRow } from './verification_runs.js';
import { evaluatePadLinearStability } from './margins.js';
import { getVentFlightData } from './verification_runs_vent.js';

function runPadStab(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const vd = getVentFlightData();
  if (!vd) return { id: 'pad-stabilite', rows: [{ label: 'Données du véhicule générique non fournies', value: 'absentes', verdict: 'fail' }], charts: [], steps: [], pass: false, ms: 0, csv: '' };
  const padParams = derivePadParamsFromVehicle(vd.vehicle);
  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const base = { thrustN: vd.propulsion.steadyState.thrustSlSsN, lGimbalM: vd.vehicle.propulsion.lExitFromCgM, psiImuTwang: 0.002 };
  const ev = (kp: number, kd: number, notch: { f0Hz: number; zetaNum: number; zetaDen: number } | null) => evaluatePadLinearStability(padParams, ema, { ...base, kp, kd, notch });
  const aggressive = { f0Hz: 2.8, zetaNum: 0.02, zetaDen: 1.2 };
  const no = ev(2.8, 1.8, null);
  const ag = ev(2.8, 1.8, aggressive);
  const ba = ev(1.4, 1.0, aggressive);
  rows.push({ label: 'Diagnostic A, sans coupe-bande (kp 2,8, kd 1,8, ψ_imu +0,0020) : instable', value: `stable = ${no.stable}, pire partie réelle ${no.maxClosedLoopRe.toFixed(3)} s⁻¹`, tolerance: 'instable, marges nulles', verdict: !no.stable && no.maxClosedLoopRe >= 0 && no.phaseMarginDeg === 0 && no.delayMarginMs === 0 && no.hfgmDb === 0 ? 'pass' : 'fail' });
  rows.push({ label: 'Même réglage avec coupe-bande 2,8 Hz (ζ 0,02 / 1,2) : stable, marge de phase positive', value: `stable = ${ag.stable}, phase ${ag.phaseMarginDeg.toFixed(1)}°, retard ${ag.delayMarginMs.toFixed(1)} ms, pire partie réelle ${ag.maxClosedLoopRe.toFixed(3)} s⁻¹`, tolerance: 'stable, phase > 0', verdict: ag.stable && ag.phaseMarginDeg > 0 && ag.maxClosedLoopRe < 0 ? 'pass' : 'fail' });
  rows.push({ label: 'Gains modérés (kp 1,4, kd 1,0) avec coupe-bande : phase > 20°, retard > 40 ms', value: `stable = ${ba.stable}, phase ${ba.phaseMarginDeg.toFixed(1)}°, retard ${ba.delayMarginMs.toFixed(1)} ms, gain haut ${ba.hfgmDb.toFixed(2)} dB`, tolerance: 'phase > 20°, retard > 40 ms', verdict: ba.stable && ba.phaseMarginDeg > 20 && ba.delayMarginMs > 40 ? 'pass' : 'fail' });
  // cohérence du champ stable avec le signe du pire pôle, sur un balayage de gain avec et sans coupe-bande
  let bad = 0, nUnstable = 0, nStable = 0;
  for (const notch of [null, aggressive]) for (let g = 0.2; g <= 3.001; g += 0.2) {
    const m = ev(1.4 * g, 1.0 * g, notch);
    if (m.stable !== (m.maxClosedLoopRe < 0)) bad += 1;
    if (m.stable) nStable += 1; else { nUnstable += 1; if (m.phaseMarginDeg !== 0 || m.delayMarginMs !== 0 || m.hfgmDb !== 0) bad += 1; }
  }
  rows.push({ label: 'Balayage de gain (échelles 0,2 à 3,0 × (1,4 ; 1,0), avec et sans coupe-bande, 30 cas) : « stable » égal au signe du pire pôle, marges nulles si instable', value: `${bad} incohérence${bad > 1 ? 's' : ''} (${nStable} stables, ${nUnstable} instables)`, tolerance: '0 incohérence, des cas des deux sortes', verdict: bad === 0 && nStable > 0 && nUnstable > 0 ? 'pass' : 'fail' });
  // la marge de gain haut annoncée est cohérente avec la stabilité : un gain multiplié par moins que cette marge reste stable
  const k = Math.pow(10, ba.hfgmDb / 20);
  const inside = ev(1.4 * k * 0.97, 1.0 * k * 0.97, aggressive);
  const outside = ev(1.4 * k * 1.03, 1.0 * k * 1.03, aggressive);
  rows.push({ label: 'Marge de gain haut du cas modéré : stable à 0,97 fois la marge, instable à 1,03 fois', value: `${inside.stable ? 'stable' : 'INSTABLE'} / ${outside.stable ? 'STABLE' : 'instable'} (marge ${ba.hfgmDb.toFixed(2)} dB, facteur ${k.toFixed(2)})`, tolerance: 'stable puis instable', verdict: inside.stable && !outside.stable ? 'pass' : 'fail', reference: 'la marge est une grille de gains (1 ; 1,3 ; 1,8 ; 2,6 ; 4 ; 7 ; 12) raffinée par bissection : le test la contrôle à ±3 %' });
  rows.push({ label: 'Niveau de preuve', value: 'C', reference: 'pas de seconde réécriture de la linéarisation à 9 états : cohérence interne, cas du Diagnostic A, marge de gain contrôlée par la simulation de l\'équation caractéristique elle-même', verdict: 'info' });
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id: 'pad-stabilite', rows, charts: [], steps: [], pass, ms: Math.round(performance.now() - t0), csv: ['# lignes', 'label;valeur;reference;tolerance;marge;verdict', ...rows.map((r) => [r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'))].join('\n') };
}

export const PADSTAB_RUNNERS: Record<string, () => VerifResult> = { 'pad-stabilite': runPadStab };
