import {
  DEG_TO_RAD,
  G0,
  P_SL,
  RAD_TO_DEG,
  WGS84_MU,
  type FirstStageReturnSpec,
  type LandingGuidanceCommand,
  type LandingGuidanceLaw,
  type LandingGuidanceObservation,
  type PropulsionTableSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import { us76Atmosphere, type AtmosOut } from './atmosphere.js';

const R_EARTH_MEAN = 6_371_000.0;
const ALPHA0 = 0.5 * Math.PI;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Construit une table de propulsion d'ascension (9 Merlin 1D) cohérente avec `falcon9.json`
 * pour exécuter l'ascension 6-DOF complète dans `RocketKernel` jusqu'à MECO.
 * Statut : rampe de démarrage lisse C^2 de 3,5 s (hypothèse) vers le régime officiel 7 605 kN sol / 8 226 kN vide.
 */
export function buildFalcon9AscentPropulsionTable(vehicle: VehicleSpec): PropulsionTableSpec {
  const ret = vehicle.firstStageReturn;
  const nEngines = 9;
  const tSlSs = ret ? nEngines * ret.thrustSlOneEngineN : 7_605_000.0;
  const tVacSs = ret ? nEngines * ret.thrustVacOneEngineN : 8_226_000.0;
  const ispVac = ret ? ret.ispVacS : 311.0;
  const mdotSs = tVacSs / (ispVac * G0);
  const areaExitM2 = (tVacSs - tSlSs) / P_SL;
  const rExitM = Math.sqrt(areaExitM2 / Math.PI);
  const tReg = vehicle.propulsion.tRegimeS;

  const dtS = 0.05;
  const nPts = Math.round(tReg / dtS) + 1;
  const tS: number[] = [];
  const pcPa: number[] = [];
  const thrustSlN: number[] = [];
  const mdotKgS: number[] = [];
  const xSepM: number[] = [];
  const sideLoadN: number[] = [];

  for (let i = 0; i < nPts; i += 1) {
    const t = Number((i * dtS).toFixed(4));
    const xi = clamp(t / tReg, 0.0, 1.0);
    const smooth = xi * xi * (3.0 - 2.0 * xi);
    tS.push(t);
    pcPa.push(9.7e6 * smooth); // ~97 bar nominal Merlin 1D (estimation publique)
    thrustSlN.push(tSlSs * smooth);
    mdotKgS.push(mdotSs * smooth);
    xSepM.push(0.0);
    sideLoadN.push(0.0);
  }

  return {
    schemaVersion: '1.0',
    origin: 'dérivé de data/vehicles/falcon9.json (9 x Merlin 1D, rampe C^2 hypothétique)',
    steadyState: {
      tRegimeS: tReg,
      pcSsPa: 9.7e6,
      thrustSlSsN: tSlSs,
      thrustVacSsN: tVacSs,
      mdotSsKgS: mdotSs,
      areaExitM2,
      rExitM: rExitM,
      pSlPa: P_SL,
      tRelease90PctS: tReg * 0.8,
    },
    startupTable: { dtS, tS, pcPa, thrustSlN, mdotKgS, xSepM, sideLoadN },
  };
}

/** Coefficient de traînée axial moteurs en avant (hypothèse : culot + jambes repliées + grid fins). */
export function boosterRetroCd(mach: number): number {
  if (mach < 0.8) return 1.0;
  if (mach < 1.2) return 1.0 + ((mach - 0.8) / 0.4) * 0.6;
  if (mach < 3.0) return 1.6 - ((mach - 1.2) / 1.8) * 0.25;
  return 1.35 - (Math.min(mach - 3.0, 3.0) / 3.0) * 0.05;
}

/** Facteur d'efficacité des grid fins en fonction de Mach (perte transsonique par étouffement des cellules). */
export function gridFinEffectiveness(mach: number, spec: FirstStageReturnSpec): number {
  const gf = spec.gridFins;
  const u = (mach - gf.transonicMachCenter) / gf.transonicMachWidth;
  return Math.max(0.2, 1.0 - gf.transonicLossFactor * Math.exp(-u * u));
}

export type LandingOutcome = 'pose' | 'ecrase' | 'retombe' | 'hors_barge' | 'bascule' | 'panne_ergols' | 'temps';

export interface LandingBurnScenario {
  readonly h0M?: number;
  readonly x0M?: number;
  readonly vz0MS?: number;
  readonly vx0MS?: number;
  readonly theta0Deg?: number;
  readonly initialMassKg?: number;
  readonly availablePropellantKg?: number;
  readonly windHorizontalMS?: number;
  /** Erreurs physiques inconnues du calculateur (pour tester la robustesse). */
  readonly massErrorFrac?: number;
  readonly thrustErrorFrac?: number;
  readonly dragErrorFrac?: number;
  readonly enableMassEstimator?: boolean;
  readonly dtS?: number;
  readonly tMaxS?: number;
  readonly recordTrace?: boolean;
  readonly traceStride?: number;
}

export interface LandingTracePoint {
  readonly t: number;
  readonly xM: number;
  readonly zM: number;
  readonly vxMS: number;
  readonly vzMS: number;
  readonly thetaRad: number;
  readonly omegaRadS: number;
  readonly gimbalRad: number;
  readonly throttle: number;
  readonly thrustN: number;
  readonly massKg: number;
  readonly propRemainingKg: number;
  readonly propRemainingPct: number;
  readonly loadFactorG: number;
  readonly twr: number;
  readonly mach: number;
  readonly qDynPa: number;
  readonly tGoEstS: number;
  readonly kMass: number;
}

export interface LandingBurnResult {
  readonly guidanceName: string;
  readonly outcome: LandingOutcome;
  readonly vContactMS: number;
  readonly vxContactMS: number;
  readonly xContactM: number;
  readonly tiltContactDeg: number;
  readonly propellantUsedKg: number;
  readonly burnDurationS: number;
  readonly ignitionAltM: number | null;
  readonly ignitionTimeS: number | null;
  readonly stopAltM: number | null;
  readonly tEndS: number;
  readonly maxTiltDeg: number;
  readonly maxGimbalDeg: number;
  readonly trace?: readonly LandingTracePoint[];
}

/**
 * Simulation headless du freinage final (hoverslam) d'un premier étage sur atmosphère US 1976,
 * avec accéléromètre en boucle fermée (estimation de masse) et loi de guidage interchangeable.
 */
export function simulateLandingBurn(
  spec: FirstStageReturnSpec,
  guidance: LandingGuidanceLaw,
  scenario: LandingBurnScenario = {},
): LandingBurnResult {
  guidance.reset();
  const h0 = scenario.h0M ?? 4_000.0;
  const x0 = scenario.x0M ?? 0.0;
  const vz0 = scenario.vz0MS ?? -250.0;
  const vx0 = scenario.vx0MS ?? 0.0;
  const theta0 = (scenario.theta0Deg ?? 0.0) * DEG_TO_RAD;
  const mNom0 = scenario.initialMassKg ?? spec.dryMassKg + 4_400.0; // ~30 t nominal
  const propAvail = scenario.availablePropellantKg ?? 6_000.0;
  const windX = scenario.windHorizontalMS ?? 0.0;
  const errM = scenario.massErrorFrac ?? 0.0;
  const errT = scenario.thrustErrorFrac ?? 0.0;
  const errD = scenario.dragErrorFrac ?? 0.0;
  const useEstimator = scenario.enableMassEstimator ?? true;
  const dt = scenario.dtS ?? 0.01;
  const tMax = scenario.tMaxS ?? 200.0;

  const area = Math.PI * (0.5 * spec.diameterM) ** 2;
  const cdNom = 0.8; // hypothèse freinage subsonique (identique plan.js / fiche 28)
  const mReal0 = mNom0 * (1.0 + errM);
  const gimbalMaxRad = spec.gimbalMaxDeg * DEG_TO_RAD;
  const atm: AtmosOut = {
    temperatureK: 288.15,
    pressurePa: P_SL,
    densityKgM3: 1.225,
    soundSpeedMS: 340.3,
    dynamicViscosityPaS: 1.789e-5,
  };

  const thrust1At = (z: number, pAmb: number): number => {
    const pRatio = clamp(pAmb / P_SL, 0.0, 1.0);
    return spec.thrustVacOneEngineN - (spec.thrustVacOneEngineN - spec.thrustSlOneEngineN) * pRatio;
  };
  const mdotFull = spec.thrustSlOneEngineN / (spec.ispSlS * G0);

  let x = x0;
  let z = h0;
  let vx = vx0;
  let vz = vz0;
  let th = theta0;
  let om = 0.0;
  let m = mReal0;
  let t = 0.0;

  let ignited = false;
  let cutOff = false;
  let propUsed = 0.0;
  let kMass = 1.0;
  let tIgn: number | null = null;
  let hIgn: number | null = null;
  let tStop: number | null = null;
  let hStop: number | null = null;
  let propEmpty = false;
  let maxTiltDeg = Math.abs(theta0 * RAD_TO_DEG);
  let maxGimbalDeg = 0.0;

  let prevF = 0.0;
  let prevDir = 0.0;
  let prevTNom = 0.0;
  let prevDxEst = 0.0;
  let prevDzEst = 0.0;
  let prevSx = 0.0;
  let prevSz = 0.0;
  let prevM = mReal0;

  const cmd: LandingGuidanceCommand = { throttle: 0, targetTiltRad: 0, gimbalRad: 0, tGoEstS: 0 };
  const recordTrace = scenario.recordTrace ?? false;
  const traceStride = Math.max(1, scenario.traceStride ?? 4);
  const trace: LandingTracePoint[] | undefined = recordTrace ? [] : undefined;
  let stepIdx = 0;

  const deriv = (
    st: readonly [number, number, number, number, number, number, number],
    thrustReal: number,
    mdotReal: number,
    delta: number,
  ): [number, number, number, number, number, number, number] => {
    const [, zz, vvx, vvz, tth, oom, mm] = st;
    us76Atmosphere(zz, atm);
    const vax = vvx - windX;
    const vaz = vvz;
    const va = Math.hypot(vax, vaz);
    const kDrag = -0.5 * atm.densityKgM3 * va * cdNom * (1.0 + errD) * area;
    const dx = kDrag * vax;
    const dz = kDrag * vaz;
    const I = (mm * spec.stageLengthM * spec.stageLengthM) / 12.0;
    return [
      vvx,
      vvz,
      (thrustReal * Math.sin(tth + delta) + dx) / mm,
      (thrustReal * Math.cos(tth + delta) + dz) / mm - G0,
      oom,
      (-thrustReal * spec.lEngineFromCgM * Math.sin(delta)) / I,
      -mdotReal,
    ];
  };

  while (t <= tMax) {
    us76Atmosphere(z, atm);
    const vaTrueX = vx - windX;
    const vaTrue = Math.hypot(vaTrueX, vz);
    const mach = vaTrue / Math.max(atm.soundSpeedMS, 1.0);
    const kDragTrue = -0.5 * atm.densityKgM3 * vaTrue * cdNom * (1.0 + errD) * area;
    const dxTrue = kDragTrue * vaTrueX;
    const dzTrue = kDragTrue * vz;

    // Traînée estimée par le calculateur (ignore windX et errD)
    const vNomMag = Math.hypot(vx, vz);
    const kDragEst = -0.5 * atm.densityKgM3 * vNomMag * cdNom * area;
    const dxEst = kDragEst * vx;
    const dzEst = kDragEst * vz;

    // Correction de masse par l'accéléromètre (force spécifique)
    if (useEstimator && ignited && !cutOff && prevF > 0.0) {
      const fExp = Math.hypot(prevTNom * Math.sin(prevDir) + prevDxEst, prevTNom * Math.cos(prevDir) + prevDzEst);
      const aMeas = Math.hypot(prevSx, prevSz);
      if (aMeas > 0.5) {
        const mSeen = fExp / aMeas;
        const mNomPrev = prevM / (1.0 + errM);
        const kSeen = mSeen / Math.max(mNomPrev, 1.0);
        if (Number.isFinite(kSeen) && kSeen > 0.4 && kSeen < 2.2) {
          kMass += (kSeen - kMass) * Math.min(1.0, dt / 0.3);
        }
      }
    }

    const mEst = (kMass * m) / (1.0 + errM);
    const t1Nom = thrust1At(z, atm.pressurePa);
    const obs: LandingGuidanceObservation = {
      t,
      xM: x,
      zM: z,
      vxMS: vx,
      vzMS: vz,
      thetaRad: th,
      omegaRadS: om,
      mEstKg: mEst,
      thrust1NominalN: t1Nom,
      minThrottle: spec.minThrottle,
      dragXEstN: dxEst,
      dragZEstN: dzEst,
      mach,
      stageLengthM: spec.stageLengthM,
      lEngineM: spec.lEngineFromCgM,
      gimbalMaxRad,
    };

    if (!ignited && !cutOff) {
      if (guidance.shouldIgnite(obs)) {
        ignited = true;
        tIgn = t;
        hIgn = z;
      }
    }

    let throttle = 0.0;
    let delta = 0.0;
    if (ignited && !cutOff) {
      guidance.compute(obs, cmd);
      throttle = clamp(cmd.throttle, spec.minThrottle, 1.0);
      delta = clamp(cmd.gimbalRad, -gimbalMaxRad, gimbalMaxRad);
      if (vz >= 0.0) {
        cutOff = true;
        throttle = 0.0;
        delta = 0.0;
        tStop = t;
        hStop = z;
      } else if (propUsed >= propAvail) {
        cutOff = true;
        throttle = 0.0;
        delta = 0.0;
        propEmpty = true;
      }
    }

    const tNom = throttle * t1Nom;
    const tReal = tNom * (1.0 + errT);
    const mdotReal = throttle * mdotFull;
    maxTiltDeg = Math.max(maxTiltDeg, Math.abs(th * RAD_TO_DEG));
    maxGimbalDeg = Math.max(maxGimbalDeg, Math.abs(delta * RAD_TO_DEG));

    prevF = throttle;
    prevDir = th + delta;
    prevTNom = tNom;
    prevDxEst = dxEst;
    prevDzEst = dzEst;
    prevSx = (tReal * Math.sin(th + delta) + dxTrue) / m;
    prevSz = (tReal * Math.cos(th + delta) + dzTrue) / m;
    prevM = m;

    if (trace && stepIdx % traceStride === 0) {
      const propRem = Math.max(0.0, propAvail - propUsed);
      const qDynLoc = 0.5 * atm.densityKgM3 * vaTrue * vaTrue;
      trace.push({
        t,
        xM: x,
        zM: z,
        vxMS: vx,
        vzMS: vz,
        thetaRad: th,
        omegaRadS: om,
        gimbalRad: delta,
        throttle,
        thrustN: tReal,
        massKg: m,
        propRemainingKg: propRem,
        propRemainingPct: (propRem / Math.max(propAvail, 1.0)) * 100.0,
        loadFactorG: Math.hypot(prevSx, prevSz) / G0,
        twr: tReal / (m * G0),
        mach,
        qDynPa: qDynLoc,
        tGoEstS: ignited && !cutOff ? cmd.tGoEstS : (2.0 * Math.max(z, 0.0)) / Math.max(-vz, 1.0),
        kMass,
      });
    }
    stepIdx += 1;

    if (z <= 0.0 && t > 0.0) break;

    const s0: [number, number, number, number, number, number, number] = [x, z, vx, vz, th, om, m];
    const k1 = deriv(s0, tReal, mdotReal, delta);
    const s1 = s0.map((v, i) => v + 0.5 * dt * k1[i]!) as [number, number, number, number, number, number, number];
    const k2 = deriv(s1, tReal, mdotReal, delta);
    const s2 = s0.map((v, i) => v + 0.5 * dt * k2[i]!) as [number, number, number, number, number, number, number];
    const k3 = deriv(s2, tReal, mdotReal, delta);
    const s3 = s0.map((v, i) => v + dt * k3[i]!) as [number, number, number, number, number, number, number];
    const k4 = deriv(s3, tReal, mdotReal, delta);
    const sN = s0.map((v, i) => v + (dt / 6.0) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!)) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    propUsed += m - sN[6];

    if (sN[1] <= 0.0) {
      const r = z / Math.max(z - sN[1], 1e-12);
      x = x + r * (sN[0] - x);
      z = 0.0;
      vx = vx + r * (sN[2] - vx);
      vz = vz + r * (sN[3] - vz);
      th = th + r * (sN[4] - th);
      om = om + r * (sN[5] - om);
      m = m + r * (sN[6] - m);
      t += r * dt;
      if (trace) {
        const propRem = Math.max(0.0, propAvail - propUsed);
        trace.push({
          t,
          xM: x,
          zM: 0.0,
          vxMS: vx,
          vzMS: vz,
          thetaRad: th,
          omegaRadS: om,
          gimbalRad: delta,
          throttle: 0.0,
          thrustN: 0.0,
          massKg: m,
          propRemainingKg: propRem,
          propRemainingPct: (propRem / Math.max(propAvail, 1.0)) * 100.0,
          loadFactorG: 1.0,
          twr: 0.0,
          mach: 0.0,
          qDynPa: 0.0,
          tGoEstS: 0.0,
          kMass,
        });
      }
      break;
    }

    [x, z, vx, vz, th, om, m] = sN;
    t += dt;
  }

  const lim = spec.landingLimits;
  const tiltContactDeg = th * RAD_TO_DEG;
  let outcome: LandingOutcome;
  if (z > 0.0) outcome = 'temps';
  else if (propEmpty && Math.abs(vz) > lim.vContactMaxMS) outcome = 'panne_ergols';
  else if (Math.abs(vz) > lim.vContactMaxMS) outcome = hStop !== null ? 'retombe' : 'ecrase';
  else if (Math.abs(x) > lim.bargeHalfWidthM) outcome = 'hors_barge';
  else if (Math.abs(tiltContactDeg) > lim.tiltContactMaxDeg || Math.abs(vx) > lim.vLatMaxMS) outcome = 'bascule';
  else outcome = 'pose';

  return {
    guidanceName: guidance.name,
    outcome,
    vContactMS: vz,
    vxContactMS: vx,
    xContactM: x,
    tiltContactDeg,
    propellantUsedKg: mReal0 - m,
    burnDurationS: tIgn === null ? 0.0 : (tStop ?? t) - tIgn,
    ignitionAltM: hIgn,
    ignitionTimeS: tIgn,
    stopAltM: hStop,
    tEndS: t,
    maxTiltDeg,
    maxGimbalDeg,
    ...(trace ? { trace } : {}),
  };
}

