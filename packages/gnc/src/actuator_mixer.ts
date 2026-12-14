import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  type FlightStateflowId,
  type GncCommand,
  type GncController,
  type GncObservation,
  type VehicleSpec,
} from '@projetfusee/specs';
import { FlightStateflowMachine } from './flight_stateflow.js';

export type PilotFlightMode = 'auto' | 'sas' | 'manual';

export interface PilotStickInput {
  /** Commande de direction tangage [-1, +1] (+1 = incliner vers l'Est / downrange). */
  pitch: number;
  /** Commande de direction lacet [-1, +1] (+1 = virer vers le Sud / droite). */
  yaw: number;
  /** Commande de roulis [-1, +1] (+1 = roulis positif autour de X_B). */
  roll: number;
  /** Manette des gaz [0, 1] (0 = coupure, sinon respecte le ralenti minimal du moteur). */
  throttle: number;
}

export interface ActuatorGroupState {
  /** Groupe 1 : Cardan moteur(s) TVC (tangage, lacet, + différentiel roulis si multi-moteurs). */
  tvc: boolean;
  /** Groupe 2 : Propulseurs gaz froids N2 en haut d'étage (tangage, lacet, roulis, efficaces dans le vide). */
  rcs: boolean;
  /** Groupe 3 : 4 ailerons à grille aérodynamiques coordonnés (tangage, lacet, roulis, efficaces avec q_dyn). */
  gridFins: boolean;
  /** Déploiement des jambes d'atterrissage (visuel + traînée faible). */
  legsDeployed: boolean;
  /** Grappe moteur active : 0 (coupé), 1 (central), 3 (entry burn), 9 (décollage Falcon 9). */
  engineCluster: 0 | 1 | 3 | 9;
}

export interface ActuatorAllocationTelemetry {
  readonly mode: PilotFlightMode;
  /** Braquage effectif du groupe TVC [deg]. */
  readonly tvcPitchDeg: number;
  readonly tvcYawDeg: number;
  readonly tvcRollNm: number;
  readonly tvcAuthorityPct: number;
  /** Activation du groupe RCS N2 [-100..+100 %] par axe. */
  readonly rcsPitchPct: number;
  readonly rcsYawPct: number;
  readonly rcsRollPct: number;
  readonly rcsAuthorityPct: number;
  /** Braquage coordonné du groupe des 4 Grid Fins [deg] et autorité aérodynamique [0..100 %]. */
  readonly gridFinPitchDeg: number;
  readonly gridFinYawDeg: number;
  readonly gridFinRollDeg: number;
  readonly gridFinAuthorityPct: number;
  readonly gridFinTransonicEff: number;
  /** Fraction de poussée effective envoyée au noyau (grappe × manette) [0..1]. */
  readonly effectiveThrottle: number;
  readonly activeEngines: number;
  /** Couples totaux externes injectés [N·m] (roulis, tangage, lacet). */
  readonly mExtRollNm: number;
  readonly mExtPitchNm: number;
  readonly mExtYawNm: number;
  /** Vitesse angulaire corps courante [deg/s] (pour affichage SAS). */
  readonly omegaDegS: readonly [number, number, number];
  /** État Stateflow physique temps réel (valable en Vol Auto comme en Vol Libre). */
  readonly stateflow?: FlightStateflowId;
}

