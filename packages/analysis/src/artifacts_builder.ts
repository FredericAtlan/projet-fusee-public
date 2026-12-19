import { tr } from '@projetfusee/specs';
import {
  DEFAULT_N1_FLAGS,
  type ArtifactNode,
  type ArtifactProvenance,
  type ArtifactStatus,
  type AscentRegulatorParams,
  type FirstStageReturnSpec,
  type LandingRegulatorParams,
  type PhysicsFlags,
  type RegulatorParamPayload,
  type ReturnPhysicsFlags,
  type StudyCasePayload,
} from '@projetfusee/specs';
import type { FlexibleVehicleParams } from '@projetfusee/kernel';
import {
  runFalcon9LandingGridBatch,
  runGainSweepBatch,
  type Falcon9LandingGridConfig,
  type GainSweepConfig,
} from './batch.js';

export const PRESET_PHYSICS_N1: PhysicsFlags = {
  ...DEFAULT_N1_FLAGS,
  transonicDragBump: true,
};

export const PRESET_PHYSICS_N2: PhysicsFlags = {
  ...DEFAULT_N1_FLAGS,
  transonicDragBump: true,
  windAndDryden: true,
  padHoldDown: true,
  slosh3D: true,
  flexBending3D: true,
  emaActuator5thOrder: true,
  imuModalSlope: true,
};

export const PRESET_PHYSICS_N3: PhysicsFlags = {
  ...PRESET_PHYSICS_N2,
  distributedAeroFlex: true,
  tailWagsDog: true,
  cgCpMigration: true,
};

export const DEFAULT_RETURN_PHYSICS_FLAGS: ReturnPhysicsFlags = {
  enableRetroScreening: true,
  enableGridFinTransonicLoss: true,
  enableMassEstimator: true,
};

export const DEFAULT_GENERIQUE_ASCENT_PARAMS: AscentRegulatorParams = {
  domain: 'ascent',
  kp: 1.3,
  kd: 0.65,
  ki: 0.06,
  betaMaxDeg: 6.0,
  tKickS: 8.0,
  kickDeg: 8.0,
  kickDurationS: 6.0,
  qBucketStartPa: 20_000.0,
  qLimitPa: 30_000.0,
  throttleMin: 0.6,
  tBucketEndS: 75.0,
  notchF0Hz: 3.95,
  notchZetaNum: 0.02,
  notchZetaDen: 1.05,
  useNotch: true,
  distributedAeroFlex: true,
  stateflowEnabled: true,
  authorityGainScheduling: true,
  airRelativeGuidance: true,
};

export const DEFAULT_FALCON9_ASCENT_PARAMS: AscentRegulatorParams = {
  domain: 'ascent',
  kp: 3.0,
  kd: 2.5,
  ki: 0.08,
  betaMaxDeg: 6.0,
  tKickS: 12.0,
  kickDeg: 4.5,
  kickDurationS: 10.0,
  qBucketStartPa: 22_000.0,
  qLimitPa: 34_000.0,
  throttleMin: 0.72,
  tBucketEndS: 82.0,
  notchF0Hz: 2.25,
  notchZetaNum: 0.02,
  notchZetaDen: 0.9,
  useNotch: true,
  distributedAeroFlex: true,
  stateflowEnabled: true,
  authorityGainScheduling: true,
};

export const DEFAULT_FALCON9_LANDING_CONVEX_PARAMS: LandingRegulatorParams = {
  domain: 'landing',
  guidanceLaw: 'convex-free-tf',
  corridorFrac: 0.5,
  wLat: 0.5,
  zetaLat: 0.95,
  maxTiltDeg: 32.0,
  gateAltM: 70.0,
  lateralLeadS: 2.2,
  replanPeriodS: 0.2,
};

export const DEFAULT_FALCON9_LANDING_SPRING_PARAMS: LandingRegulatorParams = {
  domain: 'landing',
  guidanceLaw: 'closed-form-spring',
  corridorFrac: 0.5,
  wLat: 0.5,
  zetaLat: 0.95,
  maxTiltDeg: 12.0,
  gateAltM: 100.0,
  lateralLeadS: 2.5,
  replanPeriodS: 0.2,
};