export interface FullReturnScenario {
  readonly hMecoM?: number;
  readonly vMecoMS?: number;
  readonly gammaMecoDeg?: number;
  readonly tFlipStartS?: number;
  readonly hEntryBurnM?: number;
  readonly vEntryBurnEndMS?: number;
  readonly entryEngines?: number;
  readonly windHorizontalMS?: number;
  readonly massErrorFrac?: number;
  readonly thrustErrorFrac?: number;
  readonly dragErrorFrac?: number;
  readonly sBargeM?: number;
  readonly dtS?: number;
  readonly tMaxS?: number;
  readonly recordFullTrace?: boolean;
  readonly traceStride?: number;
  /** Drapeaux physiques activables/désactivables (étape 2b du parcours d'étude). */
  readonly enableRetroScreening?: boolean;
  readonly enableGridFinTransonicLoss?: boolean;
  readonly enableMassEstimator?: boolean;
}

export interface FullReturnTracePoint {
  readonly t: number;
  readonly xRelM: number;
  readonly zM: number;
  readonly vdMS: number;
  readonly vrMS: number;
  /** Angle local de l'axe fusée par rapport à la verticale locale (0 = nez en haut, ±π = nez en bas) [rad]. */
  readonly thetaLocalRad: number;
  readonly omegaRadS: number;
  readonly gimbalRad: number;
  readonly throttle: number;
  readonly thrustN: number;
  readonly nEngines: number;
  readonly rcsSign: number;
  readonly massKg: number;
  readonly propRemainingKg: number;
  readonly propRemainingPct: number;
  readonly loadFactorG: number;
  readonly twr: number;
  readonly mach: number;
  readonly qDynPa: number;
  readonly heatFluxKWm2: number;
  readonly gridFinEff: number;
  readonly tGoEstS: number;
  readonly kMass: number;
  readonly phase: string;
}

