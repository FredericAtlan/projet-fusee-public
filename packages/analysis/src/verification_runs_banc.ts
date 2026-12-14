/**
 * Épreuves du banc de réglage (fiche 91) : parcours pédagogique, robustesse, registre des hypothèses. Les données des deux appareils viennent des injections existantes.
 */
import type { VerifResult, VerifRow } from './verification_runs.js'; import { tr } from '@projetfusee/specs';
import { getMonteCarloFalcon9 } from './verification_runs_montecarlo.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { getMicroReturnSpec } from './verification_runs_retour.js';
import { buildBenchData, decodeBenchSetting, defaultGains, defaultLanding, encodeBenchSetting, runAscentBench, runAscentRobustness, runGainMap, runLandingMap, runReturnRobustness, type BenchVehicleData } from './tuning_bench.js';
import { EXPERIENCES, runExperience } from './bench_experiences.js';
import { HYPOTHESES } from './hypotheses_registry.js';
import { runHypothesisSensitivity } from './hypothesis_sensitivity.js';
import { CHALLENGES, solutionSetting } from './bench_challenges.js';

const finish = (id: string, t0: number, rows: VerifRow[]): VerifResult => ({ id, rows, charts: [], steps: [], pass: rows.every((r) => r.verdict !== 'fail'), ms: Math.round(performance.now() - t0), csv: [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict'), ...rows.map((r) => [r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'))].join('\n') });

function data(): Record<'falcon9' | 'micro', BenchVehicleData> | null {
  const f9 = getMonteCarloFalcon9(); const gen = getVentFlightData(); const ret = getMicroReturnSpec();
  if (!f9 || !gen || !ret || !f9.firstStageReturn) return null;
  return { falcon9: buildBenchData('falcon9', f9, gen.propulsion, f9.firstStageReturn), micro: buildBenchData('micro', gen.vehicle, gen.propulsion, ret) };
}
const stT = (s: string): string => (s === 'conforme' ? tr('conforme', 'compliant') : s === 'fragile' ? tr('fragile', 'fragile') : s === 'bascule' ? tr('bascule', 'tips over') : s); const missing = (id: string, t0: number) => finish(id, t0, [{ label: tr('Données des appareils non fournies (setMonteCarloFalcon9, setVentFlightData, setMicroReturnSpec)', 'Vehicle data not provided (setMonteCarloFalcon9, setVentFlightData, setMicroReturnSpec)'), value: '—', verdict: 'fail' }]);

function runExperiences(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-experiences', t0);
  const rows: VerifRow[] = [];
  const base = { falcon9: runAscentBench(d.falcon9, defaultGains('falcon9')), micro: runAscentBench(d.micro, defaultGains('micro')) };
  for (const e of EXPERIENCES) {
    const r = runExperience(e, d);
    const ok = e.attendu(r, base[e.veh]);
    const val = r.asc ? tr(`${r.asc.ok ? 'conforme' : 'hors critères'} ; ${r.asc.kpis.altKm.toFixed(1)} km ; α ${r.asc.kpis.maxAlphaDeg.toFixed(1)}° ; β ${r.asc.kpis.maxBetaDeg.toFixed(2)}°`, `${r.asc.ok ? 'compliant' : 'out of criteria'}; ${r.asc.kpis.altKm.toFixed(1)} km; α ${r.asc.kpis.maxAlphaDeg.toFixed(1)}°; β ${r.asc.kpis.maxBetaDeg.toFixed(2)}°`) : tr(`${r.ret!.result.outcome} ; ${r.ret!.result.vContactMS.toFixed(2)} m/s ; ${r.ret!.result.vxContactMS.toFixed(2)} m/s lat. ; ${r.ret!.result.xContactM.toFixed(1)} m`, `${r.ret!.result.outcome}; ${r.ret!.result.vContactMS.toFixed(2)} m/s; ${r.ret!.result.vxContactMS.toFixed(2)} m/s lat.; ${r.ret!.result.xContactM.toFixed(1)} m`);
    rows.push({ label: tr(`Expérience « ${e.titre} » : montre ce qu'elle annonce`, `Experiment “${e.titre}”: shows what it claims`), value: val, tolerance: tr('critère de l\'expérience satisfait', 'experiment criterion met'), verdict: ok ? 'pass' : 'fail', reference: e.regarder });
  }
  return finish('banc-experiences', t0, rows);
}

