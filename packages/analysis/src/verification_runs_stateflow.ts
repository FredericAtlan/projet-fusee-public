/**
 * Épreuves de l'automate de phases de vol (Stateflow) et du motif d'appels RK4 des régulateurs (fiche 66). Références dans references_stateflow.ts (indépendantes du GNC).
 * Types seulement importés de verification_runs.ts.
 */
import { DIAG_INDEX, G0, type PropulsionTableSpec, type ScenarioSpec } from '@projetfusee/specs';
import { RocketKernel } from '@projetfusee/kernel';
import { FLIGHT_STATEFLOW_META, FlightStateflowMachine, GravityTurnController, NeuralAscentController, NeuralMlpModel, buildSeededAscentMlpSpec, evaluateFlightStateflow, ASCENT_MLP_E_SCALE, ASCENT_MLP_DT_REF_S } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_GENERIQUE_ASCENT_PARAMS as P, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { advanceIncrements, effectiveNotchHz, refStateflow, type SfId, type SfIn } from './references_stateflow.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict'];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', `# ${c.title}`, `${c.xLabel};${c.series.map((s) => s.name).join(';')}`);
    const n = Math.max(...c.series.map((s) => s.x.length));
    for (let i = 0; i < n; i += 1) lines.push([c.series[0]!.x[i] ?? '', ...c.series.map((s) => s.y[i] ?? '')].join(';'));
  }
  return lines.join('\n');
}
function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

const IDS: SfId[] = ['ON_PAD', 'TOWER_CLEAR', 'SUBSONIC_ASCENT', 'MAX_Q_TRANSONIC', 'SUPERSONIC_ASCENT', 'EXOATM_COAST', 'ENTRY_DESCENT', 'TERMINAL_LANDING', 'TOUCHDOWN'];
const inp = (alt: number, vz: number, q: number, mach: number, thrust: number, mass = 20000, tower = 65): SfIn => ({ alt, vz, q, mach, thrust, mass, tower });
const code = (prev: SfId, i: SfIn, airborne: boolean) => evaluateFlightStateflow(prev, { altM: i.alt, vVertMS: i.vz, qDynPa: i.q, mach: i.mach, thrustN: i.thrust, massKg: i.mass, towerHeightM: i.tower }, airborne);