export interface FullReturnResult extends LandingBurnResult {
  readonly apogeeM: number;
  readonly sBargeM: number;
  readonly maxQPa: number;
  readonly maxHeatFluxKWm2: number;
  readonly tFlipDoneS: number | null;
  readonly tEntryStartS: number | null;
  readonly tEntryEndS: number | null;
  readonly propellantRemainingKg: number;
  /** Ergols restants à l'allumage d'atterrissage [kg] (null si pas d'allumage) : fiche 83. */
  readonly propellantAtIgnitionKg: number | null;
  /** Ergols nécessaires estimés à l'allumage : m·(1 − exp(−(|v| + g·t_go)/(Isp_sol·g0))), t_go = 2z/|v| [kg] (null si pas d'allumage). */
  readonly propellantRequiredAtIgnitionKg: number | null;
  readonly phasesVisited: readonly string[];
  readonly fullTrace?: readonly FullReturnTracePoint[];
}

interface RefPoint {
  h: number;
  x: number;
  vd: number;
}

function interpRefDescending(ref: readonly RefPoint[], h: number): RefPoint | null {
  if (ref.length < 2) return null;
  if (h >= ref[0]!.h) return ref[0]!;
  if (h <= ref[ref.length - 1]!.h) return ref[ref.length - 1]!;
  let lo = 0;
  let hi = ref.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ref[mid]!.h >= h) lo = mid;
    else hi = mid;
  }
  const a = ref[lo]!;
  const b = ref[hi]!;
  const frac = (h - a.h) / Math.min(b.h - a.h, -1e-6);
  return {
    h,
    x: a.x + frac * (b.x - a.x),
    vd: a.vd + frac * (b.vd - a.vd),
  };
}

