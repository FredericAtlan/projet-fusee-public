import {
  DEG_TO_RAD,
  DIAG_INDEX,
  G0,
  N_DIAG,
  N_STATES,
  RAD_TO_DEG,
  R_EARTH_STD,
  STATE_INDEX,
  tr,
  WGS84_OMEGA_E,
  type FlightPhase,
  type GncCommand,
  type GncController,
  type GncObservation,
  type KernelEvent,
  type KernelStateView,
  type LaunchKernel,
  type PropulsionTableSpec,
  type ScenarioSpec,
  type SubsystemManifest,
  type VehicleSpec,
} from '@projetfusee/specs';
import { SeededPrng } from './math/prng.js';
import { SensorModel, type SensorModelSpec } from './physics/sensor_model.js';
import { KERNEL_N1_SUBSYSTEM_MANIFESTS, KERNEL_N2_SUBSYSTEM_MANIFESTS } from './manifests.js';
import {
  computeAeroBodyForces,
  computeDynamicCgM,
  transonicCpShiftM,
  type JorgensenOut,
} from './physics/aerodynamics.js';
import { us76Atmosphere, type AtmosOut } from './physics/atmosphere.js';
import { DEFAULT_EMA_PARAMS, EMA_MAX_SUBSTEP_S, EmaActuator5thOrder, type EmaParams } from './physics/ema_tvc.js';
import { computeOsculatingOrbit, type OrbitalElementsOut } from './physics/orbital_mechanics.js';
import { PropulsionTableModel, type PropulsionOut } from './physics/propulsion.js';
import { MILES_PREFACTOR_NOMINAL, computeCylindricalSloshModeOut, type SloshModeParamsMutable } from './physics/slosh.js';
import { WindField3D, type WindFieldConfig } from './physics/wind.js';
import {
  dcmBNedToEulerZyx,
  dcmEcefToNed,
  dcmEciToEcef,
  dcmToQuat,
  ecefToGeodetic,
  geodeticToEcef,
  gravityJ2Eci,
  gravitySphericalEci,
  jetDampingTorqueBody,
  mat3MulMat3,
  mat3MulMat3T,
  mat3MulVec,
  mat3TMulVec,
  quatDerivative,
  quatToDcm,
  type EulerZyxOut,
  type GeodeticOut,
} from './physics/wgs84.js';

/**
 * Noyau physique couplé TypeScript (couche N1 active, slots N2/N3 réservés dans le même bus).
 *
 * - État contigu Float64Array(44) sans allocation dans la boucle interne.
 * - Position intégrée en déplacement relatif au pas de tir : r_eci(t) = r_eci_0 + dr_eci(t).
 * - Renormalisation géométrique du quaternion sur S^3 à chaque sous-pas RK4.
 */
export class RocketKernel implements LaunchKernel {
  private readonly state = new Float64Array(N_STATES);
  private readonly rEci0 = new Float64Array(3);
  private readonly diag = new Float64Array(N_DIAG);

  // Buffers RK4 pré-alloués
  private readonly k1 = new Float64Array(N_STATES);
  private readonly k2 = new Float64Array(N_STATES);
  private readonly k3 = new Float64Array(N_STATES);
  private readonly k4 = new Float64Array(N_STATES);
  private readonly yTmp = new Float64Array(N_STATES);

  // Buffers scratch pré-alloués (zéro allocation en boucle interne)
  private readonly cEcefEci = new Float64Array(9);
  private readonly cNedEcef = new Float64Array(9);
  private readonly cNedEcef0 = new Float64Array(9);
  private readonly drNed0 = new Float64Array(3);
  private readonly cBEci = new Float64Array(9);
  private readonly cBEcef = new Float64Array(9);
  private readonly cBNed = new Float64Array(9);
  private readonly rEcef = new Float64Array(3);
  private readonly vRelEcef = new Float64Array(3);
  private readonly vNed = new Float64Array(3);
  private readonly windNed = new Float64Array(3);
  private readonly vAirNedView = new Float64Array(3);
  private readonly vAirB = new Float64Array(3);
  private readonly gEci = new Float64Array(3);
  private readonly fAeroB = new Float64Array(3);
  private readonly mAeroB = new Float64Array(3);
  private readonly fThrustB = new Float64Array(3);
  private readonly mTvcB = new Float64Array(3);
  private readonly fThrustEci = new Float64Array(3);
  private readonly fAeroEci = new Float64Array(3);
  private readonly fTotalEci = new Float64Array(3);
  private readonly mJetB = new Float64Array(3);
  private readonly qDot = new Float64Array(4);
  private readonly omegaView = new Float64Array(3);
  private readonly qInit = new Float64Array(4);

  // Accumulateurs exacts ΔV (Pack A1 : Tsiolkovski + pertes gravité/traînée/pilotage)
  private readonly dvRates = new Float64Array(4);
  private readonly dvK1 = new Float64Array(4);
  private readonly dvK2 = new Float64Array(4);
  private readonly dvK3 = new Float64Array(4);
  private readonly dvK4 = new Float64Array(4);
  private dvIdealMS = 0.0;
  private dvGravLossMS = 0.0;
  private dvDragLossMS = 0.0;
  private dvSteerLossMS = 0.0;

  private readonly orbitOut: OrbitalElementsOut = {
    specificEnergyJKg: 0,
    angularMomentumM2S: 0,
    semiMajorAxisM: 0,
    eccentricity: 0,
    apogeeAltM: 0,
    perigeeAltM: 0,
    inclinationDeg: 0,
  };
  private readonly sloshOut: SloshModeParamsMutable = {
    mode: 1,
    omegaRadS: 0,
    massKg: 0,
    pendulumLengthM: 0,
    heightFromBottomAiaa2021M: 0,
    heightFromBottomSp106SpringM: 0,
    zetaMiles: 0.002,
  };
  // Paramètres modaux dérivés du véhicule pour le couplage 3D temps réel (Pack B1)
  private flexF1FullHz = 3.6;
  private flexF2FullHz = 10.2;
  private flexZeta1 = 0.008;
  private flexZeta2 = 0.012;
  private flexPhiGimbal1 = 0.012;
  private flexPhiGimbal2 = -0.014;
  private flexPhiTip1 = 0.015;
  private flexPhiTip2 = 0.018;
  private flexPhiAero1 = 0.011;
  private flexPhiAero2 = 0.009;
  private flexPsiGimbal1 = -0.0022;
  private flexPsiGimbal2 = 0.0045;
  private flexPsiImu1 = 0.002;
  private flexPsiImu2 = 0.001;

