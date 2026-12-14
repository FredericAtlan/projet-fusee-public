import {
  DIAG_INDEX,
  type AscentRegulatorParams,
  type FirstStageReturnSpec,
  type LandingRegulatorParams,
  type PhysicsFlags,
  type PropulsionTableSpec,
  type ReturnPhysicsFlags,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  RocketKernel,
  SeededPrng,
  simulateLandingBurn,
  type ClosedLoopGustGains,
  type EmaParams,
  type FlexibleVehicleParams,
} from '@projetfusee/kernel';
import {
  GravityTurnController,
  NeuralAscentController,
  buildSeededAscentMlpSpec,
  createLandingGuidanceFromParams,
} from '@projetfusee/gnc';
import { evaluateExactMargins17 } from './margins.js';

/**
 * Échantillonnage par hypercube latin (LHS) déterministe dans [0, 1)^dims.
 */
export function latinHypercubeSample(nSamples: number, dims: number, seed = 2026): number[][] {
  const prng = new SeededPrng(seed);
  const cols: number[][] = [];
  for (let d = 0; d < dims; d += 1) {
    const perm = Array.from({ length: nSamples }, (_, i) => i);
    for (let i = nSamples - 1; i > 0; i -= 1) {
      const j = Math.floor(prng.nextUniform() * (i + 1));
      const tmp = perm[i]!;
      perm[i] = perm[j]!;
      perm[j] = tmp;
    }
    cols.push(perm.map((idx) => (idx + prng.nextUniform()) / nSamples));
  }
  return Array.from({ length: nSamples }, (_, i) =>
    Array.from({ length: dims }, (_, d) => cols[d]![i]!),
  );
}

export interface MonteCarloFlexSummary {
  readonly nSamples: number;
  readonly nCompliant: number;
  readonly complianceRate: number;
  readonly minLfgmDb: number;
  readonly minHfgmDb: number;
  readonly minPhaseMarginDeg: number;
  readonly minDelayMarginMs: number;
  readonly worstClosedLoopRe: number;
}

/**
 * Campagne Monte Carlo LHS headless dispersant :
 * - f1 dans [0.80, 1.20] (±20 %)
 * - psi_imu dans [0.75, 1.25] (±25 %)
 * - préfacteur de Miles dans [1.34, 3.97] (= 2.23 × [0.60 ; 1.78], dispersion résiduelle des 81 mesures de SP-106 tableau 4.1 autour du préfacteur recalé 2.23 ; fiche 51)
 */
export function runMonteCarloFlexMargins(
  baseFlex: FlexibleVehicleParams,
  gains: ClosedLoopGustGains,
  opts: {
    nSamples?: number;
    seed?: number;
    distributedAeroFlex?: boolean;
    emaParams?: EmaParams;
    notchTracking?: { errFrac: number };
  } = {},
): MonteCarloFlexSummary {
  const nSamples = opts.nSamples ?? 24;
  const seed = opts.seed ?? 2026;
  return evaluateFlexSamples(baseFlex, gains, latinHypercubeSample(nSamples, opts.notchTracking ? 4 : 3, seed), opts);
}

/** Les 8 coins du domaine de dispersion (f₁ ±20 %, ψ ±25 %, Miles 1,34 / 3,97) : borne basse que l'hypercube latin ne donne pas (fiche 74). */
export function runMonteCarloFlexCorners(
  baseFlex: FlexibleVehicleParams,
  gains: ClosedLoopGustGains,
  opts: { distributedAeroFlex?: boolean; emaParams?: EmaParams; notchTracking?: { errFrac: number } } = {},
): MonteCarloFlexSummary {
  const corners: number[][] = [];
  const nc = opts.notchTracking && opts.notchTracking.errFrac > 0 ? 16 : 8;
  for (let k = 0; k < nc; k += 1) corners.push([k & 1, (k >> 1) & 1, (k >> 2) & 1, (k >> 3) & 1]);
  return evaluateFlexSamples(baseFlex, gains, corners, opts);
}