/**
 * Simulation headless complète du retour du premier étage Falcon 9 (MECO -> Flip gaz froid
 * -> Entry Burn 3 moteurs avec écrantage rétropropulsif -> Descente aéro grid fins avec perte
 * transsonique -> Hoverslam via loi de guidage interchangeable -> Contact barge).
 */
export function simulateFullReturn(
  spec: FirstStageReturnSpec,
  guidance: LandingGuidanceLaw,
  scenario: FullReturnScenario = {},
  precomputedRef?: { sBargeM: number; ref: readonly RefPoint[]; recordRefOut?: RefPoint[] },
): FullReturnResult {
  // Calcul de la barge nominale et trajectoire de référence des grid fins si non fournis
  let sBarge = scenario.sBargeM;
  let refTraj: readonly RefPoint[] | null = precomputedRef?.ref ?? null;
  const recordRefOut = precomputedRef?.recordRefOut;
  if (sBarge === undefined) {
    if (precomputedRef) {
      sBarge = precomputedRef.sBargeM;
    } else {
      const nom = computeNominalReturnReference(spec, scenario);
      sBarge = nom.sBargeM;
      refTraj = nom.ref;
    }
  }

  guidance.reset();
  const hMeco = scenario.hMecoM ?? spec.nominalScenario?.hMecoM ?? 68_000.0;
  const vMeco = scenario.vMecoMS ?? spec.nominalScenario?.vMecoMS ?? 2_250.0;
  const gamma0 = (scenario.gammaMecoDeg ?? spec.nominalScenario?.gammaMecoDeg ?? 33.0) * DEG_TO_RAD;
  const tFlipStart = scenario.tFlipStartS ?? spec.nominalScenario?.tFlipStartS ?? 7.0;
  const hEntry = scenario.hEntryBurnM ?? spec.nominalScenario?.hEntryBurnM ?? 60_000.0;
  const vEntryEnd = scenario.vEntryBurnEndMS ?? spec.nominalScenario?.vEntryBurnEndMS ?? 1_500.0;
  const nEntry = scenario.entryEngines ?? spec.nominalScenario?.entryEngines ?? 3;
  const windX = scenario.windHorizontalMS ?? 0.0;
  const errM = scenario.massErrorFrac ?? 0.0;
  const errT = scenario.thrustErrorFrac ?? 0.0;
  const errD = scenario.dragErrorFrac ?? 0.0;
  const dt = scenario.dtS ?? 0.02;
  const tMax = scenario.tMaxS ?? 700.0;
  const enableRetroScreening = scenario.enableRetroScreening ?? true;
  const enableGridFinTransonicLoss = scenario.enableGridFinTransonicLoss ?? true;
  const enableMassEstimator = scenario.enableMassEstimator ?? true;

  const area = Math.PI * (0.5 * spec.diameterM) ** 2;
  const dmOneFull = spec.thrustVacOneEngineN / (spec.ispVacS * G0);
  const gimbalMaxRad = spec.gimbalMaxDeg * DEG_TO_RAD;
  const tauRcs = 2.0 * spec.rcsForceN * spec.rcsArmM;
  const mReal0 = (spec.dryMassKg + spec.sepPropellantKg) * (1.0 + errM);
  const propTotalReal = spec.sepPropellantKg * (1.0 + errM);

  const atm: AtmosOut = {
    temperatureK: 288.15,
    pressurePa: P_SL,
    densityKgM3: 1.225,
    soundSpeedMS: 340.3,
    dynamicViscosityPaS: 1.789e-5,
  };

  let X = 0.0;
  let Y = R_EARTH_MEAN + hMeco;
  let VX = vMeco * Math.cos(gamma0);
  let VY = vMeco * Math.sin(gamma0);
  let psi = Math.atan2(VY, VX);
  let om = 0.0;
  let m = mReal0;
  let t = 0.0;
  let propBurned = 0.0;

  type RetPhase = 'MECO_SEP' | 'FLIP' | 'COAST' | 'ENTRY_BURN' | 'AERO_DESCENT' | 'LANDING_BURN' | 'CUTOFF';
  let phase: RetPhase = 'MECO_SEP';
  const phasesVisited: string[] = [phase];
  const transition = (next: RetPhase): RetPhase => {
    if (phase !== next) phasesVisited.push(next);
    return next;
  };

  let apogee = hMeco;
  let maxQ = 0.0;
  let maxFlux = 0.0;
  let tFlipDone: number | null = null;
  let tEntryStart: number | null = null;
  let tEntryEnd: number | null = null;
  let tIgn: number | null = null;
  let hIgn: number | null = null;
  let tStop: number | null = null;
  let hStop: number | null = null;
  let propEmpty = false;
  let propAtIgn: number | null = null;
  let propReqAtIgn: number | null = null;
  let maxTiltDeg = 0.0;
  let maxGimbalDeg = 0.0;
  let kMass = 1.0;

  let prevF = 0.0;
  let prevDirLocal = 0.0;
  let prevTNom = 0.0;
  let prevDdEst = 0.0;
  let prevDrEst = 0.0;
  let prevSd = 0.0;
  let prevSr = 0.0;
  let prevM = mReal0;
  let prevLanding = false;

  const cmd: LandingGuidanceCommand = { throttle: 0, targetTiltRad: 0, gimbalRad: 0, tGoEstS: 0 };
  const recordFullTrace = scenario.recordFullTrace ?? false;
  const fullStride = Math.max(1, scenario.traceStride ?? 15);
  const fullTrace: FullReturnTracePoint[] | undefined = recordFullTrace ? [] : undefined;
  let fullStepIdx = 0;

  const localFrame = (x_: number, y_: number, vx_: number, vy_: number) => {
    const r = Math.hypot(x_, y_);
    const al = Math.atan2(y_, x_);
    const erX = Math.cos(al);
    const erY = Math.sin(al);
    const edX = Math.sin(al);
    const edY = -Math.cos(al);
    return {
      r,
      al,
      h: r - R_EARTH_MEAN,
      erX,
      erY,
      edX,
      edY,
      vr: vx_ * erX + vy_ * erY,
      vd: vx_ * edX + vy_ * edY,
      sDownrange: R_EARTH_MEAN * (ALPHA0 - al),
    };
  };

  const thrust1At = (pAmb: number): number => {
    const pRatio = clamp(pAmb / P_SL, 0.0, 1.0);
    return spec.thrustVacOneEngineN - (spec.thrustVacOneEngineN - spec.thrustSlOneEngineN) * pRatio;
  };

  const deriv = (
    st: readonly [number, number, number, number, number, number, number],
    f: number,
    nMot: number,
    delta: number,
    torque: number,
    fLatGrid: number,
    inEntryBurn: boolean,
  ): [number, number, number, number, number, number, number] => {
    const [xx, yy, vvx, vvy, pps, w, mm] = st;
    const L = localFrame(xx, yy, vvx, vvy);
    us76Atmosphere(L.h, atm);
    const wLoc = L.h < 15_000.0 ? windX : 0.0;
    const ax = vvx - wLoc * L.edX;
    const ay = vvy - wLoc * L.edY;
    const vAir = Math.hypot(ax, ay);
    const mach = vAir / Math.max(atm.soundSpeedMS, 1.0);
    // Rétropropulsion supersonique : écrantage du culot pendant l'entry burn (activable en 2b)
    const retroFactor =
      enableRetroScreening && inEntryBurn && mach > 1.2 ? spec.retropropulsion.supersonicDragScreeningFactor : 1.0;
    const kDrag = -0.5 * atm.densityKgM3 * vAir * boosterRetroCd(mach) * retroFactor * (1.0 + errD) * area;
    const dx = kDrag * ax;
    const dy = kDrag * ay;

    const T = f * nMot * thrust1At(atm.pressurePa) * (1.0 + errT);
    const dir = pps - delta;
    const r3 = L.r * L.r * L.r;
    const I = (mm * spec.stageLengthM * spec.stageLengthM) / 12.0;
    const fx = T * Math.cos(dir) + dx + fLatGrid * L.edX;
    const fy = T * Math.sin(dir) + dy + fLatGrid * L.edY;
    return [
      vvx,
      vvy,
      (-WGS84_MU * xx) / r3 + fx / mm,
      (-WGS84_MU * yy) / r3 + fy / mm,
      w,
      (T * spec.lEngineFromCgM * Math.sin(delta) + torque) / I,
      -f * nMot * dmOneFull,
    ];
  };

  while (t <= tMax) {
    const L = localFrame(X, Y, VX, VY);
    us76Atmosphere(L.h, atm);
    if (L.h > apogee) apogee = L.h;

    const wLoc = L.h < 15_000.0 ? windX : 0.0;
    const ax = VX - wLoc * L.edX;
    const ay = VY - wLoc * L.edY;
    const vAir = Math.hypot(ax, ay);
    const mach = vAir / Math.max(atm.soundSpeedMS, 1.0);
    const qDyn = 0.5 * atm.densityKgM3 * vAir * vAir;
    const flux = (1.7415e-4 * Math.sqrt(atm.densityKgM3 / (0.5 * spec.diameterM)) * Math.pow(vAir, 3)) / 1e3;
    if (qDyn > maxQ) maxQ = qDyn;
    if (flux > maxFlux) maxFlux = flux;

    const xRel = L.sDownrange - sBarge;
    const z = L.h;
    const I = (m * spec.stageLengthM * spec.stageLengthM) / 12.0;
    const psiPro = Math.atan2(VY, VX);
    const psiRetro = wrapAngle(psiPro + Math.PI);
    const propRem = propTotalReal - propBurned;
    const pdAtt = (target: number, tauMax: number, wn: number, ze: number) =>
      clamp(I * (-wn * wn * wrapAngle(psi - target) - 2.0 * ze * wn * om), -tauMax, tauMax);

    // Automate de phases
    if (phase === 'MECO_SEP' && t >= tFlipStart) phase = transition('FLIP');
    if (phase === 'FLIP' && Math.abs(wrapAngle(psi - psiRetro)) < 3.0 * DEG_TO_RAD && Math.abs(om) < 0.5 * DEG_TO_RAD) {
      tFlipDone = t;
      phase = transition('COAST');
    }
    if (phase === 'COAST' && L.vr < 0.0 && z <= hEntry) {
      tEntryStart = t;
      phase = transition('ENTRY_BURN');
    }
    if (phase === 'ENTRY_BURN' && (vAir <= vEntryEnd || propRem <= 4_500.0)) {
      tEntryEnd = t;
      phase = transition('AERO_DESCENT');
    }

    let f = 0.0;
    let nMot = 0;
    let delta = 0.0;
    let torque = 0.0;
    let fLatGrid = 0.0;

    // Traînée estimée par le calculateur (sans vent ni errD)
    const vInert = Math.hypot(VX, VY);
    const mEstInert = vInert / Math.max(atm.soundSpeedMS, 1.0);
    const kDragEst = -0.5 * atm.densityKgM3 * vInert * boosterRetroCd(mEstInert) * area;
    const ddEst = kDragEst * (VX * L.edX + VY * L.edY);
    const drEst = kDragEst * (VX * L.erX + VY * L.erY);

    if (phase === 'MECO_SEP') {
      torque = pdAtt(psiPro, tauRcs, 0.3, 1.0);
    } else if (phase === 'FLIP') {
      const err = wrapAngle(psi - psiRetro);
      const wTarget = -Math.sign(err) * Math.min(Math.sqrt((2.0 * 0.8 * tauRcs * Math.abs(err)) / I), 6.0 * DEG_TO_RAD);
      torque = clamp(I * 2.0 * (wTarget - om), -tauRcs, tauRcs);
    } else if (phase === 'COAST') {
      torque = pdAtt(psiRetro, tauRcs, 0.3, 1.0);
    } else if (phase === 'ENTRY_BURN') {
      nMot = nEntry;
      f = 1.0;
      const b = (nMot * thrust1At(atm.pressurePa) * spec.lEngineFromCgM) / I;
      delta = clamp(
        Math.asin(clamp((-4.0 * wrapAngle(psi - psiRetro) - 3.2 * om) / Math.max(b, 1e-6), -1.0, 1.0)),
        -gimbalMaxRad,
        gimbalMaxRad,
      );
    } else if (phase === 'AERO_DESCENT') {
      const gfEff = enableGridFinTransonicLoss ? gridFinEffectiveness(mach, spec) : 1.0;
      torque = pdAtt(psiRetro, tauRcs + spec.gridFins.cTorqueNmPerPa * gfEff * qDyn, 0.6, 1.0);
      if (recordRefOut && z > 200.0 && (recordRefOut.length === 0 || recordRefOut[recordRefOut.length - 1]!.h - z >= 120.0)) {
        recordRefOut.push({ h: z, x: L.sDownrange, vd: L.vd });
      }
      if (refTraj && refTraj.length > 0) {
        const rp = interpRefDescending(refTraj, z);
        if (rp) {
          const aMaxGf = (spec.gridFins.cLift * gfEff * qDyn * area) / m;
          const kGf = 0.12;
          fLatGrid = m * clamp(-kGf * kGf * (xRel - rp.x) - 2.0 * 0.9 * kGf * (L.vd - rp.vd), -aMaxGf, aMaxGf);
        }
      }

      // Fenêtre d'allumage final (hoverslam) confiée à la loi de guidage interchangeable
      const obs: LandingGuidanceObservation = {
        t,
        xM: xRel,
        zM: z,
        vxMS: L.vd,
        vzMS: L.vr,
        thetaRad: wrapAngle(L.al - psi),
        omegaRadS: -om,
        mEstKg: m / (1.0 + errM),
        thrust1NominalN: thrust1At(atm.pressurePa),
        minThrottle: spec.minThrottle,
        dragXEstN: ddEst,
        dragZEstN: drEst,
        mach,
        stageLengthM: spec.stageLengthM,
        lEngineM: spec.lEngineFromCgM,
        gimbalMaxRad,
      };
      if (z < 10_000.0 && mach < 1.5 && guidance.shouldIgnite(obs)) {
        tIgn = t;
        hIgn = z;
        propAtIgn = Math.max(0.0, propRem);
        {
          const vDown = Math.max(Math.abs(L.vr), 1.0);
          const dvNeed = vDown + 9.80665 * ((2.0 * Math.max(z, 0.0)) / vDown);
          propReqAtIgn = m * (1.0 - Math.exp(-dvNeed / (spec.ispSlS * 9.80665)));
        }
        phase = transition('LANDING_BURN');
      }
    }

    if (phase === 'LANDING_BURN') {
      if (enableMassEstimator && prevLanding && prevF > 0.0) {
        const fExp = Math.hypot(
          prevTNom * Math.sin(prevDirLocal) + prevDdEst,
          prevTNom * Math.cos(prevDirLocal) + prevDrEst,
        );
        const aMeas = Math.hypot(prevSd, prevSr);
        if (aMeas > 0.5) {
          const kSeen = fExp / aMeas / Math.max(prevM / (1.0 + errM), 1.0);
          if (Number.isFinite(kSeen) && kSeen > 0.4 && kSeen < 2.2) {
            kMass += (kSeen - kMass) * Math.min(1.0, dt / 0.3);
          }
        }
      }
      const thLocal = wrapAngle(L.al - psi);
      const mEst = (kMass * m) / (1.0 + errM);
      const obs: LandingGuidanceObservation = {
        t,
        xM: xRel,
        zM: z,
        vxMS: L.vd,
        vzMS: L.vr,
        thetaRad: thLocal,
        omegaRadS: -om,
        mEstKg: mEst,
        thrust1NominalN: thrust1At(atm.pressurePa),
        minThrottle: spec.minThrottle,
        dragXEstN: ddEst,
        dragZEstN: drEst,
        mach,
        stageLengthM: spec.stageLengthM,
        lEngineM: spec.lEngineFromCgM,
        gimbalMaxRad,
      };
      guidance.compute(obs, cmd);
      nMot = 1;
      f = clamp(cmd.throttle, spec.minThrottle, 1.0);
      delta = clamp(cmd.gimbalRad, -gimbalMaxRad, gimbalMaxRad);
      maxTiltDeg = Math.max(maxTiltDeg, Math.abs(thLocal * RAD_TO_DEG));
      maxGimbalDeg = Math.max(maxGimbalDeg, Math.abs(delta * RAD_TO_DEG));

      if (L.vr >= 0.0) {
        tStop = t;
        hStop = z;
        f = 0.0;
        nMot = 0;
        delta = 0.0;
        phase = transition('CUTOFF');
      }
    }

    if (propRem <= 0.0 && nMot > 0) {
      f = 0.0;
      nMot = 0;
      delta = 0.0;
      propEmpty = true;
      if (phase === 'LANDING_BURN') phase = transition('CUTOFF');
    }

    // Mesure accéléromètre pour le pas suivant
    const retroFactor =
      enableRetroScreening && phase === 'ENTRY_BURN' && mach > 1.2
        ? spec.retropropulsion.supersonicDragScreeningFactor
        : 1.0;
    const kDragTrue = -0.5 * atm.densityKgM3 * vAir * boosterRetroCd(mach) * retroFactor * (1.0 + errD) * area;
    const ddTrue = kDragTrue * (ax * L.edX + ay * L.edY);
    const drTrue = kDragTrue * (ax * L.erX + ay * L.erY);
    const tNom = f * nMot * thrust1At(atm.pressurePa);
    const tReal = tNom * (1.0 + errT);
    const dir = psi - delta;
    const tdTrue = tReal * (Math.cos(dir) * L.edX + Math.sin(dir) * L.edY);
    const trTrue = tReal * (Math.cos(dir) * L.erX + Math.sin(dir) * L.erY);
    prevF = f;
    prevDirLocal = wrapAngle(L.al - psi) + delta;
    prevTNom = tNom;
    prevDdEst = ddEst;
    prevDrEst = drEst;
    prevSd = (tdTrue + ddTrue + fLatGrid) / m;
    prevSr = (trTrue + drTrue) / m;
    prevM = m;
    prevLanding = phase === 'LANDING_BURN';

    if (fullTrace) {
      // Échantillonnage plus fin pendant FLIP et LANDING_BURN pour une animation fluide du retournement et du posé
      const stride = phase === 'FLIP' || phase === 'LANDING_BURN' ? Math.max(1, Math.min(fullStride, 4)) : fullStride;
      if (fullStepIdx % stride === 0) {
        const rcsActive = (phase === 'MECO_SEP' || phase === 'FLIP' || phase === 'COAST') && Math.abs(torque) > 5.0;
        const propRemClamped = Math.max(0.0, propRem);
        fullTrace.push({
          t,
          xRelM: xRel,
          zM: z,
          vdMS: L.vd,
          vrMS: L.vr,
          thetaLocalRad: wrapAngle(L.al - psi),
          omegaRadS: -om,
          gimbalRad: delta,
          throttle: f,
          thrustN: tReal,
          nEngines: nMot,
          rcsSign: rcsActive ? Math.sign(torque) : 0,
          massKg: m,
          propRemainingKg: propRemClamped,
          propRemainingPct: (propRemClamped / Math.max(propTotalReal, 1.0)) * 100.0,
          loadFactorG: Math.hypot(prevSd, prevSr) / G0,
          twr: tReal / (m * G0),
          mach,
          qDynPa: qDyn,
          heatFluxKWm2: flux,
          gridFinEff: enableGridFinTransonicLoss ? gridFinEffectiveness(mach, spec) : 1.0,
          tGoEstS: phase === 'LANDING_BURN' ? cmd.tGoEstS : (2.0 * Math.max(z, 0.0)) / Math.max(-L.vr, 1.0),
          kMass,
          phase,
        });
      }
    }
    fullStepIdx += 1;

    if (z <= 0.0 && t > 0.0) break;

    const dtStep = phase === 'LANDING_BURN' ? Math.min(dt, 0.01) : dt;
    const inEntry = phase === 'ENTRY_BURN';
    const s0: [number, number, number, number, number, number, number] = [X, Y, VX, VY, psi, om, m];
    const k1 = deriv(s0, f, nMot, delta, torque, fLatGrid, inEntry);
    const s1 = s0.map((v, i) => v + 0.5 * dtStep * k1[i]!) as [number, number, number, number, number, number, number];
    const k2 = deriv(s1, f, nMot, delta, torque, fLatGrid, inEntry);
    const s2 = s0.map((v, i) => v + 0.5 * dtStep * k2[i]!) as [number, number, number, number, number, number, number];
    const k3 = deriv(s2, f, nMot, delta, torque, fLatGrid, inEntry);
    const s3 = s0.map((v, i) => v + dtStep * k3[i]!) as [number, number, number, number, number, number, number];
    const k4 = deriv(s3, f, nMot, delta, torque, fLatGrid, inEntry);
    const sN = s0.map((v, i) => v + (dtStep / 6.0) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!)) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const dmStep = m - sN[6];
    propBurned += dmStep;
    const hN = Math.hypot(sN[0], sN[1]) - R_EARTH_MEAN;

    if (hN <= 0.0) {
      const r = z / Math.max(z - hN, 1e-12);
      X = X + r * (sN[0] - X);
      Y = Y + r * (sN[1] - Y);
      VX = VX + r * (sN[2] - VX);
      VY = VY + r * (sN[3] - VY);
      psi = psi + r * (sN[4] - psi);
      om = om + r * (sN[5] - om);
      m = m + r * (sN[6] - m);
      propBurned -= (1.0 - r) * dmStep; // dernier pas interpolé jusqu'au contact : seule la fraction r de l'ergol du pas est brûlée (fiche 76)
      t += r * dtStep;
      if (fullTrace) {
        const Lc = localFrame(X, Y, VX, VY);
        const propRemClamped = Math.max(0.0, propTotalReal - propBurned);
        fullTrace.push({
          t,
          xRelM: Lc.sDownrange - sBarge,
          zM: 0.0,
          vdMS: Lc.vd,
          vrMS: Lc.vr,
          thetaLocalRad: wrapAngle(Lc.al - psi),
          omegaRadS: -om,
          gimbalRad: 0.0,
          throttle: 0.0,
          thrustN: 0.0,
          nEngines: 0,
          rcsSign: 0,
          massKg: m,
          propRemainingKg: propRemClamped,
          propRemainingPct: (propRemClamped / Math.max(propTotalReal, 1.0)) * 100.0,
          loadFactorG: 1.0,
          twr: 0.0,
          mach: 0.0,
          qDynPa: 0.0,
          heatFluxKWm2: 0.0,
          gridFinEff: 1.0,
          tGoEstS: 0.0,
          kMass,
          phase: 'TOUCHDOWN',
        });
      }
      break;
    }

    [X, Y, VX, VY, psi, om, m] = sN;
    t += dtStep;
  }

  const Lf = localFrame(X, Y, VX, VY);
  const xContactM = Lf.sDownrange - sBarge;
  const tiltContactDeg = wrapAngle(Lf.al - psi) * RAD_TO_DEG;
  const lim = spec.landingLimits;
  let outcome: LandingOutcome;
  if (Lf.h > 1.0) outcome = 'temps';
  else if (propEmpty && Math.abs(Lf.vr) > lim.vContactMaxMS) outcome = 'panne_ergols';
  else if (Math.abs(Lf.vr) > lim.vContactMaxMS) outcome = hStop !== null ? 'retombe' : 'ecrase';
  else if (Math.abs(xContactM) > lim.bargeHalfWidthM) outcome = 'hors_barge';
  else if (Math.abs(tiltContactDeg) > lim.tiltContactMaxDeg || Math.abs(Lf.vd) > lim.vLatMaxMS) outcome = 'bascule';
  else outcome = 'pose';

  return {
    guidanceName: guidance.name,
    outcome,
    vContactMS: Lf.vr,
    vxContactMS: Lf.vd,
    xContactM,
    tiltContactDeg,
    propellantUsedKg: mReal0 - m,
    burnDurationS: tIgn === null ? 0.0 : (tStop ?? t) - tIgn,
    ignitionAltM: hIgn,
    ignitionTimeS: tIgn,
    stopAltM: hStop,
    tEndS: t,
    maxTiltDeg,
    maxGimbalDeg,
    apogeeM: apogee,
    sBargeM: sBarge,
    maxQPa: maxQ,
    maxHeatFluxKWm2: maxFlux,
    tFlipDoneS: tFlipDone,
    tEntryStartS: tEntryStart,
    tEntryEndS: tEntryEnd,
    propellantRemainingKg: propTotalReal - propBurned,
    propellantAtIgnitionKg: propAtIgn,
    propellantRequiredAtIgnitionKg: propReqAtIgn,
    phasesVisited,
    ...(fullTrace ? { fullTrace } : {}),
  };
}

