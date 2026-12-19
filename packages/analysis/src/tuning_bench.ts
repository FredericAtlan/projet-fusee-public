/**
 * Banc de réglage (fiche 87) : un jeu de gains, deux appareils, décollage et retour, avec indicateurs, critères et marges.
 * Toute la logique est ici (testable sans interface) ; l'application n'ajoute que des curseurs et des courbes.
 */
import { DIAG_INDEX, STATE_INDEX, tr, type FirstStageReturnSpec, type PropulsionTableSpec, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel, buildFalcon9AscentPropulsionTable, simulateFullReturn, type FullReturnResult } from '@projetfusee/kernel';
import { GravityTurnController, createLandingGuidanceFromParams } from '@projetfusee/gnc';
import { DEFAULT_FALCON9_ASCENT_PARAMS, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_GENERIQUE_ASCENT_PARAMS, DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { evaluateMarginsAtFlightPoints, type FlightPointSpec, type MarginsAtPoint } from './margins_flight_points.js';
import { buildVehicleFlexParams } from './calibration_scenarios.js';
import { emaParamsForBandwidth } from './actuator_presets.js';

export type BenchVehicleId = 'falcon9' | 'micro';

export interface BenchVehicleData {
  readonly id: BenchVehicleId;
  readonly vehicle: VehicleSpec;
  readonly propulsion: PropulsionTableSpec;
  readonly returnSpec: FirstStageReturnSpec;
}

export interface BenchGains {
  kp: number;
  kd: number;
  ki: number;
  notchF0Hz: number;
  notchZetaDen: number;
  /** Vent moyen de surface [m/s] (vent arrière 100°) ; 0 = aucun vent. */
  windMS: number;
}

export interface BenchLandingParams {
  corridorFrac: number;
  gateAltM: number;
  maxTiltDeg: number;
  lateralLeadS: number;
  windHorizontalMS: number;
}

/** Options désactivées par défaut (fiche 85) applicables au décollage du banc. */
export interface BenchOptions {
  /** Capteur réaliste : bruit du gyromètre [rad/s], bruit d'attitude [rad], retard [ms]. */
  sensor?: { gyroNoiseRadS: number; attNoiseRad: number; delayMs: number } | null;
  /** Panne moteur : instant [s] et fraction de poussée restante (8/9 : un moteur sur neuf). */
  engineFailure?: { tS: number; thrustFraction: number } | null;
  /** Servo de type hydraulique : bande passante à −3 dB [Hz] (aucun = actionneur par défaut de 10,1 Hz). */
  servoBandwidthHz?: number | null;
  /** Guide sur la vitesse SOL au lieu de la vitesse par rapport à l'air (ancien guidage du micro-lanceur : limite de vent de 4,7 m/s, fiche 86). */
  groundGuidance?: boolean;
  /** Incertitudes de la structure pour les marges : échelles de f₁ et de la pente modale ψ_imu (1 = nominal). */
  flexScale?: { f1?: number; psiImu?: number };
}

export function defaultGains(id: BenchVehicleId): BenchGains {
  const p = id === 'falcon9' ? DEFAULT_FALCON9_ASCENT_PARAMS : DEFAULT_GENERIQUE_ASCENT_PARAMS;
  return { kp: p.kp, kd: p.kd, ki: p.ki ?? 0, notchF0Hz: p.notchF0Hz ?? 3.6, notchZetaDen: p.notchZetaDen ?? 0.9, windMS: 0 };
}

export function defaultLanding(id: BenchVehicleId): BenchLandingParams {
  const p = id === 'falcon9' ? DEFAULT_FALCON9_LANDING_CONVEX_PARAMS : DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS;
  return { corridorFrac: p.corridorFrac ?? 0.5, gateAltM: p.gateAltM ?? 70, maxTiltDeg: p.maxTiltDeg ?? 32, lateralLeadS: p.lateralLeadS ?? 2.2, windHorizontalMS: 0 };
}

export interface BenchCriterion { readonly label: string; readonly value: string; readonly limit: string; readonly ok: boolean }

export interface BenchAscentResult {
  readonly t: number[];
  readonly altKm: number[];
  readonly alphaDeg: number[];
  readonly betaDeg: number[];
  readonly qKpa: number[];
  readonly kpis: { altKm: number; speedMS: number; maxQKpa: number; maxAlphaDeg: number; maxBetaDeg: number; maxTipMm: number; massKg: number };
  readonly criteria: BenchCriterion[];
  /** Marges en plusieurs points de vol (micro-lanceur seulement). */
  readonly margins: MarginsAtPoint[] | null;
  readonly ok: boolean;
}

/** Vol d'ascension de `tEndS` secondes avec les gains donnés (préréglage physique N3, programmation par l'autorité). */
export function runAscentBench(data: BenchVehicleData, g: BenchGains, tEndS = 100, options: BenchOptions = {}): BenchAscentResult {
  const isF9 = data.id === 'falcon9';
  const P = isF9 ? DEFAULT_FALCON9_ASCENT_PARAMS : DEFAULT_GENERIQUE_ASCENT_PARAMS;
  const ctrl = new GravityTurnController({
    kp: g.kp, kd: g.kd, ki: g.ki, gainScheduleEnabled: P.gainScheduleEnabled, gainSchedule: P.gainSchedule, stateflowEnabled: true, integralLimitRad: 0.08,
    useNotch: true, notchF0Hz: g.notchF0Hz, notchZetaNum: P.notchZetaNum ?? 0.02, notchZetaDen: g.notchZetaDen, towerHeightM: data.vehicle.pad.towerHeightM,
    authorityGainScheduling: true, airRelativeGuidance: options.groundGuidance ? false : P.airRelativeGuidance, betaMaxDeg: P.betaMaxDeg, tKickS: P.tKickS, kickDeg: P.kickDeg, kickDurationS: P.kickDurationS, azimuthDeg: 90,
    qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa, throttleMin: P.throttleMin, tBucketEndS: P.tBucketEndS,
  } as never);
  const k = new RocketKernel();
  if (options.sensor) k.setSensorModel({ sampleRateHz: 100, gyroNoiseRadS: options.sensor.gyroNoiseRadS, attNoiseRad: options.sensor.attNoiseRad, delayS: options.sensor.delayMs / 1000, seed: 3 });
  if (options.engineFailure) k.setEngineFailure(options.engineFailure);
  if (options.servoBandwidthHz) k.setEmaParams(emaParamsForBandwidth(options.servoBandwidthHz));
  const wind = g.windMS > 0;
  if (wind) k.setWindField({ meanSurfaceMS: g.windMS, directionDeg: 100, drydenSigmaMS: 1.8, seed: 11, jetStreamPeakMS: 0, jetStreamAltM: 11800, jetStreamWidthM: 3200, jetStreamDirDeg: 100, jetStreamVeerDegPerKm: 4.5 });
  const sc = { id: 'BANC', title: 'banc de réglage', initial: { latDeg: isF9 ? 28.6 : 28.57, lonDeg: isF9 ? -80.6 : -80.65, altM: isF9 ? 15 : 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...PRESET_PHYSICS_N3, windAndDryden: wind }, propulsionMode: isF9 ? 'startup_and_steady' : 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec;
  let v = k.reset(data.vehicle, sc, ctrl as never, data.propulsion);
  const t: number[] = []; const altKm: number[] = []; const alphaDeg: number[] = []; const betaDeg: number[] = []; const qKpa: number[] = [];
  let maxQ = 0; let maxA = 0; let maxB = 0; let maxTip = 0; let diverged = false;
  const tracePoints: FlightPointSpec[] = [];
  const nFrames = Math.round(tEndS / 0.5);
  for (let i = 0; i < nFrames; i += 1) {
    v = k.step_frame(0.5);
    const d = v.diag;
    if (!Number.isFinite(d[DIAG_INDEX.ALT_M]!)) { diverged = true; break; }
    t.push(v.t); altKm.push(d[DIAG_INDEX.ALT_M]! / 1000); alphaDeg.push(d[DIAG_INDEX.Q_DYN_PA]! < 100 ? 0 : d[DIAG_INDEX.ALPHA_RAD]! * 57.2958); betaDeg.push(d[DIAG_INDEX.BETA_PITCH_RAD]! * 57.2958); qKpa.push(d[DIAG_INDEX.Q_DYN_PA]! / 1000);
    if (isF9 && [4, 40, 80, 120, 160, 200].includes(i + 1)) tracePoints.push({ name: `t = ${v.t.toFixed(0)} s`, source: 'hypothèse', massKg: v.state[STATE_INDEX.MASS]!, pAmbPa: d[DIAG_INDEX.P_AMB_PA]!, qDynPa: d[DIAG_INDEX.Q_DYN_PA]!, vAirMS: d[DIAG_INDEX.V_AIR_M_S]!, throttle: d[DIAG_INDEX.THROTTLE]! });
    maxQ = Math.max(maxQ, d[DIAG_INDEX.Q_DYN_PA]! / 1000); if (v.t > 5 && d[DIAG_INDEX.Q_DYN_PA]! > 5000) maxA = Math.max(maxA, Math.abs(d[DIAG_INDEX.ALPHA_RAD]!) * 57.2958);
    maxB = Math.max(maxB, Math.abs(d[DIAG_INDEX.BETA_PITCH_RAD]!) * 57.2958); maxTip = Math.max(maxTip, Math.abs(d[DIAG_INDEX.FLEX_TIP_DEFLECTION_M]!) * 1000);
  }
  const last = diverged ? 0 : altKm[altKm.length - 1] ?? 0;
  const speed = diverged ? 0 : Math.hypot(v.diag[DIAG_INDEX.V_NED_N]!, v.diag[DIAG_INDEX.V_NED_E]!, v.diag[DIAG_INDEX.V_NED_D]!);
  const betaLimit = P.betaMaxDeg ?? 6;
  const altLimit = 15 * (tEndS / 100) ** 2; // 15 km à 100 s ; l'altitude croît à peu près comme t²
  const criteria: BenchCriterion[] = [
    { label: tr('Vol sans divergence numérique', 'Flight without numerical divergence'), value: diverged ? tr('divergé', 'diverged') : 'ok', limit: 'ok', ok: !diverged },
    { label: tr('Incidence maximale (q > 5 kPa)', 'Maximum angle of attack (q > 5 kPa)'), value: `${maxA.toFixed(1)}°`, limit: '< 20°', ok: maxA < 20 },
    { label: tr('Braquage maximal', 'Maximum gimbal deflection'), value: `${maxB.toFixed(2)}°`, limit: tr(`< ${betaLimit}° (butée)`, `< ${betaLimit}° (stop)`), ok: maxB < betaLimit - 0.05 },
    { label: tr('Déflexion de pointe (flexion)', 'Tip deflection (bending)'), value: `${maxTip.toFixed(1)} mm`, limit: '< 50 mm', ok: maxTip < 50 },
    { label: tr(`Altitude à ${tEndS} s`, `Altitude at ${tEndS} s`), value: `${last.toFixed(1)} km`, limit: `> ${altLimit.toFixed(1)} km`, ok: last > altLimit },
  ];
  let margins: MarginsAtPoint[] | null = null;
  if (isF9 && tracePoints.length >= 3) {
    margins = evaluateMarginsAtFlightPoints(data.vehicle, data.propulsion, { kp: g.kp, kd: g.kd, notchF0Hz: g.notchF0Hz, notchZetaNum: P.notchZetaNum ?? 0.02, notchZetaDen: g.notchZetaDen }, tracePoints, { flexScale: options.flexScale, extraDelayS: (options.sensor?.delayMs ?? 0) / 1000, emaParams: options.servoBandwidthHz ? emaParamsForBandwidth(options.servoBandwidthHz) : undefined, authorityScheduling: true, authorityRefPoint: tracePoints[1]!.name, derive: (pt) => buildVehicleFlexParams(data.vehicle, data.propulsion, PRESET_PHYSICS_N3, { flightPoint: pt }) });
    criteria.push({ label: tr(`Marges (${margins.length} points de la trajectoire simulée) : gains ≥ 6 dB, phase ≥ 30°, retard ≥ 100 ms, stable`, `Margins (${margins.length} points of the simulated trajectory): gains ≥ 6 dB, phase ≥ 30°, delay ≥ 100 ms, stable`), value: tr(`${margins.filter((m) => m.compliant).length}/${margins.length} conformes`, `${margins.filter((m) => m.compliant).length}/${margins.length} compliant`), limit: `${margins.length}/${margins.length}`, ok: margins.every((m) => m.compliant) });
  }
  if (!isF9) {
    margins = evaluateMarginsAtFlightPoints(data.vehicle, data.propulsion, { kp: g.kp, kd: g.kd, notchF0Hz: g.notchF0Hz, notchZetaNum: P.notchZetaNum ?? 0.02, notchZetaDen: g.notchZetaDen }, undefined, { authorityScheduling: true, flexScale: options.flexScale, extraDelayS: (options.sensor?.delayMs ?? 0) / 1000, emaParams: options.servoBandwidthHz ? emaParamsForBandwidth(options.servoBandwidthHz) : undefined });
    const core = margins.filter((m) => ['post_liftoff', 'pre_maxq', 'maxq', 'après Max-Q'].includes(m.point.name));
    criteria.push({ label: tr('Marges (4 points de vol) : gains ≥ 6 dB, phase ≥ 30°, retard ≥ 100 ms, stable', 'Margins (4 flight points): gains ≥ 6 dB, phase ≥ 30°, delay ≥ 100 ms, stable'), value: tr(`${core.filter((m) => m.compliant).length}/${core.length} conformes`, `${core.filter((m) => m.compliant).length}/${core.length} compliant`), limit: `${core.length}/${core.length}`, ok: core.every((m) => m.compliant) });
  }
  void STATE_INDEX;
  return { t, altKm, alphaDeg, betaDeg, qKpa, kpis: { altKm: last, speedMS: speed, maxQKpa: maxQ, maxAlphaDeg: maxA, maxBetaDeg: maxB, maxTipMm: maxTip, massKg: diverged ? 0 : v.state[STATE_INDEX.MASS]! }, criteria, margins, ok: criteria.every((c) => c.ok) };
}

export interface BenchReturnResult {
  readonly result: FullReturnResult;
  readonly t: number[];
  readonly zKm: number[];
  readonly vzMS: number[];
  readonly xM: number[];
  /** Inclinaison locale de l'axe par rapport à la verticale [rad] (0 = nez en haut, ±π = nez en bas) et manette, pour l'animation. */
  readonly thetaRad: number[];
  readonly throttle: number[];
  readonly criteria: BenchCriterion[];
  readonly ok: boolean;
}

/** Retour propulsif complet (séparation → pose) avec les paramètres de la loi d'atterrissage donnés. */
export interface ReturnPerturbation { massErrorFrac?: number; thrustErrorFrac?: number; dragErrorFrac?: number }

export function runReturnBench(data: BenchVehicleData, l: BenchLandingParams, perturb: ReturnPerturbation = {}): BenchReturnResult {
  const base = data.id === 'falcon9' ? DEFAULT_FALCON9_LANDING_CONVEX_PARAMS : DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS;
  const guid = createLandingGuidanceFromParams({ ...base, corridorFrac: l.corridorFrac, gateAltM: l.gateAltM, maxTiltDeg: l.maxTiltDeg, lateralLeadS: l.lateralLeadS } as never);
  const r = simulateFullReturn(data.returnSpec, guid, { windHorizontalMS: l.windHorizontalMS, ...perturb, recordFullTrace: true, traceStride: 10 });
  const trace = r.fullTrace ?? [];
  const lim = data.returnSpec.landingLimits;
  const criteria: BenchCriterion[] = [
    { label: tr('Issue', 'Outcome'), value: r.outcome === 'pose' ? tr('pose', 'landed') : tr(r.outcome, r.outcome === 'bascule' ? 'tumbled' : r.outcome.replace(/_/g, ' ')), limit: tr('pose', 'landed'), ok: r.outcome === 'pose' },
    { label: tr('Vitesse verticale au contact', 'Vertical speed at contact'), value: `${r.vContactMS.toFixed(2)} m/s`, limit: `≤ ${lim.vContactMaxMS} m/s`, ok: Math.abs(r.vContactMS) <= lim.vContactMaxMS },
    { label: tr('Vitesse latérale au contact', 'Lateral speed at contact'), value: `${r.vxContactMS.toFixed(2)} m/s`, limit: `≤ ${lim.vLatMaxMS} m/s`, ok: Math.abs(r.vxContactMS) <= lim.vLatMaxMS },
    { label: tr('Écart à la cible', 'Distance from target'), value: `${r.xContactM.toFixed(1)} m`, limit: `≤ ${lim.bargeHalfWidthM} m`, ok: Math.abs(r.xContactM) <= lim.bargeHalfWidthM },
    { label: tr('Inclinaison au contact', 'Tilt at contact'), value: `${r.tiltContactDeg.toFixed(1)}°`, limit: `≤ ${lim.tiltContactMaxDeg}°`, ok: Math.abs(r.tiltContactDeg) <= lim.tiltContactMaxDeg },
    { label: tr('Ergols restants à la pose', 'Propellant remaining at touchdown'), value: `${r.propellantRemainingKg.toFixed(0)} kg`, limit: '> 0', ok: r.propellantRemainingKg > 0 },
  ];
  return { result: r, t: trace.map((p) => p.t), zKm: trace.map((p) => p.zM / 1000), vzMS: trace.map((p) => p.vrMS), xM: trace.map((p) => p.xRelM), thetaRad: trace.map((p) => p.thetaLocalRad), throttle: trace.map((p) => p.throttle), criteria, ok: criteria.every((c) => c.ok) };
}

/** Données des deux appareils à partir des JSON bruts (le chargement des fichiers reste à l'appelant). */
export function buildBenchData(id: BenchVehicleId, vehicle: VehicleSpec, propulsionGenerique: PropulsionTableSpec, returnSpec: FirstStageReturnSpec): BenchVehicleData {
  return { id, vehicle, propulsion: id === 'falcon9' ? buildFalcon9AscentPropulsionTable(vehicle) : propulsionGenerique, returnSpec };
}


export interface RobustnessCase { readonly label: string; readonly ok: boolean; readonly detail: string }
export interface RobustnessReport { readonly cases: RobustnessCase[]; readonly nOk: number; readonly n: number }

/** Test de robustesse du décollage : le même réglage soumis à des écarts de gains, de retard, de coupe-bande et de vent. */
export function runAscentRobustness(data: BenchVehicleData, g: BenchGains, tEndS = 100): RobustnessReport {
  const cases: RobustnessCase[] = [];
  const go = (label: string, gg: BenchGains, o: BenchOptions = {}): void => {
    const r = runAscentBench(data, gg, tEndS, o);
    cases.push({ label, ok: r.ok, detail: `α ${r.kpis.maxAlphaDeg.toFixed(1)}°, β ${r.kpis.maxBetaDeg.toFixed(2)}°, ${r.kpis.altKm.toFixed(1)} km${r.ok ? '' : ` ; ${r.criteria.filter((c) => !c.ok).map((c) => c.label.split(' (')[0]).join(', ')}`}` });
  };
  go(tr('Réglage tel quel', 'Tuning as is'), g);
  go(tr('Gains kp et kd × 0,8', 'Gains kp and kd × 0.8'), { ...g, kp: g.kp * 0.8, kd: g.kd * 0.8 });
  go(tr('Gains kp et kd × 1,2', 'Gains kp and kd × 1.2'), { ...g, kp: g.kp * 1.2, kd: g.kd * 1.2 });
  go(tr('kd × 0,7', 'kd × 0.7'), { ...g, kd: g.kd * 0.7 });
  go(tr('kd × 1,3', 'kd × 1.3'), { ...g, kd: g.kd * 1.3 });
  go(tr('Coupe-bande f₀ −15 %', 'Notch filter f₀ −15%'), { ...g, notchF0Hz: g.notchF0Hz * 0.85 });
  go(tr('Coupe-bande f₀ +15 %', 'Notch filter f₀ +15%'), { ...g, notchF0Hz: g.notchF0Hz * 1.15 });
  go(tr('Capteur retardé de 20 ms (bruit 2 mrad/s)', 'Sensor delayed by 20 ms (noise 2 mrad/s)'), g, { sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 20 } });
  go(tr('Capteur retardé de 60 ms', 'Sensor delayed by 60 ms'), g, { sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 60 } });
  go(tr('Servo de 5 Hz', '5 Hz servo'), g, { servoBandwidthHz: 5 });
  go(tr('Servo de 3 Hz', '3 Hz servo'), g, { servoBandwidthHz: 3 });
  const w = data.id === 'micro' ? [6, 12] : [5, 10];
  for (const x of w) go(tr(`Vent moyen de ${x} m/s`, `Mean wind of ${x} m/s`), { ...g, windMS: x });
  return { cases, nOk: cases.filter((c) => c.ok).length, n: cases.length };
}