  private readonly geoOut: GeodeticOut = { latRad: 0, lonRad: 0, altM: 0 };
  private readonly eulerOut: EulerZyxOut = { phiRad: 0, thetaRad: 0, psiRad: 0 };
  private readonly atmosOut: AtmosOut = {
    temperatureK: 288.15,
    pressurePa: 101_325,
    densityKgM3: 1.225,
    soundSpeedMS: 340.294,
    dynamicViscosityPaS: 1.789e-5,
  };
  private readonly jorgOut: JorgensenOut = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
  private readonly propOut: PropulsionOut = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
  private emaCmdPitch = 0.0;
  private emaCmdYaw = 0.0;
  private readonly twdScratch = new Float64Array(5);
  /** β̈ [tangage, lacet] de la tuyère retenu sur le pas courant (prédiction à mi-pas) et valeurs du pas précédent. */
  private readonly twdBdd = new Float64Array(2);
  private readonly twdBddPrev = new Float64Array(2);
  private twdHavePrev = false;
  private readonly gncCmd: GncCommand = { betaPitchRad: 0, betaYawRad: 0, throttle: 1 };
  private readonly prng = new SeededPrng(0);

  private vehicle: VehicleSpec | null = null;
  private scenario: ScenarioSpec | null = null;
  private controller: GncController | null = null;
  private propulsion: PropulsionTableModel | null = null;
  private windField: WindField3D | null = null;
  private emaPitch = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  private emaYaw = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);

  private t = 0.0;
  private phase: FlightPhase = 'ASCENT';
  private events: KernelEvent[] = [];
  private maxQuatNormErr = 0.0;
  private lastThrottle = 1.0;
  private lastVAirMS = 0.0;

  /** Configure un champ de vent 3D (profil moyen + rafale 1-cos + Dryden) pour les simulations N2/N3. */
  setWindField(cfg: WindFieldConfig | null): void {
    this.windField = cfg ? new WindField3D(cfg) : null;
  }

  private sensor: SensorModel | null = null;
  private readonly omegaSens = new Float64Array(3);
  private readonly cSens = new Float64Array(9);
  private engineFailure: { tS: number; thrustFraction: number } | null = null;

  /** Capteur d'attitude réaliste (bruit, biais, retard, échantillonnage) : désactivé par défaut (fiche 85). */
  setSensorModel(spec: SensorModelSpec | null): void {
    this.sensor = spec ? new SensorModel(spec) : null;
  }

  /** Panne moteur : à partir de tS la poussée et le débit sont multipliés par thrustFraction (ex. 8/9 pour un moteur sur neuf) ; désactivée par défaut (fiche 85). */
  setEngineFailure(spec: { tS: number; thrustFraction: number } | null): void {
    this.engineFailure = spec;
  }

  /** Dernier capteur configuré (pour les épreuves). */
  getSensorModel(): SensorModel | null {
    return this.sensor;
  }

  /** Configure les paramètres de l'actionneur EMA ordre 5 (2 axes tangage/lacet). */
  setEmaParams(params: EmaParams): void {
    this.emaPitch = new EmaActuator5thOrder(params);
    this.emaYaw = new EmaActuator5thOrder(params);
  }

  getInterfaceManifest(): readonly SubsystemManifest[] {
    if (
      this.scenario?.flags.windAndDryden ||
      this.scenario?.flags.emaActuator5thOrder ||
      this.scenario?.flags.flexBending3D ||
      this.scenario?.flags.slosh3D
    ) {
      return KERNEL_N2_SUBSYSTEM_MANIFESTS;
    }
    return KERNEL_N1_SUBSYSTEM_MANIFESTS;
  }

  reset(
    vehicle: VehicleSpec,
    scenario: ScenarioSpec,
    controller: GncController,
    propulsionTable?: PropulsionTableSpec,
  ): KernelStateView {
    this.vehicle = vehicle;
    this.scenario = scenario;
    this.controller = controller;
    this.propulsion = propulsionTable ? new PropulsionTableModel(propulsionTable) : null;
    this.controller.reset();
    this.prng.reset(scenario.prngSeed);
    this.sensor?.reset();
    if (this.windField) {
      this.windField.reset(scenario.prngSeed);
    }

    this.state.fill(0.0);
    this.diag.fill(0.0);
    this.t = 0.0;
    this.twdBdd.fill(0.0);
    this.twdBddPrev.fill(0.0);
    this.twdHavePrev = false;
    this.phase = scenario.flags.padHoldDown ? 'ON_PAD' : 'ASCENT';
    this.events = [];
    this.maxQuatNormErr = 0.0;
    this.lastThrottle = 1.0;
    this.lastVAirMS = 0.0;
    this.dvIdealMS = 0.0;
    this.dvGravLossMS = 0.0;
    this.dvDragLossMS = 0.0;
    this.dvSteerLossMS = 0.0;
    this.dvRates.fill(0.0);

    // Dérivation des modes souples de poutre libre-libre normalisés à masse modale unitaire
    const L = Math.max(vehicle.geometry.lengthM, 1.0);
    const D = Math.max(vehicle.geometry.diameterM, 0.2);
    const freqScale = (D / 1.6) / Math.pow(L / 19.0, 1.25);
    this.flexF1FullHz = Math.max(0.8, 3.6 * freqScale);
    this.flexF2FullHz = Math.max(2.2, 10.2 * freqScale);
    this.flexZeta1 = 0.008;
    this.flexZeta2 = 0.012;
    const massScale = Math.sqrt(18_500.0 / Math.max(vehicle.mass.m0Kg, 100.0));
    const lenScale = 19.0 / L;
    this.flexPhiGimbal1 = 0.012 * massScale;
    this.flexPhiGimbal2 = -0.014 * massScale;
    this.flexPhiTip1 = 0.015 * massScale;
    this.flexPhiTip2 = 0.018 * massScale;
    this.flexPhiAero1 = 0.011 * massScale;
    this.flexPhiAero2 = 0.009 * massScale;
    this.flexPsiGimbal1 = -0.0022 * massScale * lenScale;
    this.flexPsiGimbal2 = 0.0045 * massScale * lenScale;
    this.flexPsiImu1 = 0.002 * massScale * lenScale;
    this.flexPsiImu2 = 0.001 * massScale * lenScale;

    // Initialisation géodésique WGS-84 (à t = 0, ECI == ECEF)
    const init = scenario.initial;
    const latRad = init.latDeg * DEG_TO_RAD;
    const lonRad = init.lonDeg * DEG_TO_RAD;
    geodeticToEcef(latRad, lonRad, init.altM, this.rEci0);
    dcmEcefToNed(latRad, lonRad, this.cNedEcef);
    this.cNedEcef0.set(this.cNedEcef);

    // dr_eci(0) = 0 exactement
    this.state[STATE_INDEX.DR_ECI_X] = 0.0;
    this.state[STATE_INDEX.DR_ECI_Y] = 0.0;
    this.state[STATE_INDEX.DR_ECI_Z] = 0.0;

    // Vitesse inertielle initiale : V_rel_ECEF + Omega_E x r_0
    const vNed0 = init.vNed0 ?? [0.0, 0.0, 0.0];
    mat3TMulVec(this.cNedEcef, vNed0[0], vNed0[1], vNed0[2], this.vRelEcef);
    const omegaE = scenario.flags.earthRotation ? WGS84_OMEGA_E : 0.0;
    this.state[STATE_INDEX.V_ECI_X] = this.vRelEcef[0]! - omegaE * this.rEci0[1]!;
    this.state[STATE_INDEX.V_ECI_Y] = this.vRelEcef[1]! + omegaE * this.rEci0[0]!;
    this.state[STATE_INDEX.V_ECI_Z] = this.vRelEcef[2]!;

    // Orientation initiale C_{B/NED}(yaw=azimuth, pitch, roll=0) -> C_{B/ECI}
    const psi = init.azimuthDeg * DEG_TO_RAD;
    const th = init.pitchDeg * DEG_TO_RAD;
    const cp = Math.cos(psi);
    const sp = Math.sin(psi);
    const ct = Math.cos(th);
    const st = Math.sin(th);
    this.cBNed[0] = ct * cp;
    this.cBNed[1] = ct * sp;
    this.cBNed[2] = -st;
    this.cBNed[3] = -sp;
    this.cBNed[4] = cp;
    this.cBNed[5] = 0.0;
    this.cBNed[6] = st * cp;
    this.cBNed[7] = st * sp;
    this.cBNed[8] = ct;

    mat3MulMat3(this.cBNed, this.cNedEcef, this.cBEci);
    dcmToQuat(this.cBEci, this.qInit);
    this.state[STATE_INDEX.Q_W] = this.qInit[0]!;
    this.state[STATE_INDEX.Q_X] = this.qInit[1]!;
    this.state[STATE_INDEX.Q_Y] = this.qInit[2]!;
    this.state[STATE_INDEX.Q_Z] = this.qInit[3]!;

    const w0 = init.omegaB0 ?? [0.0, 0.0, 0.0];
    this.state[STATE_INDEX.OMEGA_X] = w0[0];
    this.state[STATE_INDEX.OMEGA_Y] = w0[1];
    this.state[STATE_INDEX.OMEGA_Z] = w0[2];
    this.state[STATE_INDEX.MASS] = vehicle.mass.m0Kg;

    this.evaluateRhs(this.t, this.state, this.k1, true);
    return this.snapshot();
  }

  step_frame(dtFrame: number): KernelStateView {
    if (!this.vehicle || !this.scenario || !this.controller) {
      throw new Error(tr('RocketKernel.step_frame appelé avant reset()', 'RocketKernel.step_frame called before reset()'));
    }
    if (!Number.isFinite(dtFrame) || dtFrame < 0.0) {
      throw new Error(tr(`dtFrame invalide : ${dtFrame}`, `Invalid dtFrame: ${dtFrame}`));
    }
    if (dtFrame === 0.0) {
      return this.snapshot();
    }

    let hMax = Math.max(this.scenario.dtInternalS, 1e-5);
    if (this.scenario.flags.flexBending3D || this.scenario.flags.slosh3D) {
      // Stabilité RK4 garantie pour les modes souples jusqu'à ~25 Hz (w*h < 0.65 << 2.78)
      hMax = Math.min(hMax, 0.004);
    }
    // un régulateur peut exiger un pas maximal (réseau d'ascension : mémoire calculée pour 4 ms, fiche 66)
    const ctrlStep = this.controller.maxInternalStepS;
    if (ctrlStep !== undefined && ctrlStep > 0) hMax = Math.min(hMax, ctrlStep);
    const nSub = Math.max(1, Math.ceil(dtFrame / hMax));
    const h = dtFrame / nSub;
    const tStart = this.t;

    for (let s = 0; s < nSub; s += 1) {
      const t0 = tStart + s * h;
      if (this.scenario.flags.windAndDryden && this.windField) {
        this.windField.stepTurbulence(this.lastVAirMS, h, this.state, STATE_INDEX.DRYDEN_START);
      }
      if (this.scenario.flags.tailWagsDog && this.scenario.flags.emaActuator5thOrder) {
        // β̈ de la tuyère : les états de l'actionneur n'avancent qu'après le pas RK4 (séparation d'opérateurs) ; une valeur figée en début de pas ferait une erreur du premier ordre
        // (3,5 % à 2 ms pour le mode de compliance de 29 Hz). On retient la prédiction à mi-pas 1,5·β̈ₙ − 0,5·β̈ₙ₋₁ (second ordre).
        const bP = this.emaPitch.rhs(this.state, STATE_INDEX.EMA_START, this.gncCmd.betaPitchRad, this.twdScratch);
        const bY = this.emaYaw.rhs(this.state, STATE_INDEX.EMA_START + 5, this.gncCmd.betaYawRad, this.twdScratch);
        this.twdBdd[0] = this.twdHavePrev ? 1.5 * bP - 0.5 * this.twdBddPrev[0]! : bP;
        this.twdBdd[1] = this.twdHavePrev ? 1.5 * bY - 0.5 * this.twdBddPrev[1]! : bY;
        this.twdBddPrev[0] = bP;
        this.twdBddPrev[1] = bY;
        this.twdHavePrev = true;
      }
      this.rk4StepN1(t0, h);
      if (this.scenario.flags.emaActuator5thOrder) {
        // Multi-cadence EMA ordre 5 (2 axes) avec intégration exponentielle exacte sur i_q
        const nEmaSub = Math.max(1, Math.ceil(h / EMA_MAX_SUBSTEP_S));
        const hEma = h / nEmaSub;
        for (let es = 0; es < nEmaSub; es += 1) {
          this.emaPitch.stepStrang(this.state, STATE_INDEX.EMA_START, this.emaCmdPitch, hEma);
          this.emaYaw.stepStrang(this.state, STATE_INDEX.EMA_START + 5, this.emaCmdYaw, hEma);
        }
      }
    }
    this.t = tStart + dtFrame;

    // Rafraîchit les diagnostics sur l'état exact de fin de frame
    this.evaluateRhs(this.t, this.state, this.k1, true);
    return this.snapshot();
  }

  private rk4StepN1(t0: number, h: number): void {
    const y = this.state;
    const k1 = this.k1;
    const k2 = this.k2;
    const k3 = this.k3;
    const k4 = this.k4;
    const yTmp = this.yTmp;
    const flags = this.scenario!.flags;
    const hasCoupledModal = Boolean(flags.flexBending3D || flags.slosh3D);
    const nActive = hasCoupledModal ? 26 : 14; // 0..13 rigide, 14..17 slosh, 18..25 flexion 3D

    // Limites droite (t0+) et gauche ((t0+h)-) sur [t0, t0+h] : évite le saut d'ordre O(h/6)
    // lorsque l'extrémité du pas coïncide exactement avec une discontinuité (creux de poussée, lâcher pinces).
    const epsT = 1e-12 * h;
    this.evaluateRhs(t0 + epsT, y, k1, false);
    this.dvK1.set(this.dvRates);
    const halfH = 0.5 * h;
    for (let i = 0; i < nActive; i += 1) {
      yTmp[i] = y[i]! + halfH * k1[i]!;
    }
    this.evaluateRhs(t0 + halfH, yTmp, k2, false);
    this.dvK2.set(this.dvRates);
    // consigne d'actionneur retenue pour le pas : celle du milieu du pas (ordre 2) ; avec celle du dernier étage (t0 + h) la consigne avait une avance O(h) (fiche 60 : jusqu'à 6° de phase à 12 Hz pour h = 4 ms)
    this.emaCmdPitch = this.gncCmd.betaPitchRad;
    this.emaCmdYaw = this.gncCmd.betaYawRad;

    for (let i = 0; i < nActive; i += 1) {
      yTmp[i] = y[i]! + halfH * k2[i]!;
    }
    this.evaluateRhs(t0 + halfH, yTmp, k3, false);
    this.dvK3.set(this.dvRates);

    for (let i = 0; i < nActive; i += 1) {
      yTmp[i] = y[i]! + h * k3[i]!;
    }
    this.evaluateRhs(t0 + h - epsT, yTmp, k4, false);
    this.dvK4.set(this.dvRates);

    const sixthH = h / 6.0;
    for (let i = 0; i < nActive; i += 1) {
      y[i] = y[i]! + sixthH * (k1[i]! + 2.0 * k2[i]! + 2.0 * k3[i]! + k4[i]!);
    }

    // Intégration RK4 exacte du bilan ΔV (Tsiolkovski + pertes)
    this.dvIdealMS += sixthH * (this.dvK1[0]! + 2.0 * this.dvK2[0]! + 2.0 * this.dvK3[0]! + this.dvK4[0]!);
    this.dvGravLossMS += sixthH * (this.dvK1[1]! + 2.0 * this.dvK2[1]! + 2.0 * this.dvK3[1]! + this.dvK4[1]!);
    this.dvDragLossMS += sixthH * (this.dvK1[2]! + 2.0 * this.dvK2[2]! + 2.0 * this.dvK3[2]! + this.dvK4[2]!);
    this.dvSteerLossMS += sixthH * (this.dvK1[3]! + 2.0 * this.dvK2[3]! + 2.0 * this.dvK3[3]! + this.dvK4[3]!);

    // Bornes physiques des parois du réservoir pour le ballottement (slosh)
    if (flags.slosh3D) {
      const rMax = 0.42 * this.vehicle!.geometry.diameterM;
      const s0 = STATE_INDEX.SLOSH_START;
      if (y[s0]! > rMax) { y[s0] = rMax; y[s0 + 1] = Math.min(0.0, y[s0 + 1]!); }
      else if (y[s0]! < -rMax) { y[s0] = -rMax; y[s0 + 1] = Math.max(0.0, y[s0 + 1]!); }
      if (y[s0 + 2]! > rMax) { y[s0 + 2] = rMax; y[s0 + 3] = Math.min(0.0, y[s0 + 3]!); }
      else if (y[s0 + 2]! < -rMax) { y[s0 + 2] = -rMax; y[s0 + 3] = Math.max(0.0, y[s0 + 3]!); }
    }

    // Contrainte physique masse >= m_dry
    const mDry = this.vehicle!.mass.mDryKg;
    if (y[STATE_INDEX.MASS]! < mDry) {
      y[STATE_INDEX.MASS] = mDry;
    }

    // Projection exacte du quaternion sur la sphère unité S^3
    const qw = y[STATE_INDEX.Q_W]!;
    const qx = y[STATE_INDEX.Q_X]!;
    const qy = y[STATE_INDEX.Q_Y]!;
    const qz = y[STATE_INDEX.Q_Z]!;
    const qNorm = Math.hypot(qw, qx, qy, qz);
    const err = Math.abs(qNorm - 1.0);
    if (err > this.maxQuatNormErr) {
      this.maxQuatNormErr = err;
    }
    const invNorm = 1.0 / Math.max(qNorm, 1e-15);
    y[STATE_INDEX.Q_W] = qw * invNorm;
    y[STATE_INDEX.Q_X] = qx * invNorm;
    y[STATE_INDEX.Q_Y] = qy * invNorm;
    y[STATE_INDEX.Q_Z] = qz * invNorm;
  }

  private evaluateRhs(t: number, y: Float64Array, dy: Float64Array, updateDiag: boolean): void {
    const vehicle = this.vehicle!;
    const scenario = this.scenario!;
    const flags = scenario.flags;

    const rx = this.rEci0[0]! + y[STATE_INDEX.DR_ECI_X]!;
    const ry = this.rEci0[1]! + y[STATE_INDEX.DR_ECI_Y]!;
    const rz = this.rEci0[2]! + y[STATE_INDEX.DR_ECI_Z]!;
    const vx = y[STATE_INDEX.V_ECI_X]!;
    const vy = y[STATE_INDEX.V_ECI_Y]!;
    const vz = y[STATE_INDEX.V_ECI_Z]!;

    const qwRaw = y[STATE_INDEX.Q_W]!;
    const qxRaw = y[STATE_INDEX.Q_X]!;
    const qyRaw = y[STATE_INDEX.Q_Y]!;
    const qzRaw = y[STATE_INDEX.Q_Z]!;
    const qNorm = Math.hypot(qwRaw, qxRaw, qyRaw, qzRaw);
    const invQ = 1.0 / Math.max(qNorm, 1e-15);
    const qw = qwRaw * invQ;
    const qx = qxRaw * invQ;
    const qy = qyRaw * invQ;
    const qz = qzRaw * invQ;

    const wx = y[STATE_INDEX.OMEGA_X]!;
    const wy = y[STATE_INDEX.OMEGA_Y]!;
    const wz = y[STATE_INDEX.OMEGA_Z]!;
    const mass = Math.max(y[STATE_INDEX.MASS]!, vehicle.mass.mDryKg);

    // 1. Géodésie & repères
    const omegaE = flags.earthRotation ? WGS84_OMEGA_E : 0.0;
    dcmEciToEcef(t, omegaE, this.cEcefEci);
    mat3MulVec(this.cEcefEci, rx, ry, rz, this.rEcef);
    ecefToGeodetic(this.rEcef[0]!, this.rEcef[1]!, this.rEcef[2]!, this.geoOut);
    dcmEcefToNed(this.geoOut.latRad, this.geoOut.lonRad, this.cNedEcef);
    quatToDcm(qw, qx, qy, qz, this.cBEci);
    // C_{B/NED} = C_{B/I} * C_{ECEF/I}^T * C_{NED/ECEF}^T
    mat3MulMat3T(this.cBEci, this.cEcefEci, this.cBEcef);
    mat3MulMat3T(this.cBEcef, this.cNedEcef, this.cBNed);

    // 2. Gravité ECI
    if (flags.earthJ2) {
      gravityJ2Eci(rx, ry, rz, this.gEci);
    } else {
      gravitySphericalEci(rx, ry, rz, this.gEci);
    }

    // 3. Atmosphère & vitesse air (avec vent NED 3D + Dryden si activé)
    if (flags.atmosphere) {
      us76Atmosphere(this.geoOut.altM, this.atmosOut);
    } else {
      this.atmosOut.temperatureK = 0.0;
      this.atmosOut.pressurePa = 0.0;
      this.atmosOut.densityKgM3 = 0.0;
      this.atmosOut.soundSpeedMS = 340.294;
      this.atmosOut.dynamicViscosityPaS = 0.0;
    }
    const vRotX = -omegaE * ry;
    const vRotY = omegaE * rx;
    mat3MulVec(this.cEcefEci, vx - vRotX, vy - vRotY, vz, this.vRelEcef);
    mat3MulVec(this.cNedEcef, this.vRelEcef[0]!, this.vRelEcef[1]!, this.vRelEcef[2]!, this.vNed);
    if (flags.atmosphere && flags.windAndDryden && this.windField) {
      this.windField.evaluateNed(t, this.geoOut.altM, this.windNed);
    } else {
      this.windNed[0] = 0.0;
      this.windNed[1] = 0.0;
      this.windNed[2] = 0.0;
    }
    mat3MulVec(
      this.cBNed,
      this.vNed[0]! - this.windNed[0]!,
      this.vNed[1]! - this.windNed[1]!,
      this.vNed[2]! - this.windNed[2]!,
      this.vAirB,
    );

    const vAirMag = Math.hypot(this.vAirB[0]!, this.vAirB[1]!, this.vAirB[2]!);
    this.lastVAirMS = vAirMag;
    const qDyn = flags.atmosphere ? 0.5 * this.atmosOut.densityKgM3 * vAirMag * vAirMag : 0.0;
    const mach = flags.atmosphere ? vAirMag / Math.max(this.atmosOut.soundSpeedMS, 1.0) : 0.0;

    // 4. Aérodynamique 3D + Migration dynamique CG/CP transsonique (Pack A2)
    const dmTot = Math.max(vehicle.mass.m0Kg - vehicle.mass.mDryKg, 1e-6);
    const frac = Math.max(0.0, Math.min(1.0, (mass - vehicle.mass.mDryKg) / dmTot));
    const iFull = vehicle.inertia.fullBodyKgM2;
    const iDry = vehicle.inertia.dryBodyKgM2;
    const ix = iDry[0] + frac * (iFull[0] - iDry[0]);
    const iy = iDry[1] + frac * (iFull[1] - iDry[1]);
    const iz = iDry[2] + frac * (iFull[2] - iDry[2]);

    const xCgFromNose = flags.cgCpMigration ? computeDynamicCgM(mass, vehicle) : vehicle.geometry.xCgFromNoseM;
    const cpShiftAheadM = flags.cgCpMigration && flags.atmosphere ? transonicCpShiftM(mach, vehicle) : 0.0;
    const xExitFromNose = vehicle.geometry.xCgFromNoseM + vehicle.propulsion.lExitFromCgM;
    const lExit = flags.cgCpMigration ? Math.max(xExitFromNose - xCgFromNose, 0.5) : vehicle.propulsion.lExitFromCgM;

    let alphaTotal = 0.0;
    let xCpFromNose = vehicle.geometry.xPlanformCentroidFromNoseM - cpShiftAheadM;
    if (flags.atmosphere && vAirMag > 1e-3 && this.atmosOut.densityKgM3 > 1e-12) {
      alphaTotal = computeAeroBodyForces(
        this.vAirB[0]!,
        this.vAirB[1]!,
        this.vAirB[2]!,
        vAirMag,
        qDyn,
        mach,
        wy,
        wz,
        vehicle,
        flags.aeroModel,
        flags.transonicDragBump,
        this.jorgOut,
        this.fAeroB,
        this.mAeroB,
        flags.cgCpMigration ? xCgFromNose : undefined,
        cpShiftAheadM,
      );
      if (flags.aeroModel !== 'constant_cd') {
        xCpFromNose = this.jorgOut.xAcM;
      }
    } else {
      this.fAeroB[0] = 0.0;
      this.fAeroB[1] = 0.0;
      this.fAeroB[2] = 0.0;
      this.mAeroB[0] = 0.0;
      this.mAeroB[1] = 0.0;
      this.mAeroB[2] = 0.0;
    }

    // Pré-estimation poussée nominale (pour exposer l'autorité de contrôle μ_c = T·l_g / I_yy au GNC)
    let thrustNominalN = 0.0;
    const engFactor = this.engineFailure && t >= this.engineFailure.tS ? this.engineFailure.thrustFraction : 1.0;
    if (this.propulsion && scenario.propulsionMode !== 'none' && mass > vehicle.mass.mDryKg + 1e-9) {
      this.propulsion.evaluate(t, this.atmosOut.pressurePa, scenario.propulsionMode, this.propOut);
      thrustNominalN = this.propOut.thrustN * engFactor;
    }
    const controlAuthorityEst = (thrustNominalN * this.lastThrottle * lExit) / Math.max(iy, 1.0);

    // Contamination IMU par les pentes modales de flexion 3D (Pack B1 — Ganet-Schoeller 2017)
    const fIdx = STATE_INDEX.FLEX_START;
    const eta1y = flags.flexBending3D ? y[fIdx]! : 0.0;
    const eta1yDot = flags.flexBending3D ? y[fIdx + 1]! : 0.0;
    const eta2y = flags.flexBending3D ? y[fIdx + 2]! : 0.0;
    const eta2yDot = flags.flexBending3D ? y[fIdx + 3]! : 0.0;
    const eta1z = flags.flexBending3D ? y[fIdx + 4]! : 0.0;
    const eta1zDot = flags.flexBending3D ? y[fIdx + 5]! : 0.0;
    const eta2z = flags.flexBending3D ? y[fIdx + 6]! : 0.0;
    const eta2zDot = flags.flexBending3D ? y[fIdx + 7]! : 0.0;

    const imuFlexPitchRad =
      flags.flexBending3D && flags.imuModalSlope
        ? this.flexPsiImu1 * eta1y + this.flexPsiImu2 * eta2y
        : 0.0;
    const imuFlexPitchRateRadS =
      flags.flexBending3D && flags.imuModalSlope
        ? this.flexPsiImu1 * eta1yDot + this.flexPsiImu2 * eta2yDot
        : 0.0;
    const imuFlexYawRad =
      flags.flexBending3D && flags.imuModalSlope
        ? this.flexPsiImu1 * eta1z + this.flexPsiImu2 * eta2z
        : 0.0;
    const imuFlexYawRateRadS =
      flags.flexBending3D && flags.imuModalSlope
        ? this.flexPsiImu1 * eta1zDot + this.flexPsiImu2 * eta2zDot
        : 0.0;

    // 5. GNC interchangeable (braquages TVC + modulation poussée)
    this.omegaView[0] = wx;
    this.omegaView[1] = wy;
    this.omegaView[2] = wz;
    this.vAirNedView[0] = this.vNed[0]! - this.windNed[0]!;
    this.vAirNedView[1] = this.vNed[1]! - this.windNed[1]!;
    this.vAirNedView[2] = this.vNed[2]! - this.windNed[2]!;
    let omegaObs: Float64Array = this.omegaView;
    let cObs: Float64Array = this.cBNed;
    if (this.sensor) {
      this.sensor.observe(t, this.omegaView, this.cBNed, this.omegaSens, this.cSens);
      omegaObs = this.omegaSens;
      cObs = this.cSens;
    }
    const obs: GncObservation = {
      t,
      phase: this.phase,
      altM: this.geoOut.altM,
      qDynPa: qDyn,
      massKg: mass,
      cBNed: cObs,
      omegaB: omegaObs,
      vNed: this.vNed,
      vAirNed: this.vAirNedView,
      mach,
      controlAuthorityRadS2: controlAuthorityEst,
      thrustN: thrustNominalN * this.lastThrottle,
      imuFlexPitchRad,
      imuFlexYawRad,
      imuFlexPitchRateRadS,
      imuFlexYawRateRadS,
    };
    this.gncCmd.mExtRollNm = 0.0;
    this.gncCmd.mExtPitchNm = 0.0;
    this.gncCmd.mExtYawNm = 0.0;
    this.controller!.compute(obs, this.gncCmd);
    const betaP = flags.emaActuator5thOrder ? this.state[STATE_INDEX.EMA_START]! : this.gncCmd.betaPitchRad;
    const betaY = flags.emaActuator5thOrder ? this.state[STATE_INDEX.EMA_START + 5]! : this.gncCmd.betaYawRad;
    const throttle = Math.max(0.0, Math.min(1.0, this.gncCmd.throttle));
    this.lastThrottle = throttle;

    // 6. Propulsion & TVC (+ pente de flexion au cardan / follower force si flexBending3D)
    let thrustN = 0.0;
    let mdotEject = 0.0;
    let rExitM = 0.33;
    if (this.propulsion && scenario.propulsionMode !== 'none' && mass > vehicle.mass.mDryKg + 1e-9) {
      thrustN = thrustNominalN * throttle;
      mdotEject = this.propOut.mdotKgS * engFactor * throttle;
      rExitM = this.propulsion.rExitM;
    }
    const slopeGimbalY = flags.flexBending3D
      ? this.flexPsiGimbal1 * eta1y + this.flexPsiGimbal2 * eta2y
      : 0.0;
    const slopeGimbalZ = flags.flexBending3D
      ? this.flexPsiGimbal1 * eta1z + this.flexPsiGimbal2 * eta2z
      : 0.0;
    const betaPEff = betaP + slopeGimbalY;
    const betaYEff = betaY + slopeGimbalZ;
    const cosBp = Math.cos(betaPEff);
    const sinBp = Math.sin(betaPEff);
    const cosBy = Math.cos(betaYEff);
    const sinBy = Math.sin(betaYEff);
    this.fThrustB[0] = thrustN * cosBp * cosBy;
    this.fThrustB[1] = thrustN * sinBy;
    this.fThrustB[2] = -thrustN * sinBp * cosBy;

    this.mTvcB[0] = 0.0;
    this.mTvcB[1] = lExit * this.fThrustB[2]!;
    this.mTvcB[2] = -lExit * this.fThrustB[1]!;

    // 6a. Tail-Wags-Dog (fiche 55) : réaction inertielle de la tuyère qui pivote. Force latérale m_e·l_e·β̈ (dans le sens de la poussée latérale) et couple de pivot −I_pivot·β̈,
    //     avec β̈ donné par l'actionneur EMA (état x2 = β̇, rhs → β̈). m_e, l_e et I_pivot = J_E + m_e·l_e² viennent des paramètres de l'actionneur (source unique). Sans EMA,
    //     β est une commande instantanée sans accélération définie : le terme n'est pas appliqué (un saut de consigne donnerait un β̈ infini).
    if (flags.tailWagsDog && flags.emaActuator5thOrder) {
      const g = vehicle.propulsion.gimbal;
      const pe = this.emaPitch.p;
      const mEng = g ? g.massKg : pe.mE;
      const lEng = g ? g.cgFromPivotM : pe.lE;
      const bddP = this.twdBdd[0]!;
      const bddY = this.twdBdd[1]!;
      const iPivot = g ? g.inertiaPivotKgM2 : this.emaPitch.iNozzlePivot;
      const fz = -mEng * lEng * bddP; // tangage : F_z = −T·sin β_p, donc la réaction a le signe de −β̈
      const fy = mEng * lEng * bddY;
      this.fThrustB[1] = this.fThrustB[1]! + fy;
      this.fThrustB[2] = this.fThrustB[2]! + fz;
      this.mTvcB[1] = this.mTvcB[1]! + lExit * fz - iPivot * bddP;
      this.mTvcB[2] = this.mTvcB[2]! - lExit * fy - iPivot * bddY;
    }

    // 6b. Couplage 3D Ballottement ergols (Slosh AIAA 2021 / Miles 1958) — indices 14..17
    let fSloshBy = 0.0;
    let fSloshBz = 0.0;
    let mSloshBy = 0.0;
    let mSloshBz = 0.0;
    let sloshFreqHz = 0.0;
    const sIdx = STATE_INDEX.SLOSH_START;
    if (flags.slosh3D) {
      const mProp = Math.max(mass - vehicle.mass.mDryKg, 0.0);
      const rTank = 0.48 * vehicle.geometry.diameterM;
      const hFill = Math.max(0.05, 0.36 * vehicle.geometry.lengthM * frac);
      const mLiquid = 0.55 * mProp;
      const aAxial = Math.max(thrustN / mass, 0.5);
      computeCylindricalSloshModeOut(
        rTank,
        hFill,
        mLiquid,
        aAxial,
        0.08 * rTank,
        0.1 * rTank,
        0.05 * rTank,
        MILES_PREFACTOR_NOMINAL,
        this.sloshOut,
        1,
      );
      const omegaS = this.sloshOut.omegaRadS;
      const zetaS = this.sloshOut.zetaMiles;
      const mSlosh = mLiquid > 1.0 ? Math.min(this.sloshOut.massKg, 0.45 * mass) : 0.0;
      sloshFreqHz = mLiquid > 1.0 ? omegaS / (2.0 * Math.PI) : 0.0;

      // Position du centre de ballottement dans le réservoir principal par rapport au CG (+ vers le nez)
      const xTankBottomFromNose = 0.78 * vehicle.geometry.lengthM;
      const xSloshFromNose = xTankBottomFromNose - this.sloshOut.heightFromBottomAiaa2021M;
      const xSloshFromCg = xCgFromNose - xSloshFromNose;

      const rhoY = y[sIdx]!;
      const rhoYDot = y[sIdx + 1]!;
      const rhoZ = y[sIdx + 2]!;
      const rhoZDot = y[sIdx + 3]!;

      const aLatY = (this.fThrustB[1]! + this.fAeroB[1]!) / mass;
      const aLatZ = (this.fThrustB[2]! + this.fAeroB[2]!) / mass;

      dy[sIdx] = rhoYDot;
      dy[sIdx + 1] = -2.0 * zetaS * omegaS * rhoYDot - omegaS * omegaS * rhoY - aLatY;
      dy[sIdx + 2] = rhoZDot;
      dy[sIdx + 3] = -2.0 * zetaS * omegaS * rhoZDot - omegaS * omegaS * rhoZ - aLatZ;

      fSloshBy = mSlosh * (omegaS * omegaS * rhoY + 2.0 * zetaS * omegaS * rhoYDot);
      fSloshBz = mSlosh * (omegaS * omegaS * rhoZ + 2.0 * zetaS * omegaS * rhoZDot);
      mSloshBy = -xSloshFromCg * fSloshBz;
      mSloshBz = xSloshFromCg * fSloshBy;
    } else {
      dy[sIdx] = 0.0;
      dy[sIdx + 1] = 0.0;
      dy[sIdx + 2] = 0.0;
      dy[sIdx + 3] = 0.0;
    }

    // 6c. Couplage 3D Flexion structurale (2 modes × 2 plans) — indices 18..25
    if (flags.flexBending3D) {
      const freqMassFactor = 1.0 / Math.sqrt(0.35 + 0.65 * frac);
      const w1 = 2.0 * Math.PI * this.flexF1FullHz * freqMassFactor;
      const w2 = 2.0 * Math.PI * this.flexF2FullHz * freqMassFactor;
      const d1 = 2.0 * this.flexZeta1 * w1;
      const d2 = 2.0 * this.flexZeta2 * w2;

      // Forces généralisées TVC (+ charges aérodynamiques réparties D1 si activé)
      const fLatPitch = -this.fThrustB[2]!;
      const fLatYaw = this.fThrustB[1]!;
      const fAeroPitch = flags.distributedAeroFlex ? -this.fAeroB[2]! : 0.0;
      const fAeroYaw = flags.distributedAeroFlex ? this.fAeroB[1]! : 0.0;

      const q1y = this.flexPhiGimbal1 * fLatPitch + this.flexPhiAero1 * fAeroPitch;
      const q2y = this.flexPhiGimbal2 * fLatPitch + this.flexPhiAero2 * fAeroPitch;
      const q1z = this.flexPhiGimbal1 * fLatYaw + this.flexPhiAero1 * fAeroYaw;
      const q2z = this.flexPhiGimbal2 * fLatYaw + this.flexPhiAero2 * fAeroYaw;

      dy[fIdx] = eta1yDot;
      dy[fIdx + 1] = q1y - d1 * eta1yDot - w1 * w1 * eta1y;
      dy[fIdx + 2] = eta2yDot;
      dy[fIdx + 3] = q2y - d2 * eta2yDot - w2 * w2 * eta2y;
      dy[fIdx + 4] = eta1zDot;
      dy[fIdx + 5] = q1z - d1 * eta1zDot - w1 * w1 * eta1z;
      dy[fIdx + 6] = eta2zDot;
      dy[fIdx + 7] = q2z - d2 * eta2zDot - w2 * w2 * eta2z;
    } else {
      for (let k = 0; k < 8; k += 1) dy[fIdx + k] = 0.0;
    }

    // 7. Translation ECI + taux instantanés du bilan ΔV (Pack A1)
    const invMass = 1.0 / mass;
    mat3TMulVec(this.cBEci, this.fThrustB[0]!, this.fThrustB[1]!, this.fThrustB[2]!, this.fThrustEci);
    mat3TMulVec(
      this.cBEci,
      this.fAeroB[0]!,
      this.fAeroB[1]! + fSloshBy,
      this.fAeroB[2]! + fSloshBz,
      this.fAeroEci,
    );
    this.fTotalEci[0] = this.fThrustEci[0]! + this.fAeroEci[0]!;
    this.fTotalEci[1] = this.fThrustEci[1]! + this.fAeroEci[1]!;
    this.fTotalEci[2] = this.fThrustEci[2]! + this.fAeroEci[2]!;

    const fBx = this.fThrustB[0]! + this.fAeroB[0]!;
    const fBy = this.fThrustB[1]! + this.fAeroB[1]! + fSloshBy;
    const fBz = this.fThrustB[2]! + this.fAeroB[2]! + fSloshBz;

    const vRelX = vx - vRotX;
    const vRelY = vy - vRotY;
    const vRelZ = vz;
    const vRelMag = Math.hypot(vRelX, vRelY, vRelZ);
    let uVx = 0.0;
    let uVy = 0.0;
    let uVz = 0.0;
    if (vRelMag > 1e-3) {
      const invV = 1.0 / vRelMag;
      uVx = vRelX * invV;
      uVy = vRelY * invV;
      uVz = vRelZ * invV;
    } else {
      const rMag = Math.max(Math.hypot(rx, ry, rz), 1.0);
      uVx = rx / rMag;
      uVy = ry / rMag;
      uVz = rz / rMag;
    }
    const dvIdealDot = thrustN * invMass;
    const dvGravDot = -(this.gEci[0]! * uVx + this.gEci[1]! * uVy + this.gEci[2]! * uVz);
    const dvDragDot = -(this.fAeroEci[0]! * uVx + this.fAeroEci[1]! * uVy + this.fAeroEci[2]! * uVz) * invMass;
    const aThrustProj = (this.fThrustEci[0]! * uVx + this.fThrustEci[1]! * uVy + this.fThrustEci[2]! * uVz) * invMass;
    const dvSteerDot = Math.max(0.0, dvIdealDot - aThrustProj);
    this.dvRates[0] = dvIdealDot;
    this.dvRates[1] = dvGravDot;
    this.dvRates[2] = dvDragDot;
    this.dvRates[3] = dvSteerDot;

    dy[STATE_INDEX.DR_ECI_X] = vx;
    dy[STATE_INDEX.DR_ECI_Y] = vy;
    dy[STATE_INDEX.DR_ECI_Z] = vz;
    dy[STATE_INDEX.V_ECI_X] = this.gEci[0]! + this.fTotalEci[0]! * invMass;
    dy[STATE_INDEX.V_ECI_Y] = this.gEci[1]! + this.fTotalEci[1]! * invMass;
    dy[STATE_INDEX.V_ECI_Z] = this.gEci[2]! + this.fTotalEci[2]! * invMass;

    // 8. Rotation corps + Jet Damping d'Eke + couples ballottement
    const iDotY =
      mdotEject > 0.0 && mass > vehicle.mass.mDryKg
        ? -(mdotEject / dmTot) * (iFull[1] - iDry[1])
        : 0.0;

    if (flags.jetDamping && mdotEject > 0.0) {
      jetDampingTorqueBody(wy, wz, mdotEject, lExit, rExitM, iDotY, this.mJetB);
    } else {
      this.mJetB[0] = 0.0;
      this.mJetB[1] = 0.0;
      this.mJetB[2] = 0.0;
    }

    const mx = this.mTvcB[0]! + this.mAeroB[0]! + this.mJetB[0]! + (this.gncCmd.mExtRollNm ?? 0.0);
    const my = this.mTvcB[1]! + this.mAeroB[1]! + this.mJetB[1]! + mSloshBy + (this.gncCmd.mExtPitchNm ?? 0.0);
    const mz = this.mTvcB[2]! + this.mAeroB[2]! + this.mJetB[2]! + mSloshBz + (this.gncCmd.mExtYawNm ?? 0.0);

    // Couplage gyroscopique omega x (I * omega)
    const gyroX = wy * (iz * wz) - wz * (iy * wy);
    const gyroY = wz * (ix * wx) - wx * (iz * wz);
    const gyroZ = wx * (iy * wy) - wy * (ix * wx);

    dy[STATE_INDEX.OMEGA_X] = (mx - gyroX) / ix;
    dy[STATE_INDEX.OMEGA_Y] = (my - gyroY) / iy;
    dy[STATE_INDEX.OMEGA_Z] = (mz - gyroZ) / iz;

    // 9. Cinématique quaternion & masse
    quatDerivative(qwRaw, qxRaw, qyRaw, qzRaw, wx, wy, wz, qNorm, this.qDot);
    dy[STATE_INDEX.Q_W] = this.qDot[0]!;
    dy[STATE_INDEX.Q_X] = this.qDot[1]!;
    dy[STATE_INDEX.Q_Y] = this.qDot[2]!;
    dy[STATE_INDEX.Q_Z] = this.qDot[3]!;
    dy[STATE_INDEX.MASS] = -mdotEject;

    if (updateDiag) {
      dcmBNedToEulerZyx(this.cBNed, this.eulerOut);
      this.diag[DIAG_INDEX.ALT_M] = this.geoOut.altM;
      this.diag[DIAG_INDEX.LAT_DEG] = this.geoOut.latRad * RAD_TO_DEG;
      this.diag[DIAG_INDEX.LON_DEG] = this.geoOut.lonRad * RAD_TO_DEG;
      this.diag[DIAG_INDEX.V_NED_N] = this.vNed[0]!;
      this.diag[DIAG_INDEX.V_NED_E] = this.vNed[1]!;
      this.diag[DIAG_INDEX.V_NED_D] = this.vNed[2]!;
      this.diag[DIAG_INDEX.V_AIR_M_S] = vAirMag;
      this.diag[DIAG_INDEX.MACH] = mach;
      this.diag[DIAG_INDEX.Q_DYN_PA] = qDyn;
      this.diag[DIAG_INDEX.P_AMB_PA] = this.atmosOut.pressurePa;
      this.diag[DIAG_INDEX.ALPHA_RAD] = alphaTotal;
      this.diag[DIAG_INDEX.Q_ALPHA_PA_DEG] = qDyn * alphaTotal * RAD_TO_DEG;
      this.diag[DIAG_INDEX.THETA_DEG] = this.eulerOut.thetaRad * RAD_TO_DEG;
      this.diag[DIAG_INDEX.THRUST_N] = thrustN;
      this.diag[DIAG_INDEX.MDOT_KG_S] = mdotEject;
      this.diag[DIAG_INDEX.THROTTLE] = this.lastThrottle;
      this.diag[DIAG_INDEX.BETA_PITCH_RAD] = betaP;
      this.diag[DIAG_INDEX.BETA_YAW_RAD] = betaY;
      this.diag[DIAG_INDEX.LOAD_FACTOR_G] = (Math.hypot(fBx, fBy, fBz) * invMass) / G0;
      this.diag[DIAG_INDEX.TWR] = (thrustN * invMass) / G0;
      const r0Norm = Math.hypot(this.rEci0[0]!, this.rEci0[1]!, this.rEci0[2]!);
      const rCurNorm = Math.hypot(this.rEcef[0]!, this.rEcef[1]!, this.rEcef[2]!);
      const dotR =
        (this.rEci0[0]! * this.rEcef[0]! + this.rEci0[1]! * this.rEcef[1]! + this.rEci0[2]! * this.rEcef[2]!) /
        Math.max(r0Norm * rCurNorm, 1.0);
      this.diag[DIAG_INDEX.DOWNRANGE_M] = R_EARTH_STD * Math.acos(Math.max(-1.0, Math.min(1.0, dotR)));
      mat3MulVec(
        this.cNedEcef0,
        this.rEcef[0]! - this.rEci0[0]!,
        this.rEcef[1]! - this.rEci0[1]!,
        this.rEcef[2]! - this.rEci0[2]!,
        this.drNed0,
      );
      this.diag[DIAG_INDEX.CROSSRANGE_M] = this.drNed0[0]!;
      this.diag[DIAG_INDEX.ROLL_DEG] = this.eulerOut.phiRad * RAD_TO_DEG;
      this.diag[DIAG_INDEX.YAW_DEG] = this.eulerOut.psiRad * RAD_TO_DEG;
      this.diag[DIAG_INDEX.LOCAL_EAST_M] = this.drNed0[1]!;

      // Diagnostics Pack A1 (bilan ΔV + orbite osculatrice Képlérienne)
      computeOsculatingOrbit(rx, ry, rz, vx, vy, vz, this.orbitOut);
      this.diag[DIAG_INDEX.DV_IDEAL_M_S] = this.dvIdealMS;
      this.diag[DIAG_INDEX.DV_GRAV_LOSS_M_S] = this.dvGravLossMS;
      this.diag[DIAG_INDEX.DV_DRAG_LOSS_M_S] = this.dvDragLossMS;
      this.diag[DIAG_INDEX.DV_STEER_LOSS_M_S] = this.dvSteerLossMS;
      this.diag[DIAG_INDEX.APOGEE_KM] = this.orbitOut.apogeeAltM * 1e-3;
      this.diag[DIAG_INDEX.PERIGEE_KM] = this.orbitOut.perigeeAltM * 1e-3;
      this.diag[DIAG_INDEX.ECCENTRICITY] = this.orbitOut.eccentricity;
      this.diag[DIAG_INDEX.INCLINATION_DEG] = this.orbitOut.inclinationDeg;
      this.diag[DIAG_INDEX.SPEC_ENERGY_MJ_KG] = this.orbitOut.specificEnergyJKg * 1e-6;

      // Diagnostics Pack A2 + B1 + B2 (CG/CP, marge statique, autorité μ_c, flexion, slosh, vent)
      this.diag[DIAG_INDEX.CG_FROM_NOSE_M] = xCgFromNose;
      this.diag[DIAG_INDEX.CP_FROM_NOSE_M] = xCpFromNose;
      this.diag[DIAG_INDEX.STATIC_MARGIN_M] = xCpFromNose - xCgFromNose;
      this.diag[DIAG_INDEX.CONTROL_AUTHORITY_RAD_S2] = (thrustN * lExit) / Math.max(iy, 1.0);
      const tipY = this.flexPhiTip1 * eta1y + this.flexPhiTip2 * eta2y;
      const tipZ = this.flexPhiTip1 * eta1z + this.flexPhiTip2 * eta2z;
      this.diag[DIAG_INDEX.FLEX_TIP_DEFLECTION_M] = Math.hypot(tipY, tipZ);
      this.diag[DIAG_INDEX.SLOSH_FREQ_HZ] = sloshFreqHz;
      this.diag[DIAG_INDEX.WIND_SPEED_M_S] = Math.hypot(this.windNed[0]!, this.windNed[1]!, this.windNed[2]!);
    }
  }

  private snapshot(): KernelStateView {
    return {
      t: this.t,
      phase: this.phase,
      state: this.state,
      rEci0: this.rEci0,
      diag: this.diag,
      events: this.events,
      maxQuatNormErr: this.maxQuatNormErr,
      cBNed: this.cBNed,
    };
  }
}
