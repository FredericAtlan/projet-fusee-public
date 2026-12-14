/**
 * Garde de vol de l'ES du réseau d'ascension (fiche 57). L'objectif de l'ES (marges linéaires) ne voit ni la flexion en non linéaire ni la poussée : avec les poids libres il a produit
 * un réseau divergent en vol souple (fiche 54) puis un réseau qui vole 40 km plus bas que le PID (fiche 56). Un candidat n'est accepté que s'il VOLE, en 6-DOF complet avec les mêmes
 * physiques que le batch (flexion, ballottement, tuyère, vent), sur deux cas : nominal et dispersé (vent, jet-stream, pitchover) :
 *  - incidence maximale ≤ max(12°, 1,2 × celle du PID) ; braquage maximal ≤ max(3°, 1,5 × celui du PID) ; altitude finale ≥ 90 % de celle du PID ; charge q·α maximale ≤ 1,25 × celle du PID + 10⁴ Pa·deg.
 * Horizon : fin du creux de poussée + 40 s (un horizon de 80 s ne voyait pas le réseau entraîné voler 40 % plus bas à 150 s : à 80 s il était à 91 % du PID). Seuils fixés avant les mesures de la fiche 57.
 */
import { DIAG_INDEX, tr, type AscentRegulatorParams, type NeuralMlpSpec, type PhysicsFlags, type PropulsionTableSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel } from '@projetfusee/kernel';
import { GravityTurnController, NeuralAscentController } from '@projetfusee/gnc';

export interface FlightGateCase {
  readonly mass: number;
  readonly thr: number;
  readonly wind: number;
  readonly dir: number;
  readonly jet: number;
  readonly kick: number;
  readonly seed: number;
}

export const FLIGHT_GATE_CASES: readonly FlightGateCase[] = [
  { mass: 1, thr: 1, wind: 0, dir: 90, jet: 0, kick: 0, seed: 1 },
  { mass: 1.006, thr: 0.99, wind: 8, dir: 100, jet: 30, kick: 0.3, seed: 11 },
];

export interface FlightMetrics {
  readonly alphaDeg: number;
  readonly betaDeg: number;
  readonly altKm: number;
  /** max |q·α| [Pa·deg] (charge latérale) */
  readonly qAlphaPaDeg: number;
}

export interface FlightGateVerdict {
  readonly pass: boolean;
  readonly metrics: FlightMetrics;
  readonly reason: string;
}

export interface FlightGate {
  readonly reference: FlightMetrics;
  readonly limits: { readonly alphaDeg: number; readonly betaDeg: number; readonly altKm: number; readonly qAlphaPaDeg: number };
  /** Faux si le PID ne vole aucun cas de garde : la garde laisse alors tout passer (et le dit). */
  readonly applicable: boolean;
  evaluate(spec: NeuralMlpSpec): FlightGateVerdict;
}