/** Test de robustesse du retour : vent, masse, poussée, traînée (écarts d'un point de fonctionnement plausible). */
export function runReturnRobustness(data: BenchVehicleData, l: BenchLandingParams): RobustnessReport {
  const cases: RobustnessCase[] = [];
  const go = (label: string, ll: BenchLandingParams, p: ReturnPerturbation = {}): void => {
    const r = runReturnBench(data, ll, p);
    cases.push({ label, ok: r.ok, detail: `${r.result.outcome}, ${r.result.vContactMS.toFixed(1)} m/s, ${tr('lat.', 'lat.')} ${r.result.vxContactMS.toFixed(1)} m/s, ${r.result.xContactM.toFixed(0)} m` });
  };
  go(tr('Réglage tel quel', 'Tuning as is'), l);
  for (const w of [-2, 2]) go(tr(`Vent horizontal ${w > 0 ? '+' : ''}${w} m/s`, `Horizontal wind ${w > 0 ? '+' : ''}${w} m/s`), { ...l, windHorizontalMS: l.windHorizontalMS + w });
  for (const e of [-0.05, 0.05]) go(tr(`Masse ${e > 0 ? '+' : ''}${e * 100} %`, `Mass ${e > 0 ? '+' : ''}${e * 100}%`), l, { massErrorFrac: e });
  for (const e of [-0.1, 0.1]) go(tr(`Poussée ${e > 0 ? '+' : ''}${e * 100} %`, `Thrust ${e > 0 ? '+' : ''}${e * 100}%`), l, { thrustErrorFrac: e });
  for (const e of [-0.05, 0.05]) go(tr(`Traînée ${e > 0 ? '+' : ''}${e * 100} %`, `Drag ${e > 0 ? '+' : ''}${e * 100}%`), l, { dragErrorFrac: e });
  return { cases, nOk: cases.filter((c) => c.ok).length, n: cases.length };
}

