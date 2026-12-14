/**
 * Sensibilité aux hypothèses (fiche 94) : pour chaque hypothèse numérique du registre, deux valeurs (bas, haut) sont rejouées dans le banc et
 * l'effet sur les critères et sur une grandeur clé est mesuré. Le classement dit quelles hypothèses il faut sourcer en priorité.
 */
import { tr } from '@projetfusee/specs';
import type { MarginsAtPoint } from './margins_flight_points.js';
import { defaultGains, defaultLanding, runAscentBench, runReturnBench, type BenchOptions, type BenchVehicleData, type BenchVehicleId } from './tuning_bench.js';

export interface SensitivityKnob {
  readonly id: string;
  readonly label: string;
  readonly veh: BenchVehicleId | 'les deux';
  readonly kind: 'decollage' | 'retour';
  readonly low: { readonly label: string; readonly apply: (d: BenchVehicleData, o: BenchOptions) => { data: BenchVehicleData; options: BenchOptions } };
  readonly high: { readonly label: string; readonly apply: (d: BenchVehicleData, o: BenchOptions) => { data: BenchVehicleData; options: BenchOptions } };
}

/** Marge la plus faible aux points de vol, en rapport au critère (≥ 1 : tenu) : min de gain bas/6, gain haut/6, phase/30, retard/100. */
export function worstMarginRatio(ms: readonly MarginsAtPoint[]): number {
  let r = Infinity;
  for (const m of ms) { const x = m.margins; r = Math.min(r, x.stable ? Math.min(Number.isFinite(x.lfgmDb) ? x.lfgmDb / 6 : Infinity, x.hfgmDb / 6, x.phaseMarginDeg / 30, x.delayMarginMs / 100) : 0); }
  return r;
}

const same = (d: BenchVehicleData, o: BenchOptions) => ({ data: d, options: o });
const withReturn = (d: BenchVehicleData, patch: Partial<BenchVehicleData['returnSpec']>): BenchVehicleData => ({ ...d, returnSpec: { ...d.returnSpec, ...patch } });

export const KNOBS: readonly SensitivityKnob[] = [
  { id: 'psi-imu', label: tr('Pente modale du capteur ψ_imu', 'Sensor mode slope ψ_imu'), veh: 'les deux', kind: 'decollage', low: { label: tr('× 0,75', '× 0.75'), apply: (d, o) => ({ data: d, options: { ...o, flexScale: { ...o.flexScale, psiImu: 0.75 } } }) }, high: { label: tr('× 1,5', '× 1.5'), apply: (d, o) => ({ data: d, options: { ...o, flexScale: { ...o.flexScale, psiImu: 1.5 } } }) } },
  { id: 'f1', label: tr('Première fréquence de flexion f₁', 'First bending frequency f₁'), veh: 'les deux', kind: 'decollage', low: { label: tr('× 0,8', '× 0.8'), apply: (d, o) => ({ data: d, options: { ...o, flexScale: { ...o.flexScale, f1: 0.8 } } }) }, high: { label: tr('× 1,2', '× 1.2'), apply: (d, o) => ({ data: d, options: { ...o, flexScale: { ...o.flexScale, f1: 1.2 } } }) } },
  { id: 'servo', label: tr("Bande passante de l'actionneur", 'Actuator bandwidth'), veh: 'les deux', kind: 'decollage', low: { label: '4 Hz', apply: (d, o) => ({ data: d, options: { ...o, servoBandwidthHz: 4 } }) }, high: { label: tr('10 Hz (défaut)', '10 Hz (default)'), apply: same } },
  { id: 'capteur', label: tr('Retard du capteur', 'Sensor delay'), veh: 'les deux', kind: 'decollage', low: { label: tr('aucun (défaut)', 'none (default)'), apply: same }, high: { label: '60 ms', apply: (d, o) => ({ data: d, options: { ...o, sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 60 } } }) } },
  { id: 'ergols', label: tr('Ergols disponibles au retour', 'Propellant available at return'), veh: 'les deux', kind: 'retour', low: { label: tr('× 0,6', '× 0.6'), apply: (d, o) => ({ data: withReturn(d, { sepPropellantKg: d.returnSpec.sepPropellantKg * 0.6 }), options: o }) }, high: { label: tr('× 1,5', '× 1.5'), apply: (d, o) => ({ data: withReturn(d, { sepPropellantKg: d.returnSpec.sepPropellantKg * 1.5 }), options: o }) } },
  { id: 'ralenti', label: tr('Ralenti minimal du moteur au retour', 'Engine minimum throttle at return'), veh: 'les deux', kind: 'retour', low: { label: tr('× 0,6', '× 0.6'), apply: (d, o) => ({ data: withReturn(d, { minThrottle: d.returnSpec.minThrottle * 0.6 }), options: o }) }, high: { label: tr('× 1,4', '× 1.4'), apply: (d, o) => ({ data: withReturn(d, { minThrottle: Math.min(0.95, d.returnSpec.minThrottle * 1.4) }), options: o }) } },
  { id: 'isp', label: tr('Isp du moteur au retour', 'Engine Isp at return'), veh: 'les deux', kind: 'retour', low: { label: tr('− 3 %', '− 3%'), apply: (d, o) => ({ data: withReturn(d, { ispSlS: d.returnSpec.ispSlS * 0.97, ispVacS: d.returnSpec.ispVacS * 0.97 }), options: o }) }, high: { label: tr('+ 3 %', '+ 3%'), apply: (d, o) => ({ data: withReturn(d, { ispSlS: d.returnSpec.ispSlS * 1.03, ispVacS: d.returnSpec.ispVacS * 1.03 }), options: o }) } },
  { id: 'masse-seche', label: tr("Masse à sec de l'étage au retour", 'Stage dry mass at return'), veh: 'les deux', kind: 'retour', low: { label: tr('− 5 %', '− 5%'), apply: (d, o) => ({ data: withReturn(d, { dryMassKg: d.returnSpec.dryMassKg * 0.95 }), options: o }) }, high: { label: tr('+ 5 %', '+ 5%'), apply: (d, o) => ({ data: withReturn(d, { dryMassKg: d.returnSpec.dryMassKg * 1.05 }), options: o }) } },
  { id: 'cardan', label: tr('Débattement du cardan au retour', 'Gimbal travel at return'), veh: 'les deux', kind: 'retour', low: { label: tr('× 0,6', '× 0.6'), apply: (d, o) => ({ data: withReturn(d, { gimbalMaxDeg: d.returnSpec.gimbalMaxDeg * 0.6 }), options: o }) }, high: { label: tr('× 1,5', '× 1.5'), apply: (d, o) => ({ data: withReturn(d, { gimbalMaxDeg: d.returnSpec.gimbalMaxDeg * 1.5 }), options: o }) } },
];

