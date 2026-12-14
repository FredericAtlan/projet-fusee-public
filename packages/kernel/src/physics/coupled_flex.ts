import { RAD_TO_DEG, type PropulsionTableSpec, type VehicleSpec } from '@projetfusee/specs';
import { jorgensenNormalAndMoment } from './aerodynamics.js';
import { DEFAULT_EMA_PARAMS, EmaActuator5thOrder, type EmaParams } from './ema_tvc.js';
import { MILES_PREFACTOR_NOMINAL, computeCylindricalSloshMode, type SloshModeParams } from './slosh.js';
import { gust1MinusCos } from './wind.js';

/**
 * Dynamique couplée lanceur souple–ergols–tuyère (Orr 2011 / Barrows & Orr 2021)
 * + extension D1 : charges aérodynamiques réparties sur >= 5 tronçons excitant les modes de flexion.
 *
 * 5 DDL généralisés : q = [z, theta, rho_s, eta_1, eta_2].
 */

export interface AeroFlexStation {
  /** Position longitudinale depuis le CG [m] (+ vers le nez). */
  readonly xFromCgM: number;
  /** Fraction de portance locale portée par ce tronçon (somme = 1). */
  readonly liftWeight: number;
  /** Déformées modales [phi_1(x), phi_2(x)] [1/sqrt(kg)]. */
  readonly phi: readonly [number, number];
  /** Pentes modales [psi_1(x), psi_2(x)] [1/(m*sqrt(kg))]. */
  readonly psi: readonly [number, number];
}

export interface FlexibleVehicleParams {
  readonly mFixed: number;
  readonly iFixed: number;
  readonly thrustN: number;
  readonly lGimbal: number;
  readonly mEngine: number;
  readonly lEngine: number;
  readonly iEnginePivot: number;
  readonly tankRadiusM: number;
  readonly tankFillHeightM: number;
  readonly tankLiquidMassKg: number;
  readonly tankBottomXM: number;
  readonly baffleWidthM: number;
  readonly baffleDepthM: number;
  readonly sloshWaveAmpM: number;
  readonly milesPrefactor: number;
  readonly muModes: readonly [number, number];
  readonly freqModesHz: readonly [number, number];
  readonly zetaModes: readonly [number, number];
  readonly phiGimbal: readonly [number, number];
  readonly psiGimbal: readonly [number, number];
  readonly phiSlosh: readonly [number, number];
  readonly psiImu: readonly [number, number];
  readonly qDynPa: number;
  readonly sRefM2: number;
  readonly cNaPerRad: number;
  readonly xCpM: number;
  readonly vAirMS: number;
  /** D1 : stations réparties (>= 5) pour exciter les modes de flexion par l'aérodynamique. */
  readonly aeroStations: readonly AeroFlexStation[];
}

/**
 * Stations aérodynamiques par défaut (6 tronçons le long de la poutre de 19 m,
 * déformées poutre libre-libre cohérentes avec phi_gimbal et x_cp — hypothèse D1).
 */
export const DEFAULT_AERO_STATIONS: readonly AeroFlexStation[] = [
  // Nez / coiffe (porte l'essentiel de la portance de corps élancé)
  { xFromCgM: 8.4, liftWeight: 0.55, phi: [0.015, 0.018], psi: [0.0028, 0.0055] },
  // Haut fuselage / inter-étage
  { xFromCgM: 5.5, liftWeight: 0.20, phi: [0.007, 0.002], psi: [0.0022, 0.0032] },
  // Réservoir haut
  { xFromCgM: 2.0, liftWeight: 0.10, phi: [-0.002, -0.009], psi: [0.0009, -0.0008] },
  // Milieu fuselage (près CG / slosh)
  { xFromCgM: -1.0, liftWeight: 0.06, phi: [-0.005, 0.004], psi: [-0.0005, -0.0025] },
  // Réservoir bas
  { xFromCgM: -4.0, liftWeight: 0.05, phi: [0.002, 0.008], psi: [-0.0016, 0.0012] },
  // Jupe moteur / culot
  { xFromCgM: -7.0, liftWeight: 0.04, phi: [0.012, -0.014], psi: [-0.0022, 0.0045] },
];

