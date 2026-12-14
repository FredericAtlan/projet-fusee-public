import { tr } from '@projetfusee/specs';
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  G0,
  STATE_INDEX,
  type FirstStageReturnSpec,
  type LandingGuidanceLaw,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  RocketKernel,
  buildFalcon9AscentPropulsionTable,
  computeNominalReturnReference,
  simulateFullReturn,
  simulateLandingBurn,
  type FullReturnResult,
  type FullReturnScenario,
  type LandingBurnResult,
  type LandingBurnScenario,
} from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';

export interface Falcon9AscentSummary {
  readonly tMecoS: number;
  readonly altitudeM: number;
  readonly speedAirMS: number;
  readonly mach: number;
  readonly maxQPa: number;
  readonly tMaxQS: number;
  readonly massAtMecoKg: number;
  readonly liftoffTwr: number;
  readonly quatNormError: number;
}

/**
 * Exécute l'ascension 6-DOF Falcon 9 Block 5 jusqu'à MECO (t = 162 s) dans RocketKernel
 * à partir de data/vehicles/falcon9.json et de sa table propulsive 9× Merlin 1D.
 */
export function runFalcon9AscentToMeco(vehicle: VehicleSpec, tEndS = 162.0): Falcon9AscentSummary {
  const propSpec = buildFalcon9AscentPropulsionTable(vehicle);
  const kernel = new RocketKernel();
  const controller = new GravityTurnController({
    kp: 4.5,
    kd: 3.6,
    betaMaxDeg: 6.0,
    tKickS: 12.0,
    kickDeg: 4.5,
    kickDurationS: 10.0,
    azimuthDeg: 90.0,
    qBucketStartPa: 22_000.0,
    qLimitPa: 34_000.0,
    throttleMin: 0.72,
    tBucketEndS: 82.0,
  });

  const dtFrame = 0.02;
  const scenario: ScenarioSpec = {
    id: 'FALCON9_ASCENT_MECO',
    title: tr('Ascension Falcon 9 Block 5 jusqu’à MECO (LC-39A)', 'Falcon 9 Block 5 ascent to MECO (LC-39A)'),
    initial: {
      latDeg: 28.608389,
      lonDeg: -80.604333,
      altM: 15.0,
      azimuthDeg: 90.0,
      pitchDeg: 90.0,
    },
    flags: { ...DEFAULT_N1_FLAGS, transonicDragBump: true },
    propulsionMode: 'startup_and_steady',
    dtInternalS: dtFrame,
    prngSeed: 2026,
  };

  let view = kernel.reset(vehicle, scenario, controller, propSpec);
  const liftoffThrustN = propSpec.steadyState.thrustSlSsN;
  const liftoffTwr = liftoffThrustN / (vehicle.mass.m0Kg * G0);

  let maxQPa = 0.0;
  let tMaxQS = 0.0;
  const nSteps = Math.round(tEndS / dtFrame);
  for (let i = 0; i < nSteps; i += 1) {
    view = kernel.step_frame(dtFrame);
    const q = view.diag[DIAG_INDEX.Q_DYN_PA]!;
    if (q > maxQPa) {
      maxQPa = q;
      tMaxQS = view.t;
    }
  }

  const s = view.state;
  const qNorm = Math.hypot(
    s[STATE_INDEX.Q_W]!,
    s[STATE_INDEX.Q_X]!,
    s[STATE_INDEX.Q_Y]!,
    s[STATE_INDEX.Q_Z]!,
  );

  return {
    tMecoS: view.t,
    altitudeM: view.diag[DIAG_INDEX.ALT_M]!,
    speedAirMS: view.diag[DIAG_INDEX.V_AIR_M_S]!,
    mach: view.diag[DIAG_INDEX.MACH]!,
    maxQPa,
    tMaxQS,
    massAtMecoKg: s[STATE_INDEX.MASS]!,
    liftoffTwr,
    quatNormError: Math.abs(qNorm - 1.0),
  };
}

export interface NamedLandingCase {
  readonly id: string;
  readonly label: string;
  readonly scenario: LandingBurnScenario;
}

export const STANDARD_LANDING_CASES: readonly NamedLandingCase[] = [
  { id: 'nominal', label: tr('Nominal (0 m, 0 m/s)', 'Nominal (0 m, 0 m/s)'), scenario: {} },
  { id: 'offset_p150', label: tr('Décalage +150 m', 'Offset +150 m'), scenario: { x0M: 150.0 } },
  { id: 'offset_m150', label: tr('Décalage -150 m', 'Offset -150 m'), scenario: { x0M: -150.0 } },
  { id: 'offset_p225', label: tr('Décalage +225 m', 'Offset +225 m'), scenario: { x0M: 225.0 } },
  { id: 'wind_p15', label: tr('Vent +15 m/s', 'Wind +15 m/s'), scenario: { windHorizontalMS: 15.0 } },
  { id: 'wind_m15', label: tr('Vent -15 m/s', 'Wind -15 m/s'), scenario: { windHorizontalMS: -15.0 } },
  { id: 'mass_p10', label: tr('Masse +10 %', 'Mass +10%'), scenario: { massErrorFrac: 0.1 } },
  { id: 'mass_m10', label: tr('Masse -10 %', 'Mass -10%'), scenario: { massErrorFrac: -0.1 } },
  { id: 'thrust_m5', label: tr('Poussée -5 %', 'Thrust -5%'), scenario: { thrustErrorFrac: -0.05 } },
  {
    id: 'combined',
    label: tr('Combiné (+120 m, vent +10, m+5%, Cd+15%)', 'Combined (+120 m, wind +10, m+5%, Cd+15%)'),
    scenario: { x0M: 120.0, vx0MS: -5.0, windHorizontalMS: 10.0, massErrorFrac: 0.05, dragErrorFrac: 0.15 },
  },
];