export interface ActuatorMixerConfig {
  readonly vehicle: VehicleSpec;
  readonly maxEngines?: number;
  readonly betaMaxDeg?: number;
  readonly minThrottle?: number;
  /** Gain d'amortissement SAS sur tangage/lacet [s] (vitesse angulaire -> commande normalisée). */
  readonly sasRateGainPitchYaw?: number;
  /** Gain d'amortissement SAS sur roulis [s]. */
  readonly sasRateGainRoll?: number;
  /** Optionnel : contrôleur automatique délégué quand mode === 'auto'. */
  readonly autoDelegate?: GncController | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Efficacité transsonique des grid fins (identique à first_stage_return.ts, sans dépendance circulaire). */
function gridFinTransonicEfficiency(mach: number, vehicle: VehicleSpec): number {
  const gf = vehicle.firstStageReturn?.gridFins;
  if (!gf) return 0.0;
  const u = (mach - gf.transonicMachCenter) / Math.max(gf.transonicMachWidth, 1e-3);
  return Math.max(0.2, 1.0 - gf.transonicLossFactor * Math.exp(-u * u));
}

/**
 * Calcule l'allocation coordonnée des commandes directionnelles (tangage, lacet, roulis, poussée)
 * vers les 3 groupes d'actionneurs physiques (TVC, RCS N2, Grid Fins).
 * 100 % headless, déterministe, zéro effet de bord.
 */
export function allocateActuatorGroups(
  desired: { pitch: number; yaw: number; roll: number; throttle: number },
  groups: ActuatorGroupState,
  flight: { qDynPa: number; mach: number; thrustFullN: number },
  vehicle: VehicleSpec,
  opts: {
    mode: PilotFlightMode;
    maxEngines: number;
    betaMaxDeg: number;
    minThrottle: number;
    omegaB?: readonly [number, number, number];
  },
): { cmd: GncCommand; telemetry: ActuatorAllocationTelemetry } {
  const uPitch = clamp(desired.pitch, -1.0, 1.0);
  const uYaw = clamp(desired.yaw, -1.0, 1.0);
  const uRoll = clamp(desired.roll, -1.0, 1.0);
  const betaMaxRad = opts.betaMaxDeg * DEG_TO_RAD;

  // 1. Propulsion & grappe moteur (avec ralenti minimal physique réel quand allumé)
  const activeEngines = Math.min(groups.engineCluster, opts.maxEngines);
  let effThrottle = 0.0;
  if (activeEngines > 0 && desired.throttle > 0.01) {
    const throttled = Math.max(opts.minThrottle, clamp(desired.throttle, 0.0, 1.0));
    effThrottle = (activeEngines / Math.max(opts.maxEngines, 1)) * throttled;
  }

  // 2. Groupe TVC (cardan moteur + différentiel roulis sur grappe multi-moteurs)
  let betaPitchRad = 0.0;
  let betaYawRad = 0.0;
  let tvcRollNm = 0.0;
  const tvcActive = groups.tvc && effThrottle > 1e-4;
  if (tvcActive) {
    betaPitchRad = uPitch * betaMaxRad;
    betaYawRad = uYaw * betaMaxRad;
    // Sur multi-moteurs (>= 3), braquage tangentiel différentiel des moteurs périphériques autour de l'anneau
    if (activeEngines >= 3) {
      const nOuter = activeEngines - 1;
      const thrustOneN = (flight.thrustFullN * effThrottle) / activeEngines;
      const ringRadiusM = 0.36 * vehicle.geometry.diameterM;
      const maxRollTorque = nOuter * thrustOneN * ringRadiusM * Math.sin(betaMaxRad) * 0.45;
      tvcRollNm = uRoll * maxRollTorque;
    }
  }
  const tvcAuthorityPct = tvcActive ? clamp((effThrottle * 100.0) / Math.max(1 / opts.maxEngines, 0.1), 0, 100) : 0.0;

  // 3. Groupe RCS gaz froids N2 (efficace partout, indispensable dans le vide et hors poussée)
  const ret = vehicle.firstStageReturn;
  const tauRcsMax = ret ? 2.0 * ret.rcsForceN * ret.rcsArmM : 2.0 * 140.0 * (0.45 * vehicle.geometry.lengthM);
  // Couple amplifié de façon réaliste si utilisé sur étage plein pour garder un ressenti pédagogique cohérent
  // tout en restant très inférieur au TVC (rapport ~1:500 sur F9 au sol, 100 % dominant dans le vide).
  let rcsPitchNm = 0.0;
  let rcsYawNm = 0.0;
  let rcsRollNm = 0.0;
  if (groups.rcs) {
    // Signes alignés exactement sur TVC (uPitch > 0 => My < 0, uYaw > 0 => Mz < 0, uRoll > 0 => Mx > 0)
    rcsPitchNm = -uPitch * tauRcsMax;
    rcsYawNm = -uYaw * tauRcsMax;
    rcsRollNm = uRoll * tauRcsMax * 0.35;
  }

  // 4. Groupe Grid Fins (4 ailerons à grille aérodynamiques coordonnés — Falcon 9 uniquement)
  const hasGridFins = Boolean(ret?.gridFins);
  const gfEff = hasGridFins ? gridFinTransonicEfficiency(flight.mach, vehicle) : 0.0;
  const gfActive = groups.gridFins && hasGridFins && flight.qDynPa > 50.0;
  const gfMaxDeflectDeg = 20.0;
  let gfPitchNm = 0.0;
  let gfYawNm = 0.0;
  let gfRollNm = 0.0;
  let gfAuthorityPct = 0.0;
  if (gfActive && ret) {
    // Couple aérodynamique : cTorqueNmPerPa * eff(M) * qDyn (plafonné pour la tenue structurale)
    const tauGfMax = Math.min(ret.gridFins.cTorqueNmPerPa * gfEff * flight.qDynPa, 1.6e6);
    gfPitchNm = -uPitch * tauGfMax;
    gfYawNm = -uYaw * tauGfMax;
    gfRollNm = uRoll * tauGfMax * 0.3;
    // Autorité normalisée par rapport à 20 kPa (descente dense)
    gfAuthorityPct = clamp((flight.qDynPa * gfEff) / 20_000.0, 0.0, 1.0) * 100.0;
  }

  const mExtRollNm = tvcRollNm + rcsRollNm + gfRollNm;
  const mExtPitchNm = rcsPitchNm + gfPitchNm;
  const mExtYawNm = rcsYawNm + gfYawNm;

  const om = opts.omegaB ?? [0, 0, 0];
  return {
    cmd: {
      betaPitchRad,
      betaYawRad,
      throttle: effThrottle,
      mExtRollNm,
      mExtPitchNm,
      mExtYawNm,
    },
    telemetry: {
      mode: opts.mode,
      tvcPitchDeg: betaPitchRad * RAD_TO_DEG,
      tvcYawDeg: betaYawRad * RAD_TO_DEG,
      tvcRollNm,
      tvcAuthorityPct,
      rcsPitchPct: groups.rcs ? uPitch * 100.0 : 0.0,
      rcsYawPct: groups.rcs ? uYaw * 100.0 : 0.0,
      rcsRollPct: groups.rcs ? uRoll * 100.0 : 0.0,
      rcsAuthorityPct: groups.rcs ? 100.0 : 0.0,
      gridFinPitchDeg: gfActive ? uPitch * gfMaxDeflectDeg : 0.0,
      gridFinYawDeg: gfActive ? uYaw * gfMaxDeflectDeg : 0.0,
      gridFinRollDeg: gfActive ? uRoll * gfMaxDeflectDeg : 0.0,
      gridFinAuthorityPct: gfAuthorityPct,
      gridFinTransonicEff: gfEff,
      effectiveThrottle: effThrottle,
      activeEngines,
      mExtRollNm,
      mExtPitchNm,
      mExtYawNm,
      omegaDegS: [om[0] * RAD_TO_DEG, om[1] * RAD_TO_DEG, om[2] * RAD_TO_DEG],
    },
  };
}

/**
 * Contrôleur hybride Vol Libre / SAS / Auto GNC (100 % headless, implémente `GncController`).
 * Permet de basculer à chaud entre `auto`, `sas` (amortisseur de vitesse angulaire) et `manual`
 * dans la même instance de `RocketKernel` sans interrompre la physique.
 */
export class ManualActuatorController implements GncController {
  readonly name = 'manual-actuator-groups-mixer';
  private readonly vehicle: VehicleSpec;
  private readonly maxEngines: number;
  private readonly betaMaxDeg: number;
  private readonly minThrottle: number;
  private readonly sasRateGainPitchYaw: number;
  private readonly sasRateGainRoll: number;
  private autoDelegate: GncController | null;
  private readonly stateflow = new FlightStateflowMachine();