function runRobustesse(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-robustesse', t0);
  const rows: VerifRow[] = [];
  for (const id of ['micro', 'falcon9'] as const) {
    const a = runAscentRobustness(d[id], defaultGains(id)); const r = runReturnRobustness(d[id], defaultLanding(id));
    rows.push({ label: tr(`Robustesse du décollage (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : cas conformes`, `Liftoff robustness (${id === 'micro' ? 'micro-launcher' : 'Falcon 9'}, default setting): compliant cases`), value: `${a.nOk}/${a.n}`, tolerance: tr('cas nominal conforme', 'nominal case compliant'), verdict: a.cases[0]!.ok ? 'pass' : 'fail', reference: tr(`non conformes : ${a.cases.filter((c) => !c.ok).map((c) => c.label).join(' ; ') || 'aucun'}`, `non-compliant: ${a.cases.filter((c) => !c.ok).map((c) => c.label).join('; ') || 'none'}`) });
    rows.push({ label: tr(`Robustesse du retour (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : cas conformes`, `Return robustness (${id === 'micro' ? 'micro-launcher' : 'Falcon 9'}, default setting): compliant cases`), value: `${r.nOk}/${r.n}`, tolerance: tr('cas nominal conforme', 'nominal case compliant'), verdict: r.cases[0]!.ok ? 'pass' : 'fail', reference: tr(`non conformes : ${r.cases.filter((c) => !c.ok).map((c) => `${c.label} (${c.detail})`).join(' ; ') || 'aucun'}`, `non-compliant: ${r.cases.filter((c) => !c.ok).map((c) => `${c.label} (${c.detail})`).join('; ') || 'none'}`) });
  }
  return finish('banc-robustesse', t0, rows);
}

function runRegistre(): VerifResult {
  const t0 = performance.now(); const rows: VerifRow[] = [];
  const ids = HYPOTHESES.map((h) => h.id);
  rows.push({ label: tr('Registre des hypothèses : identifiants uniques', 'Assumptions register: unique identifiers'), value: tr(`${ids.length} entrées, ${new Set(ids).size} identifiants`, `${ids.length} entries, ${new Set(ids).size} identifiers`), tolerance: tr('tous distincts', 'all distinct'), verdict: new Set(ids).size === ids.length ? 'pass' : 'fail' });
  const bad = HYPOTHESES.filter((h) => !h.valeur || !h.plage || !h.source || !h.effetMesure || !h.fiche);
  rows.push({ label: tr('Chaque hypothèse a une valeur, une plage, une source (ou « aucune »), un effet mesuré et une fiche', 'Each assumption has a value, a range, a source (or “none”), a measured effect and a sheet'), value: bad.length ? bad.map((h) => h.id).join(', ') : tr('toutes complètes', 'all complete'), tolerance: tr('toutes complètes', 'all complete'), verdict: bad.length === 0 ? 'pass' : 'fail' });
  const noSource = HYPOTHESES.filter((h) => /aucune|estimation|non |none|unsourced|estimate/i.test(h.source));
  rows.push({ label: tr('Hypothèses sans source primaire', 'Assumptions without a primary source'), value: tr(`${noSource.length} sur ${HYPOTHESES.length}`, `${noSource.length} of ${HYPOTHESES.length}`), reference: noSource.map((h) => h.id).join(', '), verdict: 'info' });
  return finish('banc-registre', t0, rows);
}