export interface NamedFullReturnCase {
  readonly id: string;
  readonly label: string;
  readonly scenario: FullReturnScenario;
}

export const STANDARD_FULL_RETURN_CASES: readonly NamedFullReturnCase[] = [
  { id: 'nominal', label: tr('Retour nominal', 'Nominal return'), scenario: {} },
  { id: 'wind_p15', label: tr('Vent +15 m/s', 'Wind +15 m/s'), scenario: { windHorizontalMS: 15.0 } },
  { id: 'wind_m15', label: tr('Vent -15 m/s', 'Wind -15 m/s'), scenario: { windHorizontalMS: -15.0 } },
  {
    id: 'mass_drag',
    label: tr('Masse +5 % & Traînée +15 %', 'Mass +5% & Drag +15%'),
    scenario: { massErrorFrac: 0.05, dragErrorFrac: 0.15 },
  },
  {
    id: 'thrust_wind',
    label: tr('Poussée -4 % & Vent +10 m/s', 'Thrust -4% & Wind +10 m/s'),
    scenario: { thrustErrorFrac: -0.04, windHorizontalMS: 10.0 },
  },
];

export interface GuidanceChampionshipEntry<TResult> {
  readonly guidanceName: string;
  readonly successCount: number;
  readonly totalCases: number;
  readonly successRate: number;
  readonly meanPropellantKg: number;
  readonly maxAbsXContactM: number;
  readonly maxAbsVContactMS: number;
  readonly maxAbsTiltDeg: number;
  readonly cpuTimeMs: number;
  readonly cases: readonly { readonly id: string; readonly label: string; readonly result: TResult }[];
}

export function runLandingChampionship(
  spec: FirstStageReturnSpec,
  laws: readonly LandingGuidanceLaw[],
  cases: readonly NamedLandingCase[] = STANDARD_LANDING_CASES,
): GuidanceChampionshipEntry<LandingBurnResult>[] {
  return laws.map((law) => {
    const t0 = performance.now();
    const results = cases.map((c) => ({
      id: c.id,
      label: c.label,
      result: simulateLandingBurn(spec, law, c.scenario),
    }));
    const cpuTimeMs = performance.now() - t0;

    const landed = results.filter((r) => r.result.outcome === 'pose');
    const meanPropellantKg =
      landed.length > 0 ? landed.reduce((acc, r) => acc + r.result.propellantUsedKg, 0.0) / landed.length : NaN;
    const maxAbsXContactM = Math.max(...results.map((r) => Math.abs(r.result.xContactM)));
    const maxAbsVContactMS = Math.max(...results.map((r) => Math.abs(r.result.vContactMS)));
    const maxAbsTiltDeg = Math.max(...results.map((r) => Math.abs(r.result.tiltContactDeg)));

    return {
      guidanceName: law.name,
      successCount: landed.length,
      totalCases: results.length,
      successRate: landed.length / Math.max(results.length, 1),
      meanPropellantKg,
      maxAbsXContactM,
      maxAbsVContactMS,
      maxAbsTiltDeg,
      cpuTimeMs,
      cases: results,
    };
  });
}

export function runFullReturnChampionship(
  spec: FirstStageReturnSpec,
  laws: readonly LandingGuidanceLaw[],
  cases: readonly NamedFullReturnCase[] = STANDARD_FULL_RETURN_CASES,
): {
  readonly sBargeM: number;
  readonly entries: GuidanceChampionshipEntry<FullReturnResult>[];
} {
  const nominalRef = computeNominalReturnReference(spec);
  const entries = laws.map((law) => {
    const t0 = performance.now();
    const results = cases.map((c) => ({
      id: c.id,
      label: c.label,
      result: simulateFullReturn(spec, law, c.scenario, nominalRef),
    }));
    const cpuTimeMs = performance.now() - t0;

    const landed = results.filter((r) => r.result.outcome === 'pose');
    const meanPropellantKg =
      landed.length > 0 ? landed.reduce((acc, r) => acc + r.result.propellantUsedKg, 0.0) / landed.length : NaN;
    const maxAbsXContactM = Math.max(...results.map((r) => Math.abs(r.result.xContactM)));
    const maxAbsVContactMS = Math.max(...results.map((r) => Math.abs(r.result.vContactMS)));
    const maxAbsTiltDeg = Math.max(...results.map((r) => Math.abs(r.result.tiltContactDeg)));

    return {
      guidanceName: law.name,
      successCount: landed.length,
      totalCases: results.length,
      successRate: landed.length / Math.max(results.length, 1),
      meanPropellantKg,
      maxAbsXContactM,
      maxAbsVContactMS,
      maxAbsTiltDeg,
      cpuTimeMs,
      cases: results,
    };
  });

  return { sBargeM: nominalRef.sBargeM, entries };
}