export const DEFAULT_FLEX_PARAMS: Readonly<FlexibleVehicleParams> = {
  mFixed: 15_200.0,
  iFixed: 3.1e5,
  thrustN: 220_000.0,
  lGimbal: 7.0,
  mEngine: 180.0,
  lEngine: 0.55,
  iEnginePivot: 96.45,
  tankRadiusM: 0.8,
  tankFillHeightM: 2.4,
  tankLiquidMassKg: 6_000.0,
  tankBottomXM: -1.5,
  baffleWidthM: 0.08,
  baffleDepthM: 0.08,
  sloshWaveAmpM: 0.06,
  milesPrefactor: MILES_PREFACTOR_NOMINAL,
  muModes: [1.0, 1.0],
  freqModesHz: [3.6, 10.2],
  zetaModes: [0.008, 0.012],
  phiGimbal: [0.012, -0.014],
  psiGimbal: [-0.0022, 0.0045],
  phiSlosh: [-0.005, 0.006],
  psiImu: [0.002, 0.001],
  qDynPa: 28_000.0,
  sRefM2: 2.01,
  cNaPerRad: 3.2,
  xCpM: 3.0,
  vAirMS: 260.0,
  aeroStations: DEFAULT_AERO_STATIONS,
};

/** Dérive les paramètres souples cohérents depuis VehicleSpec + PropulsionTable à un point de vol. */
export function deriveFlexParamsFromVehicle(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flightPoint: {
    massKg: number;
    pAmbPa: number;
    qDynPa: number;
    vAirMS: number;
    throttle?: number;
  },
  overrides: Partial<FlexibleVehicleParams> = {},
): FlexibleVehicleParams {
  const mass = flightPoint.massKg;
  const dmTot = Math.max(vehicle.mass.m0Kg - vehicle.mass.mDryKg, 1e-6);
  const frac = Math.max(0.0, Math.min(1.0, (mass - vehicle.mass.mDryKg) / dmTot));
  const iYy =
    vehicle.inertia.dryBodyKgM2[1] +
    frac * (vehicle.inertia.fullBodyKgM2[1] - vehicle.inertia.dryBodyKgM2[1]);

  const liquid = Math.min(DEFAULT_FLEX_PARAMS.tankLiquidMassKg, Math.max(mass - vehicle.mass.mDryKg, 0.0) * 0.5);
  const ss = propTable.steadyState;
  const thrustN =
    (flightPoint.throttle ?? 1.0) * Math.max(ss.thrustVacSsN - flightPoint.pAmbPa * ss.areaExitM2, 0.0);

  const jorg = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
  const alphaSmall = 1e-5;
  jorgensenNormalAndMoment(alphaSmall, vehicle, jorg);
  const cNa = jorg.cN / alphaSmall;

  return {
    ...DEFAULT_FLEX_PARAMS,
    mFixed: mass - liquid,
    iFixed: iYy,
    thrustN,
    lGimbal: vehicle.propulsion.lExitFromCgM,
    ...(vehicle.propulsion.gimbal
      ? { mEngine: vehicle.propulsion.gimbal.massKg, lEngine: vehicle.propulsion.gimbal.cgFromPivotM, iEnginePivot: vehicle.propulsion.gimbal.inertiaPivotKgM2 }
      : {}),
    tankLiquidMassKg: liquid,
    qDynPa: flightPoint.qDynPa,
    vAirMS: flightPoint.vAirMS,
    sRefM2: vehicle.geometry.sRefM2,
    cNaPerRad: cNa,
    xCpM: jorg.armCpAheadCgM,
    ...overrides,
  };
}