  private mode: PilotFlightMode = 'auto';
  private stick: PilotStickInput = { pitch: 0.0, yaw: 0.0, roll: 0.0, throttle: 1.0 };
  private groups: ActuatorGroupState;
  private lastTelemetry: ActuatorAllocationTelemetry;
  private readonly thrustFullN: number;

  constructor(cfg: ActuatorMixerConfig) {
    this.vehicle = cfg.vehicle;
    const isMulti = Boolean(cfg.vehicle.firstStageReturn);
    this.maxEngines = cfg.maxEngines ?? (isMulti ? 9 : 1);
    this.betaMaxDeg = cfg.betaMaxDeg ?? (cfg.vehicle.firstStageReturn?.gimbalMaxDeg ?? 6.0);
    this.minThrottle = cfg.minThrottle ?? (cfg.vehicle.firstStageReturn?.minThrottle ?? 0.4);
    this.sasRateGainPitchYaw = cfg.sasRateGainPitchYaw ?? 3.2;
    this.sasRateGainRoll = cfg.sasRateGainRoll ?? 2.4;
    this.autoDelegate = cfg.autoDelegate ?? null;
    this.thrustFullN = isMulti ? 7_605_000.0 : 245_000.0;

    this.groups = {
      tvc: true,
      rcs: true,
      gridFins: isMulti,
      legsDeployed: false,
      engineCluster: isMulti ? 9 : 1,
    };

    this.lastTelemetry = allocateActuatorGroups(
      { pitch: 0, yaw: 0, roll: 0, throttle: 0 },
      this.groups,
      { qDynPa: 0, mach: 0, thrustFullN: this.thrustFullN },
      this.vehicle,
      {
        mode: this.mode,
        maxEngines: this.maxEngines,
        betaMaxDeg: this.betaMaxDeg,
        minThrottle: this.minThrottle,
      },
    ).telemetry;
  }

