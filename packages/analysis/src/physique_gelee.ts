/**
 * Empreintes de la physique gelée (fiche 87) : résultats clés de vols et de retours de référence, calculés par le banc de réglage.
 * Un test compare ces valeurs à data/gel/empreintes-physique-gelee-1.json : toute modification involontaire de la physique le fait échouer.
 * Pour changer la physique VOLONTAIREMENT : régénérer le fichier (UPDATE_GEL=1) et ajouter une ligne datée au journal du fichier.
 */
import { MonteCarloFlexSummaryKeys, computeFlexFingerprint } from './physique_gelee_flex.js';
import { buildBenchData, defaultGains, defaultLanding, runAscentBench, runAscentRobustness, runGainMap, runLandingMap, runReturnBench, runReturnRobustness, type BenchVehicleData } from './tuning_bench.js';
import { EXPERIENCES, runExperience } from './bench_experiences.js';
import { runHypothesisSensitivity } from './hypothesis_sensitivity.js';
import { CHALLENGES, solutionSetting } from './bench_challenges.js';

export type Fingerprints = Record<string, number>;

export function computeFingerprints(falcon9: BenchVehicleData, micro: BenchVehicleData): Fingerprints {
  const out: Fingerprints = {};
  const asc = (tag: string, d: BenchVehicleData, wind = 0) => {
    const r = runAscentBench(d, { ...defaultGains(d.id), windMS: wind });
    out[`${tag}.altKm`] = r.kpis.altKm; out[`${tag}.speedMS`] = r.kpis.speedMS; out[`${tag}.maxQKpa`] = r.kpis.maxQKpa;
    out[`${tag}.maxAlphaDeg`] = r.kpis.maxAlphaDeg; out[`${tag}.maxBetaDeg`] = r.kpis.maxBetaDeg; out[`${tag}.massKg`] = r.kpis.massKg;
  };
  const ret = (tag: string, d: BenchVehicleData) => {
    const r = runReturnBench(d, defaultLanding(d.id)).result;
    out[`${tag}.vContactMS`] = r.vContactMS; out[`${tag}.vLatMS`] = r.vxContactMS; out[`${tag}.xContactM`] = r.xContactM; out[`${tag}.tiltDeg`] = r.tiltContactDeg;
    out[`${tag}.propUsedKg`] = r.propellantUsedKg; out[`${tag}.ignitionAltM`] = r.ignitionAltM ?? -1; out[`${tag}.maxQPa`] = r.maxQPa; out[`${tag}.pose`] = r.outcome === 'pose' ? 1 : 0;
  };
  asc('falcon9.ascent100s', falcon9); asc('micro.ascent100s', micro); asc('micro.ascent100s.vent12', micro, 12);
  ret('falcon9.retour', falcon9); ret('micro.retour', micro);
  for (const [tag, d] of [['micro', micro], ['falcon9', falcon9]] as const) {
  const m = runAscentBench(d, defaultGains(d.id)).margins ?? [];
  for (const p of m) { const k = `${tag}.marges.${p.point.name}`; out[`${k}.lfgm`] = Number.isFinite(p.margins.lfgmDb) ? p.margins.lfgmDb : 999; out[`${k}.hfgm`] = p.margins.hfgmDb; out[`${k}.pm`] = p.margins.phaseMarginDeg; out[`${k}.dm`] = p.margins.delayMarginMs; out[`${k}.conforme`] = p.compliant ? 1 : 0; }
  out[`${tag}.marges.nichols.alertes`] = m.filter((p) => p.nichols.hit).length; out[`${tag}.marges.nichols.profondeurMax`] = Math.max(0, ...m.map((p) => p.nichols.depth));
  }
  for (const d of [micro, falcon9]) {
    const a = runAscentRobustness(d, defaultGains(d.id)); const r = runReturnRobustness(d, defaultLanding(d.id));
    out[`${d.id}.robustesse.decollage.conformes`] = a.nOk; out[`${d.id}.robustesse.decollage.cas`] = a.n; out[`${d.id}.robustesse.retour.conformes`] = r.nOk; out[`${d.id}.robustesse.retour.cas`] = r.n;
  }
  for (const d of [micro, falcon9]) { const m = runGainMap(d, defaultGains(d.id), [0.8, 1, 1.25], [0.8, 1, 1.25], 80); out[`${d.id}.carte.gains.conformes`] = m.nConforme; out[`${d.id}.carte.gains.fragiles`] = m.nFragile; out[`${d.id}.carte.gains.bascules`] = m.nBascule; }
  { const lm = runLandingMap(micro, defaultLanding('micro'), [0.75, 1, 1.5], [0.75, 1, 1.5]); out['micro.carte.retour.cases3sur3'] = lm.nAll; out['micro.carte.retour.partielles'] = lm.nSome; out['micro.carte.retour.echecs'] = lm.nNone; }
  for (const d of [micro, falcon9]) { const r = runHypothesisSensitivity(d); r.forEach((x, i) => { out[`${d.id}.sensibilite.${x.id}.impact`] = x.impact; out[`${d.id}.sensibilite.${x.id}.verdicts`] = x.flips; out[`${d.id}.sensibilite.rang.${x.id}`] = i + 1; }); }
  { const dd = { falcon9, micro }; CHALLENGES.forEach((c) => { const g = defaultGains(c.veh); const l = defaultLanding(c.veh); out[`defi.${c.id}.defaut`] = c.check(dd[c.veh], g, l).ok ? 1 : 0; const sol = solutionSetting(c); out[`defi.${c.id}.solution`] = sol ? (c.check(dd[c.veh], sol.gains, sol.land).ok ? 1 : 0) : -1; }); }
  const base = { falcon9: runAscentBench(falcon9, defaultGains('falcon9')), micro: runAscentBench(micro, defaultGains('micro')) };
  EXPERIENCES.forEach((e, i) => { out[`experience.${i + 1}.attendu`] = e.attendu(runExperience(e, { falcon9, micro }), base[e.veh]) ? 1 : 0; });
  Object.assign(out, computeFlexFingerprint(micro));
  void MonteCarloFlexSummaryKeys; void buildBenchData;
  return out;
}
