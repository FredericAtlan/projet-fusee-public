/**
 * Batch complet bout-en-bout (`1. Bibliothèque -> 2a -> 2b -> 2c -> 2d -> Traçabilité DAG`).
 * Exerce toute la boucle applicative en mode 100 % headless (Node/CLI/CI) sans aucun raccourci :
 *   1. Falcon 9 Block 5 : 2a -> 2b -> 2c (4/4 nominaux + sensibilité 2b + batch) -> 2d Ascension 6-DOF (Carto + Vent)
 *   2. Falcon 9 Retour : 2c (6/6 nominaux + batch 3 lois) -> 2d Retour complet 180° + Hoverslam + sensibilité 2b
 *   3. Micro-lanceur N2 : 2a -> 2b -> 2c (4/4 nominaux + batch) -> 2d Ascension 6-DOF 120 s (Carto + Vent)
 *   4. Cycle de vie complet : Transposition (Fork) F9 -> N2 + enregistrement runs + validation graphe DAG complet
 */

import { tr } from '@projetfusee/specs';
import {
  DIAG_INDEX,
  RAD_TO_DEG,
  validateArtifactGraph,
  type ArtifactNode,
  type AscentRegulatorParams,
  type FirstStageReturnSpec,
  type PhysicsFlags,
  type PropulsionTableSpec,
  type ReturnPhysicsFlags,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  RocketKernel,
  computeNominalReturnReference,
  simulateFullReturn,
  simulateLandingBurn,
} from '@projetfusee/kernel';
import {
  GravityTurnController,
  createLandingGuidanceFromParams,
} from '@projetfusee/gnc';
import {
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_GENERIQUE_ASCENT_PARAMS,
  DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  PRESET_PHYSICS_N3,
  createSimRunArtifact,
  createStudyCaseArtifact,
} from './artifacts_builder.js';
import {
  ASCENT_CALIBRATION_SCENARIOS,
  LANDING_CALIBRATION_SCENARIOS,
  evaluateSelectedAscentScenarios,
  evaluateSelectedLandingScenarios,
  runAscentCalibrationBatch,
  runLandingCalibrationBatch,
} from './calibration_scenarios.js';

export interface FullLoopCheckResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  readonly summary: string;
  readonly details?: Record<string, string | number | boolean>;
}

export interface FullLoopBatchReport {
  readonly passed: boolean;
  readonly passedCount: number;
  readonly totalCount: number;
  readonly elapsedMs: number;
  readonly checks: readonly FullLoopCheckResult[];
}