function runCartes(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-cartes', t0);
  const rows: VerifRow[] = [];
  const axes = [0.8, 1, 1.25];
  for (const id of ['micro', 'falcon9'] as const) {
    const m = runGainMap(d[id], defaultGains(id), axes, axes, 80);
    const c = m.cells[1]![1]!;
    rows.push({ label: tr(`Carte des gains ${id === 'micro' ? 'du micro-lanceur' : 'du Falcon 9'} (3 × 3 autour du réglage par défaut, décollage de 80 s) : état de la case centrale et décompte`, `Gain map of the ${id === 'micro' ? 'micro-launcher' : 'Falcon 9'} (3 × 3 around the default setting, 80 s liftoff): state of the center cell and count`), value: tr(`centre : ${stT(c.state)} (α ${c.alphaDeg.toFixed(1)}°, ${c.altKm.toFixed(1)} km, marges ${c.marginsOk}) ; ${m.nConforme} conformes, ${m.nFragile} fragiles, ${m.nBascule} basculent`, `center: ${stT(c.state)} (α ${c.alphaDeg.toFixed(1)}°, ${c.altKm.toFixed(1)} km, margins ${c.marginsOk}); ${m.nConforme} compliant, ${m.nFragile} fragile, ${m.nBascule} tip over`), tolerance: tr('la case centrale (réglage par défaut) est conforme', 'the center cell (default setting) is compliant'), verdict: c.state === 'conforme' ? 'pass' : 'fail', reference: m.cells.map((r) => r.map((x) => (x.state === 'conforme' ? '✓' : x.state === 'fragile' ? '~' : '✕')).join(' ')).join(' / ') });
  }
  const lm = runLandingMap(d.micro, defaultLanding('micro'), [0.75, 1, 1.5], [0.75, 1, 1.5]);
  rows.push({ label: tr('Carte de la loi d\'atterrissage du micro-lanceur (3 × 3 : inclinaison × anticipation, 3 retours par case : nominal, vent ±2 m/s) : la case centrale est posée 3 fois sur 3', 'Landing-law map of the micro-launcher (3 × 3: tilt × anticipation, 3 returns per cell: nominal, wind ±2 m/s): the center cell lands 3 times out of 3'), value: tr(`centre ${lm.cells[1]![1]!.nPose}/${lm.cells[1]![1]!.nCases} ; ${lm.nAll} cases 3/3, ${lm.nSome} partielles, ${lm.nNone} échecs`, `center ${lm.cells[1]![1]!.nPose}/${lm.cells[1]![1]!.nCases}; ${lm.nAll} cells 3/3, ${lm.nSome} partial, ${lm.nNone} failures`), tolerance: tr('centre 3/3', 'center 3/3'), verdict: lm.cells[1]![1]!.nPose === 3 ? 'pass' : 'fail', reference: lm.cells.map((r) => r.map((x) => `${x.nPose}/${x.nCases}`).join(' ')).join(' / ') });
  const s = { veh: 'falcon9' as const, gains: defaultGains('falcon9'), land: defaultLanding('falcon9'), options: { sensor: null, engineFailure: { tS: 60, thrustFraction: 8 / 9 }, servoBandwidthHz: null } };
  const back = decodeBenchSetting(encodeBenchSetting(s));
  rows.push({ label: tr('Lien de partage d\'un réglage : aller-retour exact et refus d\'une valeur hors plage', 'Setting share link: exact round trip and rejection of an out-of-range value'), value: tr(`${JSON.stringify(back) === JSON.stringify({ ...s, options: { sensor: null, engineFailure: s.options.engineFailure, servoBandwidthHz: null } }) ? 'identique' : 'DIFFÉRENT'} ; ${decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } })) === null ? 'kp = 99 refusé' : 'kp = 99 ACCEPTÉ'}`, `${JSON.stringify(back) === JSON.stringify({ ...s, options: { sensor: null, engineFailure: s.options.engineFailure, servoBandwidthHz: null } }) ? 'identical' : 'DIFFERENT'}; ${decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } })) === null ? 'kp = 99 rejected' : 'kp = 99 ACCEPTED'}`), tolerance: tr('identique ; refusé', 'identical; rejected'), verdict: back !== null && JSON.stringify(back.gains) === JSON.stringify(s.gains) && decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } })) === null ? 'pass' : 'fail' });
  return finish('banc-cartes', t0, rows);
}