/** Filtre coupe-bande biquad continu d'ordre 2 (forme canonique contrôlable). */
export class BiquadNotchFilter {
  readonly w0: number;
  readonly zetaNum: number;
  readonly zetaDen: number;

  constructor(f0Hz: number, zetaNum: number, zetaDen: number) {
    this.w0 = 2.0 * Math.PI * f0Hz;
    this.zetaNum = zetaNum;
    this.zetaDen = zetaDen;
  }

  /** Écrit dz=[dz1, dz2] dans `outDz` et retourne y_out. */
  rhsAndOutput(z1: number, z2: number, u: number, outDz: Float64Array, offset = 0): number {
    outDz[offset] = z2;
    outDz[offset + 1] = -this.w0 * this.w0 * z1 - 2.0 * this.zetaDen * this.w0 * z2 + u;
    return u + 2.0 * (this.zetaNum - this.zetaDen) * this.w0 * z2;
  }
}

/** Résolution linéaire 5x5 par pivotage partiel (sans allocation externe si buffers réutilisés). */
function solve5x5(mFlat: Float64Array, rhs: Float64Array, out: Float64Array): void {
  const a = new Float64Array(25);
  const b = new Float64Array(5);
  a.set(mFlat);
  b.set(rhs);

  for (let col = 0; col < 5; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(a[col * 5 + col]!);
    for (let r = col + 1; r < 5; r += 1) {
      const v = Math.abs(a[r * 5 + col]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      for (let c = col; c < 5; c += 1) {
        const tmp = a[col * 5 + c]!;
        a[col * 5 + c] = a[pivotRow * 5 + c]!;
        a[pivotRow * 5 + c] = tmp;
      }
      const tb = b[col]!;
      b[col] = b[pivotRow]!;
      b[pivotRow] = tb;
    }
    const diag = a[col * 5 + col]!;
    for (let r = col + 1; r < 5; r += 1) {
      const factor = a[r * 5 + col]! / diag;
      a[r * 5 + col] = 0.0;
      for (let c = col + 1; c < 5; c += 1) {
        a[r * 5 + c] = a[r * 5 + c]! - factor * a[col * 5 + c]!;
      }
      b[r] = b[r]! - factor * b[col]!;
    }
  }

  for (let r = 4; r >= 0; r -= 1) {
    let sum = b[r]!;
    for (let c = r + 1; c < 5; c += 1) {
      sum -= a[r * 5 + c]! * out[c]!;
    }
    out[r] = sum / a[r * 5 + r]!;
  }
}

export interface CoupledFlexOptions {
  aeroEnabled?: boolean;
  dampingEnabled?: boolean;
  sloshEnabled?: boolean;
  /** D1 : répartit les charges aérodynamiques sur les stations pour exciter eta_1 et eta_2. */
  distributedAeroFlex?: boolean;
}

/**
 * Système mécanique couplé à 5 DDL généralisés q = [z, theta, rho_s, eta_1, eta_2].
 */
export class CoupledFlexibleRocket {
  readonly p: FlexibleVehicleParams;
  readonly aeroEnabled: boolean;
  readonly dampingEnabled: boolean;
  readonly sloshEnabled: boolean;
  readonly distributedAeroFlex: boolean;
  readonly slosh: SloshModeParams;
  readonly xSlosh: number;
  readonly omegaTwdForce: number;
  readonly omegaTwdMoment: number;

  private readonly mFlat = new Float64Array(25);
  private readonly kDiag = new Float64Array(5);
  private readonly dDiag = new Float64Array(5);
  private readonly qExt = new Float64Array(5);
  private readonly rhsVec = new Float64Array(5);

  constructor(params: FlexibleVehicleParams = DEFAULT_FLEX_PARAMS, opts: CoupledFlexOptions = {}) {
    this.p = params;
    this.aeroEnabled = opts.aeroEnabled ?? true;
    this.dampingEnabled = opts.dampingEnabled ?? true;
    this.sloshEnabled = opts.sloshEnabled ?? true;
    this.distributedAeroFlex = opts.distributedAeroFlex ?? false;

    const aAx = Math.max(params.thrustN / Math.max(params.mFixed + params.tankLiquidMassKg, 1.0), 9.81);
    this.slosh = computeCylindricalSloshMode({
      radiusM: params.tankRadiusM,
      fillHeightM: params.tankFillHeightM,
      liquidMassKg: params.tankLiquidMassKg,
      aAxialMS2: aAx,
      mode: 1,
      baffleWidthM: params.baffleWidthM,
      baffleDepthM: params.baffleDepthM,
      waveAmpM: params.sloshWaveAmpM,
      milesPrefactor: params.milesPrefactor,
    });
    this.xSlosh = params.tankBottomXM + this.slosh.heightFromBottomAiaa2021M;

    this.omegaTwdForce = Math.sqrt(params.thrustN / (params.mEngine * params.lEngine));
    this.omegaTwdMoment = Math.sqrt(
      (params.thrustN * params.lGimbal) /
        (params.iEnginePivot + params.mEngine * params.lEngine * params.lGimbal),
    );

    // Pré-calcul des matrices M (5x5), K (diag) et D (diag)
    const mS = this.sloshEnabled ? this.slosh.massKg : 1e-6;
    const bS = [1.0, this.xSlosh, 1.0, params.phiSlosh[0], params.phiSlosh[1]];
    const mDiag = [params.mFixed, params.iFixed, 0.0, params.muModes[0], params.muModes[1]];
    for (let r = 0; r < 5; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        this.mFlat[r * 5 + c] = (r === c ? mDiag[r]! : 0.0) + mS * bS[r]! * bS[c]!;
      }
    }

    const w1 = 2.0 * Math.PI * params.freqModesHz[0];
    const w2 = 2.0 * Math.PI * params.freqModesHz[1];
    this.kDiag[0] = 0.0;
    this.kDiag[1] = 0.0;
    this.kDiag[2] = mS * this.slosh.omegaRadS * this.slosh.omegaRadS;
    this.kDiag[3] = params.muModes[0] * w1 * w1;
    this.kDiag[4] = params.muModes[1] * w2 * w2;

    if (this.dampingEnabled) {
      this.dDiag[0] = 0.0;
      this.dDiag[1] = 0.0;
      this.dDiag[2] = 2.0 * this.slosh.zetaMiles * mS * this.slosh.omegaRadS;
      this.dDiag[3] = 2.0 * params.zetaModes[0] * params.muModes[0] * w1;
      this.dDiag[4] = 2.0 * params.zetaModes[1] * params.muModes[1] * w2;
    }
  }

  /** Énergie mécanique totale E = 0.5*q_dot^T M q_dot + 0.5*q^T K q [J]. */
  mechanicalEnergy(q: Float64Array, qDot: Float64Array): number {
    let kinetic = 0.0;
    let potential = 0.0;
    for (let r = 0; r < 5; r += 1) {
      let mQd = 0.0;
      for (let c = 0; c < 5; c += 1) {
        mQd += this.mFlat[r * 5 + c]! * qDot[c]!;
      }
      kinetic += qDot[r]! * mQd;
      potential += this.kDiag[r]! * q[r]! * q[r]!;
    }
    return 0.5 * (kinetic + potential);
  }

  /** Mesure IMU contaminée par les pentes modales (Ganet-Schoeller 2017). */
  imuMeasurement(q: Float64Array, qOffset: number, qDot: Float64Array, qDotOffset: number): [number, number] {
    const psi = this.p.psiImu;
    const thetaImu = q[qOffset + 1]! + psi[0] * q[qOffset + 3]! + psi[1] * q[qOffset + 4]!;
    const qGy = qDot[qDotOffset + 1]! + psi[0] * qDot[qDotOffset + 3]! + psi[1] * qDot[qDotOffset + 4]!;
    return [thetaImu, qGy];
  }

  /**
   * Calcule q_ddot (5 DDL) dans `out[outOffset..outOffset+4]`.
   * Inclut TVC + TWD + side-loads + aéro (concentrée ou répartie D1 sur les modes de flexion).
   */
  accelerations(
    q: Float64Array,
    qOffset: number,
    qDot: Float64Array,
    qDotOffset: number,
    beta: number,
    betaDdot: number,
    windLatMS: number,
    sideLoadN: number,
    out: Float64Array,
    outOffset = 0,
  ): void {
    const p = this.p;
    const zDot = qDot[qDotOffset]!;
    const theta = q[qOffset + 1]!;
    const thetaDot = qDot[qDotOffset + 1]!;
    const eta1 = q[qOffset + 3]!;
    const eta2 = q[qOffset + 4]!;
    const eta1Dot = qDot[qDotOffset + 3]!;
    const eta2Dot = qDot[qDotOffset + 4]!;

    // 1. TVC + Tail-Wags-Dog + follower force
    const slopeGimbal = p.psiGimbal[0] * eta1 + p.psiGimbal[1] * eta2;
    const fLatGimbal = p.thrustN * (beta + slopeGimbal) + p.mEngine * p.lEngine * betaDdot + sideLoadN;
    const tauPivotReact = -p.iEnginePivot * betaDdot;

    this.qExt[0] = fLatGimbal;
    this.qExt[1] = -p.lGimbal * fLatGimbal + tauPivotReact;
    this.qExt[2] = 0.0;
    this.qExt[3] = p.phiGimbal[0] * fLatGimbal + p.psiGimbal[0] * tauPivotReact;
    this.qExt[4] = p.phiGimbal[1] * fLatGimbal + p.psiGimbal[1] * tauPivotReact;

    // 2. Aérodynamique (concentrée v6/S5 ou répartie D1 sur >= 5 tronçons)
    if (this.aeroEnabled) {
      const vAir = Math.max(p.vAirMS, 1.0);
      const qSCna = p.qDynPa * p.sRefM2 * p.cNaPerRad;
      if (!this.distributedAeroFlex) {
        const alpha = theta - (zDot - windLatMS) / vAir;
        const fN = qSCna * alpha;
        this.qExt[0] = this.qExt[0]! + fN;
        this.qExt[1] = this.qExt[1]! + p.xCpM * fN;
      } else {
        // D1 : portance répartie par tronçon avec incidence locale (corps rigide + pente & vitesse modales)
        // Normalisation du bras de levier pour conserver le moment statique total xCpM * fN à flexion nulle.
        let sumW = 0.0;
        let sumWX = 0.0;
        for (const st of p.aeroStations) {
          sumW += st.liftWeight;
          sumWX += st.liftWeight * st.xFromCgM;
        }
        const xScale = Math.abs(sumWX) > 1e-6 ? (p.xCpM * sumW) / sumWX : 1.0;

        for (const st of p.aeroStations) {
          const wFrac = st.liftWeight / Math.max(sumW, 1e-9);
          const xEff = st.xFromCgM * xScale;
          const vLocalZ =
            zDot + xEff * thetaDot + st.phi[0] * eta1Dot + st.phi[1] * eta2Dot;
          const slopeLocal = theta + st.psi[0] * eta1 + st.psi[1] * eta2;
          const alphaLocal = slopeLocal - (vLocalZ - windLatMS) / vAir;
          const fLocal = qSCna * wFrac * alphaLocal;

          this.qExt[0] = this.qExt[0]! + fLocal;
          this.qExt[1] = this.qExt[1]! + xEff * fLocal;
          this.qExt[3] = this.qExt[3]! + st.phi[0] * fLocal;
          this.qExt[4] = this.qExt[4]! + st.phi[1] * fLocal;
        }
      }
    }

    for (let i = 0; i < 5; i += 1) {
      this.rhsVec[i] =
        this.qExt[i]! - this.dDiag[i]! * qDot[qDotOffset + i]! - this.kDiag[i]! * q[qOffset + i]!;
    }

    if (outOffset === 0 && out.length === 5) {
      solve5x5(this.mFlat, this.rhsVec, out);
    } else {
      const tmpOut = new Float64Array(5);
      solve5x5(this.mFlat, this.rhsVec, tmpOut);
      for (let i = 0; i < 5; i += 1) {
        out[outOffset + i] = tmpOut[i]!;
      }
    }
  }
}