function evaluateFlexSamples(
  baseFlex: FlexibleVehicleParams,
  gains: ClosedLoopGustGains,
  samples: readonly (readonly number[])[],
  opts: { distributedAeroFlex?: boolean; emaParams?: EmaParams; notchTracking?: { errFrac: number } },
): MonteCarloFlexSummary {
  const nSamples = samples.length;
  const ema = new EmaActuator5thOrder(opts.emaParams ?? DEFAULT_EMA_PARAMS);

  let nCompliant = 0;
  let minLfgm = Infinity;
  let minHfgm = Infinity;
  let minPm = Infinity;
  let minDm = Infinity;
  let worstRe = -Infinity;

  for (const [uF1, uPsi, uMiles, uErr] of samples) {
    const f1Scale = 0.8 + 0.4 * uF1!;
    const psiScale = 0.75 + 0.5 * uPsi!;
    const milesPref = 1.34 + 2.63 * uMiles!;

    const dispParams: FlexibleVehicleParams = {
      ...baseFlex,
      freqModesHz: [baseFlex.freqModesHz[0] * f1Scale, baseFlex.freqModesHz[1]],
      psiImu: [baseFlex.psiImu[0] * psiScale, baseFlex.psiImu[1] * psiScale],
      milesPrefactor: milesPref,
    };
    const rocket = new CoupledFlexibleRocket(dispParams, {
      aeroEnabled: true,
      dampingEnabled: true,
      sloshEnabled: true,
      distributedAeroFlex: opts.distributedAeroFlex ?? false,
    });
    const f1True = baseFlex.freqModesHz[0] * f1Scale;
    const gSample: ClosedLoopGustGains = opts.notchTracking
      ? { ...gains, notchF0Hz: f1True * (1.0 + (2.0 * (uErr ?? 0.5) - 1.0) * opts.notchTracking.errFrac) }
      : gains;
    const m = evaluateExactMargins17(rocket, ema, gSample, true);
    if (m.lfgmDb < minLfgm) minLfgm = m.lfgmDb;
    if (m.hfgmDb < minHfgm) minHfgm = m.hfgmDb;
    if (m.phaseMarginDeg < minPm) minPm = m.phaseMarginDeg;
    if (m.delayMarginMs < minDm) minDm = m.delayMarginMs;
    if (m.maxClosedLoopRe > worstRe) worstRe = m.maxClosedLoopRe;

    const ok =
      m.stable &&
      m.lfgmDb >= 6.0 &&
      m.hfgmDb >= 6.0 &&
      m.phaseMarginDeg >= 30.0 &&
      m.delayMarginMs >= 100.0 &&
      m.maxClosedLoopRe < -0.01;
    if (ok) nCompliant += 1;
  }

  return {
    nSamples,
    nCompliant,
    complianceRate: nCompliant / Math.max(nSamples, 1),
    minLfgmDb: minLfgm,
    minHfgmDb: minHfgm,
    minPhaseMarginDeg: minPm,
    minDelayMarginMs: minDm,
    worstClosedLoopRe: worstRe,
  };
}

export interface MonteCarlo3DPoint {
  readonly eastM: number;
  readonly northM: number;
  readonly altM: number;
}

export interface AscentMonteCarloRun {
  readonly runIndex: number;
  readonly thrustScale: number;
  readonly massScale: number;
  readonly jetPeakMS: number;
  readonly jetDirDeg: number;
  readonly jetAltM: number;
  readonly surfaceWindMS: number;
  readonly surfaceDirDeg: number;
  readonly kickDeltaDeg: number;
  readonly finalAltKm: number;
  readonly finalDownrangeKm: number;
  readonly apogeeKm: number;
  readonly maxQAlphaPaDeg: number;
  readonly dvIdealMS: number;
  readonly points: readonly MonteCarlo3DPoint[];
}

export interface AscentMonteCarlo3DReport {
  readonly nRuns: number;
  readonly seed: number;
  readonly meanApogeeKm: number;
  readonly threeSigmaApogeeKm: number;
  readonly meanFinalAltKm: number;
  readonly threeSigmaFinalAltKm: number;
  readonly meanDownrangeKm: number;
  readonly threeSigmaDownrangeKm: number;
  readonly worstMaxQAlphaPaDeg: number;
  readonly runs: readonly AscentMonteCarloRun[];
}

