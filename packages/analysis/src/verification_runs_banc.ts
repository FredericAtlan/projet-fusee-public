/**
 * Épreuves du banc de réglage (fiche 91) : parcours pédagogique, robustesse, registre des hypothèses. Les données des deux appareils viennent des injections existantes.
 */
import type { VerifResult, VerifRow } from './verification_runs.js';
import { getMonteCarloFalcon9 } from './verification_runs_montecarlo.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { getMicroReturnSpec } from './verification_runs_retour.js';
import { buildBenchData, decodeBenchSetting, defaultGains, defaultLanding, encodeBenchSetting, runAscentBench, runAscentRobustness, runGainMap, runLandingMap, runReturnRobustness, type BenchVehicleData } from './tuning_bench.js';
import { EXPERIENCES, runExperience } from './bench_experiences.js';
import { HYPOTHESES } from './hypotheses_registry.js';
import { runHypothesisSensitivity } from './hypothesis_sensitivity.js';
import { CHALLENGES, solutionSetting } from './bench_challenges.js';

const finish = (id: string, t0: number, rows: VerifRow[]): VerifResult => ({ id, rows, charts: [], steps: [], pass: rows.every((r) => r.verdict !== 'fail'), ms: Math.round(performance.now() - t0), csv: ['# lignes', 'label;valeur;reference;tolerance;marge;verdict', ...rows.map((r) => [r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'))].join('\n') });

function data(): Record<'falcon9' | 'micro', BenchVehicleData> | null {
  const f9 = getMonteCarloFalcon9(); const gen = getVentFlightData(); const ret = getMicroReturnSpec();
  if (!f9 || !gen || !ret || !f9.firstStageReturn) return null;
  return { falcon9: buildBenchData('falcon9', f9, gen.propulsion, f9.firstStageReturn), micro: buildBenchData('micro', gen.vehicle, gen.propulsion, ret) };
}
const missing = (id: string, t0: number) => finish(id, t0, [{ label: 'Données des appareils non fournies (setMonteCarloFalcon9, setVentFlightData, setMicroReturnSpec)', value: '—', verdict: 'fail' }]);

function runExperiences(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-experiences', t0);
  const rows: VerifRow[] = [];
  const base = { falcon9: runAscentBench(d.falcon9, defaultGains('falcon9')), micro: runAscentBench(d.micro, defaultGains('micro')) };
  for (const e of EXPERIENCES) {
    const r = runExperience(e, d);
    const ok = e.attendu(r, base[e.veh]);
    const val = r.asc ? `${r.asc.ok ? 'conforme' : 'hors critères'} ; ${r.asc.kpis.altKm.toFixed(1)} km ; α ${r.asc.kpis.maxAlphaDeg.toFixed(1)}° ; β ${r.asc.kpis.maxBetaDeg.toFixed(2)}°` : `${r.ret!.result.outcome} ; ${r.ret!.result.vContactMS.toFixed(2)} m/s ; ${r.ret!.result.vxContactMS.toFixed(2)} m/s lat. ; ${r.ret!.result.xContactM.toFixed(1)} m`;
    rows.push({ label: `Expérience « ${e.titre} » : montre ce qu'elle annonce`, value: val, tolerance: 'critère de l\'expérience satisfait', verdict: ok ? 'pass' : 'fail', reference: e.regarder });
  }
  return finish('banc-experiences', t0, rows);
}

function runRobustesse(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-robustesse', t0);
  const rows: VerifRow[] = [];
  for (const id of ['micro', 'falcon9'] as const) {
    const a = runAscentRobustness(d[id], defaultGains(id)); const r = runReturnRobustness(d[id], defaultLanding(id));
    rows.push({ label: `Robustesse du décollage (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : cas conformes`, value: `${a.nOk}/${a.n}`, tolerance: 'cas nominal conforme', verdict: a.cases[0]!.ok ? 'pass' : 'fail', reference: `non conformes : ${a.cases.filter((c) => !c.ok).map((c) => c.label).join(' ; ') || 'aucun'}` });
    rows.push({ label: `Robustesse du retour (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : cas conformes`, value: `${r.nOk}/${r.n}`, tolerance: 'cas nominal conforme', verdict: r.cases[0]!.ok ? 'pass' : 'fail', reference: `non conformes : ${r.cases.filter((c) => !c.ok).map((c) => `${c.label} (${c.detail})`).join(' ; ') || 'aucun'}` });
  }
  return finish('banc-robustesse', t0, rows);
}

function runRegistre(): VerifResult {
  const t0 = performance.now(); const rows: VerifRow[] = [];
  const ids = HYPOTHESES.map((h) => h.id);
  rows.push({ label: 'Registre des hypothèses : identifiants uniques', value: `${ids.length} entrées, ${new Set(ids).size} identifiants`, tolerance: 'tous distincts', verdict: new Set(ids).size === ids.length ? 'pass' : 'fail' });
  const bad = HYPOTHESES.filter((h) => !h.valeur || !h.plage || !h.source || !h.effetMesure || !h.fiche);
  rows.push({ label: 'Chaque hypothèse a une valeur, une plage, une source (ou « aucune »), un effet mesuré et une fiche', value: bad.length ? bad.map((h) => h.id).join(', ') : 'toutes complètes', tolerance: 'toutes complètes', verdict: bad.length === 0 ? 'pass' : 'fail' });
  const noSource = HYPOTHESES.filter((h) => /aucune|estimation|non /i.test(h.source));
  rows.push({ label: 'Hypothèses sans source primaire', value: `${noSource.length} sur ${HYPOTHESES.length}`, reference: noSource.map((h) => h.id).join(', '), verdict: 'info' });
  return finish('banc-registre', t0, rows);
}

function runCartes(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-cartes', t0);
  const rows: VerifRow[] = [];
  const axes = [0.8, 1, 1.25];
  for (const id of ['micro', 'falcon9'] as const) {
    const m = runGainMap(d[id], defaultGains(id), axes, axes, 80);
    const c = m.cells[1]![1]!;
    rows.push({ label: `Carte des gains ${id === 'micro' ? 'du micro-lanceur' : 'du Falcon 9'} (3 × 3 autour du réglage par défaut, décollage de 80 s) : état de la case centrale et décompte`, value: `centre : ${c.state} (α ${c.alphaDeg.toFixed(1)}°, ${c.altKm.toFixed(1)} km, marges ${c.marginsOk}) ; ${m.nConforme} conformes, ${m.nFragile} fragiles, ${m.nBascule} basculent`, tolerance: 'la case centrale (réglage par défaut) est conforme', verdict: c.state === 'conforme' ? 'pass' : 'fail', reference: m.cells.map((r) => r.map((x) => (x.state === 'conforme' ? '✓' : x.state === 'fragile' ? '~' : '✕')).join(' ')).join(' / ') });
  }
  const lm = runLandingMap(d.micro, defaultLanding('micro'), [0.75, 1, 1.5], [0.75, 1, 1.5]);
  rows.push({ label: 'Carte de la loi d\'atterrissage du micro-lanceur (3 × 3 : inclinaison × anticipation, 3 retours par case : nominal, vent ±2 m/s) : la case centrale est posée 3 fois sur 3', value: `centre ${lm.cells[1]![1]!.nPose}/${lm.cells[1]![1]!.nCases} ; ${lm.nAll} cases 3/3, ${lm.nSome} partielles, ${lm.nNone} échecs`, tolerance: 'centre 3/3', verdict: lm.cells[1]![1]!.nPose === 3 ? 'pass' : 'fail', reference: lm.cells.map((r) => r.map((x) => `${x.nPose}/${x.nCases}`).join(' ')).join(' / ') });
  const s = { veh: 'falcon9' as const, gains: defaultGains('falcon9'), land: defaultLanding('falcon9'), options: { sensor: null, engineFailure: { tS: 60, thrustFraction: 8 / 9 }, servoBandwidthHz: null } };
  const back = decodeBenchSetting(encodeBenchSetting(s));
  rows.push({ label: 'Lien de partage d\'un réglage : aller-retour exact et refus d\'une valeur hors plage', value: `${JSON.stringify(back) === JSON.stringify({ ...s, options: { sensor: null, engineFailure: s.options.engineFailure, servoBandwidthHz: null } }) ? 'identique' : 'DIFFÉRENT'} ; ${decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } })) === null ? 'kp = 99 refusé' : 'kp = 99 ACCEPTÉ'}`, tolerance: 'identique ; refusé', verdict: back !== null && JSON.stringify(back.gains) === JSON.stringify(s.gains) && decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } })) === null ? 'pass' : 'fail' });
  return finish('banc-cartes', t0, rows);
}

function runOptionsBanc(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-options', t0);
  const rows: VerifRow[] = [];
  const g8 = { ...defaultGains('micro'), windMS: 8 };
  const sol = runAscentBench(d.micro, g8, 100, { groundGuidance: true });
  const air = runAscentBench(d.micro, g8, 100, {});
  rows.push({ label: 'Micro-lanceur, vent moyen de 8 m/s : guidage sur la vitesse SOL (option) contre guidage sur la vitesse de l\'AIR (défaut)', value: `sol : ${sol.kpis.maxAlphaDeg.toFixed(0)}° d'incidence, ${sol.kpis.altKm.toFixed(1)} km ; air : ${air.kpis.maxAlphaDeg.toFixed(1)}°, ${air.kpis.altKm.toFixed(1)} km`, tolerance: 'sol : bascule (> 90°) ; air : conforme (< 20°)', verdict: sol.kpis.maxAlphaDeg > 90 && air.ok && air.kpis.maxAlphaDeg < 20 ? 'pass' : 'fail', reference: 'fiches 65 et 86 : limite de vent 4,7 m/s avec le guidage sol, ≈ 19,5 m/s avec le guidage air' });
  for (const id of ['micro', 'falcon9'] as const) {
    const r = runAscentBench(d[id], defaultGains(id));
    const alerts = (r.margins ?? []).filter((m) => m.nichols.hit);
    rows.push({ label: `Alerte du gabarit de Nichols aux points de vol (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : informative, n\'entre pas dans la conformité`, value: `${alerts.length} alerte${alerts.length > 1 ? 's' : ''} sur ${(r.margins ?? []).length} points${alerts.length ? ` ; profondeur max ${Math.max(...alerts.map((m) => m.nichols.depth)).toFixed(2)}` : ''} ; décollage ${r.ok ? 'conforme' : 'hors critères'}`, tolerance: 'décollage conforme malgré les alertes', verdict: r.ok ? 'pass' : 'fail', reference: 'le gabarit (±6 dB, ±30°) est plus sévère que les marges scalaires (fiche 72) : alerte seulement (décision du 13/12)' });
  }
  const low = runAscentBench(d.micro, { ...defaultGains('micro'), kd: defaultGains('micro').kd * 0.7 });
  rows.push({ label: 'kd × 0,7 sur le micro-lanceur : l\'alerte de Nichols se lève à tous les points de vol et la conformité tombe', value: `${(low.margins ?? []).filter((m) => m.nichols.hit).length}/${(low.margins ?? []).length} alertes ; ${low.ok ? 'conforme' : 'hors critères'}`, tolerance: 'alertes partout, hors critères', verdict: (low.margins ?? []).every((m) => m.nichols.hit) && !low.ok ? 'pass' : 'fail' });
  return finish('banc-options', t0, rows);
}

function runSensibilite(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-sensibilite', t0);
  const rows: VerifRow[] = [];
  const res = { micro: runHypothesisSensitivity(d.micro), falcon9: runHypothesisSensitivity(d.falcon9) };
  for (const id of ['micro', 'falcon9'] as const) {
    const r = res[id];
    rows.push({ label: `Classement des hypothèses par effet mesuré (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut)`, value: r.slice(0, 5).map((x) => `${x.label} (${x.lowLabel} : ${x.lowOk ? 'ok' : 'hors'} ; ${x.highLabel} : ${x.highOk ? 'ok' : 'hors'} ; effet ${x.impact.toFixed(2)})`).join(' ; '), reference: `les ${r.length - 5} autres ont un effet moindre : ${r.slice(5).map((x) => x.label).join(', ')}`, verdict: 'info' });
  }
  const m = res.micro; const f = res.falcon9;
  const okM = m.slice(0, 3).map((x) => x.id).sort().join() === 'capteur,f1,servo' && m.find((x) => x.id === 'capteur')!.flips === 1;
  rows.push({ label: 'Micro-lanceur : le retard du capteur, la bande du servo et f₁ dominent le classement ; Falcon 9 : f₁ ± 20 % fait changer les deux verdicts (aucun coupe-bande testé ne couvre cette plage)', value: `micro : ${m.slice(0, 3).map((x) => x.id).join(', ')} ; Falcon 9 : ${f[0]!.id} (${f[0]!.flips} verdicts)`, tolerance: 'capteur, f1 et servo en tête ; f1 du Falcon 9 en tête avec 2 verdicts', verdict: okM && f[0]!.id === 'f1' && f[0]!.flips === 2 ? 'pass' : 'fail' });
  return finish('banc-sensibilite', t0, rows);
}

function runDefis(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-defis', t0);
  const rows: VerifRow[] = [];
  for (const c of CHALLENGES) {
    const dd = d[c.veh]; const base = { gains: defaultGains(c.veh), land: defaultLanding(c.veh) };
    const a = c.check(dd, base.gains, base.land);
    const sol = solutionSetting(c);
    const b = sol ? c.check(dd, sol.gains, sol.land) : null;
    const ok = !a.ok && (c.ouvert ? b === null : b !== null && b.ok);
    rows.push({ label: `Défi « ${c.titre} » (${c.ouvert ? 'ouvert' : 'résoluble'}) : le réglage par défaut échoue${c.ouvert ? '' : ', la solution connue réussit'}`, value: `défaut : ${a.detail}${b ? ` ; solution : ${b.detail}` : ''}`, tolerance: c.ouvert ? 'défaut en échec, aucune solution connue' : 'défaut en échec, solution en réussite', verdict: ok ? 'pass' : 'fail' });
  }
  return finish('banc-defis', t0, rows);
}

export const BANC_RUNNERS: Record<string, () => VerifResult> = { 'banc-experiences': runExperiences, 'banc-robustesse': runRobustesse, 'banc-registre': runRegistre, 'banc-cartes': runCartes, 'banc-options': runOptionsBanc, 'banc-sensibilite': runSensibilite, 'banc-defis': runDefis };