  setAutoDelegate(ctrl: GncController | null): void {
    this.autoDelegate = ctrl;
  }

  setMode(mode: PilotFlightMode): void {
    this.mode = mode;
  }

  getMode(): PilotFlightMode {
    return this.mode;
  }

  setStick(partial: Partial<PilotStickInput>): void {
    if (partial.pitch !== undefined) this.stick.pitch = clamp(partial.pitch, -1.0, 1.0);
    if (partial.yaw !== undefined) this.stick.yaw = clamp(partial.yaw, -1.0, 1.0);
    if (partial.roll !== undefined) this.stick.roll = clamp(partial.roll, -1.0, 1.0);
    if (partial.throttle !== undefined) this.stick.throttle = clamp(partial.throttle, 0.0, 1.0);
  }

  getStick(): Readonly<PilotStickInput> {
    return this.stick;
  }

  setGroups(partial: Partial<ActuatorGroupState>): void {
    if (partial.tvc !== undefined) this.groups.tvc = partial.tvc;
    if (partial.rcs !== undefined) this.groups.rcs = partial.rcs;
    if (partial.gridFins !== undefined) this.groups.gridFins = partial.gridFins;
    if (partial.legsDeployed !== undefined) this.groups.legsDeployed = partial.legsDeployed;
    if (partial.engineCluster !== undefined) this.groups.engineCluster = partial.engineCluster;
  }

  getGroups(): Readonly<ActuatorGroupState> {
    return this.groups;
  }

  getLastTelemetry(): ActuatorAllocationTelemetry {
    return this.lastTelemetry;
  }

  reset(): void {
    this.autoDelegate?.reset();
    this.stateflow.reset('ON_PAD');
  }

  getCurrentStateflow(): FlightStateflowId {
    return this.stateflow.current;
  }