function meanAndSigma(values: readonly number[]): { mean: number; sigma: number } {
  if (values.length === 0) return { mean: 0, sigma: 0 };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  // écart-type d'échantillon (division par n − 1) : la division par n sous-estimait de 6,7 % à 8 tirs (fiche 68)
  return { mean, sigma: Math.sqrt(sq / Math.max(values.length - 1, 1)) };
}

/**
 * Pack C : Faisceau Monte Carlo 3D dispersé sur l'ascension (100 % headless, LHS déterministe).
 * Disperse poussée (±2 %), masse (±1.2 %), Jet-Stream d'altitude (12–42 m/s, azimut 55–125°)
 * et bascule de pitchover (±0.45°).
 */
export function runAscentMonteCarlo3D(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  baseFlags: PhysicsFlags,
  params: AscentRegulatorParams,
  opts: {
    nRuns?: number;
    seed?: number;
    tEndS?: number;
    dtSampleS?: number;
    dtInternalS?: number;
  } = {},
): AscentMonteCarlo3DReport {
  const nRuns = Math.max(4, opts.nRuns ?? 16);
  const seed = opts.seed ?? 2026;
  const tEndS = opts.tEndS ?? (vehicle.name.toLowerCase().includes('falcon') ? 140.0 : 105.0);
  const dtSampleS = opts.dtSampleS ?? 2.5;
  const dtInternalS = opts.dtInternalS ?? 0.05;
  const lhs = latinHypercubeSample(nRuns, 8, seed);

  // Pour l'enveloppe macroscopique de trajectoire 3D, on garde CG/CP + Jet-Stream + J2 + Jorgensen
  // tout en évitant le sous-pas modal 4 ms afin de limiter la durée (environ 0,03 s par tir de 100 s sur le Falcon 9, mesuré le 13/12 : fiche 68).
  const envelopeFlags: PhysicsFlags = {
    ...baseFlags,
    atmosphere: true,
    earthRotation: true,
    earthJ2: true,
    windAndDryden: true,
    cgCpMigration: baseFlags.cgCpMigration ?? true,
    flexBending3D: false,
    slosh3D: false,
    emaActuator5thOrder: false,
  };

  const runs: AscentMonteCarloRun[] = [];
  const apogees: number[] = [];
  const finalAlts: number[] = [];
  const downranges: number[] = [];
  let worstQAlpha = 0.0;

  for (let i = 0; i < nRuns; i += 1) {
    // Colonnes 0 à 4 inchangées ; 5 à 7 : vent de surface (vitesse, direction) et altitude du jet, indépendants du jet (fiche 74).
    const [uT, uM, uJet, uDir, uKick, uSurf, uSurfDir, uJetAlt] = lhs[i]!;
    const thrustScale = 0.98 + 0.04 * uT!;
    const massScale = 0.988 + 0.024 * uM!;
    const jetPeakMS = 12.0 + 30.0 * uJet!;
    const jetDirDeg = 55.0 + 70.0 * uDir!;
    const kickDeltaDeg = -0.45 + 0.9 * uKick!;
    const surfaceWindMS = 4.0 + 6.0 * uSurf!;
    const surfaceDirDeg = 55.0 + 70.0 * uSurfDir!;
    const jetAltM = 11_800.0 + 1_200.0 * (uJetAlt! - 0.5);

    const dispVehicle: VehicleSpec = {
      ...vehicle,
      mass: {
        m0Kg: vehicle.mass.m0Kg * massScale,
        mDryKg: vehicle.mass.mDryKg * (0.995 + 0.01 * uM!),
      },
    };
    const dispProp: PropulsionTableSpec = {
      ...propTable,
      steadyState: {
        ...propTable.steadyState,
        thrustSlSsN: propTable.steadyState.thrustSlSsN * thrustScale,
        thrustVacSsN: propTable.steadyState.thrustVacSsN * thrustScale,
      },
      startupTable: {
        ...propTable.startupTable,
        thrustSlN: propTable.startupTable.thrustSlN.map((v) => v * thrustScale),
      },
    };

    const scenario: ScenarioSpec = {
      id: `mc3d-${i}`,
      title: `Monte Carlo 3D #${i + 1}`,
      dtInternalS,
      prngSeed: seed + i * 97,
      propulsionMode: 'steady_only',
      flags: envelopeFlags,
      initial: {
        latDeg: 28.5729,
        lonDeg: -80.649,
        altM: 0.0,
        pitchDeg: 90.0,
        azimuthDeg: 90.0,
      },
    };

    const ctrl =
      params.controlArchitecture === 'neural_mlp'
        ? new NeuralAscentController({
            mlpSpec:
              params.neuralMlp && params.neuralMlp.inputSize === 13 && params.neuralMlp.outputSize === 2
                ? params.neuralMlp
                : buildSeededAscentMlpSpec({
                    kp: params.kp,
                    kd: params.kd,
                    ki: params.ki ?? 0.08,
                    betaMaxDeg: params.betaMaxDeg,
                    notchF0Hz: params.notchF0Hz,
                    notchZetaNum: params.notchZetaNum,
                    notchZetaDen: params.notchZetaDen,
                    throttleMin: params.throttleMin,
                    qBucketStartPa: params.qBucketStartPa,
                    qLimitPa: params.qLimitPa,
                  }),
            betaMaxDeg: params.betaMaxDeg,
            towerHeightM: vehicle.pad.towerHeightM,
            kickDeg: Math.max(0.5, params.kickDeg + kickDeltaDeg),
            kickDurationS: params.kickDurationS,
            azimuthDeg: 90.0,
            throttleMin: params.throttleMin,
            notchF0Hz: params.notchF0Hz,
          })
        : new GravityTurnController({
            kp: params.kp,
            kd: params.kd,
            ki: params.ki ?? 0.0,
            gainScheduleEnabled: params.gainScheduleEnabled,
            gainSchedule: params.gainSchedule,
            stateflowEnabled: params.stateflowEnabled !== false,
            towerHeightM: vehicle.pad.towerHeightM,
            authorityGainScheduling: params.authorityGainScheduling,
            airRelativeGuidance: params.airRelativeGuidance,
            betaMaxDeg: params.betaMaxDeg,
            tKickS: params.tKickS,
            kickDeg: Math.max(0.5, params.kickDeg + kickDeltaDeg),
            kickDurationS: params.kickDurationS,
            azimuthDeg: 90.0,
            qBucketStartPa: params.qBucketStartPa,
            qLimitPa: params.qLimitPa,
            throttleMin: params.throttleMin,
            tBucketEndS: params.tBucketEndS,
          });

    const kernel = new RocketKernel();
    kernel.setWindField({
      meanSurfaceMS: surfaceWindMS,
      directionDeg: surfaceDirDeg,
      drydenSigmaMS: 1.8,
      seed: seed + i * 31,
      jetStreamPeakMS: jetPeakMS,
      jetStreamAltM: jetAltM,
      jetStreamWidthM: 3_200.0,
      jetStreamDirDeg: jetDirDeg,
      jetStreamVeerDegPerKm: 4.5,
    });

    const points: MonteCarlo3DPoint[] = [];
    let view = kernel.reset(dispVehicle, scenario, ctrl, dispProp);
    points.push({ eastM: 0, northM: 0, altM: 0 });

    let maxQAlpha = 0.0;
    const nSteps = Math.ceil(tEndS / dtSampleS);
    for (let s = 0; s < nSteps; s += 1) {
      view = kernel.step_frame(dtSampleS);
      const qa = Math.abs(view.diag[DIAG_INDEX.Q_ALPHA_PA_DEG]!);
      if (qa > maxQAlpha) maxQAlpha = qa;
      points.push({
        eastM: view.diag[DIAG_INDEX.LOCAL_EAST_M]!,
        northM: view.diag[DIAG_INDEX.CROSSRANGE_M]!,
        altM: Math.max(0, view.diag[DIAG_INDEX.ALT_M]!),
      });
    }

    const finalAltKm = view.diag[DIAG_INDEX.ALT_M]! * 1e-3;
    const finalDownrangeKm = view.diag[DIAG_INDEX.DOWNRANGE_M]! * 1e-3;
    const apogeeKm = view.diag[DIAG_INDEX.APOGEE_KM]!;
    const dvIdealMS = view.diag[DIAG_INDEX.DV_IDEAL_M_S]!;

    apogees.push(apogeeKm);
    finalAlts.push(finalAltKm);
    downranges.push(finalDownrangeKm);
    if (maxQAlpha > worstQAlpha) worstQAlpha = maxQAlpha;

    runs.push({
      runIndex: i,
      thrustScale,
      massScale,
      jetPeakMS,
      jetDirDeg,
      jetAltM,
      surfaceWindMS,
      surfaceDirDeg,
      kickDeltaDeg,
      finalAltKm,
      finalDownrangeKm,
      apogeeKm,
      maxQAlphaPaDeg: maxQAlpha,
      dvIdealMS,
      points,
    });
  }

  const apoStat = meanAndSigma(apogees);
  const altStat = meanAndSigma(finalAlts);
  const drStat = meanAndSigma(downranges);

  return {
    nRuns,
    seed,
    meanApogeeKm: apoStat.mean,
    threeSigmaApogeeKm: 3.0 * apoStat.sigma,
    meanFinalAltKm: altStat.mean,
    threeSigmaFinalAltKm: 3.0 * altStat.sigma,
    meanDownrangeKm: drStat.mean,
    threeSigmaDownrangeKm: 3.0 * drStat.sigma,
    worstMaxQAlphaPaDeg: worstQAlpha,
    runs,
  };
}