function runOptionsBanc(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-options', t0);
  const rows: VerifRow[] = [];
  const g8 = { ...defaultGains('micro'), windMS: 8 };
  const sol = runAscentBench(d.micro, g8, 100, { groundGuidance: true });
  const air = runAscentBench(d.micro, g8, 100, {});
  rows.push({ label: tr('Micro-lanceur, vent moyen de 8 m/s : guidage sur la vitesse SOL (option) contre guidage sur la vitesse de l\'AIR (défaut)', 'Micro-launcher, mean wind of 8 m/s: guidance on GROUND speed (option) vs guidance on AIR speed (default)'), value: tr(`sol : ${sol.kpis.maxAlphaDeg.toFixed(0)}° d'incidence, ${sol.kpis.altKm.toFixed(1)} km ; air : ${air.kpis.maxAlphaDeg.toFixed(1)}°, ${air.kpis.altKm.toFixed(1)} km`, `ground: ${sol.kpis.maxAlphaDeg.toFixed(0)}° angle of attack, ${sol.kpis.altKm.toFixed(1)} km; air: ${air.kpis.maxAlphaDeg.toFixed(1)}°, ${air.kpis.altKm.toFixed(1)} km`), tolerance: tr('sol : bascule (> 90°) ; air : conforme (< 20°)', 'ground: tips over (> 90°); air: compliant (< 20°)'), verdict: sol.kpis.maxAlphaDeg > 90 && air.ok && air.kpis.maxAlphaDeg < 20 ? 'pass' : 'fail', reference: tr('fiches 65 et 86 : limite de vent 4,7 m/s avec le guidage sol, ≈ 19,5 m/s avec le guidage air', 'sheets 65 and 86: wind limit 4.7 m/s with ground guidance, ≈ 19.5 m/s with air guidance') });
  for (const id of ['micro', 'falcon9'] as const) {
    const r = runAscentBench(d[id], defaultGains(id));
    const alerts = (r.margins ?? []).filter((m) => m.nichols.hit);
    rows.push({ label: tr(`Alerte du gabarit de Nichols aux points de vol (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut) : informative, n'entre pas dans la conformité`, `Nichols template alert at flight points (${id === 'micro' ? 'micro-launcher' : 'Falcon 9'}, default setting): informative, not part of compliance`), value: tr(`${alerts.length} alerte${alerts.length > 1 ? 's' : ''} sur ${(r.margins ?? []).length} points${alerts.length ? ` ; profondeur max ${Math.max(...alerts.map((m) => m.nichols.depth)).toFixed(2)}` : ''} ; décollage ${r.ok ? 'conforme' : 'hors critères'}`, `${alerts.length} alert${alerts.length > 1 ? 's' : ''} out of ${(r.margins ?? []).length} points${alerts.length ? `; max depth ${Math.max(...alerts.map((m) => m.nichols.depth)).toFixed(2)}` : ''}; liftoff ${r.ok ? 'compliant' : 'out of criteria'}`), tolerance: tr('décollage conforme malgré les alertes', 'compliant liftoff despite the alerts'), verdict: r.ok ? 'pass' : 'fail', reference: tr('le gabarit (±6 dB, ±30°) est plus sévère que les marges scalaires (fiche 72) : alerte seulement (décision du 13/12)', 'the template (±6 dB, ±30°) is stricter than the scalar margins (sheet 72): alert only (decision of 12/13)') });
  }
  const low = runAscentBench(d.micro, { ...defaultGains('micro'), kd: defaultGains('micro').kd * 0.7 });
  rows.push({ label: tr('kd × 0,7 sur le micro-lanceur : l\'alerte de Nichols se lève à tous les points de vol et la conformité tombe', 'kd × 0.7 on the micro-launcher: the Nichols alert is raised at all flight points and compliance drops'), value: tr(`${(low.margins ?? []).filter((m) => m.nichols.hit).length}/${(low.margins ?? []).length} alertes ; ${low.ok ? 'conforme' : 'hors critères'}`, `${(low.margins ?? []).filter((m) => m.nichols.hit).length}/${(low.margins ?? []).length} alerts; ${low.ok ? 'compliant' : 'out of criteria'}`), tolerance: tr('alertes partout, hors critères', 'alerts everywhere, out of criteria'), verdict: (low.margins ?? []).every((m) => m.nichols.hit) && !low.ok ? 'pass' : 'fail' });
  return finish('banc-options', t0, rows);
}