export type MapCellState = 'conforme' | 'fragile' | 'bascule';
export interface GainMapCell { readonly kp: number; readonly kd: number; readonly state: MapCellState; readonly alphaDeg: number; readonly altKm: number; readonly marginsOk: string }
export interface GainMap { readonly kpMult: number[]; readonly kdMult: number[]; readonly cells: GainMapCell[][]; readonly nConforme: number; readonly nFragile: number; readonly nBascule: number }

export const GAIN_MAP_MULTIPLIERS = [0.4, 0.6, 0.8, 1, 1.25, 1.6, 2.2] as const;

/** Classe un décollage : « conforme » (tous les critères), « fragile » (vole sans basculer mais critère hors limites, souvent les marges), « bascule » (incidence > 20°, divergence ou altitude trop basse). */
export function classifyAscent(r: BenchAscentResult): MapCellState {
  if (r.ok) return 'conforme';
  const flies = r.kpis.maxAlphaDeg < 20 && r.criteria[0]!.ok && r.criteria.find((c) => c.label.startsWith('Altitude'))!.ok;
  return flies ? 'fragile' : 'bascule';
}

/** Carte des gains : le décollage rejoué pour chaque couple (kp × a, kd × b). Une ligne par valeur de kd, une colonne par valeur de kp. */
export function runGainMap(data: BenchVehicleData, g: BenchGains, kpMult: readonly number[] = GAIN_MAP_MULTIPLIERS, kdMult: readonly number[] = GAIN_MAP_MULTIPLIERS, tEndS = 80, onRow?: (i: number, n: number) => void): GainMap {
  const cells: GainMapCell[][] = [];
  let nC = 0; let nF = 0; let nB = 0;
  kdMult.forEach((b, i) => {
    const row: GainMapCell[] = [];
    for (const a of kpMult) {
      const r = runAscentBench(data, { ...g, kp: g.kp * a, kd: g.kd * b }, tEndS);
      const st = classifyAscent(r);
      if (st === 'conforme') nC += 1; else if (st === 'fragile') nF += 1; else nB += 1;
      row.push({ kp: g.kp * a, kd: g.kd * b, state: st, alphaDeg: r.kpis.maxAlphaDeg, altKm: r.kpis.altKm, marginsOk: r.margins ? `${r.margins.filter((m) => m.compliant).length}/${r.margins.length}` : 'n/d' });
    }
    cells.push(row);
    onRow?.(i + 1, kdMult.length);
  });
  return { kpMult: [...kpMult], kdMult: [...kdMult], cells, nConforme: nC, nFragile: nF, nBascule: nB };
}