export interface BargeLandingMcPoint {
  readonly runIndex: number;
  readonly xContactM: number;
  readonly vContactMS: number;
  readonly tiltContactDeg: number;
  readonly success: boolean;
}

export interface BargeLandingMonteCarloReport {
  readonly nRuns: number;
  readonly seed: number;
  readonly bargeHalfWidthM: number;
  readonly meanXM: number;
  readonly threeSigmaXM: number;
  readonly successCount: number;
  readonly successRate: number;
  readonly points: readonly BargeLandingMcPoint[];
}

/**
 * Pack C : Dispersion Monte Carlo LHS d'atterrissage sur barge ASDS (erreur latérale + vent + masse).
 */
export function runLandingMonteCarloBarge(
  spec: FirstStageReturnSpec,
  retFlags: ReturnPhysicsFlags,
  landParams: LandingRegulatorParams,
  opts: { nRuns?: number; seed?: number } = {},
): BargeLandingMonteCarloReport {
  const nRuns = Math.max(6, opts.nRuns ?? 20);
  const seed = opts.seed ?? 2026;
  const lhs = latinHypercubeSample(nRuns, 3, seed);
  const points: BargeLandingMcPoint[] = [];
  const xs: number[] = [];
  let ok = 0;

  for (let i = 0; i < nRuns; i += 1) {
    const [uX, uW, uM] = lhs[i]!;
    const x0M = -85.0 + 170.0 * uX!;
    const windMS = -12.0 + 24.0 * uW!;
    const massErr = -0.025 + 0.05 * uM!; // la dispersion de masse ne dépend pas du drapeau (fiche 68)

    const law = createLandingGuidanceFromParams(landParams);

    const res = simulateLandingBurn(spec, law, {
      x0M,
      windHorizontalMS: windMS,
      massErrorFrac: massErr,
      enableMassEstimator: retFlags.enableMassEstimator,
    });
    const success = res.outcome === 'pose';
    if (success) ok += 1;
    xs.push(res.xContactM);
    points.push({
      runIndex: i,
      xContactM: res.xContactM,
      vContactMS: res.vContactMS,
      tiltContactDeg: res.tiltContactDeg,
      success,
    });
  }

  const stat = meanAndSigma(xs);
  return {
    nRuns,
    seed,
    bargeHalfWidthM: spec.landingLimits.bargeHalfWidthM,
    meanXM: stat.mean,
    threeSigmaXM: 3.0 * stat.sigma,
    successCount: ok,
    successRate: ok / Math.max(nRuns, 1),
    points,
  };
}