export function makeArtifactId(prefix: string): string {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rand = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, '0');
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Hypothèse (sans source) : rapport d'autorité entre les gains du Falcon 9 et ceux du modèle à 17 états (micro-lanceur)
 * sur lequel tournent le balayage et l'affichage des marges du cockpit.
 */
export const SWEEP_TO_F9_KP_SCALE = 3.75;
export const SWEEP_TO_F9_KD_SCALE = 3.6;

/**
 * Exécute un précalcul batch sur le régulateur Max-Q 17 états et produit deux artefacts liés :
 * 1) `batch_campaign` (cartographie kp × kd)
 * 2) `param_set` calibré enfant pointant sur le batch parent.
 */
export function runPrecomputeAscentBatchArtifacts(
  baseFlex: FlexibleVehicleParams,
  vehicleArtifactId: string,
  config: GainSweepConfig,
  createdBy: ArtifactProvenance['createdBy'] = 'ui_batch',
  customIds?: { batchId?: string; paramId?: string },
): { batchNode: ArtifactNode; paramNode: ArtifactNode } {
  const report = runGainSweepBatch(baseFlex, config);
  const best = report.bestPoint;
  const now = new Date().toISOString();
  const batchId = customIds?.batchId ?? makeArtifactId('batch-maxq');
  const paramId = customIds?.paramId ?? makeArtifactId('param-ascent');

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: config.name,
    status: report.compliantCount > 0 ? 'pass' : report.stableCount > 0 ? 'warn' : 'fail',
    parentIds: [vehicleArtifactId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: now,
      createdBy,
      originNote: tr(`Balayage headless ${config.kpValues.length}×${config.kdValues.length} points (17 états, D1=${config.distributedAeroFlex})`, `Headless sweep ${config.kpValues.length}×${config.kdValues.length} points (17 states, D1=${config.distributedAeroFlex})`),
    },
    metrics: {
      totalPoints: report.totalPoints,
      stableCount: report.stableCount,
      compliantCount: report.compliantCount,
      bestKp: best?.kp ?? 0,
      bestKd: best?.kd ?? 0,
      bestLfgmDb: best ? Number(best.lfgmDb.toFixed(2)) : 0,
      bestHfgmDb: best ? Number(best.hfgmDb.toFixed(2)) : 0,
      bestPmDeg: best ? Number(best.phaseMarginDeg.toFixed(1)) : 0,
      bestDmMs: best ? Number(best.delayMarginMs.toFixed(1)) : 0,
    },
  };

  const recordedKp = best ? Number((best.kp * SWEEP_TO_F9_KP_SCALE).toFixed(2)) : DEFAULT_FALCON9_ASCENT_PARAMS.kp;
  const recordedKd = best ? Number((best.kd * SWEEP_TO_F9_KD_SCALE).toFixed(2)) : DEFAULT_FALCON9_ASCENT_PARAMS.kd;

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: best
      ? tr(`Ascension calibrée (kp=${recordedKp}, kd=${recordedKd})`, `Calibrated ascent (kp=${recordedKp}, kd=${recordedKd})`)
      : tr('Ascension nominale (repli)', 'Nominal ascent (fallback)'),
    status: best?.compliant ? 'verified' : 'warn',
    parentIds: [batchId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: now,
      createdBy,
      originNote: tr(`Synthèse issue du batch ${batchId} : gains du balayage multipliés par ${SWEEP_TO_F9_KP_SCALE} (kp) et ${SWEEP_TO_F9_KD_SCALE} (kd), hypothèse d’échelle ; marges calculées à l’échelle du balayage`, `Synthesis from batch ${batchId}: sweep gains multiplied by ${SWEEP_TO_F9_KP_SCALE} (kp) and ${SWEEP_TO_F9_KD_SCALE} (kd), a scaling assumption; margins computed at sweep scale`),
    },
    metrics: {
      lfgmDb: best ? Number(best.lfgmDb.toFixed(2)) : 0,
      hfgmDb: best ? Number(best.hfgmDb.toFixed(2)) : 0,
      pmDeg: best ? Number(best.phaseMarginDeg.toFixed(1)) : 0,
      dmMs: best ? Number(best.delayMarginMs.toFixed(1)) : 0,
      compliant: best?.compliant ?? false,
      sweepKp: best?.kp ?? 0,
      sweepKd: best?.kd ?? 0,
    },
    params: {
      ...DEFAULT_FALCON9_ASCENT_PARAMS,
      kp: recordedKp,
      kd: recordedKd,
      notchF0Hz: config.notchF0Hz,
      notchZetaNum: config.notchZetaNum,
      notchZetaDen: config.notchZetaDen,
      useNotch: config.useNotch,
      distributedAeroFlex: config.distributedAeroFlex,
    },
  };

  return { batchNode, paramNode };
}