export interface ClosedLoopGustGains {
  readonly kp: number;
  readonly kd: number;
  readonly notchF0Hz: number;
  readonly notchZetaNum: number;
  readonly notchZetaDen: number;
}

export interface ClosedLoopGustOptions {
  readonly emaParams?: EmaParams;
  readonly useNotch?: boolean;
  readonly windGustMS?: number;
  readonly gustStartS?: number;
  readonly gustDurationS?: number;
  readonly tEndS?: number;
  readonly dtOutS?: number;
  readonly dtInternalS?: number;
  /** Pour concordance C4 : multiplicateur de gain de boucle k (défaut 1.0). */
  readonly loopGainMultiplier?: number;
  /** Pour concordance C4 : retard pur additionnel dans la chaîne de commande [s] (défaut 0.0). */
  readonly extraDelayS?: number;
  /** Perturbation initiale en tangage [rad] (utile pour les tests de stabilité C4 sans rafale). */
  readonly initialThetaRad?: number;
  /** Perturbation initiale sur le 1er mode de flexion [m*sqrt(kg)] (excite le mode souple en C4). */
  readonly initialEta1?: number;
}

export interface ClosedLoopGustResult {
  readonly t: number[];
  readonly zM: number[];
  readonly thetaDeg: number[];
  readonly rhoSM: number[];
  readonly eta1: number[];
  readonly eta2: number[];
  readonly betaDeg: number[];
  readonly iQA: number[];
}