export interface LandingMapCell { readonly maxTiltDeg: number; readonly lateralLeadS: number; readonly nPose: number; readonly nCases: number; readonly nominalOk: boolean; readonly vLatNominalMS: number }
export interface LandingMap { readonly tiltMult: number[]; readonly leadMult: number[]; readonly cells: LandingMapCell[][]; readonly nAll: number; readonly nSome: number; readonly nNone: number }

export const LANDING_MAP_MULTIPLIERS = [0.5, 0.75, 1, 1.5, 2] as const;

/** Carte de la loi d'atterrissage : inclinaison maximale × anticipation latérale, chaque case rejouant le retour nominal et avec ±2 m/s de vent (3 retours). */
export function runLandingMap(data: BenchVehicleData, l: BenchLandingParams, tiltMult: readonly number[] = LANDING_MAP_MULTIPLIERS, leadMult: readonly number[] = LANDING_MAP_MULTIPLIERS): LandingMap {
  const cells: LandingMapCell[][] = []; let nAll = 0; let nSome = 0; let nNone = 0;
  for (const b of leadMult) {
    const row: LandingMapCell[] = [];
    for (const a of tiltMult) {
      const ll = { ...l, maxTiltDeg: Math.min(60, l.maxTiltDeg * a), lateralLeadS: l.lateralLeadS * b };
      const rs = [0, -2, 2].map((w) => runReturnBench(data, { ...ll, windHorizontalMS: l.windHorizontalMS + w }));
      const nPose = rs.filter((r) => r.ok).length;
      if (nPose === rs.length) nAll += 1; else if (nPose > 0) nSome += 1; else nNone += 1;
      row.push({ maxTiltDeg: ll.maxTiltDeg, lateralLeadS: ll.lateralLeadS, nPose, nCases: rs.length, nominalOk: rs[0]!.ok, vLatNominalMS: rs[0]!.result.vxContactMS });
    }
    cells.push(row);
  }
  return { tiltMult: [...tiltMult], leadMult: [...leadMult], cells, nAll, nSome, nNone };
}