function runAscent2dFlight(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  params: AscentRegulatorParams,
  tEndS: number,
  withWind: boolean,
): {
  altKm: number;
  mach: number;
  maxQKpa: number;
  maxAlphaDeg: number;
  maxBetaDeg: number;
  hasNaN: boolean;
} {
  const kernel = new RocketKernel();
  const ctrl = new GravityTurnController({
    kp: params.kp,
    kd: params.kd,
    ki: params.ki ?? 0,
    integralLimitRad: params.integralLimitRad ?? 0.08,
    gainScheduleEnabled: Boolean(params.gainScheduleEnabled),
    gainSchedule: params.gainSchedule,
    authorityGainScheduling: params.authorityGainScheduling ?? true,
    airRelativeGuidance: params.airRelativeGuidance,
    useNotch: params.useNotch,
    notchF0Hz: params.notchF0Hz,
    notchZetaNum: params.notchZetaNum,
    notchZetaDen: params.notchZetaDen,
    betaMaxDeg: params.betaMaxDeg,
    tKickS: params.tKickS,
    kickDeg: params.kickDeg,
    kickDurationS: params.kickDurationS,
    azimuthDeg: 90,
    qBucketStartPa: params.qBucketStartPa,
    qLimitPa: params.qLimitPa,
    throttleMin: params.throttleMin,
    tBucketEndS: params.tBucketEndS,
  });
  const scen: ScenarioSpec = {
    id: 'FULL_LOOP_2D_ASCENT',
    title: 'Full Loop 2d Ascent',
    initial: { latDeg: 28.608389, lonDeg: -80.604333, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
    flags: { ...flags },
    propulsionMode: 'steady_only',
    dtInternalS: 0.02,
    prngSeed: 2026,
  };
  kernel.setWindField(
    withWind
      ? {
          meanSurfaceMS: 3.5,
          directionDeg: 0,
          shearExponent: 0.143,
          drydenSigmaMS: 1.0,
          drydenScaleLengthM: 200,
          seed: 2026,
          gustPeakMS: 6.0,
          gustStartS: 48.0,
          gustDurationS: 6.0,
          gustDirectionDeg: 0,
        }
      : null,
  );
  let view = kernel.reset(vehicle, scen, ctrl, propTable);
  let maxQPa = 0;
  let maxAlphaDeg = 0;
  let maxBetaDeg = 0;
  let hasNaN = false;

  const dtFrame = 0.2;
  const nSteps = Math.round(tEndS / dtFrame);
  for (let i = 0; i < nSteps; i += 1) {
    view = kernel.step_frame(dtFrame);
    const alt = view.diag[DIAG_INDEX.ALT_M]!;
    const qDyn = view.diag[DIAG_INDEX.Q_DYN_PA]!;
    const alphaDeg = Math.abs(view.diag[DIAG_INDEX.ALPHA_RAD]! * RAD_TO_DEG);
    const betaDeg = Math.abs(view.diag[DIAG_INDEX.BETA_PITCH_RAD]! * RAD_TO_DEG);
    if (!Number.isFinite(alt) || !Number.isFinite(qDyn) || !Number.isFinite(alphaDeg)) {
      hasNaN = true;
      break;
    }
    if (qDyn > maxQPa) maxQPa = qDyn;
    if (view.t > 5 && qDyn > 5_000 && alphaDeg > maxAlphaDeg) maxAlphaDeg = alphaDeg;
    if (betaDeg > maxBetaDeg) maxBetaDeg = betaDeg;
  }

  return {
    altKm: view.diag[DIAG_INDEX.ALT_M]! / 1000,
    mach: view.diag[DIAG_INDEX.MACH]!,
    maxQKpa: maxQPa / 1000,
    maxAlphaDeg,
    maxBetaDeg,
    hasNaN,
  };
}

/** Exécute la boucle complète 2a -> 2b -> 2c -> 2d -> DAG sur Falcon 9 et Micro-lanceur N2. */
export function runFullLoopVerificationBatch(inputs: {
  falcon9: VehicleSpec;
  propF9: PropulsionTableSpec;
  generique: VehicleSpec;
  propGen: PropulsionTableSpec;
  seedArtifacts: readonly ArtifactNode[];
  /** Retour hypothétique du micro-lanceur (data/vehicles/generique_retour.json) : fiche 83. */
  genericReturn?: FirstStageReturnSpec;
}): FullLoopBatchReport {
  const t0 = Date.now();
  const checks: FullLoopCheckResult[] = [];
  const defaultAscIds = ASCENT_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
  const defaultLandIds = LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
  const allLandIds = LANDING_CALIBRATION_SCENARIOS.map((s) => s.id);

  // --- CHECK 1 : Falcon 9 2a/2b -> 2c Décollage (nominal 4/4 + couplage 2b + batch carto) ---
  const f9EvalNom = evaluateSelectedAscentScenarios(
    inputs.falcon9,
    inputs.propF9,
    PRESET_PHYSICS_N3,
    DEFAULT_FALCON9_ASCENT_PARAMS,
    defaultAscIds,
  );
  const f9EvalRigid = evaluateSelectedAscentScenarios(
    inputs.falcon9,
    inputs.propF9,
    { ...PRESET_PHYSICS_N3, flexBending3D: false, imuModalSlope: false },
    DEFAULT_FALCON9_ASCENT_PARAMS,
    ['asc-maxq-gust-15'],
  );
  const f9BatchAsc = runAscentCalibrationBatch(
    inputs.falcon9,
    'veh-falcon9-b5',
    inputs.propF9,
    PRESET_PHYSICS_N3,
    DEFAULT_FALCON9_ASCENT_PARAMS,
    defaultAscIds,
    'study-f9-mission-complete',
  );
  const f9CalibParams = f9BatchAsc.paramNode.params as AscentRegulatorParams;
  const f9EvalCalib = evaluateSelectedAscentScenarios(
    inputs.falcon9,
    inputs.propF9,
    PRESET_PHYSICS_N3,
    f9CalibParams,
    defaultAscIds,
  );
  const f9FlexImpactDb = Math.abs(f9EvalRigid.spectrum.margins.hfgmDb - f9EvalNom.spectrum.margins.hfgmDb);
  const c1Ok =
    Math.abs(f9EvalNom.flexParams.freqModesHz[0] - 2.15) < 0.05 &&
    f9EvalNom.passCount === defaultAscIds.length &&
    f9EvalCalib.passCount === defaultAscIds.length &&
    f9FlexImpactDb > 0.2 &&
    Boolean(f9CalibParams.gainScheduleEnabled) &&
    (f9CalibParams.gainSchedule?.length ?? 0) === 4;
  checks.push({
    id: 'F9_2C_ASCENT',
    title: tr(`Falcon 9 : 2a/2b → 2c Décollage (${defaultAscIds.length}/${defaultAscIds.length} nominaux, couplage 2b & batch cartographie)`, `Falcon 9: 2a/2b → 2c Liftoff (${defaultAscIds.length}/${defaultAscIds.length} nominal, 2b coupling & map batch)`),
    passed: c1Ok,
    summary: `nom=${f9EvalNom.passCount}/${defaultAscIds.length}, batch=${f9EvalCalib.passCount}/${defaultAscIds.length} (kp=${f9BatchAsc.bestKp}, kd=${f9BatchAsc.bestKd}), f1=${f9EvalNom.flexParams.freqModesHz[0].toFixed(2)}Hz, ΔHFGM_2b=${f9FlexImpactDb.toFixed(1)}dB`,
    details: {
      nomPass: f9EvalNom.passCount,
      batchPass: f9EvalCalib.passCount,
      f1Hz: Number(f9EvalNom.flexParams.freqModesHz[0].toFixed(2)),
      deltaHfgmDb: Number(f9FlexImpactDb.toFixed(2)),
    },
  });

  // --- CHECK 2 : Falcon 9 2c -> 2d Ascension 6-DOF (Cartographie 4 pts + Vent 2b) ---
  const f9FlightCartoWind = runAscent2dFlight(inputs.falcon9, inputs.propF9, PRESET_PHYSICS_N3, f9CalibParams, 162, true);
  const f9FlightNoWind = runAscent2dFlight(
    inputs.falcon9,
    inputs.propF9,
    { ...PRESET_PHYSICS_N3, windAndDryden: false },
    f9CalibParams,
    162,
    false,
  );
  const f9FlightNoCarto = runAscent2dFlight(
    inputs.falcon9,
    inputs.propF9,
    PRESET_PHYSICS_N3,
    { ...f9CalibParams, gainScheduleEnabled: false },
    162,
    true,
  );
  const windDeltaAlphaDeg = Math.abs(f9FlightCartoWind.maxAlphaDeg - f9FlightNoWind.maxAlphaDeg);
  const cartoDeltaBetaDeg = Math.abs(f9FlightCartoWind.maxBetaDeg - f9FlightNoCarto.maxBetaDeg);
  const c2Ok =
    !f9FlightCartoWind.hasNaN &&
    f9FlightCartoWind.altKm > 75 &&
    f9FlightCartoWind.altKm < 140 &&
    // Seuil 8,5 → 6,0 le 12/12/2026 : à 121 km (MECO) la vitesse du son valait 274 m/s avec l'ancien prolongement isotherme de l'atmosphère ;
    // avec le tableau US76 (T cinétique ≈ 370 K à 121 km, fiche 45) elle vaut ≈ 390 m/s, d'où un Mach de 6,7 pour la même vitesse. Mach sans sens physique précis à cette altitude.
    f9FlightCartoWind.mach > 6.0 &&
    f9FlightCartoWind.maxQKpa >= 20 &&
    f9FlightCartoWind.maxQKpa <= 45 &&
    f9FlightCartoWind.maxAlphaDeg < 12 &&
    (windDeltaAlphaDeg > 0.2 || Math.abs(f9FlightCartoWind.altKm - f9FlightNoWind.altKm) * 1000 > 5) &&
    (cartoDeltaBetaDeg > 0.005 || Math.abs(f9FlightCartoWind.altKm - f9FlightNoCarto.altKm) > 0.001);
  checks.push({
    id: 'F9_2D_ASCENT',
    title: tr('Falcon 9 : 2c → 2d Ascension 6-DOF MECO (Carto 4 pts + Vent 2b actifs)', 'Falcon 9: 2c → 2d 6-DOF ascent to MECO (4-pt map + 2b wind active)'),
    passed: c2Ok,
    summary: `MECO h=${f9FlightCartoWind.altKm.toFixed(1)}km M=${f9FlightCartoWind.mach.toFixed(2)} MaxQ=${f9FlightCartoWind.maxQKpa.toFixed(1)}kPa |α|=${f9FlightCartoWind.maxAlphaDeg.toFixed(2)}° | Δα_vent=${windDeltaAlphaDeg.toFixed(2)}°`,
    details: {
      altKm: Number(f9FlightCartoWind.altKm.toFixed(2)),
      mach: Number(f9FlightCartoWind.mach.toFixed(2)),
      maxQKpa: Number(f9FlightCartoWind.maxQKpa.toFixed(1)),
      windDeltaAlphaDeg: Number(windDeltaAlphaDeg.toFixed(2)),
    },
  });

  // --- CHECK 3 : Falcon 9 Retour 2b -> 2c (6/6 + batch 3 lois) -> 2d (Retour 180° + Hoverslam) ---
  const retSpec = inputs.falcon9.firstStageReturn!;
  const f9LandAll6 = evaluateSelectedLandingScenarios(
    retSpec,
    DEFAULT_RETURN_PHYSICS_FLAGS,
    DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
    allLandIds,
  );
  const f9LandAll6Pass = f9LandAll6.filter((r) => r.status === 'pass').length;
  const f9BatchLand = runLandingCalibrationBatch(
    retSpec,
    DEFAULT_RETURN_PHYSICS_FLAGS,
    DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
    defaultLandIds,
    'study-f9-mission-complete',
  );
  const winLandParams = f9BatchLand.paramNode.params!;
  const winLaw = createLandingGuidanceFromParams(
    winLandParams.domain === 'landing' ? winLandParams : DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  );
  const nomRef = computeNominalReturnReference(retSpec);
  const full2d = simulateFullReturn(
    retSpec,
    winLaw,
    {
      windHorizontalMS: 8,
      recordFullTrace: true,
      traceStride: 40,
      enableRetroScreening: DEFAULT_RETURN_PHYSICS_FLAGS.enableRetroScreening,
      enableGridFinTransonicLoss: DEFAULT_RETURN_PHYSICS_FLAGS.enableGridFinTransonicLoss,
      enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator,
    },
    nomRef,
  );
  const fullNoRetro = simulateFullReturn(
    retSpec,
    winLaw,
    {
      windHorizontalMS: 8,
      enableRetroScreening: false,
      enableGridFinTransonicLoss: DEFAULT_RETURN_PHYSICS_FLAGS.enableGridFinTransonicLoss,
      enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator,
    },
    nomRef,
  );
  const hover2d = simulateLandingBurn(retSpec, winLaw, {
    x0M: 150,
    windHorizontalMS: 10,
    massErrorFrac: 0.0,
    enableMassEstimator: true,
  });
  const hoverMassEstOn = simulateLandingBurn(retSpec, winLaw, {
    x0M: 100,
    windHorizontalMS: 0,
    massErrorFrac: 0.1,
    enableMassEstimator: true,
  });
  const hoverMassEstOff = simulateLandingBurn(retSpec, winLaw, {
    x0M: 100,
    windHorizontalMS: 0,
    massErrorFrac: 0.1,
    enableMassEstimator: false,
  });
  const retroDeltaPropKg = Math.abs(full2d.propellantUsedKg - fullNoRetro.propellantUsedKg);
  const estDeltaV = Math.abs(hoverMassEstOn.vContactMS - hoverMassEstOff.vContactMS) + Math.abs(hoverMassEstOn.xContactM - hoverMassEstOff.xContactM);
  const c3Ok =
    f9LandAll6Pass === 6 &&
    full2d.outcome === 'pose' &&
    Math.abs(full2d.xContactM) < 15 &&
    hover2d.outcome === 'pose' &&
    hoverMassEstOn.outcome === 'pose' &&
    retroDeltaPropKg > 25 &&
    estDeltaV > 0.01;
  checks.push({
    id: 'F9_2C_2D_RETURN',
    title: tr('Falcon 9 Retour : 2c (6/6 + batch 3 lois) → 2d (Retour 180° + Hoverslam + couplage 2b)', 'Falcon 9 Return: 2c (6/6 + 3-law batch) → 2d (180° return + Hoverslam + 2b coupling)'),
    passed: c3Ok,
    summary: tr(`scénarios=${f9LandAll6Pass}/6, gagnant=${f9BatchLand.bestLaw}, Retour180=${full2d.outcome}(x=${full2d.xContactM.toFixed(1)}m), Hover=${hover2d.outcome}(x=${hover2d.xContactM.toFixed(1)}m), Δrétro=${retroDeltaPropKg.toFixed(0)}kg`, `scenarios=${f9LandAll6Pass}/6, winner=${f9BatchLand.bestLaw}, Return180=${full2d.outcome}(x=${full2d.xContactM.toFixed(1)}m), Hover=${hover2d.outcome}(x=${hover2d.xContactM.toFixed(1)}m), Δretro=${retroDeltaPropKg.toFixed(0)}kg`),
    details: {
      scenariosPass: f9LandAll6Pass,
      bestLaw: f9BatchLand.bestLaw,
      fullOutcome: full2d.outcome,
      hoverOutcome: hover2d.outcome,
      retroDeltaPropKg: Math.round(retroDeltaPropKg),
    },
  });

  // --- CHECK 4 : Micro-lanceur N2 2a/2b -> 2c (4/4 + batch) -> 2d Ascension 6-DOF 120 s ---
  const genEvalNom = evaluateSelectedAscentScenarios(
    inputs.generique,
    inputs.propGen,
    PRESET_PHYSICS_N3,
    DEFAULT_GENERIQUE_ASCENT_PARAMS,
    defaultAscIds,
  );
  const genBatchAsc = runAscentCalibrationBatch(
    inputs.generique,
    'veh-generique-n2',
    inputs.propGen,
    PRESET_PHYSICS_N3,
    DEFAULT_GENERIQUE_ASCENT_PARAMS,
    defaultAscIds,
    'study-generique-maxq-d1',
  );
  const genCalibParams = genBatchAsc.paramNode.params as AscentRegulatorParams;
  const genEvalCalib = evaluateSelectedAscentScenarios(
    inputs.generique,
    inputs.propGen,
    PRESET_PHYSICS_N3,
    genCalibParams,
    defaultAscIds,
  );
  const genFlight = runAscent2dFlight(inputs.generique, inputs.propGen, PRESET_PHYSICS_N3, genCalibParams, 120, true);
  const c4Ok =
    Math.abs(genEvalNom.flexParams.freqModesHz[0] - 3.6) < 0.05 &&
    genEvalNom.passCount === defaultAscIds.length &&
    genEvalCalib.passCount === defaultAscIds.length &&
    !genFlight.hasNaN &&
    genFlight.altKm > 30 &&
    genFlight.maxQKpa >= 18 &&
    genFlight.maxQKpa <= 45;
  checks.push({
    id: 'GEN_N2_FULL_LOOP',
    title: tr(`Micro-lanceur N2 : 2a/2b → 2c (${defaultAscIds.length}/${defaultAscIds.length} + batch carto) → 2d Ascension 6-DOF 120 s`, `Micro-launcher N2: 2a/2b → 2c (${defaultAscIds.length}/${defaultAscIds.length} + map batch) → 2d 6-DOF ascent 120 s`),
    passed: c4Ok,
    summary: `f1=${genEvalNom.flexParams.freqModesHz[0].toFixed(2)}Hz, nom=${genEvalNom.passCount}/${defaultAscIds.length}, batch=${genEvalCalib.passCount}/${defaultAscIds.length}, vol120s h=${genFlight.altKm.toFixed(1)}km MaxQ=${genFlight.maxQKpa.toFixed(1)}kPa`,
    details: {
      f1Hz: Number(genEvalNom.flexParams.freqModesHz[0].toFixed(2)),
      nomPass: genEvalNom.passCount,
      batchPass: genEvalCalib.passCount,
      altKm: Number(genFlight.altKm.toFixed(2)),
      maxQKpa: Number(genFlight.maxQKpa.toFixed(1)),
    },
  });

  // --- CHECK 4 bis : retour du micro-lanceur (hypothèses déclarées, fiche 83) ---
  if (inputs.genericReturn) {
    const gr = simulateFullReturn(inputs.genericReturn, createLandingGuidanceFromParams(DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS), {});
    const lim = inputs.genericReturn.landingLimits;
    checks.push({
      id: 'GEN_N2_RETURN',
      title: tr('Micro-lanceur : retour propulsif quasi vertical (hypothèses déclarées) → pose par hoverslam', 'Micro-launcher: nearly vertical propulsive return (declared assumptions) → hoverslam landing'),
      passed: gr.outcome === 'pose' && Math.abs(gr.vContactMS) <= lim.vContactMaxMS && Math.abs(gr.vxContactMS) <= lim.vLatMaxMS,
      summary: tr(`${gr.outcome} v=${gr.vContactMS.toFixed(2)} m/s, vlat=${gr.vxContactMS.toFixed(2)} m/s, x=${gr.xContactM.toFixed(1)} m, allumage à ${gr.ignitionAltM?.toFixed(0)} m, ergols restants ${gr.propellantRemainingKg.toFixed(0)} kg`, `${gr.outcome} v=${gr.vContactMS.toFixed(2)} m/s, vlat=${gr.vxContactMS.toFixed(2)} m/s, x=${gr.xContactM.toFixed(1)} m, ignition at ${gr.ignitionAltM?.toFixed(0)} m, propellant remaining ${gr.propellantRemainingKg.toFixed(0)} kg`),
      details: { outcome: gr.outcome, vContactMS: Number(gr.vContactMS.toFixed(2)), vLatMS: Number(gr.vxContactMS.toFixed(2)), xM: Number(gr.xContactM.toFixed(1)) },
    });
  }

  // --- CHECK 5 : Cycle de vie complet (Transposition Fork + Runs + Intégrité DAG) ---
  const zeroRetFlags: ReturnPhysicsFlags = {
    enableRetroScreening: false,
    enableGridFinTransonicLoss: false,
    enableMassEstimator: false,
  };
  const forkedStudy = createStudyCaseArtifact({
    label: tr('Transposition F9 → Micro-N2 (E2E batch)', 'F9 → Micro-N2 transposition (E2E batch)'),
    parentStudyId: 'study-f9-mission-complete',
    createdBy: 'cli',
    status: 'verified',
    study: {
      vehicleId: 'veh-generique-n2',
      description: 'Test bout-en-bout transposition fork',
      physicsFlags: { ...PRESET_PHYSICS_N3 },
      returnPhysicsFlags: zeroRetFlags,
      defaultAscentParamId: genBatchAsc.paramNode.id,
    },
  });
  const runF9Asc = createSimRunArtifact(
    f9BatchAsc.paramNode.id,
    'veh-falcon9-b5',
    'Run E2E F9 Ascension',
    { mode: 'ascent', carto: true },
    { altKm: Number(f9FlightCartoWind.altKm.toFixed(2)) },
    'pass',
    'study-f9-mission-complete',
  );
  const runF9Ret = createSimRunArtifact(
    f9BatchLand.paramNode.id,
    'veh-falcon9-b5',
    'Run E2E F9 Retour 180°',
    { mode: 'full_return' },
    { outcome: full2d.outcome, xContactM: Number(full2d.xContactM.toFixed(2)) },
    full2d.outcome === 'pose' ? 'pass' : 'fail',
    'study-f9-mission-complete',
  );
  const runGenAsc = createSimRunArtifact(
    genBatchAsc.paramNode.id,
    'veh-generique-n2',
    'Run E2E N2 Ascension',
    { mode: 'ascent', carto: true },
    { altKm: Number(genFlight.altKm.toFixed(2)) },
    'pass',
    forkedStudy.id,
  );

  const allNodes: ArtifactNode[] = [
    ...inputs.seedArtifacts,
    forkedStudy,
    f9BatchAsc.batchNode,
    f9BatchAsc.paramNode,
    f9BatchLand.batchNode,
    f9BatchLand.paramNode,
    genBatchAsc.batchNode,
    genBatchAsc.paramNode,
    runF9Asc,
    runF9Ret,
    runGenAsc,
  ];
  const dag = validateArtifactGraph(allNodes);
  const depthMonotonic =
    (dag.depths[runF9Asc.id] ?? 0) > (dag.depths[f9BatchAsc.paramNode.id] ?? 0) &&
    (dag.depths[f9BatchAsc.paramNode.id] ?? 0) > (dag.depths[f9BatchAsc.batchNode.id] ?? 0) &&
    (dag.depths[runGenAsc.id] ?? 0) > (dag.depths[forkedStudy.id] ?? 0);
  const c5Ok = dag.ok && dag.issues.length === 0 && depthMonotonic;
  checks.push({
    id: 'LIFECYCLE_DAG_INTEGRITY',
    title: tr('Cycle de vie complet : Fork + Batchs + ParamSets + Runs → Graphe DAG', 'Full lifecycle: Fork + Batches + ParamSets + Runs → DAG graph'),
    passed: c5Ok,
    summary: tr(`DAG ${dag.ok ? 'VALIDE' : 'INVALIDE'} (${dag.nodeCount} nœuds, ${dag.edgeCount} liens, ${dag.issues.length} erreur)`, `DAG ${dag.ok ? 'VALID' : 'INVALID'} (${dag.nodeCount} nodes, ${dag.edgeCount} links, ${dag.issues.length} error)`),
    details: {
      nodes: dag.nodeCount,
      edges: dag.edgeCount,
      issues: dag.issues.length,
      depthMonotonic,
    },
  });

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    passed: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    elapsedMs: Date.now() - t0,
    checks,
  };
}