/**
 * Simulation temporelle couplée 17 états :
 *   [0..4]   q     = [z, theta, rho_s, eta_1, eta_2]
 *   [5..9]   q_dot
 *   [10..14] x_ema = [beta, beta_dot, theta_m, theta_m_dot, i_q]
 *   [15..16] z_nf  = état interne du filtre coupe-bande (notch)
 *
 * Utilise le splitting de Strang multi-cadence avec intégrateur exponentiel exact sur i_q
 * (sans solveur implicite lourd ni inversion matricielle 17x17).
 */
export function simulateClosedLoopGust(
  vehicle: CoupledFlexibleRocket,
  gains: ClosedLoopGustGains,
  opts: ClosedLoopGustOptions = {},
): ClosedLoopGustResult {
  const ema = new EmaActuator5thOrder(opts.emaParams ?? DEFAULT_EMA_PARAMS);
  const notch = new BiquadNotchFilter(gains.notchF0Hz, gains.notchZetaNum, gains.notchZetaDen);
  const useNotch = opts.useNotch ?? true;
  const windGustMS = opts.windGustMS ?? 15.0;
  const gustStartS = opts.gustStartS ?? 0.5;
  const gustDurationS = opts.gustDurationS ?? 1.5;
  const tEndS = opts.tEndS ?? 6.0;
  const dtOutS = opts.dtOutS ?? 0.005;
  const dtIntMax = opts.dtInternalS ?? 0.0005;
  const kLoop = opts.loopGainMultiplier ?? 1.0;
  const extraDelayS = Math.max(opts.extraDelayS ?? 0.0, 0.0);

  // Buffer circulaire de retard pur si extraDelayS > 0
  const nSubPerOut = Math.max(1, Math.ceil(dtOutS / dtIntMax));
  const h = dtOutS / nSubPerOut;
  const delaySteps = extraDelayS > 0.0 ? Math.max(1, Math.round(extraDelayS / h)) : 0;
  const delayBuf = new Float64Array(Math.max(1, delaySteps + 1));
  let delayHead = 0;

  // États : q(5), qDot(5), ema(5), notch(2)
  const q = new Float64Array(5);
  const qDot = new Float64Array(5);
  const xEma = new Float64Array(5);
  const zNf = new Float64Array(2);
  if (opts.initialThetaRad) {
    q[1] = opts.initialThetaRad;
  }
  if (opts.initialEta1) {
    q[3] = opts.initialEta1;
  }

  // Scratch RK4 pour les 16 états lents/mécaniques (q 5 + qDot 5 + emaMech 4 + notch 2)
  const slow = new Float64Array(16);
  const k1 = new Float64Array(16);
  const k2 = new Float64Array(16);
  const k3 = new Float64Array(16);
  const k4 = new Float64Array(16);
  const tmp = new Float64Array(16);
  const qTmp = new Float64Array(5);
  const qDotTmp = new Float64Array(5);
  const qDdot = new Float64Array(5);
  const emaFullTmp = new Float64Array(5);
  const emaRhsTmp = new Float64Array(5);
  const dzTmp = new Float64Array(2);

  const packSlow = (): void => {
    for (let i = 0; i < 5; i += 1) {
      slow[i] = q[i]!;
      slow[5 + i] = qDot[i]!;
    }
    slow[10] = xEma[0]!;
    slow[11] = xEma[1]!;
    slow[12] = xEma[2]!;
    slow[13] = xEma[3]!;
    slow[14] = zNf[0]!;
    slow[15] = zNf[1]!;
  };

  const unpackSlow = (): void => {
    for (let i = 0; i < 5; i += 1) {
      q[i] = slow[i]!;
      qDot[i] = slow[5 + i]!;
    }
    xEma[0] = slow[10]!;
    xEma[1] = slow[11]!;
    xEma[2] = slow[12]!;
    xEma[3] = slow[13]!;
    zNf[0] = slow[14]!;
    zNf[1] = slow[15]!;
  };

  const evalSlowRhs = (
    t: number,
    st: Float64Array,
    iQFixed: number,
    delayedCmdOverride: number | null,
    dy: Float64Array,
  ): number => {
    for (let i = 0; i < 5; i += 1) {
      qTmp[i] = st[i]!;
      qDotTmp[i] = st[5 + i]!;
    }
    const [thetaImu, qGy] = vehicle.imuMeasurement(qTmp, 0, qDotTmp, 0);
    const uPd = gains.kp * thetaImu + gains.kd * qGy;
    const uFilt = notch.rhsAndOutput(st[14]!, st[15]!, uPd, dzTmp, 0);
    const rawCmd = kLoop * (useNotch ? uFilt : uPd);
    const betaCmd = delayedCmdOverride !== null ? delayedCmdOverride : rawCmd;

    emaFullTmp[0] = st[10]!;
    emaFullTmp[1] = st[11]!;
    emaFullTmp[2] = st[12]!;
    emaFullTmp[3] = st[13]!;
    emaFullTmp[4] = iQFixed;
    const betaDdot = ema.rhs(emaFullTmp, 0, betaCmd, emaRhsTmp, 0);

    const wGust = gust1MinusCos(t - gustStartS, windGustMS, gustDurationS);
    vehicle.accelerations(qTmp, 0, qDotTmp, 0, st[10]!, betaDdot, wGust, 0.0, qDdot, 0);

    for (let i = 0; i < 5; i += 1) {
      dy[i] = qDotTmp[i]!;
      dy[5 + i] = qDdot[i]!;
    }
    dy[10] = emaRhsTmp[0]!;
    dy[11] = emaRhsTmp[1]!;
    dy[12] = emaRhsTmp[2]!;
    dy[13] = emaRhsTmp[3]!;
    dy[14] = dzTmp[0]!;
    dy[15] = dzTmp[1]!;
    return rawCmd;
  };

  const res: ClosedLoopGustResult = {
    t: [0.0],
    zM: [q[0]!],
    thetaDeg: [q[1]! * RAD_TO_DEG],
    rhoSM: [q[2]!],
    eta1: [q[3]!],
    eta2: [q[4]!],
    betaDeg: [xEma[0]! * RAD_TO_DEG],
    iQA: [xEma[4]!],
  };

  const nOut = Math.round(tEndS / dtOutS);
  let iQ = xEma[4]!;
  packSlow();

  for (let o = 1; o <= nOut; o += 1) {
    const tFrameStart = (o - 1) * dtOutS;
    for (let s = 0; s < nSubPerOut; s += 1) {
      const t0 = tFrameStart + s * h;

      // Calcul de la commande courante (ou retardée pour C4)
      let delayedCmd: number | null = null;
      if (delaySteps > 0) {
        const readIdx = (delayHead + 1) % delayBuf.length;
        delayedCmd = delayBuf[readIdx]!;
      }

      // 1. Demi-pas exponentiel exact sur le courant stator raide i_q (Strang)
      const [th0, qg0] = vehicle.imuMeasurement(slow, 0, slow, 5);
      const uPd0 = gains.kp * th0 + gains.kd * qg0;
      const uFilt0 = uPd0 + 2.0 * (notch.zetaNum - notch.zetaDen) * notch.w0 * slow[15]!;
      const cmd0 = delayedCmd !== null ? delayedCmd : kLoop * (useNotch ? uFilt0 : uPd0);
      iQ = ema.stepCurrentExact(slow[12]!, slow[13]!, iQ, cmd0, 0.5 * h);

      // 2. Pas RK4 couplé sur les 16 autres états (Orr + mécanique EMA + notch)
      const rawCmdStart = evalSlowRhs(t0, slow, iQ, delayedCmd, k1);
      for (let i = 0; i < 16; i += 1) tmp[i] = slow[i]! + 0.5 * h * k1[i]!;
      evalSlowRhs(t0 + 0.5 * h, tmp, iQ, delayedCmd, k2);
      for (let i = 0; i < 16; i += 1) tmp[i] = slow[i]! + 0.5 * h * k2[i]!;
      evalSlowRhs(t0 + 0.5 * h, tmp, iQ, delayedCmd, k3);
      for (let i = 0; i < 16; i += 1) tmp[i] = slow[i]! + h * k3[i]!;
      evalSlowRhs(t0 + h, tmp, iQ, delayedCmd, k4);

      const sixth = h / 6.0;
      for (let i = 0; i < 16; i += 1) {
        slow[i] = slow[i]! + sixth * (k1[i]! + 2.0 * k2[i]! + 2.0 * k3[i]! + k4[i]!);
      }

      // 3. Second demi-pas exponentiel exact sur i_q (Strang)
      const [th1, qg1] = vehicle.imuMeasurement(slow, 0, slow, 5);
      const uPd1 = gains.kp * th1 + gains.kd * qg1;
      const uFilt1 = uPd1 + 2.0 * (notch.zetaNum - notch.zetaDen) * notch.w0 * slow[15]!;
      const cmd1 = delayedCmd !== null ? delayedCmd : kLoop * (useNotch ? uFilt1 : uPd1);
      iQ = ema.stepCurrentExact(slow[12]!, slow[13]!, iQ, cmd1, 0.5 * h);

      if (delaySteps > 0) {
        delayHead = (delayHead + 1) % delayBuf.length;
        delayBuf[delayHead] = rawCmdStart;
      }
    }

    unpackSlow();
    xEma[4] = iQ;
    const tNow = Number((o * dtOutS).toFixed(9));
    res.t.push(tNow);
    res.zM.push(q[0]!);
    res.thetaDeg.push(q[1]! * RAD_TO_DEG);
    res.rhoSM.push(q[2]!);
    res.eta1.push(q[3]!);
    res.eta2.push(q[4]!);
    res.betaDeg.push(xEma[0]! * RAD_TO_DEG);
    res.iQA.push(xEma[4]!);
  }

  return res;
}