/** Réglage partageable : appareil, gains, loi d'atterrissage et options (lien du banc). */
export interface BenchSetting { veh: BenchVehicleId; gains: BenchGains; land: BenchLandingParams; options: BenchOptions }

export function encodeBenchSetting(s: BenchSetting): string {
  return encodeURIComponent(JSON.stringify({ v: 1, ...s }));
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Relit un réglage partagé ; renvoie null si le texte est illisible ou contient une valeur hors plage (le banc ne se fie jamais à un lien). */
export function decodeBenchSetting(text: string): BenchSetting | null {
  try {
    const j = JSON.parse(decodeURIComponent(text)) as { v?: number; veh?: string; gains?: Record<string, unknown>; land?: Record<string, unknown>; options?: BenchOptions };
    if (j.v !== 1 || (j.veh !== 'micro' && j.veh !== 'falcon9') || !j.gains || !j.land) return null;
    const gk: Array<keyof BenchGains> = ['kp', 'kd', 'ki', 'notchF0Hz', 'notchZetaDen', 'windMS'];
    const lk: Array<keyof BenchLandingParams> = ['corridorFrac', 'gateAltM', 'maxTiltDeg', 'lateralLeadS', 'windHorizontalMS'];
    if (!gk.every((k) => finite(j.gains![k])) || !lk.every((k) => finite(j.land![k]))) return null;
    const g = j.gains as unknown as BenchGains; const l = j.land as unknown as BenchLandingParams;
    if (g.kp < 0 || g.kp > 20 || g.kd < 0 || g.kd > 20 || g.ki < 0 || g.ki > 5 || g.notchF0Hz < 0.2 || g.notchF0Hz > 30 || g.notchZetaDen <= 0 || g.notchZetaDen > 5 || g.windMS < 0 || g.windMS > 40) return null;
    if (l.corridorFrac < 0 || l.corridorFrac > 1 || l.gateAltM < 0 || l.gateAltM > 500 || l.maxTiltDeg < 0 || l.maxTiltDeg > 60 || l.lateralLeadS < 0 || l.lateralLeadS > 10 || Math.abs(l.windHorizontalMS) > 40) return null;
    const o = j.options ?? {};
    const sensor = o.sensor && finite(o.sensor.gyroNoiseRadS) && finite(o.sensor.attNoiseRad) && finite(o.sensor.delayMs) && o.sensor.delayMs >= 0 && o.sensor.delayMs <= 500 ? o.sensor : null;
    const fail = o.engineFailure && finite(o.engineFailure.tS) && finite(o.engineFailure.thrustFraction) && o.engineFailure.thrustFraction > 0 && o.engineFailure.thrustFraction <= 1 ? o.engineFailure : null;
    const servo = finite(o.servoBandwidthHz) && o.servoBandwidthHz! > 0.5 && o.servoBandwidthHz! < 100 ? o.servoBandwidthHz! : null;
    return { veh: j.veh, gains: g, land: l, options: { sensor, engineFailure: fail, servoBandwidthHz: servo, groundGuidance: o.groundGuidance === true } };
  } catch {
    return null;
  }
}