  compute(obs: GncObservation, out: GncCommand): void {
    const wx = obs.omegaB[0]!;
    const wy = obs.omegaB[1]!;
    const wz = obs.omegaB[2]!;
    const mach = obs.mach ?? 0.0;

    if (this.mode === 'auto' && this.autoDelegate) {
      this.autoDelegate.compute(obs, out);
      out.mExtRollNm = out.mExtRollNm ?? 0.0;
      out.mExtPitchNm = out.mExtPitchNm ?? 0.0;
      out.mExtYawNm = out.mExtYawNm ?? 0.0;
      const betaMaxRad = this.betaMaxDeg * DEG_TO_RAD;
      const normP = clamp(out.betaPitchRad / Math.max(betaMaxRad, 1e-4), -1.0, 1.0);
      const normY = clamp(out.betaYawRad / Math.max(betaMaxRad, 1e-4), -1.0, 1.0);
      const stId = this.stateflow.update({
        altM: obs.altM,
        vVertMS: -obs.vNed[2]!,
        qDynPa: obs.qDynPa,
        mach,
        thrustN: out.throttle * this.thrustFullN,
        massKg: obs.massKg,
        towerHeightM: this.vehicle.pad.towerHeightM,
      });
      this.lastTelemetry = {
        mode: 'auto',
        tvcPitchDeg: out.betaPitchRad * RAD_TO_DEG,
        tvcYawDeg: out.betaYawRad * RAD_TO_DEG,
        tvcRollNm: 0.0,
        tvcAuthorityPct: out.throttle > 0.01 ? 100.0 : 0.0,
        rcsPitchPct: 0.0,
        rcsYawPct: 0.0,
        rcsRollPct: 0.0,
        rcsAuthorityPct: this.groups.rcs ? 100.0 : 0.0,
        gridFinPitchDeg: 0.0,
        gridFinYawDeg: 0.0,
        gridFinRollDeg: 0.0,
        gridFinAuthorityPct:
          this.vehicle.firstStageReturn && obs.qDynPa > 50
            ? clamp((obs.qDynPa * gridFinTransonicEfficiency(mach, this.vehicle)) / 20_000.0, 0, 1) * 100
            : 0.0,
        gridFinTransonicEff: gridFinTransonicEfficiency(mach, this.vehicle),
        effectiveThrottle: out.throttle,
        activeEngines: out.throttle > 0.01 ? this.maxEngines : 0,
        mExtRollNm: out.mExtRollNm,
        mExtPitchNm: out.mExtPitchNm,
        mExtYawNm: out.mExtYawNm,
        omegaDegS: [wx * RAD_TO_DEG, wy * RAD_TO_DEG, wz * RAD_TO_DEG],
        stateflow: stId,
      };
      // Garde la manette synchronisée pour une reprise en main douce
      if (Math.abs(normP) >= 0 || Math.abs(normY) >= 0) {
        this.stick.throttle = out.throttle;
      }
      return;
    }

    // Modes VOL LIBRE : SAS AMORTI (rate damper actif quand le manche est proche du neutre ou en cumul) vs MANUEL PUR
    let cmdPitch = this.stick.pitch;
    let cmdYaw = this.stick.yaw;
    let cmdRoll = this.stick.roll;

    if (this.mode === 'sas') {
      // Signes vérifiés dans RocketKernel :
      // - omegaY > 0 => besoin My < 0 => uPitch > 0 (d'où +sasRateGain * wy)
      // - omegaZ > 0 => besoin Mz < 0 => uYaw > 0   (d'où +sasRateGain * wz)
      // - omegaX > 0 => besoin Mx < 0 => uRoll < 0  (d'où -sasRateGainRoll * wx)
      cmdPitch = clamp(cmdPitch + this.sasRateGainPitchYaw * wy, -1.0, 1.0);
      cmdYaw = clamp(cmdYaw + this.sasRateGainPitchYaw * wz, -1.0, 1.0);
      cmdRoll = clamp(cmdRoll - this.sasRateGainRoll * wx, -1.0, 1.0);
    }

    const allocated = allocateActuatorGroups(
      { pitch: cmdPitch, yaw: cmdYaw, roll: cmdRoll, throttle: this.stick.throttle },
      this.groups,
      { qDynPa: obs.qDynPa, mach, thrustFullN: this.thrustFullN },
      this.vehicle,
      {
        mode: this.mode,
        maxEngines: this.maxEngines,
        betaMaxDeg: this.betaMaxDeg,
        minThrottle: this.minThrottle,
        omegaB: [wx, wy, wz],
      },
    );

    out.betaPitchRad = allocated.cmd.betaPitchRad;
    out.betaYawRad = allocated.cmd.betaYawRad;
    out.throttle = allocated.cmd.throttle;
    out.mExtRollNm = allocated.cmd.mExtRollNm;
    out.mExtPitchNm = allocated.cmd.mExtPitchNm;
    out.mExtYawNm = allocated.cmd.mExtYawNm;
    const freeStateId = this.stateflow.update({
      altM: obs.altM,
      vVertMS: -obs.vNed[2]!,
      qDynPa: obs.qDynPa,
      mach,
      thrustN: out.throttle * this.thrustFullN,
      massKg: obs.massKg,
      towerHeightM: this.vehicle.pad.towerHeightM,
    });
    this.lastTelemetry = { ...allocated.telemetry, stateflow: freeStateId };
  }
}