/**
 * Exécute un précalcul batch d'enveloppe d'atterrissage Falcon 9 (x0 × vent × lois)
 * et produit le nœud `batch_campaign` + le meilleur `param_set` d'atterrissage tracé.
 */
export function runPrecomputeLandingBatchArtifacts(
  spec: FirstStageReturnSpec,
  vehicleArtifactId: string,
  config: Falcon9LandingGridConfig,
  createdBy: ArtifactProvenance['createdBy'] = 'ui_batch',
  customIds?: { batchId?: string; paramId?: string },
): { batchNode: ArtifactNode; paramNode: ArtifactNode } {
  const report = runFalcon9LandingGridBatch(spec, config);
  const now = new Date().toISOString();
  const batchId = customIds?.batchId ?? makeArtifactId('batch-f9-land');
  const paramId = customIds?.paramId ?? makeArtifactId('param-landing');

  const ranked = [...report.summaryByLaw].sort((a, b) => b.successRate - a.successRate);
  const best = ranked[0]!;
  const bestLawName = best.guidanceName as LandingRegulatorParams['guidanceLaw'];

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: config.name,
    status: best.successRate >= 0.7 ? 'pass' : 'warn',
    parentIds: [vehicleArtifactId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: now,
      createdBy,
      originNote: tr(`Grille headless ${config.x0ValuesM.length}×${config.windValuesMS.length} × ${config.laws.length} lois (${report.cells.length} vols)`, `Headless grid ${config.x0ValuesM.length}×${config.windValuesMS.length} × ${config.laws.length} laws (${report.cells.length} flights)`),
    },
    metrics: {
      totalFlights: report.cells.length,
      bestLaw: best.guidanceName,
      bestSuccessPct: Math.round(best.successRate * 100),
      bestMeanPropKg: Number.isFinite(best.meanPropellantKg) ? Math.round(best.meanPropellantKg) : 0,
    },
  };

  const baseParams =
    bestLawName === 'closed-form-spring'
      ? DEFAULT_FALCON9_LANDING_SPRING_PARAMS
      : DEFAULT_FALCON9_LANDING_CONVEX_PARAMS;

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: tr(`Atterrissage optimal (${bestLawName}, ${Math.round(best.successRate * 100)}%)`, `Optimal landing (${bestLawName}, ${Math.round(best.successRate * 100)}%)`),
    status: best.successRate >= 0.7 ? 'verified' : 'warn',
    parentIds: [batchId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: now,
      createdBy,
      originNote: tr(`Sélectionné depuis le batch ${batchId}`, `Selected from batch ${batchId}`),
    },
    metrics: {
      guidanceLaw: bestLawName,
      successPct: Math.round(best.successRate * 100),
      meanPropKg: Number.isFinite(best.meanPropellantKg) ? Math.round(best.meanPropellantKg) : 0,
    },
    params: { ...baseParams, guidanceLaw: bestLawName },
  };

  return { batchNode, paramNode };
}