/**
 * Loi de freinage rétrograde pure (sans cible latérale xM) utilisée pour trouver le point
 * de chute naturel (emplacement de la barge) et la trajectoire nominale des ailerons à grille.
 * Éteint la vitesse horizontale vd (gravity-turn rétrograde) exactement comme en préparation de mission.
 */
function makeNominalRetroBrakingGuidance(): LandingGuidanceLaw {
  return {
    name: 'internal-nominal-retro',
    reset() {},
    shouldIgnite(obs: LandingGuidanceObservation): boolean {
      if (obs.vzMS >= 0.0) return false;
      const zSafe = Math.max(obs.zM, 0.1);
      const tgo = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
      const aReq = Math.hypot((obs.vzMS * obs.vzMS) / (2.0 * zSafe) + G0, obs.vxMS / Math.max(tgo - 2.0, 1.0)) - G0;
      const aMax = obs.thrust1NominalN / obs.mEstKg - G0;
      const aMin = (obs.minThrottle * obs.thrust1NominalN + Math.abs(obs.dragZEstN)) / obs.mEstKg - G0;
      return aReq >= aMin + 0.5 * (aMax - aMin);
    },
    compute(obs: LandingGuidanceObservation, out: LandingGuidanceCommand): void {
      const zSafe = Math.max(obs.zM, 0.1);
      const tgo = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
      const aZ = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
      const fZ = obs.mEstKg * (aZ + G0) - obs.dragZEstN;
      const aX = -obs.vxMS / Math.max(tgo - 1.5, 1.0);
      const iDispo = fZ >= obs.thrust1NominalN ? 0.0 : Math.acos(clamp(fZ / obs.thrust1NominalN, 0.0, 1.0));
      const iMax = Math.min(obs.zM > 350.0 ? 28.0 * DEG_TO_RAD : 12.0 * DEG_TO_RAD * clamp(obs.zM / 120.0, 0.2, 1.0), iDispo);
      const phi = clamp(Math.atan2(obs.mEstKg * aX, Math.max(fZ, 1.0)), -iMax, iMax);
      const f = clamp(fZ / (Math.cos(phi) * obs.thrust1NominalN), obs.minThrottle, 1.0);
      const inertia = (obs.mEstKg * obs.stageLengthM * obs.stageLengthM) / 12.0;
      const b = (f * obs.thrust1NominalN * obs.lEngineM) / Math.max(inertia, 1.0);
      const gimbal =
        b > 1e-6
          ? clamp((4.0 * (obs.thetaRad - phi) + 3.2 * obs.omegaRadS) / b, -obs.gimbalMaxRad, obs.gimbalMaxRad)
          : 0.0;
      out.throttle = f;
      out.targetTiltRad = phi;
      out.gimbalRad = gimbal;
      out.tGoEstS = tgo;
    },
  };
}

/**
 * Calcule le point de chute nominal (emplacement de la barge) et la trajectoire de descente
 * de référence pour les ailerons à grille (vol sans vent ni erreurs, avec le même intégrateur RK4).
 */
export function computeNominalReturnReference(
  spec: FirstStageReturnSpec,
  baseScenario: FullReturnScenario = {},
): { sBargeM: number; ref: RefPoint[] } {
  const rawRef: RefPoint[] = [];
  const nom = simulateFullReturn(
    spec,
    makeNominalRetroBrakingGuidance(),
    {
      ...baseScenario,
      windHorizontalMS: 0.0,
      massErrorFrac: 0.0,
      thrustErrorFrac: 0.0,
      dragErrorFrac: 0.0,
      sBargeM: 0.0,
      dtS: 0.02,
    },
    { sBargeM: 0.0, ref: [], recordRefOut: rawRef },
  );
  const sBargeM = nom.xContactM;
  const ref = rawRef.map((p) => ({ h: p.h, x: p.x - sBargeM, vd: p.vd }));
  return { sBargeM, ref };
}