export interface SensitivityRow {
  readonly id: string;
  readonly label: string;
  readonly kind: 'decollage' | 'retour';
  readonly lowLabel: string;
  readonly highLabel: string;
  readonly lowOk: boolean;
  readonly highOk: boolean;
  /** Grandeur clé : marge la plus faible aux points de vol, en rapport au critère (décollage ; ≥ 1 = tenu) ou vitesse latérale au contact [m/s] (retour). */
  readonly lowKey: number;
  readonly highKey: number;
  readonly keyLabel: string;
  /** Impact normalisé : écart de la grandeur clé (÷ 0,25 pour le rapport de marge, ÷ 1,5 m/s pour la vitesse latérale) + 1 par verdict qui change par rapport au réglage par défaut. */
  readonly impact: number;
  readonly flips: number;
}

/** Classe les hypothèses par impact mesuré sur le réglage par défaut de l'appareil. */
export function runHypothesisSensitivity(d: BenchVehicleData, only?: readonly string[]): SensitivityRow[] {
  const g = defaultGains(d.id); const l = defaultLanding(d.id);
  const baseAsc = runAscentBench(d, g);
  const basePhase = worstMarginRatio(baseAsc.margins ?? []);
  const baseRet = runReturnBench(d, l);
  const rows: SensitivityRow[] = [];
  for (const k of KNOBS) {
    if (only && !only.includes(k.id)) continue;
    const one = (side: SensitivityKnob['low']) => {
      const { data, options } = side.apply(d, {});
      if (k.kind === 'decollage') { const r = runAscentBench(data, g, 100, options); return { ok: r.ok, key: worstMarginRatio(r.margins ?? []) }; }
      const r = runReturnBench(data, l); return { ok: r.ok, key: Math.abs(r.result.vxContactMS) };
    };
    const lo = one(k.low); const hi = one(k.high);
    const baseOk = k.kind === 'decollage' ? baseAsc.ok : baseRet.ok;
    const baseKey = k.kind === 'decollage' ? basePhase : Math.abs(baseRet.result.vxContactMS);
    const scale = k.kind === 'decollage' ? 0.25 : 1.5;
    const flips = (lo.ok !== baseOk ? 1 : 0) + (hi.ok !== baseOk ? 1 : 0);
    const impact = Math.max(Math.abs(lo.key - baseKey), Math.abs(hi.key - baseKey)) / scale + flips;
    rows.push({ id: k.id, label: k.label, kind: k.kind, lowLabel: k.low.label, highLabel: k.high.label, lowOk: lo.ok, highOk: hi.ok, lowKey: lo.key, highKey: hi.key, keyLabel: k.kind === 'decollage' ? tr('marge la plus faible / critère', 'weakest margin / criterion') : tr('vitesse latérale au contact [m/s]', 'lateral speed at contact [m/s]'), impact, flips });
  }
  return rows.sort((a, b) => b.impact - a.impact);
}
