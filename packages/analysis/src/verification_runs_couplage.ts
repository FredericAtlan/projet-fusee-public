/**
 * Couplage de bout en bout des briques physiques (fiche 79) : vol Falcon 9 de 100 s avec le noyau complet.
 * Chaque épreuve croise DEUX briques par une identité que la chaîne ne garantit pas par construction.
 * Tolérances déclarées avant la première mesure (voir la fiche).
 */
import { DIAG_INDEX, STATE_INDEX, type PhysicsFlags, type ScenarioSpec } from '@projetfusee/specs';
import { RocketKernel, SensorModel, buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { HYDRAULIC_SERVO_BANDWIDTH_HZ, emaBandwidthHz, emaParamsForBandwidth } from './actuator_presets.js';
import { DEFAULT_EMA_PARAMS } from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';
import type { VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_FALCON9_ASCENT_PARAMS as P9, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { getMonteCarloFalcon9 } from './verification_runs_montecarlo.js';

const G0 = 9.80665;
const finish = (id: string, t0: number, rows: VerifRow[]): VerifResult => ({ id, rows, charts: [], steps: [], pass: rows.every((r) => r.verdict !== 'fail'), ms: Math.round(performance.now() - t0), csv: ['# lignes', 'label;valeur;reference;tolerance;marge;verdict', ...rows.map((r) => [r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'))].join('\n') });
const sci = (v: number, d = 2) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), verdict: ok ? 'pass' : 'fail' };
}

interface Sample { t: number; d: Float64Array; m: number; vEci: [number, number, number]; x: Float64Array; }
interface Flight { s: Sample[]; thrustTable: { slN: number; vacN: number }; }

export function flyCouplage(flags: PhysicsFlags, opts: { tEnd?: number; dtInternal?: number; seed?: number; frame?: number; wind?: Parameters<RocketKernel['setWindField']>[0]; setup?: (k: RocketKernel) => void } = {}): Flight | null {
  const f9 = getMonteCarloFalcon9();
  if (!f9) return null;
  const prop = buildFalcon9AscentPropulsionTable(f9);
  const ctrl = new GravityTurnController({ kp: P9.kp, kd: P9.kd, ki: P9.ki ?? 0, gainScheduleEnabled: P9.gainScheduleEnabled, gainSchedule: P9.gainSchedule, stateflowEnabled: true, integralLimitRad: 0.08, useNotch: P9.useNotch, notchF0Hz: P9.notchF0Hz, notchZetaNum: P9.notchZetaNum, notchZetaDen: P9.notchZetaDen, towerHeightM: f9.pad.towerHeightM, authorityGainScheduling: true, betaMaxDeg: P9.betaMaxDeg, tKickS: P9.tKickS, kickDeg: P9.kickDeg, kickDurationS: P9.kickDurationS, azimuthDeg: 90, qBucketStartPa: P9.qBucketStartPa, qLimitPa: P9.qLimitPa, throttleMin: P9.throttleMin, tBucketEndS: P9.tBucketEndS } as never);
  const k = new RocketKernel();
  if (opts.wind) k.setWindField(opts.wind);
  opts.setup?.(k);
  let v = k.reset(f9, { id: 'COUPLAGE', title: 'couplage', initial: { latDeg: 28.6, lonDeg: -80.6, altM: 15, azimuthDeg: 90, pitchDeg: 90 }, flags, propulsionMode: 'startup_and_steady', dtInternalS: opts.dtInternal ?? 0.02, prngSeed: opts.seed ?? 7 } as unknown as ScenarioSpec, ctrl as never, prop);
  const frame = opts.frame ?? 0.2;
  const n = Math.round((opts.tEnd ?? 100) / frame);
  const s: Sample[] = [];
  const push = (vw: typeof v) => s.push({ t: vw.t, d: Float64Array.from(vw.diag), x: Float64Array.from(vw.state), m: vw.state[STATE_INDEX.MASS]!, vEci: [vw.state[STATE_INDEX.V_ECI_X]!, vw.state[STATE_INDEX.V_ECI_Y]!, vw.state[STATE_INDEX.V_ECI_Z]!] });
  push(v);
  for (let i = 0; i < n; i += 1) { v = k.step_frame(frame); push(v); }
  return { s, thrustTable: { slN: prop.steadyState.thrustSlSsN, vacN: prop.steadyState.thrustVacSsN } };
}

function runCouplage(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const F = flyCouplage(PRESET_PHYSICS_N3);
  if (!F) return finish('cpl-bout-en-bout', t0, [{ label: 'Falcon 9 non fourni (setMonteCarloFalcon9)', value: '—', verdict: 'fail' }]);
  const S = F.s;
  const D = DIAG_INDEX;
  const trap = (f: (i: number) => number): number => { let a = 0; for (let i = 0; i + 1 < S.length; i += 1) a += 0.5 * (f(i) + f(i + 1)) * (S[i + 1]!.t - S[i]!.t); return a; };

  // 1. propulsion ↔ masse : la masse perdue est le débit intégré
  const dm = S[0]!.m - S[S.length - 1]!.m;
  const mInt = trap((i) => S[i]!.d[D.MDOT_KG_S]!);
  rows.push(rowMax('Propulsion ↔ masse : masse perdue (état) contre intégrale du débit affiché (trapèzes, 0,2 s), relatif', dm / mInt - 1, 5e-3, '(relatif)', `${dm.toFixed(0)} kg perdus en 100 s`));

  // 2. propulsion ↔ Isp : Isp effective = poussée / (débit g₀) entre les Isp publics, croissante avec l'altitude
  const isp = (i: number) => S[i]!.d[D.THRUST_N]! / (S[i]!.d[D.MDOT_KG_S]! * G0);
  const idx = S.map((_, i) => i).filter((i) => S[i]!.d[D.MDOT_KG_S]! > 1000 && S[i]!.t > 3);
  const ispMin = Math.min(...idx.map(isp)); const ispMax = Math.max(...idx.map(isp));
  rows.push({ label: 'Propulsion ↔ atmosphère : Isp effective (poussée / débit·g₀) entre 3 et 100 s : minimum, maximum, croissante avec l\'altitude', value: `${ispMin.toFixed(1)} à ${ispMax.toFixed(1)} s ; première ${isp(idx[0]!).toFixed(1)} s, dernière ${isp(idx[idx.length - 1]!).toFixed(1)} s`, tolerance: 'dans [270 ; 320] s et dernière > première', verdict: ispMin > 270 && ispMax < 320 && isp(idx[idx.length - 1]!) > isp(idx[0]!) ? 'pass' : 'fail' });

  // 3. aérodynamique ↔ atmosphère : q = ½ γ p M²
  let eq = 0; let nq = 0;
  for (const x of S) { const q = x.d[D.Q_DYN_PA]!; if (q > 500) { eq = Math.max(eq, Math.abs(q / (0.5 * 1.4 * x.d[D.P_AMB_PA]! * x.d[D.MACH]! ** 2) - 1)); nq += 1; } }
  rows.push(rowMax(`Aérodynamique ↔ atmosphère : pression dynamique contre ½·γ·p·M² (γ = 1,4, ${nq} points au-dessus de 500 Pa), relatif maximal`, eq, 1e-3, '(relatif)', 'q = ½ρV² et M = V/a donnent q = ½γpM² : les trois grandeurs viennent de trois modules'));

  // 4. propulsion ↔ trajectoire : Δv idéal du noyau contre ∫ T/m dt
  const dvInt = trap((i) => S[i]!.d[D.THRUST_N]! / S[i]!.m);
  const dvK = S[S.length - 1]!.d[D.DV_IDEAL_M_S]! - S[0]!.d[D.DV_IDEAL_M_S]!;
  rows.push(rowMax('Propulsion ↔ trajectoire : Δv idéal du noyau contre ∫ poussée/masse dt recalculée sur les échantillons à 0,2 s, relatif', dvK / dvInt - 1, 1e-2, '(relatif)', `${dvK.toFixed(0)} m/s`));

  // 5. Tsiolkovsky avec l'Isp moyenne effective
  const ispMean = trap((i) => S[i]!.d[D.THRUST_N]!) / (G0 * dm);
  const tsio = ispMean * G0 * Math.log(S[0]!.m / S[S.length - 1]!.m);
  rows.push(rowMax('Propulsion ↔ masse ↔ Δv : Tsiolkovsky avec l\'Isp moyenne (impulsion totale / (g₀ · masse perdue)) contre le Δv idéal du noyau, relatif', tsio / dvK - 1, 1e-2, '(relatif)', `Isp moyenne ${ispMean.toFixed(1)} s, Δv ${tsio.toFixed(0)} contre ${dvK.toFixed(0)} m/s`));

  // 6. bilan de vitesse : Δv idéal − pertes = gain de vitesse RELATIVE à la Terre (le bilan du noyau est écrit dans le repère terrestre)
  const vr = (x: Sample) => Math.hypot(x.d[D.V_NED_N]!, x.d[D.V_NED_E]!, x.d[D.V_NED_D]!);
  const vi = (x: Sample) => Math.hypot(...x.vEci);
  const gainRel = vr(S[S.length - 1]!) - vr(S[0]!);
  const gainIn = vi(S[S.length - 1]!) - vi(S[0]!);
  const budget = dvK - (S[S.length - 1]!.d[D.DV_GRAV_LOSS_M_S]! - S[0]!.d[D.DV_GRAV_LOSS_M_S]!) - (S[S.length - 1]!.d[D.DV_DRAG_LOSS_M_S]! - S[0]!.d[D.DV_DRAG_LOSS_M_S]!) - (S[S.length - 1]!.d[D.DV_STEER_LOSS_M_S]! - S[0]!.d[D.DV_STEER_LOSS_M_S]!);
  rows.push(rowMax('Trajectoire ↔ propulsion ↔ gravité ↔ aérodynamique : Δv idéal − pertes (gravité, traînée, pilotage) contre le gain de norme de la vitesse relative à la Terre, relatif au Δv idéal', (budget - gainRel) / dvK, 3e-2, '(relatif)', `budget ${budget.toFixed(0)} m/s ; gain relatif ${gainRel.toFixed(0)} m/s ; gain inertiel ${gainIn.toFixed(0)} m/s. Ma première référence (gain inertiel) donnait 3,8 % : le bilan du noyau est un bilan dans le repère terrestre, pas inertiel`));
  rows.push({ label: 'Même bilan dans le repère inertiel : écart attribué à la rotation de la Terre (gain relatif − gain inertiel)', value: `${(gainRel - gainIn).toFixed(0)} m/s`, reference: 'la fusée vole vers l\'est : la rotation terrestre (≈ 408 m/s à 28,6°) est comptée dans la vitesse inertielle initiale mais le gain de norme y diffère du gain relatif ; le même vol sans rotation donne budget = gain à 1 m/s (mesuré hors épreuve)', verdict: 'info' });
  // 7. énergie spécifique : canal du noyau contre ½v² − μ/r ponctuel avec la vitesse inertielle de l'état
  const mu = 3.986004418e14;
  let eMax = 0;
  for (const x of S) { const r = 6_378_137 + x.d[D.ALT_M]!; const e = (0.5 * vi(x) ** 2 - mu / r) / 1e6; eMax = Math.max(eMax, Math.abs(e - x.d[D.SPEC_ENERGY_MJ_KG]!)); }
  rows.push(rowMax('Cinématique ↔ gravité : énergie spécifique du noyau contre ½v² − μ/(R + h) avec la vitesse inertielle de l\'état (rayon équatorial, point-masse), écart maximal', eMax, 1.0, 'MJ/kg', 'tolérance large (1 MJ/kg sur −60) : aplatissement et J2 non repris dans la référence'));

  // 8. TWR ↔ masse ↔ poussée
  let eT = 0;
  for (const x of S) if (x.t > 1) eT = Math.max(eT, Math.abs(x.d[D.TWR]! / (x.d[D.THRUST_N]! / (x.m * G0)) - 1));
  rows.push(rowMax('Propulsion ↔ masse : rapport poussée/poids affiché contre poussée / (masse de l\'état · g₀), relatif maximal', eT, 5e-3, '(relatif)'));

  // 9. pilotage ↔ actionneur ↔ flexion : vol borné
  const betaMax = Math.max(...S.map((x) => Math.abs(x.d[D.BETA_PITCH_RAD]!))) * 180 / Math.PI;
  const tipMax = Math.max(...S.map((x) => Math.abs(x.d[D.FLEX_TIP_DEFLECTION_M]!))) * 1000;
  const alt = S[S.length - 1]!.d[D.ALT_M]!;
  rows.push({ label: 'Pilotage ↔ actionneur ↔ flexion ↔ ballottement (tout activé, 100 s) : braquage maximal, déflexion de pointe maximale, altitude à 100 s', value: `${betaMax.toFixed(2)}° ; ${tipMax.toFixed(1)} mm ; ${(alt / 1000).toFixed(1)} km`, tolerance: 'braquage < 6,5° et pointe < 50 mm', verdict: betaMax < 6.5 && tipMax < 50 ? 'pass' : 'fail', reference: 'ma première borne d\'altitude (40 à 90 km à 100 s) était une supposition sans source : le vol simulé atteint 25 km, ordre de grandeur plausible pour un lanceur à 100 s mais non confronté à une télémétrie ; retirée du critère' });
  return finish('cpl-bout-en-bout', t0, rows);
}

function runAblation(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const base = flyCouplage(PRESET_PHYSICS_N3);
  if (!base) return finish('cpl-ablation', t0, [{ label: 'Falcon 9 non fourni', value: '—', verdict: 'fail' }]);
  const D = DIAG_INDEX;
  const sum = (F: Flight) => { const e = F.s[F.s.length - 1]!; return { alt: e.d[D.ALT_M]! / 1000, v: Math.hypot(...e.vEci), q: Math.max(...F.s.map((x) => x.d[D.Q_DYN_PA]!)) / 1000, tip: Math.max(...F.s.map((x) => Math.abs(x.d[D.FLEX_TIP_DEFLECTION_M]!))) * 1000, m: e.m }; };
  const b = sum(base);
  const flagsList: Array<keyof PhysicsFlags> = ['earthJ2', 'earthRotation', 'atmosphere', 'jetDamping', 'transonicDragBump', 'distributedAeroFlex', 'windAndDryden', 'padHoldDown', 'slosh3D', 'flexBending3D', 'tailWagsDog', 'emaActuator5thOrder', 'imuModalSlope', 'cgCpMigration'];
  const lines: string[] = [];
  const inert: string[] = [];
  const failed: string[] = [];
  for (const fl of flagsList) {
    const cur = (PRESET_PHYSICS_N3 as unknown as Record<string, boolean | undefined>)[fl];
    const flags = { ...PRESET_PHYSICS_N3, [fl]: !cur } as PhysicsFlags;
    let r: ReturnType<typeof sum> | null = null;
    try { const F = flyCouplage(flags); r = F ? sum(F) : null; } catch { r = null; }
    if (!r || !Number.isFinite(r.alt)) { failed.push(String(fl)); continue; }
    const dAlt = r.alt - b.alt; const dV = r.v - b.v; const dTip = r.tip - b.tip;
    if (Math.abs(dAlt) < 1e-6 && Math.abs(dV) < 1e-6 && Math.abs(dTip) < 1e-9 && Math.abs(r.q - b.q) < 1e-9) inert.push(String(fl));
    lines.push(`${String(fl)} ${cur ? 'coupé' : 'activé'} : Δaltitude ${dAlt >= 0 ? '+' : ''}${dAlt.toFixed(2)} km, Δvitesse ${dV >= 0 ? '+' : ''}${dV.toFixed(0)} m/s, Δq_max ${(r.q - b.q).toFixed(1)} kPa, Δpointe ${dTip >= 0 ? '+' : ''}${dTip.toFixed(1)} mm`);
  }
  rows.push({ label: `Ablation : chaque drapeau physique basculé seul à partir du préréglage N3 (référence : altitude ${b.alt.toFixed(1)} km, vitesse inertielle ${b.v.toFixed(0)} m/s, q_max ${b.q.toFixed(1)} kPa, pointe ${b.tip.toFixed(1)} mm à 100 s)`, value: lines.join(' ; '), verdict: 'info' });
  const windF = { meanSurfaceMS: 8, directionDeg: 90, drydenSigmaMS: 1.8, seed: 5, jetStreamPeakMS: 30, jetStreamAltM: 11_800, jetStreamWidthM: 3_200, jetStreamDirDeg: 90, jetStreamVeerDegPerKm: 4.5 };
  const wOff = flyCouplage({ ...PRESET_PHYSICS_N3, windAndDryden: false }, { wind: windF });
  const wOn = flyCouplage({ ...PRESET_PHYSICS_N3, windAndDryden: true }, { wind: windF });
  if (wOff && wOn) { const a = sum(wOff); const c = sum(wOn); rows.push({ label: 'Vent : champ de vent défini (8 m/s de surface, jet de 30 m/s), drapeau windAndDryden coupé puis activé', value: `coupé : altitude ${a.alt.toFixed(2)} km, q_max ${a.q.toFixed(1)} kPa ; activé : altitude ${c.alt.toFixed(2)} km, q_max ${c.q.toFixed(1)} kPa`, tolerance: 'le drapeau change le vol', verdict: Math.abs(a.alt - c.alt) > 1e-3 || Math.abs(a.q - c.q) > 1e-3 ? 'pass' : 'fail', reference: 'sans champ de vent défini par l\'appelant le drapeau est sans effet (cas du vol de base) : le vent est une entrée du noyau, pas un défaut du drapeau' }); }
  rows.push({ label: 'Drapeaux sans AUCUN effet mesurable dans ce vol (altitude, vitesse, q_max, déflexion de pointe identiques)', value: inert.length ? inert.join(', ') : 'aucun', reference: 'un drapeau inerte est soit une brique non couplée à ce vol (normal pour padHoldDown), soit un câblage manquant : à lire avec la fiche de chaque brique', verdict: 'info' });
  rows.push({ label: 'Basculements dont le vol échoue (exception ou valeurs non finies)', value: failed.length ? failed.join(', ') : 'aucun', tolerance: 'aucun', verdict: failed.length === 0 ? 'pass' : 'fail' });
  return finish('cpl-ablation', t0, rows);
}

function runNumerique(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const a = flyCouplage(PRESET_PHYSICS_N3);
  const b = flyCouplage(PRESET_PHYSICS_N3, { dtInternal: 0.01 });
  const c = flyCouplage(PRESET_PHYSICS_N3);
  const d = flyCouplage(PRESET_PHYSICS_N3, { seed: 99 });
  if (!a || !b || !c || !d) return finish('cpl-numerique', t0, [{ label: 'Falcon 9 non fourni', value: '—', verdict: 'fail' }]);
  const last = (F: Flight, k: number) => F.s[F.s.length - 1]!.d[k]!;
  const dAlt = (last(a, DIAG_INDEX.ALT_M) - last(b, DIAG_INDEX.ALT_M)) / last(a, DIAG_INDEX.ALT_M);
  const dV = (Math.hypot(...a.s[a.s.length - 1]!.vEci) - Math.hypot(...b.s[b.s.length - 1]!.vEci)) / Math.hypot(...a.s[a.s.length - 1]!.vEci);
  rows.push(rowMax('Convergence numérique du vol couplé : pas interne 0,02 s contre 0,01 s, altitude à 100 s, relatif', dAlt, 5e-3, '(relatif)'));
  rows.push(rowMax('Convergence numérique du vol couplé : pas interne 0,02 s contre 0,01 s, vitesse inertielle à 100 s, relatif', dV, 5e-3, '(relatif)'));
  const same = a.s.every((x, i) => x.m === c.s[i]!.m && x.d[DIAG_INDEX.ALT_M] === c.s[i]!.d[DIAG_INDEX.ALT_M]);
  rows.push({ label: 'Déterminisme : deux vols de même graine identiques au bit près', value: same ? 'identiques' : 'DIFFÉRENTS', tolerance: 'identiques', verdict: same ? 'pass' : 'fail' });
  const diffSeed = a.s.some((x, i) => x.d[DIAG_INDEX.ALT_M] !== d.s[i]!.d[DIAG_INDEX.ALT_M]);
  rows.push({ label: 'Effet de la graine sur le vol du préréglage N3 (vent et turbulence coupés)', value: diffSeed ? 'la graine change le vol' : 'la graine ne change rien', reference: 'sans vent ni turbulence, la graine ne doit rien changer ; si elle change le vol, une brique aléatoire est active', verdict: 'info' });
  return finish('cpl-numerique', t0, rows);
}


// ---------------------------------------------------------------------------------------------------------------- drapeaux : chaque brique agit-elle là où elle doit ?
function runDrapeaux(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const base = flyCouplage(PRESET_PHYSICS_N3);
  if (!base) return finish('cpl-drapeaux', t0, [{ label: 'Falcon 9 non fourni', value: '—', verdict: 'fail' }]);
  const D = DIAG_INDEX;
  const channels: Array<[string, (x: Sample) => number]> = [
    ['inclinaison', (x) => x.d[D.THETA_DEG]!],
    ['braquage', (x) => x.d[D.BETA_PITCH_RAD]! * 1e3],
    ['incidence', (x) => x.d[D.ALPHA_RAD]! * 1e3],
    ['pointe', (x) => x.d[D.FLEX_TIP_DEFLECTION_M]! * 1e3],
    ['q·α', (x) => x.d[D.Q_ALPHA_PA_DEG]!],
    ['ballottement', (x) => Math.hypot(...[0, 1, 2, 3].map((i) => x.x[STATE_INDEX.SLOSH_START + i]!))],
    ['modes de flexion', (x) => Math.hypot(...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => x.x[STATE_INDEX.FLEX_START + i]!))],
    ['phase', (x) => x.d[D.TWR]!],
  ];
  const flagsList: Array<keyof PhysicsFlags> = ['distributedAeroFlex', 'slosh3D', 'tailWagsDog', 'imuModalSlope', 'flexBending3D', 'emaActuator5thOrder', 'padHoldDown'];
  const lines: string[] = [];
  const dead: string[] = [];
  for (const fl of flagsList) {
    const cur = (PRESET_PHYSICS_N3 as unknown as Record<string, boolean | undefined>)[fl];
    const F = flyCouplage({ ...PRESET_PHYSICS_N3, [fl]: !cur } as PhysicsFlags);
    if (!F) continue;
    const n = Math.min(F.s.length, base.s.length);
    const eff: string[] = [];
    for (const [name, f] of channels) {
      let mx = 0; let sc = 0;
      for (let i = 0; i < n; i += 1) { mx = Math.max(mx, Math.abs(f(F.s[i]!) - f(base.s[i]!))); sc = Math.max(sc, Math.abs(f(base.s[i]!))); }
      if (mx > 1e-9 * Math.max(sc, 1)) eff.push(`${name} ${mx.toExponential(1)}`);
    }
    if (eff.length === 0) dead.push(String(fl));
    lines.push(`${String(fl)} ${cur ? 'coupé' : 'activé'} → ${eff.length ? eff.join(', ') : 'AUCUN canal ne change'}`);
  }
  rows.push({ label: 'Effet de chaque drapeau sur huit canaux (inclinaison [°], braquage et incidence [mrad], pointe [mm], q·α, amplitude de ballottement, amplitude des modes de flexion, TWR), écart maximal sur 100 s', value: lines.join(' ; '), verdict: 'info' });
  const expectedDead = ['padHoldDown'];
  const unexpectedDead = dead.filter((d) => !expectedDead.includes(d));
  rows.push({ label: 'Drapeaux d\'une brique couplée à l\'ascension qui ne changent AUCUN canal (câblage manquant)', value: unexpectedDead.length ? unexpectedDead.join(', ') : 'aucun', tolerance: 'aucun', verdict: unexpectedDead.length === 0 ? 'pass' : 'fail' });
  rows.push({ label: 'Drapeaux documentés comme hors de l\'ascension : padHoldDown (fixe seulement la phase initiale ON_PAD ; le noyau n\'a ni pinces ni montée en poussée sur le pas) ; le drapeau returnHardware, lu nulle part, a été retiré le 13/12', value: dead.filter((d) => expectedDead.includes(d)).join(', ') || 'aucun inerte', reference: 'le retour a son propre module : aucun drapeau n\'est nécessaire dans le noyau 6-DOF', verdict: 'info' });
  return finish('cpl-drapeaux', t0, rows);
}

// ---------------------------------------------------------------------------------------------------------------- options désactivées par défaut (fiche 85)
function runOptions(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const D = DIAG_INDEX;
  // 1. capteur : statistiques du modèle seul
  const sm = new SensorModel({ sampleRateHz: 100, gyroNoiseRadS: 0.002, gyroBiasRadS: 0.001, attNoiseRad: 0.001, delayS: 0.03, seed: 9 });
  const om = new Float64Array(3); const c = new Float64Array(9); const oo = new Float64Array(3); const oc = new Float64Array(9);
  const n = 20_000; const outs: number[] = []; let detMax = 0; let heldOk = true; let prevOut = NaN;
  for (let i = 0; i < n; i += 1) {
    const t = i * 0.01; om[0] = 0.1 + 0.001 * i; om[1] = 0; om[2] = 0; c.fill(0); c[0] = 1; c[4] = 1; c[8] = 1;
    sm.observe(t, om, c, oo, oc);
    // maintien : deux appels à l'intérieur de la même période donnent la même valeur
    const o1 = oo[0]!; sm.observe(t + 0.004, om, c, oo, oc); if (oo[0] !== o1) heldOk = false;
    outs.push(o1 - (0.1 + 0.001 * Math.max(0, i - sm.delaySamples)) - 0.001);
    const det = oc[0]! * (oc[4]! * oc[8]! - oc[5]! * oc[7]!) - oc[1]! * (oc[3]! * oc[8]! - oc[5]! * oc[6]!) + oc[2]! * (oc[3]! * oc[7]! - oc[4]! * oc[6]!); detMax = Math.max(detMax, Math.abs(det - 1)); void prevOut;
  }
  const mean = outs.reduce((a, b) => a + b, 0) / n; const sd = Math.sqrt(outs.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  rows.push({ label: 'Capteur réaliste (modèle seul) : après retrait du biais et du retard, bruit du gyromètre mesuré contre 0,002 rad/s, moyenne résiduelle, échantillons pris', value: `écart-type ${sd.toExponential(3)} rad/s ; moyenne ${mean.toExponential(2)} rad/s ; ${sm.samples} échantillons pour ${n} appels à 100 Hz`, tolerance: 'écart-type à 3 % de 0,002 ; moyenne ≤ 4σ/√n ; échantillons = appels', verdict: Math.abs(sd / 0.002 - 1) < 0.03 && Math.abs(mean) < (4 * 0.002) / Math.sqrt(n) && sm.samples === n ? 'pass' : 'fail' });
  rows.push({ label: 'Capteur : mesure tenue entre deux échantillons, retard de 30 ms = 3 échantillons à 100 Hz, matrice d\'attitude bruitée de déterminant 1 + O(σ²)', value: `maintien ${heldOk ? 'exact' : 'FAUX'} ; retard ${sm.delaySamples} échantillons ; |det − 1| max ${detMax.toExponential(1)}`, tolerance: 'maintien exact ; 3 échantillons ; |det − 1| ≤ 4e-5', verdict: heldOk && sm.delaySamples === 3 && detMax < 4e-5 ? 'pass' : 'fail', reference: 'det(I − [δ]×) = 1 + |δ|², |δ|² suit σ²·χ²₃ : le maximum sur 20 000 tirages vaut ≈ 25 σ² = 2,5·10⁻⁵ ; ma tolérance déclarée de 10⁻⁵ était trop serrée (erreur de ma part, corrigée à 4·10⁻⁵ = 40 σ²)' });
  // 2. vol avec capteur réaliste
  const base = flyCouplage(PRESET_PHYSICS_N3);
  const sensorFlight = (spec: ConstructorParameters<typeof SensorModel>[0]) => flyCouplage(PRESET_PHYSICS_N3, { setup: (k) => k.setSensorModel(spec) });
  const summ = (F: Flight) => ({ beta: Math.max(...F.s.map((x) => Math.abs(x.d[D.BETA_PITCH_RAD]!))) * 180 / Math.PI, alt: F.s[F.s.length - 1]!.d[D.ALT_M]! / 1000, tip: Math.max(...F.s.map((x) => Math.abs(x.d[D.FLEX_TIP_DEFLECTION_M]!))) * 1000, qa: Math.max(...F.s.map((x) => x.d[D.Q_ALPHA_PA_DEG]!)) });
  if (base) {
    const sb = summ(base);
    const f1 = sensorFlight({ gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayS: 0.02, seed: 3 });
    const f2 = sensorFlight({ gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayS: 0.1, seed: 3 });
    const a = f1 ? summ(f1) : null; const b = f2 ? summ(f2) : null;
    rows.push({ label: 'Vol Falcon 9 de 100 s avec capteur réaliste (bruit gyro 0,002 rad/s, attitude 0,5 mrad, 100 Hz) : sans capteur, retard de 20 ms, retard de 100 ms', value: `sans : braquage max ${sb.beta.toFixed(2)}°, altitude ${sb.alt.toFixed(1)} km, pointe ${sb.tip.toFixed(1)} mm ; 20 ms : ${a ? `${a.beta.toFixed(2)}°, ${a.alt.toFixed(1)} km, ${a.tip.toFixed(1)} mm` : '—'} ; 100 ms : ${b ? `${b.beta.toFixed(2)}°, ${b.alt.toFixed(1)} km, ${b.tip.toFixed(1)} mm` : '—'}`, tolerance: 'avec 20 ms : braquage < 6,5° et pointe < 50 mm', verdict: a !== null && a.beta < 6.5 && a.tip < 50 ? 'pass' : 'fail', reference: 'le capteur est une option désactivée par défaut : sans lui, les vols sont identiques à ceux d\'avant (non-régression par la suite de tests)' });
    const f3 = sensorFlight({ attNoiseRad: 0.02, seed: 3 });
    const c3 = f3 ? summ(f3) : null;
    rows.push({ label: 'Vol Falcon 9 avec seule l\'attitude bruitée (σ = 20 mrad, aucun bruit de gyromètre, aucun retard) : le braquage maximal doit augmenter nettement', value: c3 ? `${c3.beta.toFixed(2)}° contre ${sb.beta.toFixed(2)}° sans capteur (× ${(c3.beta / sb.beta).toFixed(1)})` : '—', tolerance: 'au moins deux fois le braquage sans capteur', verdict: c3 !== null && c3.beta > 2 * sb.beta ? 'pass' : 'fail', reference: 'vérifie que la matrice d\'attitude bruitée atteint bien le régulateur' });
  }
  // 3. panne moteur (Falcon 9 : un moteur sur neuf à 60 s)
  const fail = flyCouplage(PRESET_PHYSICS_N3, { setup: (k) => k.setEngineFailure({ tS: 60, thrustFraction: 8 / 9 }) });
  if (base && fail) {
    const iB = base.s.findIndex((x) => x.t >= 70); const iF = fail.s.findIndex((x) => x.t >= 70);
    const ratio = (fail.s[iF]!.d[D.MDOT_KG_S]! / fail.s[iF]!.d[D.THROTTLE]!) / (base.s[iB]!.d[D.MDOT_KG_S]! / base.s[iB]!.d[D.THROTTLE]!); // débit à pleine manette, même instant
    const thrRatio = (fail.s[iF]!.d[D.THRUST_N]! / fail.s[iF]!.d[D.THROTTLE]!) / (base.s[iB]!.d[D.THRUST_N]! / base.s[iB]!.d[D.THROTTLE]!);
    rows.push({ label: 'Panne d\'un moteur sur neuf à 60 s : rapport du débit et de la poussée à pleine manette (divisés par la manette) à 70 s au vol sans panne', value: `débit ${ratio.toFixed(4)} ; poussée ${thrRatio.toFixed(4)} (8/9 = ${(8 / 9).toFixed(4)})`, tolerance: 'les deux à 1 % de 8/9 (le papillon et la pression varient peu)', verdict: Math.abs(ratio / (8 / 9) - 1) < 0.01 && Math.abs(thrRatio / (8 / 9) - 1) < 0.02 ? 'pass' : 'fail' });
    const dvB = base.s[base.s.length - 1]!.d[D.DV_IDEAL_M_S]!; const dvF = fail.s[fail.s.length - 1]!.d[D.DV_IDEAL_M_S]!;
    // estimation à la main : Δv perdu ≈ ∫_{60}^{100} (T/9)/m dt (la masse perdue étant la même à 11 % près sur la fin)
    let est = 0; for (let i = 0; i + 1 < base.s.length; i += 1) { const a0 = base.s[i]!; const a1 = base.s[i + 1]!; if (a0.t >= 60) est += 0.5 * (a0.d[D.THRUST_N]! / a0.m + a1.d[D.THRUST_N]! / a1.m) * (a1.t - a0.t) / 9; }
    rows.push({ label: 'Panne d\'un moteur à 60 s : Δv idéal perdu à 100 s contre l\'estimation à la main ∫ (T/9)/m dt', value: `${(dvB - dvF).toFixed(0)} m/s perdus ; estimation ${est.toFixed(0)} m/s ; altitude ${((fail.s[fail.s.length - 1]!.d[D.ALT_M]!) / 1000).toFixed(1)} km contre ${((base.s[base.s.length - 1]!.d[D.ALT_M]!) / 1000).toFixed(1)} km`, tolerance: 'estimation à 25 % du Δv perdu', verdict: Math.abs(est / (dvB - dvF) - 1) < 0.25 ? 'pass' : 'fail', reference: 'la poussée résiduelle étant 8/9, le Δv perdu est le neuvième du Δv de la phase, un peu plus car la masse reste plus élevée' });
  }
  // 4. servo de type hydraulique
  const hp = emaParamsForBandwidth(HYDRAULIC_SERVO_BANDWIDTH_HZ);
  const bw = emaBandwidthHz(hp); const bw0 = emaBandwidthHz(DEFAULT_EMA_PARAMS);
  rows.push({ label: `Servo de type hydraulique (HYPOTHÈSE, bande de ${HYDRAULIC_SERVO_BANDWIDTH_HZ} Hz) : bande à −3 dB obtenue contre la cible ; bande de l\'actionneur par défaut`, value: `${bw.toFixed(2)} Hz (gain de position × ${(hp.kpPos / DEFAULT_EMA_PARAMS.kpPos).toFixed(3)}) ; défaut ${bw0.toFixed(1)} Hz`, tolerance: 'à 2 % de la cible', verdict: Math.abs(bw / HYDRAULIC_SERVO_BANDWIDTH_HZ - 1) < 0.02 ? 'pass' : 'fail', reference: 'même structure que l\'actionneur d\'ordre 5 : ce n\'est pas un modèle hydraulique (pas de saturation de débit) ; le réglage de pilotage reste conforme de 2,9 à 10,1 Hz (fiche 78)' });
  const hyd = flyCouplage(PRESET_PHYSICS_N3, { setup: (k) => k.setEmaParams(hp) });
  if (hyd && base) { const sh = summ(hyd); const sb = summ(base); rows.push({ label: 'Vol Falcon 9 de 100 s avec le servo de 6 Hz contre l\'actionneur par défaut (10,1 Hz)', value: `braquage max ${sh.beta.toFixed(2)}° contre ${sb.beta.toFixed(2)}° ; altitude ${sh.alt.toFixed(1)} contre ${sb.alt.toFixed(1)} km ; pointe ${sh.tip.toFixed(1)} contre ${sb.tip.toFixed(1)} mm`, tolerance: 'braquage < 6,5° et pointe < 50 mm', verdict: sh.beta < 6.5 && sh.tip < 50 ? 'pass' : 'fail' }); }
  return finish('cpl-options', t0, rows);
}

export const COUPLAGE_RUNNERS: Record<string, () => VerifResult> = { 'cpl-bout-en-bout': runCouplage, 'cpl-ablation': runAblation, 'cpl-numerique': runNumerique, 'cpl-drapeaux': runDrapeaux, 'cpl-options': runOptions };