/** Crée une révision fille tracée lorsqu'un utilisateur modifie des paramètres en live et les sauvegarde. */
export function createLiveParamSetArtifact(
  parentNodeId: string,
  vehicleArtifactId: string,
  label: string,
  params: RegulatorParamPayload,
  metrics: Readonly<Record<string, number | string | boolean>>,
  status: ArtifactStatus = 'draft',
): ArtifactNode {
  return {
    schemaVersion: '1.0',
    id: makeArtifactId(params.domain === 'ascent' ? 'param-ascent-live' : 'param-landing-live'),
    kind: 'param_set',
    label,
    status,
    parentIds: [parentNodeId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: new Date().toISOString(),
      createdBy: 'ui_live_edit',
      originNote: tr(`Modification live dérivée de ${parentNodeId}`, `Live edit derived from ${parentNodeId}`),
    },
    metrics,
    params,
  };
}

/** Crée ou duplique un artefact `study_case` (Cas d'étude) lié au véhicule (et au cas parent en cas de fork). */
export function createStudyCaseArtifact(opts: {
  id?: string;
  label: string;
  parentStudyId?: string;
  study: StudyCasePayload;
  createdBy?: ArtifactProvenance['createdBy'];
  status?: ArtifactStatus;
  originNote?: string;
}): ArtifactNode {
  const activeCount = Object.values(opts.study.physicsFlags).filter((v) => v === true).length;
  const parentIds = opts.parentStudyId
    ? [opts.study.vehicleId, opts.parentStudyId]
    : [opts.study.vehicleId];
  return {
    schemaVersion: '1.0',
    id: opts.id ?? makeArtifactId('study'),
    kind: 'study_case',
    label: opts.label,
    status: opts.status ?? 'verified',
    parentIds,
    vehicleId: opts.study.vehicleId,
    provenance: {
      createdAtIso: new Date().toISOString(),
      createdBy: opts.createdBy ?? 'ui_live_edit',
      originNote:
        opts.originNote ??
        (opts.parentStudyId
          ? tr(`Fork tracé depuis le cas d'étude ${opts.parentStudyId}`, `Fork traced from study case ${opts.parentStudyId}`)
          : tr(`Nouveau cas d'étude sur ${opts.study.vehicleId}`, `New study case on ${opts.study.vehicleId}`)),
    },
    metrics: {
      vehicleId: opts.study.vehicleId,
      activePhysics: activeCount,
      d1AeroFlex: opts.study.physicsFlags.distributedAeroFlex,
      retroScreening: opts.study.returnPhysicsFlags.enableRetroScreening,
      gridFinTransonic: opts.study.returnPhysicsFlags.enableGridFinTransonicLoss,
    },
    study: opts.study,
  };
}

/** Crée un artefact `sim_run` relié au jeu de paramètres (et optionnellement au cas d'étude) qui l'a produit. */
export function createSimRunArtifact(
  parentParamSetId: string,
  vehicleArtifactId: string,
  label: string,
  scenario: Readonly<Record<string, number | string | boolean>>,
  metrics: Readonly<Record<string, number | string | boolean>>,
  status: ArtifactStatus,
  studyCaseId?: string,
): ArtifactNode {
  return {
    schemaVersion: '1.0',
    id: makeArtifactId('run'),
    kind: 'sim_run',
    label,
    status,
    parentIds: studyCaseId ? [parentParamSetId, studyCaseId] : [parentParamSetId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso: new Date().toISOString(),
      createdBy: 'ui_run',
      originNote: studyCaseId
        ? tr(`Run exécuté dans ${studyCaseId} avec ${parentParamSetId}`, `Run executed in ${studyCaseId} with ${parentParamSetId}`)
        : tr(`Run exécuté avec le jeu de paramètres ${parentParamSetId}`, `Run executed with parameter set ${parentParamSetId}`),
    },
    scenario,
    metrics,
  };
}

/** Loi d'atterrissage du micro-lanceur (réglée par balayage de 432 combinaisons sur 11 scénarios : porte 20 m, inclinaison 8°, anticipation 0,5 s ; fiches 83 et 88). */
export const DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS: LandingRegulatorParams = {
  domain: 'landing',
  guidanceLaw: 'convex-free-tf',
  corridorFrac: 0.3,
  wLat: 0.5,
  zetaLat: 0.95,
  maxTiltDeg: 8.0,
  gateAltM: 20.0,
  lateralLeadS: 0.5,
  replanPeriodS: 0.2,
};