export function makeFlightGate(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  params: AscentRegulatorParams,
  tEndS = Math.max(100, (params.tBucketEndS ?? 60) + 40),
): FlightGate {
  const fly = (kind: 'pid' | 'nn', spec: NeuralMlpSpec | null, c: FlightGateCase): FlightMetrics => {
    const veh = { ...vehicle, mass: { m0Kg: vehicle.mass.m0Kg * c.mass, mDryKg: vehicle.mass.mDryKg } };
    const pr = { ...propTable, steadyState: { ...propTable.steadyState, thrustSlSsN: propTable.steadyState.thrustSlSsN * c.thr, thrustVacSsN: propTable.steadyState.thrustVacSsN * c.thr } };
    const kick = params.kickDeg + c.kick;
    const ctrl =
      kind === 'pid'
        ? new GravityTurnController({
            kp: params.kp, kd: params.kd, ki: params.ki ?? 0, gainScheduleEnabled: params.gainScheduleEnabled, gainSchedule: params.gainSchedule, stateflowEnabled: true, integralLimitRad: 0.08,
            useNotch: params.useNotch, notchF0Hz: params.notchF0Hz, notchZetaNum: params.notchZetaNum, notchZetaDen: params.notchZetaDen, towerHeightM: vehicle.pad.towerHeightM,
            authorityGainScheduling: true, betaMaxDeg: params.betaMaxDeg, tKickS: params.tKickS, kickDeg: kick, kickDurationS: params.kickDurationS, azimuthDeg: 90,
            qBucketStartPa: params.qBucketStartPa, qLimitPa: params.qLimitPa, throttleMin: params.throttleMin, tBucketEndS: params.tBucketEndS,
          } as never)
        : new NeuralAscentController({
            mlpSpec: spec!, betaMaxDeg: params.betaMaxDeg, towerHeightM: vehicle.pad.towerHeightM, kickDeg: kick, kickDurationS: params.kickDurationS, azimuthDeg: 90,
            throttleMin: params.throttleMin, notchF0Hz: params.notchF0Hz, qBucketStartPa: params.qBucketStartPa, qLimitPa: params.qLimitPa, useNotch: true,
            notchZetaNum: params.notchZetaNum, notchZetaDen: params.notchZetaDen, authorityGainScheduling: true,
          } as never);
    const k = new RocketKernel();
    k.setWindField({ meanSurfaceMS: c.wind, directionDeg: c.dir, drydenSigmaMS: 1.8, seed: c.seed, jetStreamPeakMS: c.jet, jetStreamAltM: 11800, jetStreamWidthM: 3200, jetStreamDirDeg: c.dir, jetStreamVeerDegPerKm: 4.5 });
    let v = k.reset(veh as VehicleSpec, { id: 'GATE', title: 'garde de vol', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...flags, windAndDryden: true }, propulsionMode: 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as never, ctrl as never, pr as PropulsionTableSpec);
    let alpha = 0;
    let beta = 0;
    let qa = 0;
    for (let i = 0; i < Math.round(tEndS / 0.2); i += 1) {
      v = k.step_frame(0.2);
      const d = v.diag;
      if (!Number.isFinite(d[DIAG_INDEX.ALT_M]!)) return { alphaDeg: 1e9, betaDeg: 1e9, altKm: -1, qAlphaPaDeg: 1e12 };
      if (v.t > 5 && d[DIAG_INDEX.Q_DYN_PA]! > 5000) alpha = Math.max(alpha, Math.abs(d[DIAG_INDEX.ALPHA_RAD]!) * 57.2958);
      beta = Math.max(beta, Math.abs(d[DIAG_INDEX.BETA_PITCH_RAD]!) * 57.2958);
      qa = Math.max(qa, Math.abs(d[DIAG_INDEX.Q_ALPHA_PA_DEG]!));
    }
    return { alphaDeg: alpha, betaDeg: beta, altKm: v.diag[DIAG_INDEX.ALT_M]! / 1000, qAlphaPaDeg: qa };
  };
  const refAll = FLIGHT_GATE_CASES.map((c) => fly('pid', null, c));
  // un cas où le PID lui-même ne vole pas (incidence > 20°, ex. le micro-lanceur générique sous le jet-stream) n'est pas informatif : écarté de la garde
  const valid = FLIGHT_GATE_CASES.map((_, i) => refAll[i]!.alphaDeg <= 20 && refAll[i]!.altKm > 0);
  const validIdx = valid.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const reference: FlightMetrics = validIdx.length
    ? { alphaDeg: Math.max(...validIdx.map((i) => refAll[i]!.alphaDeg)), betaDeg: Math.max(...validIdx.map((i) => refAll[i]!.betaDeg)), altKm: Math.min(...validIdx.map((i) => refAll[i]!.altKm)), qAlphaPaDeg: Math.max(...validIdx.map((i) => refAll[i]!.qAlphaPaDeg)) }
    : { alphaDeg: Math.max(...refAll.map((m) => m.alphaDeg)), betaDeg: Math.max(...refAll.map((m) => m.betaDeg)), altKm: Math.min(...refAll.map((m) => m.altKm)), qAlphaPaDeg: Math.max(...refAll.map((m) => m.qAlphaPaDeg)) };
  const limits = { alphaDeg: Math.max(12, 1.2 * reference.alphaDeg), betaDeg: Math.max(3, 1.5 * reference.betaDeg), altKm: 0.9 * reference.altKm, qAlphaPaDeg: 1.25 * reference.qAlphaPaDeg + 1e4 };
  return {
    reference,
    limits,
    applicable: validIdx.length > 0,
    evaluate(spec: NeuralMlpSpec): FlightGateVerdict {
      if (validIdx.length === 0) return { pass: true, metrics: { alphaDeg: 0, betaDeg: 0, altKm: 0, qAlphaPaDeg: 0 }, reason: tr('garde inapplicable : le PID ne vole aucun des cas de garde', 'guard not applicable: the PID flies none of the guard cases') };
      const all = validIdx.map((i) => ({ i, m: fly('nn', spec, FLIGHT_GATE_CASES[i]!) }));
      const reasons: string[] = [];
      for (const { i, m } of all) {
        if (m.alphaDeg > Math.max(12, 1.2 * refAll[i]!.alphaDeg)) reasons.push(tr(`cas ${i} : incidence ${m.alphaDeg.toFixed(1)}°`, `case ${i}: angle of attack ${m.alphaDeg.toFixed(1)}°`));
        if (m.betaDeg > Math.max(3, 1.5 * refAll[i]!.betaDeg)) reasons.push(tr(`cas ${i} : braquage ${m.betaDeg.toFixed(1)}°`, `case ${i}: gimbal deflection ${m.betaDeg.toFixed(1)}°`));
        if (m.qAlphaPaDeg > 1.25 * refAll[i]!.qAlphaPaDeg + 1e4) reasons.push(tr(`cas ${i} : charge q·α ${m.qAlphaPaDeg.toFixed(0)} Pa·deg`, `case ${i}: q·α load ${m.qAlphaPaDeg.toFixed(0)} Pa·deg`));
        if (m.altKm < 0.9 * refAll[i]!.altKm) reasons.push(tr(`cas ${i} : altitude ${m.altKm.toFixed(1)} km < ${(0.9 * refAll[i]!.altKm).toFixed(1)} km`, `case ${i}: altitude ${m.altKm.toFixed(1)} km < ${(0.9 * refAll[i]!.altKm).toFixed(1)} km`));
      }
      const metrics: FlightMetrics = { alphaDeg: Math.max(...all.map((x) => x.m.alphaDeg)), betaDeg: Math.max(...all.map((x) => x.m.betaDeg)), altKm: Math.min(...all.map((x) => x.m.altKm)), qAlphaPaDeg: Math.max(...all.map((x) => x.m.qAlphaPaDeg)) };
      return { pass: reasons.length === 0, metrics, reason: reasons.join(' ; ') };
    },
  };
}