function runSensibilite(): VerifResult {
  const t0 = performance.now(); const d = data(); if (!d) return missing('banc-sensibilite', t0);
  const rows: VerifRow[] = [];
  const res = { micro: runHypothesisSensitivity(d.micro), falcon9: runHypothesisSensitivity(d.falcon9) };
  for (const id of ['micro', 'falcon9'] as const) {
    const r = res[id];
    rows.push({ label: tr(`Classement des hypothèses par effet mesuré (${id === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, réglage par défaut)`, `Ranking of assumptions by measured effect (${id === 'micro' ? 'micro-launcher' : 'Falcon 9'}, default setting)`), value: r.slice(0, 5).map((x) => tr(`${x.label} (${x.lowLabel} : ${x.lowOk ? 'ok' : 'hors'} ; ${x.highLabel} : ${x.highOk ? 'ok' : 'hors'} ; effet ${x.impact.toFixed(2)})`, `${x.label} (${x.lowLabel}: ${x.lowOk ? 'ok' : 'out'}; ${x.highLabel}: ${x.highOk ? 'ok' : 'out'}; effect ${x.impact.toFixed(2)})`)).join(tr(' ; ', '; ')), reference: tr(`les ${r.length - 5} autres ont un effet moindre : ${r.slice(5).map((x) => x.label).join(', ')}`, `the other ${r.length - 5} have a smaller effect: ${r.slice(5).map((x) => x.label).join(', ')}`), verdict: 'info' });
  }
  const m = res.micro; const f = res.falcon9;
  const okM = m.slice(0, 3).map((x) => x.id).sort().join() === 'capteur,f1,servo' && m.find((x) => x.id === 'capteur')!.flips === 1;
  rows.push({ label: tr('Micro-lanceur : le retard du capteur, la bande du servo et f₁ dominent le classement ; Falcon 9 : f₁ ± 20 % fait changer les deux verdicts (aucun coupe-bande testé ne couvre cette plage)', 'Micro-launcher: sensor delay, servo bandwidth and f₁ dominate the ranking; Falcon 9: f₁ ± 20% flips both verdicts (no tested notch filter covers this range)'), value: tr(`micro : ${m.slice(0, 3).map((x) => x.id).join(', ')} ; Falcon 9 : ${f[0]!.id} (${f[0]!.flips} verdicts)`, `micro: ${m.slice(0, 3).map((x) => x.id).join(', ')}; Falcon 9: ${f[0]!.id} (${f[0]!.flips} verdicts)`), tolerance: tr('capteur, f1 et servo en tête ; f1 du Falcon 9 en tête avec 2 verdicts', 'sensor, f1 and servo on top; Falcon 9 f1 on top with 2 verdicts'), verdict: okM && f[0]!.id === 'f1' && f[0]!.flips === 2 ? 'pass' : 'fail' });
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
    rows.push({ label: tr(`Défi « ${c.titre} » (${c.ouvert ? 'ouvert' : 'résoluble'}) : le réglage par défaut échoue${c.ouvert ? '' : ', la solution connue réussit'}`, `Challenge “${c.titre}” (${c.ouvert ? 'open' : 'solvable'}): the default setting fails${c.ouvert ? '' : ', the known solution succeeds'}`), value: tr(`défaut : ${a.detail}${b ? ` ; solution : ${b.detail}` : ''}`, `default: ${a.detail}${b ? `; solution: ${b.detail}` : ''}`), tolerance: c.ouvert ? tr('défaut en échec, aucune solution connue', 'default fails, no known solution') : tr('défaut en échec, solution en réussite', 'default fails, solution succeeds'), verdict: ok ? 'pass' : 'fail' });
  }
  return finish('banc-defis', t0, rows);
}

export const BANC_RUNNERS: Record<string, () => VerifResult> = { 'banc-experiences': runExperiences, 'banc-robustesse': runRobustesse, 'banc-registre': runRegistre, 'banc-cartes': runCartes, 'banc-options': runOptionsBanc, 'banc-sensibilite': runSensibilite, 'banc-defis': runDefis };