// ---------------------------------------------------------------------------------------------------------------- gardes et hystérésis
function runGuards(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // 1. équivalence sur une grille (9 états précédents × 2 vols × altitudes × vitesses verticales × q × Mach × poussée)
  const alts = [0, 0.5, 0.6, 0.61, 0.7, 0.9, 5, 50, 80, 81, 120, 121, 130, 149, 151, 500, 3499, 3500, 3501, 20000, 80000];
  const vzs = [-200, -20, -10.5, -9, -5, -4.6, -4.4, -3.5, -1.5, -1, -0.9, 0, 0.5, 0.7, 0.9, 40, 300];
  const qs = [0, 300, 400, 499, 501, 12499, 12500, 14999, 15000, 30000];
  const machs = [0, 0.79, 0.8, 0.84, 0.85, 1.3, 1.35, 1.36, 1.41, 1.43, 2.2, 2.3, 2.4, 2.5];
  const thrusts = [0, 400, 501, 20000 * G0 * 1.04, 20000 * G0 * 1.06, 20000 * 14];
  let n = 0;
  let bad = 0;
  let firstBad = '';
  for (const prev of IDS) for (const air of [false, true]) for (const alt of alts) for (const vz of vzs) for (const q of qs) for (const m of machs) for (const th of thrusts) {
    const i = inp(alt, vz, q, m, th);
    n += 1;
    const a = code(prev, i, air);
    const b = refStateflow(prev, i, air);
    if (a !== b) { bad += 1; if (!firstBad) firstBad = `${prev} air=${air} ${JSON.stringify(i)} : code ${a}, référence ${b}`; }
  }
  rows.push({ label: `Classification du code contre la référence réécrite d'après les gardes imprimées (${n.toLocaleString('fr-FR')} combinaisons : 9 états précédents × vol ou non × altitudes, vitesses verticales, q, Mach et poussées aux seuils)`, value: `${bad} divergence${bad > 1 ? 's' : ''}${firstBad ? ' — ' + firstBad : ''}`, tolerance: '0 divergence', verdict: bad === 0 ? 'pass' : 'fail', reference: 'LIMITE (relecture indépendante) : la référence transcrit le code avec les mêmes seuils et le même ordre ; la grille protège d\'une régression, pas d\'une erreur de spécification commune aux deux. Le texte affiché (guardSummary) diverge du code, voir les lignes d\'information plus bas' });
  // 1 ter. hauteur de tour, masse et seuil de vol (15 m)
  let bad2 = 0;
  for (const tower of [40, 65, 120]) for (const mass of [500, 20000, 550000]) for (const prev of IDS) for (const alt of [0.5, 40, 54.9, 55.1, 79.9, 80.1, 134.9, 135.1, 300]) for (const vz of [-0.5, 0.5, 30]) for (const th of [0, 1.04 * mass * G0, 1.06 * mass * G0]) {
    const i = inp(alt, vz, 5000, 0.3, th, mass, tower);
    if (code(prev, i, true) !== refStateflow(prev, i, true) || code(prev, i, false) !== refStateflow(prev, i, false)) bad2 += 1;
  }
  rows.push({ label: 'Même comparaison en faisant varier la hauteur de tour (40, 65, 120 m), la masse (0,5 t à 550 t) et l\'altitude autour de h_tour + 15 m', value: `${bad2} divergence${bad2 > 1 ? 's' : ''}`, tolerance: '0 divergence', verdict: bad2 === 0 ? 'pass' : 'fail' });
  const air14 = new FlightStateflowMachine();
  for (const a of [0, 14.9, 0.3]) air14.update({ altM: a, vVertMS: a === 0.3 ? 0 : 10, qDynPa: 0, mach: 0, thrustN: 0, massKg: 20000, towerHeightM: 65 });
  const air16 = new FlightStateflowMachine();
  for (const a of [0, 15.1, 0.3]) air16.update({ altM: a, vVertMS: a === 0.3 ? 0 : 10, qDynPa: 0, mach: 0, thrustN: 0, massKg: 20000, towerHeightM: 65 });
  rows.push({ label: 'Seuil « a décollé » de la machine (altitude maximale > 15 m) : retour à 0,3 m après une altitude maximale de 14,9 m, puis de 15,1 m', value: `${air14.current} puis ${air16.current}`, tolerance: 'ON_PAD puis TOUCHDOWN', verdict: air14.current === 'ON_PAD' && air16.current === 'TOUCHDOWN' ? 'pass' : 'fail' });
  // texte affiché contre code
  const tcLow = code('ON_PAD', inp(0.5, 0, 100, 0.01, 1e6), false);
  const tcDown = code('SUBSONIC_ASCENT', inp(30, -0.5, 100, 0.1, 1e6), true);
  rows.push({ label: 'Texte de garde TOWER_CLEAR (corrigé le 13/12) contre le code : à 0,5 m moteur fort, puis à 30 m avec v_z = −0,5 m/s', value: `${tcLow} ; ${tcDown} ; texte : « ${FLIGHT_STATEFLOW_META.TOWER_CLEAR.guardSummary} »`, tolerance: 'TOWER_CLEAR dans les deux cas et texte contenant « −1 m/s »', verdict: tcLow === 'TOWER_CLEAR' && tcDown === 'TOWER_CLEAR' && FLIGHT_STATEFLOW_META.TOWER_CLEAR.guardSummary.includes('−1 m/s') ? 'pass' : 'fail', reference: 'avant la correction le texte annonçait « 0,8 m ≤ alt, v_z ≥ 0 » alors que le code n\'a aucune borne basse et accepte v_z ≥ −1 m/s' });
  // 1 bis. garde de maintien « SUPERSONIC » : l'état précédent SUPERSONIC change-t-il jamais le résultat par rapport à SUBSONIC ?
  let dead = 0;
  for (const air of [false, true]) for (const alt of alts) for (const vz of vzs) for (const q of qs) for (const m of machs) for (const th of thrusts) {
    const i = inp(alt, vz, q, m, th);
    if (code('SUPERSONIC_ASCENT', i, air) !== code('SUBSONIC_ASCENT', i, air)) dead += 1;
  }
  rows.push({ label: 'Garde de maintien de SUPERSONIC (« M > 1,25 moteur allumé ») : l\'état précédent SUPERSONIC donne-t-il un autre résultat que SUBSONIC ? (même grille)', value: `${dead} différence${dead > 1 ? 's' : ''}`, tolerance: '0 : garde jamais décisive', verdict: dead === 0 ? 'pass' : 'fail', reference: 'au-dessus de Mach 1,35 la première clause suffit, et entre 1,25 et 1,35 l\'entrée en Max-Q (0,85 à 1,35) passe avant : la clause de maintien est du code mort. Elle serait utile seulement si l\'entrée en Max-Q était plus étroite ; sans conséquence tant qu\'on ne touche pas aux seuils' });
  // 2. seuils exacts par dichotomie sur le code
  const bis = (f: (x: number) => boolean, lo: number, hi: number) => { for (let k = 0; k < 60; k += 1) { const m = 0.5 * (lo + hi); if (f(m)) hi = m; else lo = m; } return hi; };
  const up = bis((q) => code('SUBSONIC_ASCENT', inp(3000, 100, q, 0.5, 1e6), true) === 'MAX_Q_TRANSONIC', 5000, 30000);
  const down = bis((q) => code('MAX_Q_TRANSONIC', inp(3000, 100, q, 0.5, 1e6), true) === 'MAX_Q_TRANSONIC', 5000, 30000);
  rows.push(rowMax('Seuil d\'entrée en Max-Q selon la pression dynamique (Mach 0,5) : 15 kPa', up - 15000, 1e-6, 'Pa'));
  rows.push(rowMax('Seuil de sortie de Max-Q selon la pression dynamique : 12,5 kPa (bande d\'hystérésis de 2,5 kPa)', down - 12500, 1e-6, 'Pa'));
  const mEnter = bis((m) => code('SUBSONIC_ASCENT', inp(3000, 100, 1000, m, 1e6), true) === 'MAX_Q_TRANSONIC', 0.3, 1.0);
  const mStayLo = bis((m) => code('MAX_Q_TRANSONIC', inp(3000, 100, 1000, m, 1e6), true) === 'MAX_Q_TRANSONIC', 0.3, 1.0);
  rows.push(rowMax('Entrée en Max-Q par le Mach, borne basse : 0,85', mEnter - 0.85, 1e-9, ''));
  rows.push(rowMax('Maintien en Max-Q par le Mach, borne basse : 0,80', mStayLo - 0.8, 1e-9, ''));
  // 3. chattering : q oscille autour de 13,75 kPa avec une amplitude donnée
  const chatter = (amp: number, centre: number) => {
    const sm = new FlightStateflowMachine();
    sm.reset('SUBSONIC_ASCENT');
    sm.update({ altM: 3000, vVertMS: 100, qDynPa: 16000, mach: 0.5, thrustN: 1e6, massKg: 20000, towerHeightM: 65 });
    const c0 = sm.transitionCount;
    for (let k = 0; k < 2000; k += 1) sm.update({ altM: 3000, vVertMS: 100, qDynPa: centre + amp * Math.sin(k * 0.7), mach: 0.5, thrustN: 1e6, massKg: 20000, towerHeightM: 65 });
    return sm.transitionCount - c0;
  };
  const tIn = chatter(1000, 13750);
  const tOut = chatter(3500, 13750);
  rows.push({ label: 'Bruit de ±1 kPa autour de 13,75 kPa (au milieu de la bande de 12,5 à 15 kPa), 2000 pas : transitions parasites', value: `${tIn}`, tolerance: '0', verdict: tIn === 0 ? 'pass' : 'fail', reference: 'depuis Max-Q (état atteint à 16 kPa) : le bruit reste dans la bande, l\'hystérésis tient' });
  rows.push({ label: 'Bruit de ±3,5 kPa (plus large que la bande) : transitions', value: `${tOut}`, reference: 'au-delà de la demi-largeur de bande (1,25 kPa) l\'automate bascule ; un capteur de q bruité à ±1,25 kPa ferait osciller les gains. Aucun bruit de q dans le noyau aujourd\'hui', verdict: 'info' });
  // 4. séquence ascendante synthétique
  const sm = new FlightStateflowMachine();
  const seq: SfId[] = [];
  const profile: Array<[number, number, number, number, number]> = [[0, 0, 0, 0, 0], [0.2, 0, 0, 0, 1.5e6], [5, 20, 100, 0.05, 1.5e6], [80, 60, 2000, 0.2, 1.5e6], [900, 200, 9000, 0.4, 1.5e6], [3000, 300, 20000, 0.9, 1.5e6], [9000, 600, 25000, 1.8, 1.5e6], [30000, 1000, 8000, 3, 1.5e6], [60000, 1500, 100, 6, 0]];
  for (const [alt, vz, q, m, th] of profile) { const s = sm.update({ altM: alt, vVertMS: vz, qDynPa: q, mach: m, thrustN: th, massKg: 20000, towerHeightM: 65 }); if (seq[seq.length - 1] !== s) seq.push(s); }
  const expected: SfId[] = ['ON_PAD', 'TOWER_CLEAR', 'SUBSONIC_ASCENT', 'MAX_Q_TRANSONIC', 'SUPERSONIC_ASCENT', 'EXOATM_COAST'];
  rows.push({ label: 'Séquence d\'une ascension synthétique (altitude, vitesse, q, Mach croissants puis coupure moteur à 60 km)', value: seq.join(' → '), tolerance: expected.join(' → '), verdict: seq.join() === expected.join() ? 'pass' : 'fail' });
  // 5. descente
  const descentCases: Array<[string, SfIn, SfId]> = [
    ['v_z = −20 m/s, 2 km, moteur coupé', inp(2000, -20, 5000, 0.3, 0), 'TERMINAL_LANDING'],
    ['v_z = −50 m/s, 20 km, q = 2 kPa', inp(20000, -50, 2000, 1.5, 0), 'ENTRY_DESCENT'],
    ['v_z = −50 m/s, 60 km, q = 100 Pa, moteur coupé', inp(60000, -50, 100, 4, 0), 'EXOATM_COAST'],
    ['v_z = −50 m/s, 60 km, q = 100 Pa, moteur allumé (boostback)', inp(60000, -50, 100, 4, 1e6), 'ENTRY_DESCENT'],
    ['v_z = −5 m/s, 20 km, q = 2 kPa, moteur allumé (descente lente motorisée)', inp(20000, -5, 2000, 1.2, 1e6), 'ENTRY_DESCENT'],
  ];
  for (const [lab, i, want] of descentCases) { const got = code('SUPERSONIC_ASCENT', i, true); rows.push({ label: `Descente : ${lab}`, value: got, tolerance: want, verdict: got === want ? 'pass' : 'fail' }); }
  const touch = code('TERMINAL_LANDING', inp(0.3, -1.5, 100, 0.01, 0), true);
  rows.push({ label: 'Posé : altitude 0,3 m, v_z = −1,5 m/s après un vol', value: touch, tolerance: 'TOUCHDOWN', verdict: touch === 'TOUCHDOWN' ? 'pass' : 'fail' });
  // 6. écarts entre le texte des gardes et le code (informations)
  const hiM = code('SUBSONIC_ASCENT', inp(25000, 700, 26000, 3.0, 1e6), true);
  rows.push({ label: 'Texte de garde de Max-Q (corrigé le 13/12) contre le code : il cite maintenant le maintien à 12,5 kPa et les plafonds Mach 2,2 et 2,4 ; q = 26 kPa, Mach 3,0 donne SUPERSONIC_ASCENT', value: `${hiM} ; texte : « ${FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.guardSummary} »`, tolerance: 'SUPERSONIC_ASCENT et texte contenant 12,5 ; 2,2 ; 2,4', verdict: hiM === 'SUPERSONIC_ASCENT' && ['12,5', '2,2', '2,4'].every((x) => FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.guardSummary.includes(x)) ? 'pass' : 'fail', reference: 'avant la correction le texte affiché (« q ≥ 15 kPa ou 0,85 ≤ M ≤ 1,35 ») omettait les plafonds et le maintien ; le micro-lanceur passait en SUPERSONIC à q = 26 kPa, Mach 2,41' });
  const odd = code('SUBSONIC_ASCENT', inp(90000, -30, 100, 3, 1e6), true);
  rows.push({ label: 'Descente moteur allumé à 90 km (q = 100 Pa, v_z = −30 m/s, Mach 3) : retournement, boostback, freinage d\'entrée hors atmosphère (corrigé le 13/12)', value: `${odd} ; texte : « ${FLIGHT_STATEFLOW_META.ENTRY_DESCENT.guardSummary} »`, tolerance: 'ENTRY_DESCENT', verdict: odd === 'ENTRY_DESCENT' ? 'pass' : 'fail', reference: 'avant la correction aucune garde ne couvrait ce cas : l\'automate le classait SUPERSONIC_ASCENT (état d\'ascension) ; il est maintenant classé en phase de retour' });
  // 7. courbe : états rencontrés selon q à Mach 0,5 (montée puis descente de q)
  const qsw: number[] = [];
  const stUp: number[] = [];
  const stDown: number[] = [];
  for (let q = 8000; q <= 20000; q += 250) { qsw.push(q / 1000); stUp.push(code('SUBSONIC_ASCENT', inp(3000, 100, q, 0.5, 1e6), true) === 'MAX_Q_TRANSONIC' ? 1 : 0); stDown.push(code('MAX_Q_TRANSONIC', inp(3000, 100, q, 0.5, 1e6), true) === 'MAX_Q_TRANSONIC' ? 1 : 0); }
  charts.push({ title: 'Hystérésis de Max-Q : l\'automate est-il en Max-Q (1) selon q, venant du dessous ou du dessus ?', xLabel: 'q [kPa]', yLabel: 'en Max-Q', series: [{ name: 'venant de SUBSONIC', x: qsw, y: stUp }, { name: 'venant de MAX_Q', x: qsw, y: stDown, dashed: true }] });
  return finish('sf-garde', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- vols
type Ctl = GravityTurnController | NeuralAscentController;
function makeController(kind: 'pid' | 'nn', towerH: number): Ctl {
  if (kind === 'pid') return new GravityTurnController({ kp: P.kp, kd: P.kd, ki: P.ki ?? 0, stateflowEnabled: true, integralLimitRad: 0.08, useNotch: P.useNotch, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, towerHeightM: towerH, authorityGainScheduling: true, betaMaxDeg: P.betaMaxDeg, tKickS: P.tKickS, kickDeg: P.kickDeg, kickDurationS: P.kickDurationS, azimuthDeg: 90, qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa, throttleMin: P.throttleMin, tBucketEndS: P.tBucketEndS } as never);
  return new NeuralAscentController({ mlpSpec: buildSeededAscentMlpSpec({ kp: P.kp, kd: P.kd, ki: P.ki ?? 0, betaMaxDeg: P.betaMaxDeg, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen }), betaMaxDeg: P.betaMaxDeg, towerHeightM: towerH, kickDeg: P.kickDeg, kickDurationS: P.kickDurationS, azimuthDeg: 90, throttleMin: P.throttleMin, notchF0Hz: P.notchF0Hz, useNotch: true, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, authorityGainScheduling: true } as never);
}
interface FlightLog { thrustVsDiag: { maxRel: number; n: number }; firstTwrIn: number; firstTwrDiag: number; onPad: { tSwitch: number; twrBefore: number; twrAtSwitch: number } | null; thrustPerMass: { min: number; max: number; zero: number; n: number }; seq: Array<{ t: number; id: string; q: number; mach: number; alt: number }>; machineTransitions: number; increments: Map<string, number> }
function flyLogged(kind: 'pid' | 'nn', flex: boolean, tEnd: number, frameS = 0.2, mode: 'steady_only' | 'startup_and_steady' = 'steady_only'): FlightLog {
  const { vehicle, propulsion } = getVentFlightData()!;
  const ctrl = makeController(kind, vehicle.pad.towerHeightM);
  const spy = ctrl as unknown as { lastT: number; stateflow: FlightStateflowMachine; compute: (o: unknown, out: unknown) => void; getCurrentStateflow: () => string };
  const increments = new Map<string, number>();
  const tpm = { min: Infinity, max: -Infinity, zero: 0, n: 0 };
  const sfm = spy.stateflow as unknown as { update: (i: { thrustN: number; massKg: number }) => string };
  const upd = sfm.update.bind(spy.stateflow);
  let lastIn = { thrustN: 0, massKg: 1 };
  let firstTwrIn = -1;
  let prevState = 'ON_PAD';
  let twrPrev = 0;
  let onPad: FlightLog['onPad'] = null;
  let tNow = 0;
  sfm.update = (i) => {
    tpm.n += 1;
    if (i.thrustN === 0) tpm.zero += 1; else { const r = i.thrustN / i.massKg; tpm.min = Math.min(tpm.min, r); tpm.max = Math.max(tpm.max, r); }
    lastIn = i;
    const twr = i.thrustN / (i.massKg * G0);
    if (firstTwrIn < 0 && i.thrustN > 0) firstTwrIn = twr;
    const r = upd(i);
    if (prevState === 'ON_PAD' && r !== 'ON_PAD' && !onPad && twrPrev > 0) onPad = { tSwitch: tNow, twrBefore: twrPrev, twrAtSwitch: twr };
    if (r === 'ON_PAD') twrPrev = twr;
    prevState = r;
    return r;
  };
  let seen = -1;
  const orig = spy.compute.bind(ctrl);
  spy.compute = (o, out) => { orig(o, out); if (spy.lastT !== seen) { if (seen >= 0) { const k = (spy.lastT - seen).toFixed(4); increments.set(k, (increments.get(k) ?? 0) + 1); } seen = spy.lastT; } };
  const flags = { ...PRESET_PHYSICS_N3, ...(flex ? {} : { flexBending3D: false, slosh3D: false }) };
  const k = new RocketKernel();
  const sc = { id: 'SF', title: 'Stateflow', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags, propulsionMode: mode, dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec;
  let v = k.reset(vehicle, sc, ctrl as never, propulsion as PropulsionTableSpec);
  const seq: FlightLog['seq'] = [];
  let maxRel = 0;
  let nCmp = 0;
  let firstTwrDiag = -1;
  let prev = '';
  for (let i = 0; i < Math.round(tEnd / frameS); i += 1) {
    v = k.step_frame(frameS);
    tNow = v.t;
    if (firstTwrDiag < 0) firstTwrDiag = v.diag[DIAG_INDEX.TWR]!;
    if (v.t > 1 && v.diag[DIAG_INDEX.THRUST_N]! > 0) { maxRel = Math.max(maxRel, Math.abs(lastIn.thrustN / v.diag[DIAG_INDEX.THRUST_N]! - 1)); nCmp += 1; }
    const st = spy.getCurrentStateflow();
    if (st !== prev) { seq.push({ t: v.t, id: st, q: v.diag[DIAG_INDEX.Q_DYN_PA]!, mach: v.diag[DIAG_INDEX.MACH]!, alt: v.diag[DIAG_INDEX.ALT_M]! }); prev = st; }
  }
  return { seq, machineTransitions: spy.stateflow.transitionCount, increments, thrustPerMass: tpm, thrustVsDiag: { maxRel, n: nCmp }, firstTwrIn, firstTwrDiag, onPad };
}

function runFlights(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  if (!getVentFlightData()) { rows.push({ label: 'Données du micro-lanceur non fournies (setVentFlightData)', value: 'épreuve non exécutée', verdict: 'info' }); return finish('sf-vol', t0, rows, charts); }
  const want = ['TOWER_CLEAR', 'SUBSONIC_ASCENT', 'MAX_Q_TRANSONIC', 'SUPERSONIC_ASCENT'];
  for (const kind of ['pid', 'nn'] as const) {
    const f = flyLogged(kind, true, 100);
    const got = f.seq.map((s) => s.id);
    rows.push({ label: `Vol du micro-lanceur de 100 s (régulateur ${kind === 'pid' ? 'PID' : 'réseau amorcé'}) : séquence des phases`, value: f.seq.map((s) => `${s.t.toFixed(1)} s ${s.id}`).join(' ; '), tolerance: want.join(' → '), verdict: got.join() === want.join() ? 'pass' : 'fail', reference: 'ON_PAD n\'apparaît pas en régime établi : la première lecture a lieu après 0,2 s avec une poussée déjà supérieure à 1,05 m g ; il apparaît dans la montée en poussée au sol (voir sf-poussee)' });
    rows.push({ label: `Même vol : nombre de transitions comptées par l'automate (une mise à jour à CHAQUE appel, étages RK4 compris) contre le nombre de changements d'état observés d'une image à l'autre`, value: `${f.machineTransitions} comptées, ${got.length} états observés`, tolerance: 'comptées = observées (la première transition, ON_PAD → TOWER_CLEAR, précède la première image ; aucun va-et-vient entre étages)', verdict: f.machineTransitions === got.length ? 'pass' : 'fail' });
    const maxQ = f.seq.find((s) => s.id === 'MAX_Q_TRANSONIC');
    if (maxQ) rows.push(rowMax(`Entrée en Max-Q du vol : q relevé à l'image de la transition contre le seuil de 15 kPa (images de 0,2 s)`, (maxQ.q - 15000) / 15000, 0.05, '(relatif)', `q = ${(maxQ.q / 1000).toFixed(2)} kPa à ${maxQ.t.toFixed(1)} s, altitude ${maxQ.alt.toFixed(0)} m`));
    const ss = f.seq.find((s) => s.id === 'SUPERSONIC_ASCENT');
    if (ss) rows.push({ label: `Sortie de Max-Q du vol (${kind === 'pid' ? 'PID' : 'réseau'}) : q et Mach à la transition vers SUPERSONIC`, value: `q = ${(ss.q / 1000).toFixed(1)} kPa, Mach ${ss.mach.toFixed(2)} à ${ss.t.toFixed(1)} s`, reference: 'la sortie est provoquée par Mach > 2,4 alors que q reste supérieure à 12,5 kPa (voir sf-garde) ; le texte de garde annonce « q < 15 kPa »', verdict: 'info' });
  }
  return finish('sf-vol', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- motif d'appels RK4 et cadence de la mémoire
function notchMinHz(dt: number): number {
  const kp = P.kp;
  const spec = buildSeededAscentMlpSpec({ kp, kd: P.kd, ki: P.ki ?? 0, betaMaxDeg: P.betaMaxDeg, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen });
  const m = new NeuralMlpModel(spec);
  const bmR = (P.betaMaxDeg * Math.PI) / 180;
  const out = new Float64Array(2);
  const outN = new Float64Array(2);
  const gain = (f: number): number => {
    let e1 = 0, e2 = 0, u1 = 0, u2 = 0, amp = 0, ref = 0;
    const n = Math.round(24 / dt);
    for (let k = 0; k < n; k += 1) {
      const e = 0.02 * Math.sin(2 * Math.PI * f * k * dt);
      const inpv = (s: number) => new Float64Array([(s * e) / ASCENT_MLP_E_SCALE, 0, 0, (s * e1) / ASCENT_MLP_E_SCALE, (s * e2) / ASCENT_MLP_E_SCALE, 0, 0, (s * u1) / bmR, (s * u2) / bmR, 0, 0, 0, 0]);
      m.forward(inpv(1), out);
      m.forward(inpv(-1), outN);
      const u = 0.5 * (out[0]! - outN[0]!);
      if (k > n / 2) { amp = Math.max(amp, Math.abs(u)); ref = Math.max(ref, 0.02); }
      e2 = e1; e1 = e; u2 = u1; u1 = u;
    }
    return amp / ref;
  };
  let best = 0.3, bestG = Infinity;
  for (let f = 0.3; f <= 6; f += 0.1) { const g = gain(f); if (g < bestG) { bestG = g; best = f; } }
  let fine = best, fineG = bestG;
  for (let f = best - 0.1; f <= best + 0.1; f += 0.01) { const g = gain(f); if (g < fineG) { fineG = g; fine = f; } }
  return fine;
}

function runMemory(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // 1. prédiction du motif d'appels par la référence, puis mesure sur de vrais vols
  const pidRule = (last: number, t: number) => t > last + 1e-9;
  const nnRule = (last: number, t: number) => t >= last + ASCENT_MLP_DT_REF_S * 0.95;
  const predict = (rule: (l: number, t: number) => boolean, h: number) => { const inc = advanceIncrements(h, rule, 10).slice(2); return [...new Set(inc.map((x) => x.toFixed(4)))].join(' + '); };
  rows.push({ label: 'Cadence d\'avance de la mémoire discrète, prédite par la référence (étages RK4 à t₀, t₀ + h/2 deux fois, t₀ + h) : PID (avance si t > dernier) et réseau (avance si t ≥ dernier + 0,95 × 4 ms)', value: `PID : h = 4 ms → ${predict(pidRule, 0.004)} s ; h = 20 ms → ${predict(pidRule, 0.02)} s ; réseau : h = 4 ms → ${predict(nnRule, 0.004)} s ; h = 20 ms → ${predict(nnRule, 0.02)} s`, verdict: 'info', reference: 'le PID avance à chaque étage de milieu et de fin de pas (deux fois par pas, avec h/2) ; le réseau avance une fois par pas de 4 ms mais DEUX fois par pas de 20 ms, avec 10 ms' });
  if (getVentFlightData()) {
    for (const [kind, flex, wantInc] of [['pid', true, '0.0020'], ['pid', false, '0.0100'], ['nn', true, '0.0040'], ['nn', false, '0.0040']] as const) {
      const f = flyLogged(kind, flex, 20);
      const dominant = [...f.increments.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const share = dominant[1] / [...f.increments.values()].reduce((a, b) => a + b, 0);
      rows.push({ label: `Mesure en vol de 20 s : incrément d'avance de la mémoire (${kind === 'pid' ? 'PID' : 'réseau'}, ${flex ? 'flexion et ballottement actifs : h = 4 ms' : kind === 'pid' ? 'sans flexion ni ballottement : h = 20 ms' : 'sans flexion ni ballottement, mais le réseau impose h ≤ 4 ms (correction du 13/12)'})`, value: `${dominant[0]} s (${(100 * share).toFixed(1)} % des avances)`, tolerance: `${wantInc} s, ≥ 99 %`, verdict: dominant[0] === wantInc && share >= 0.99 ? 'pass' : 'fail' });
    }
    for (const [frame, want, why] of [[0.05, '0.0038', 'image de 0,05 s : 13 pas de 3,85 ms (cadence −4 %)'], [0.01, '0.0050', 'image de 0,01 s : 3 pas de 3,33 ms, la mémoire avance toutes les 5 ms (limite connue)']] as const) {
      const g = flyLogged('nn', false, 4, frame);
      const dom = [...g.increments.entries()].sort((a, b) => b[1] - a[1])[0]!;
      rows.push({ label: `Cadence du réseau selon la taille d'image du noyau (sans flexion ni ballottement), ${why}`, value: `${dom[0]} s`, tolerance: `${want} s`, verdict: dom[0] === want ? 'pass' : 'fail', reference: 'le noyau coupe l\'image en parts égales ≤ 4 ms : seules les images multiples de 4 ms (0,2 s ; 0,1 s ; 0,02 s) donnent exactement 4 ms' });
    }
  } else rows.push({ label: 'Mesure en vol non exécutée (données du micro-lanceur non fournies)', value: '—', verdict: 'info' });
  // 2. conséquence : le coupe-bande intégré au réseau est calculé pour 4 ms
  const f0 = P.notchF0Hz;
  const pred4 = effectiveNotchHz(f0, 0.004, 0.004);
  const pred10 = effectiveNotchHz(f0, 0.004, 0.01);
  const m4 = notchMinHz(0.004);
  const m10 = notchMinHz(0.01);
  rows.push(rowMax(`Creux du coupe-bande du réseau amorcé cadencé à 4 ms (f₀ = ${f0} Hz) : fréquence du minimum de gain mesurée contre f₀`, (m4 - pred4) / pred4, 0.03, '(relatif)', `minimum mesuré ${m4.toFixed(2)} Hz`));
  rows.push(rowMax(`Même réseau cadencé à 10 ms (cas h = 20 ms) : creux prédit à f₀ × 4/10 = ${pred10.toFixed(2)} Hz contre le minimum mesuré (${m10.toFixed(2)} Hz)`, (m10 - pred10) / pred10, 0.03, '(relatif)', 'prédiction : tan(π f₀ dt_réf) = tan(π f dt) ⇒ f = f₀ dt_réf / dt ; tolérance 3 % fixée avant la mesure'));
  rows.push({ label: "CORRECTION du 13/12 : le réseau d'ascension déclare un pas interne maximal de 4 ms (`maxInternalStepS`) et le noyau ne l'intègre plus plus grossièrement. Avant, sans flexion ni ballottement (pas de 20 ms), sa mémoire avançait de 10 ms et son coupe-bande passait de 3,95 Hz à 1,58 Hz", value: `creux à ${m10.toFixed(2)} Hz si la mémoire avançait de 10 ms (prédiction vérifiée ci-dessus) ; désormais 4 ms mesuré en vol ci-dessus`, verdict: 'info', reference: "reste : le noyau divise le pas d'image en parts égales ≤ 4 ms ; si l'image n'est pas un multiple de 4 ms (0,05 s → 3,85 ms) la cadence est de 3,85 ms (−4 %) ; si l'image donne un pas entre 2 et 3,8 ms non diviseur de 4 ms (0,01 s → 3,33 ms) la mémoire avance toutes les 5 ms ; relevé par le relecteur : même à 4 ms, avec les étages RK4 le creux est à 4,15 Hz au lieu de 3,95 Hz (+5 %)" });
  charts.push({ title: 'Fréquence du creux du coupe-bande du réseau selon le pas de la mémoire (calculé pour 4 ms)', xLabel: 'pas de la mémoire [ms]', yLabel: 'fréquence du creux [Hz]', series: [{ name: 'prédiction', x: [4, 6, 8, 10, 12, 14, 16, 20], y: [4, 6, 8, 10, 12, 14, 16, 20].map((ms) => effectiveNotchHz(f0, 0.004, ms / 1000)), markers: true }] });
  return finish('sf-memoire', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- poussée implicite masse × 14
function runThrust(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const m = 20000;
  const proxy = m * 14;
  const twrProxy = proxy / (m * G0);
  rows.push({ label: 'Substitut masse × 14 N par kg (rapport poussée/poids 1,43), conservé SEULEMENT comme repli pour les observations construites à la main (sans poussée) ; les vols du noyau transmettent la poussée réelle depuis le 13/12', value: `${twrProxy.toFixed(4)} (14 / 9,80665)`, reference: 'indépendant de la poussée réelle, de l\'étranglement et de l\'altitude ; sans autorité, la poussée supposée est nulle', verdict: 'info' });
  if (getVentFlightData()) {
    for (const kind of ['pid', 'nn'] as const) {
      const f = flyLogged(kind, true, 60);
      const t = f.thrustVsDiag;
      rows.push(rowMax(`Poussée transmise à l'automate (${kind === 'pid' ? 'PID' : 'réseau'}, 60 s de vol, ${t.n} images) contre la poussée du noyau (diagnostic THRUST_N) en fin d'image : écart relatif maximal`, t.maxRel, 0.03, '(relatif)', `corrigé le 13/12 : les deux régulateurs lisent la poussée du noyau (obs.thrustN = poussée de la table à la pression ambiante × accélérateur du pas précédent), plus le substitut masse × 14 ; l'écart vient de l'accélérateur qui change entre le début et la fin de l'image ; avant la correction l'écart valait 14·m contre 18 à 50 N/kg`));
    }
    const ramp = flyLogged('pid', true, 6, 0.1, 'startup_and_steady');
    rows.push({ label: "Montée en poussée au sol (mode « démarrage puis régime ») : l'automate reste en ON_PAD tant que la poussée vraie est inférieure à 1,05 m g, puis passe en TOWER_CLEAR", value: ramp.onPad ? `ON_PAD jusqu'à ${ramp.onPad.tSwitch.toFixed(2)} s ; poussée/poids ${ramp.onPad.twrBefore.toFixed(3)} puis ${ramp.onPad.twrAtSwitch.toFixed(3)} à la bascule` : 'ON_PAD jamais observé', tolerance: 'poussée/poids avant la bascule < 1,05 ≤ à la bascule', verdict: ramp.onPad && ramp.onPad.twrBefore < 1.05 && ramp.onPad.twrAtSwitch >= 1.05 ? 'pass' : 'fail', reference: "avant la correction (substitut masse × 14 : 1,43 m g dès que l'autorité dépasse 0,01 rad/s²), ON_PAD était inatteignable en dehors de l'instant initial ; le noyau n'a pas de pinces : l'étage décolle dès que T > m g" });
  }
  // où le substitut change-t-il le résultat ? comparaison sur une grille avec la poussée vraie = k m g
  let diffs = 0;
  let total = 0;
  const bad: string[] = [];
  const states: SfId[] = ['ON_PAD', 'TOWER_CLEAR', 'SUBSONIC_ASCENT', 'MAX_Q_TRANSONIC', 'SUPERSONIC_ASCENT'];
  for (const prev of states) for (const air of [false, true]) for (const alt of [0, 0.5, 5, 80, 5000, 30000]) for (const vz of [0, 0.5, 50, 400]) for (const q of [0, 5000, 20000]) for (const mach of [0, 0.5, 1, 2, 3]) for (const k of [0.02, 0.5, 1.0, 1.04, 1.06, 1.6, 2.5]) {
    const real = code(prev, inp(alt, vz, q, mach, k * m * G0, m), air);
    const prox = code(prev, inp(alt, vz, q, mach, proxy, m), air);
    total += 1;
    if (real !== prox) { diffs += 1; if (!bad.includes(`${real}/${prox}`)) bad.push(`${real}/${prox}`); }
  }
  rows.push({ label: `Substitut masse × 14 contre la poussée vraie k·m·g (k de 0,02 à 2,5), ${total} combinaisons de phases ascendantes : divergences`, value: `${diffs} (états vrai/substitut : ${bad.join(', ') || 'aucun'})`, reference: 'sur cette grille (poussée vraie > 3,9 kN, donc moteur allumé) seule la garde ON_PAD (poussée < 1,05 m g) lit le rapport poussée/poids : le substitut fait passer en TOWER_CLEAR (intégrale active) trop tôt pendant une montée en poussée retenue ; le noyau n\'a pas de pinces (fiche 63), donc sans effet sur les vols simulés aujourd\'hui. Le substitut ne remplace PAS que le rapport poussée/poids : la garde « moteur allumé » (poussée > 500 N) lit aussi la poussée, voir les deux lignes suivantes', verdict: 'info' });
  // moteur éteint ou presque : le substitut dit « allumé » dès que l'autorité dépasse 0,01 rad/s²
  let off = 0;
  let offTot = 0;
  for (const prev of states) for (const alt of [5, 500, 30000, 90000]) for (const vz of [0.5, 50]) for (const q of [0, 5000]) for (const mach of [0.5, 3]) for (const t of [0, 100, 400]) {
    offTot += 1;
    if (code(prev, inp(alt, vz, q, mach, t, m), true) !== code(prev, inp(alt, vz, q, mach, proxy, m), true)) off += 1;
  }
  rows.push({ label: `Substitut contre une poussée vraie de 0, 100 ou 400 N (moteur éteint selon la garde à 500 N), ${offTot} combinaisons : divergences`, value: `${off} (le substitut dit « moteur allumé », la garde réelle dit éteint : par exemple EXOATM_COAST contre SUBSONIC_ASCENT)`, reference: 'ce cas est exclu en vol seulement si l\'autorité de commande μ_c (proportionnelle à la poussée) reste ≤ 0,01 rad/s² pour ces poussées : voir la ligne suivante', verdict: 'info' });
  const fd = getVentFlightData();
  if (fd) {
    const kk = new RocketKernel();
    const ctrl0 = makeController('pid', fd.vehicle.pad.towerHeightM);
    const sc0 = { id: 'MU', title: 'autorité', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: PRESET_PHYSICS_N3, propulsionMode: 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec;
    kk.reset(fd.vehicle, sc0, ctrl0 as never, fd.propulsion as PropulsionTableSpec);
    const v0 = kk.step_frame(1.0);
    const mu = v0.diag[DIAG_INDEX.CONTROL_AUTHORITY_RAD_S2]!;
    const tn = v0.diag[DIAG_INDEX.THRUST_N]!;
    const tMin = (0.01 * tn) / mu;
    rows.push({ label: 'Poussée minimale pour laquelle l\'autorité de commande μ_c = T·braquage·l/I dépasse 0,01 rad/s² (rapport μ_c/T mesuré en vol à 1 s, micro-lanceur)', value: `${tMin.toFixed(0)} N (μ_c = ${mu.toFixed(3)} rad/s² pour ${(tn / 1000).toFixed(0)} kN)`, tolerance: 'critère annoncé : seuil ≥ 500 N pour que « autorité > 0,01 » implique « moteur allumé » ; il est de 454 N, donc une fenêtre de 454 à 500 N existe', verdict: 'info', reference: 'entre ce seuil et 500 N (moins de 0,2 % de la poussée nominale) le substitut dit « moteur allumé » et la garde réelle dit « éteint » ; en dehors de cette fenêtre, ils s\'accordent. Équivalence propre à ce véhicule et à la forme μ_c ∝ T (kernel.ts), pas une garantie générale ; sans effet sur un vol' });
  }
  // seuil ON_PAD
  let lo = 0, hi = 3;
  for (let k = 0; k < 60; k += 1) { const mid = 0.5 * (lo + hi); if (code('ON_PAD', inp(0.3, 0, 0, 0, mid * m * G0, m), false) === 'ON_PAD') lo = mid; else hi = mid; }
  rows.push(rowMax('Seuil de la garde ON_PAD sur la poussée : 1,05 × masse × g (bissection sur le code, moteur allumé)', hi - 1.05, 1e-9, '(en m g)'));
  rows.push({ label: 'Repli (observation sans poussée) : le substitut vaut 1,43 m g, au-dessus du seuil 1,05 : avec lui ON_PAD serait inatteignable (c\'était le cas des vols avant le 13/12)', value: code('ON_PAD', inp(0.3, 0, 0, 0, proxy, m), false), tolerance: 'TOWER_CLEAR', verdict: code('ON_PAD', inp(0.3, 0, 0, 0, proxy, m), false) === 'TOWER_CLEAR' ? 'pass' : 'fail' });
  return finish('sf-poussee', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const steps = [
    String.raw`\dfrac{T}{m g}=\dfrac{14}{9{,}80665}=1{,}4276\quad(\text{substitut } T=14\,m)`,
    String.raw`\tan(\pi f_0 \Delta t_{r\acute{e}f})=\tan(\pi f\,\Delta t)\ \Rightarrow\ f=f_0\dfrac{\Delta t_{r\acute{e}f}}{\Delta t}=3{,}95\times\dfrac{4}{10}=1{,}58\ \mathrm{Hz}`,
    String.raw`\text{pas } h=20\ \mathrm{ms}:\ \text{\'etages }t_0,\ t_0+\tfrac h2,\ t_0+\tfrac h2,\ t_0+h\ \Rightarrow\ \text{avances \`a }t_0+10\ \mathrm{ms}\ \text{et }t_0+20\ \mathrm{ms}\ (\Delta=10\ \mathrm{ms})`,
  ];
  rows.push(rowMax('Seuil Max-Q à la main : 15 kPa = ½ ρ V² (ρ = 0,41 kg/m³ à 10 km, V = 270 m/s ⇒ 14,9 kPa) ; l\'automate reste en SUBSONIC à 14,9 kPa et passe en MAX_Q à 15,1 kPa', (code('SUBSONIC_ASCENT', inp(3000, 100, 15100, 0.5, 1e6), true) === 'MAX_Q_TRANSONIC' ? 0 : 1) + (code('SUBSONIC_ASCENT', inp(3000, 100, 14900, 0.5, 1e6), true) === 'SUBSONIC_ASCENT' ? 0 : 1), 0, 'écart'));
  // les trois lignes suivantes appellent le code réel (vols et réseau) ; la référence seule ne suffit pas
  if (getVentFlightData()) {
    const ft = flyLogged('pid', true, 5);
    rows.push(rowMax('Rapport poussée/poids transmis à l\'automate à la première image de vol (code réel du PID) contre la valeur du noyau (diagnostic TWR) : 326 067 N / (18 495 kg × 9,80665) = 1,798 à la main', ft.firstTwrIn / ft.firstTwrDiag - 1, 5e-3, '(relatif)', `transmis ${ft.firstTwrIn.toFixed(4)}, noyau ${ft.firstTwrDiag.toFixed(4)}`));
    const fn = flyLogged('nn', false, 5);
    const inc = [...fn.increments.entries()].sort((a, b) => b[1] - a[1])[0]!;
    rows.push(rowMax('Cadence du réseau mesurée en vol sans flexion ni ballottement (code réel, 5 s ; avant la correction du 13/12 : 10 ms) : 4 ms par avance à la main (le noyau impose h ≤ 4 ms)', Number(inc[0]) - 0.004, 1e-9, 's'));
  } else rows.push({ label: 'Lignes appelant le code réel en vol non exécutées (données du micro-lanceur non fournies)', value: '—', verdict: 'info' });
  rows.push(rowMax('Fréquence du creux du réseau cadencé à 10 ms (minimum de gain du réseau réel balayé de 0,3 à 6 Hz) contre 3,95 × 4/10 = 1,58 Hz à la main', notchMinHz(0.01) - 1.58, 0.011, 'Hz', 'résolution du balayage fin : 0,01 Hz'));
  return finish('sf-calcul-main', t0, rows, [], steps);
}

export const STATEFLOW_RUNNERS: Record<string, () => VerifResult> = {
  'sf-garde': runGuards,
  'sf-vol': runFlights,
  'sf-memoire': runMemory,
  'sf-poussee': runThrust,
  'sf-calcul-main': runHand,
};
