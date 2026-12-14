import {
  DEG_TO_RAD,
  type FlightStateflowId,
  type GainSchedulePoint,
  type GncCommand,
  type GncController,
  type GncObservation,
} from '@projetfusee/specs';
import { FlightStateflowMachine } from './flight_stateflow.js';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Régulateur nul (aucun braquage TVC, poussée nominale 100 %) pour cas balistiques / sphère. */
export class NullController implements GncController {
  readonly name = 'null-controller';

  reset(): void {
    // Sans état interne
  }

  compute(_obs: GncObservation, out: GncCommand): void {
    out.betaPitchRad = 0.0;
    out.betaYawRad = 0.0;
    out.throttle = 1.0;
  }
}

export interface AttitudeHoldOptions {
  kp: number;
  kd: number;
  betaMaxDeg?: number;
}

/** Maintien de l'axe fusée à la verticale locale NED (0, 0, -1) par PD tangage et lacet. */
export class AttitudeHoldController implements GncController {
  readonly name = 'attitude-hold-pd';
  private readonly kp: number;
  private readonly kd: number;
  private readonly betaMaxRad: number;

  constructor(opts: AttitudeHoldOptions) {
    this.kp = opts.kp;
    this.kd = opts.kd;
    this.betaMaxRad = (opts.betaMaxDeg ?? 6.0) * DEG_TO_RAD;
  }

  reset(): void {
    // Sans état interne
  }

  compute(obs: GncObservation, out: GncCommand): void {
    // up_ned = (0, 0, -1) => up_b = -col2(cBNed)
    const c = obs.cBNed;
    const upBx = -c[2]!;
    const upBy = -c[5]!;
    const upBz = -c[8]!;
    const ePitch = Math.atan2(-upBz, upBx);
    const eYaw = Math.atan2(upBy, upBx);
    out.betaPitchRad = clamp(-(this.kp * ePitch - this.kd * obs.omegaB[1]!), -this.betaMaxRad, this.betaMaxRad);
    out.betaYawRad = clamp(-(this.kp * eYaw - this.kd * obs.omegaB[2]!), -this.betaMaxRad, this.betaMaxRad);
    out.throttle = 1.0;
  }
}

export interface GravityTurnOptions {
  kp: number;
  kd: number;
  ki?: number;
  integralLimitRad?: number;
  gainScheduleEnabled?: boolean;
  gainSchedule?: readonly GainSchedulePoint[];
  /** Pilotage de la cartographie par l'automate physique Stateflow (zéro dépendance temps t). */
  stateflowEnabled?: boolean;
  /** Hauteur de tour [m] utilisée par la garde physique TOWER_CLEAR du Stateflow. */
  towerHeightM?: number;
  /** Pack B2 : normalisation physique des gains par l'autorité μ_c(t) = T·l_g / I_yy. */
  authorityGainScheduling?: boolean;
  /** Guide sur la vitesse par rapport à l'AIR (vitesse sol − vent) au lieu de la vitesse sol : réduit l'incidence par vent fort (fiche 86). Désactivé par défaut. */
  airRelativeGuidance?: boolean;
  /** Référence μ_{c,ref} [rad/s²] (auto-calibrée au décollage si omise). */
  authorityRefRadS2?: number;
  /** Pack B1 : filtre coupe-bande (Notch) biquad 2 axes pour rejeter la flexion 3D mesurée par l'IMU. */
  useNotch?: boolean;
  notchF0Hz?: number;
  notchZetaNum?: number;
  notchZetaDen?: number;
  betaMaxDeg?: number;
  tKickS?: number;
  kickDeg?: number;
  kickDurationS?: number;
  azimuthDeg?: number;
  qBucketStartPa?: number;
  qLimitPa?: number | null;
  throttleMin?: number;
  tBucketEndS?: number;
}

/** Bornes de la programmation des gains par l'autorité de commande (butée basse abaissée de 0,25 à 0,15 le 13/12 : fiche 88, retard de 95 ms en fin de combustion). */
export const AUTHORITY_SCALE_MIN = 0.15;
export const AUTHORITY_SCALE_MAX = 2.2;

/**
 * Programme de virage gravitaire + creux de poussée (PROGRAMME_N2 de launchsim-vv-n2) :
 * 1. montée verticale jusqu'à tKickS ;
 * 2. bascule linéaire de kickDeg vers azimuthDeg pendant kickDurationS ;
 * 3. tenue tant que la vitesse est plus verticale que l'axe ;
 * 4. suivi du vecteur vitesse (incidence nulle visée) + creux de poussée vers Max-Q.
 * Supporte un terme intégral anti-emballement (`ki`) et une cartographie programmée (`gainSchedule`).
 */
export class GravityTurnController implements GncController {
  readonly name = 'gravity-turn-pd-n2';
  private kp: number;
  private kd: number;
  private ki: number;
  private integralLimitRad: number;
  private gainScheduleEnabled: boolean;
  private gainSchedule: readonly GainSchedulePoint[];
  private stateflowEnabled: boolean;
  private towerHeightM: number;
  private readonly stateflow = new FlightStateflowMachine();
  private smoothKp = 0.0;
  private smoothKd = 0.0;
  private smoothKi = 0.0;
  private smoothNotchF0 = 3.6;
  private smoothInit = false;
  private authorityGainScheduling: boolean;
  private airRelativeGuidance: boolean;
  private authorityRefConfigRadS2: number;
  private authorityRefRadS2 = 0.0;
  private authorityScale = 1.0;
  private useNotch: boolean;
  private notchF0Hz: number;
  private notchZetaNum: number;
  private notchZetaDen: number;
  private notchPitchS1 = 0.0;
  private notchPitchS2 = 0.0;
  private notchYawS1 = 0.0;
  private notchYawS2 = 0.0;
  private lastFilterDt = 0.004;
  private lastFilterF0 = 3.6;
  private prevNotchPitchS1 = 0.0;
  private prevNotchPitchS2 = 0.0;
  private prevNotchYawS1 = 0.0;
  private prevNotchYawS2 = 0.0;
  private intPitch = 0.0;
  private intYaw = 0.0;
  private lastT = -1.0;
  private betaMaxRad: number;
  private tKickS: number;
  private kickRad: number;
  private kickDurationS: number;
  private horizN: number;
  private horizE: number;
  private qBucketStartPa: number;
  private qLimitPa: number | null;
  private throttleMin: number;
  private tBucketEndS: number;

  constructor(opts: GravityTurnOptions) {
    this.kp = opts.kp;
    this.kd = opts.kd;
    this.ki = opts.ki ?? 0.0;
    this.integralLimitRad = opts.integralLimitRad ?? 0.08;
    this.gainScheduleEnabled = Boolean(opts.gainScheduleEnabled);
    this.gainSchedule = opts.gainSchedule ?? [];
    this.stateflowEnabled = Boolean(opts.stateflowEnabled);
    this.towerHeightM = opts.towerHeightM ?? 65.0;
    this.authorityGainScheduling = Boolean(opts.authorityGainScheduling);
    this.airRelativeGuidance = Boolean(opts.airRelativeGuidance);
    this.authorityRefConfigRadS2 = opts.authorityRefRadS2 ?? 0.0;
    this.authorityRefRadS2 = this.authorityRefConfigRadS2;
    this.useNotch = Boolean(opts.useNotch);
    this.notchF0Hz = Math.max(opts.notchF0Hz ?? 3.6, 0.2);
    this.notchZetaNum = Math.max(opts.notchZetaNum ?? 0.02, 0.001);
    this.notchZetaDen = Math.max(opts.notchZetaDen ?? 0.85, 0.05);
    this.betaMaxRad = (opts.betaMaxDeg ?? 6.0) * DEG_TO_RAD;
    this.tKickS = opts.tKickS ?? 8.0;
    this.kickRad = (opts.kickDeg ?? 8.0) * DEG_TO_RAD;
    this.kickDurationS = Math.max(opts.kickDurationS ?? 6.0, 1e-6);
    const azRad = (opts.azimuthDeg ?? 90.0) * DEG_TO_RAD;
    this.horizN = Math.cos(azRad);
    this.horizE = Math.sin(azRad);
    this.qBucketStartPa = opts.qBucketStartPa ?? 20_000.0;
    this.qLimitPa = opts.qLimitPa === undefined ? 30_000.0 : opts.qLimitPa;
    this.throttleMin = opts.throttleMin ?? 0.6;
    this.tBucketEndS = opts.tBucketEndS ?? 75.0;
  }

  /** Permet de modifier les paramètres du régulateur en direct en plein vol (banc d'essai live). */
  updateOptions(opts: Partial<GravityTurnOptions>): void {
    if (opts.kp !== undefined) this.kp = opts.kp;
    if (opts.kd !== undefined) this.kd = opts.kd;
    if (opts.ki !== undefined) this.ki = opts.ki;
    if (opts.integralLimitRad !== undefined) this.integralLimitRad = opts.integralLimitRad;
    if (opts.gainScheduleEnabled !== undefined) this.gainScheduleEnabled = opts.gainScheduleEnabled;
    if (opts.gainSchedule !== undefined) this.gainSchedule = opts.gainSchedule;
    if (opts.stateflowEnabled !== undefined) this.stateflowEnabled = opts.stateflowEnabled;
    if (opts.towerHeightM !== undefined) this.towerHeightM = opts.towerHeightM;
    if (opts.authorityGainScheduling !== undefined) this.authorityGainScheduling = opts.authorityGainScheduling;
    if (opts.airRelativeGuidance !== undefined) this.airRelativeGuidance = opts.airRelativeGuidance;
    if (opts.authorityRefRadS2 !== undefined) {
      this.authorityRefConfigRadS2 = opts.authorityRefRadS2;
      this.authorityRefRadS2 = opts.authorityRefRadS2;
    }
    if (opts.useNotch !== undefined) this.useNotch = opts.useNotch;
    if (opts.notchF0Hz !== undefined) this.notchF0Hz = Math.max(opts.notchF0Hz, 0.2);
    if (opts.notchZetaNum !== undefined) this.notchZetaNum = Math.max(opts.notchZetaNum, 0.001);
    if (opts.notchZetaDen !== undefined) this.notchZetaDen = Math.max(opts.notchZetaDen, 0.05);
    if (opts.betaMaxDeg !== undefined) this.betaMaxRad = opts.betaMaxDeg * DEG_TO_RAD;
    if (opts.tKickS !== undefined) this.tKickS = opts.tKickS;
    if (opts.kickDeg !== undefined) this.kickRad = opts.kickDeg * DEG_TO_RAD;
    if (opts.kickDurationS !== undefined) this.kickDurationS = Math.max(opts.kickDurationS, 1e-6);
    if (opts.azimuthDeg !== undefined) {
      const azRad = opts.azimuthDeg * DEG_TO_RAD;
      this.horizN = Math.cos(azRad);
      this.horizE = Math.sin(azRad);
    }
    if (opts.qBucketStartPa !== undefined) this.qBucketStartPa = opts.qBucketStartPa;
    if (opts.qLimitPa !== undefined) this.qLimitPa = opts.qLimitPa;
    if (opts.throttleMin !== undefined) this.throttleMin = opts.throttleMin;
    if (opts.tBucketEndS !== undefined) this.tBucketEndS = opts.tBucketEndS;
  }

  reset(): void {
    this.intPitch = 0.0;
    this.intYaw = 0.0;
    this.lastT = -1.0;
    this.stateflow.reset('ON_PAD');
    this.smoothInit = false;
    this.authorityRefRadS2 = this.authorityRefConfigRadS2;
    this.authorityScale = 1.0;
    this.notchPitchS1 = 0.0;
    this.notchPitchS2 = 0.0;
    this.notchYawS1 = 0.0;
    this.notchYawS2 = 0.0;
    this.lastFilterDt = 0.004;
    this.lastFilterF0 = this.notchF0Hz;
    this.prevNotchPitchS1 = 0.0;
    this.prevNotchPitchS2 = 0.0;
    this.prevNotchYawS1 = 0.0;
    this.prevNotchYawS2 = 0.0;
  }

  getCurrentStateflow(): FlightStateflowId {
    return this.stateflow.current;
  }

  /** Applique le filtre biquad Notch (transformée bilinéaire Tustin, forme directe II transposée). */
  private applyNotchAxis(
    x: number,
    dt: number,
    f0Hz: number,
    s1: number,
    s2: number,
  ): { y: number; s1Next: number; s2Next: number } {
    const dtSafe = Math.max(dt, 1e-4);
    const arg = clamp(Math.PI * Math.max(f0Hz, 0.2) * dtSafe, 1e-4, 1.42);
    const k = Math.tan(arg);
    const k2 = k * k;
    const invA0 = 1.0 / (1.0 + 2.0 * this.notchZetaDen * k + k2);
    const b0 = (1.0 + 2.0 * this.notchZetaNum * k + k2) * invA0;
    const b1 = 2.0 * (k2 - 1.0) * invA0;
    const b2 = (1.0 - 2.0 * this.notchZetaNum * k + k2) * invA0;
    const a1 = b1;
    const a2 = (1.0 - 2.0 * this.notchZetaDen * k + k2) * invA0;
    const y = b0 * x + s1;
    const s1Next = b1 * x - a1 * y + s2;
    const s2Next = b2 * x - a2 * y;
    return { y, s1Next, s2Next };
  }

  private sampleGains(
    t: number,
    stateId: FlightStateflowId,
    dt: number,
    advanceState: boolean,
  ): { kp: number; kd: number; ki: number; notchF0Hz: number } {
    if (!this.gainScheduleEnabled || this.gainSchedule.length < 2) {
      return { kp: this.kp, kd: this.kd, ki: this.ki, notchF0Hz: this.notchF0Hz };
    }
    const pts = this.gainSchedule;
    // Mode Stateflow physique (zéro dépendance horloge t) : sélectionne la ligne correspondant à l'état physique
    // courant et lisse C¹ en continu pour éviter toute discontinuité dans le filtre Notch.
    if (this.stateflowEnabled) {
      let targetPt = pts.find((p) => p.stateflowState === stateId);
      if (!targetPt) {
        const idx =
          stateId === 'ON_PAD' || stateId === 'TOWER_CLEAR'
            ? 0
            : stateId === 'SUBSONIC_ASCENT'
              ? Math.min(1, pts.length - 1)
              : stateId === 'MAX_Q_TRANSONIC'
                ? Math.min(2, pts.length - 1)
                : pts.length - 1;
        targetPt = pts[idx]!;
      }
      const tKp = targetPt.kp;
      const tKd = targetPt.kd;
      const tKi = stateId === 'ON_PAD' || stateId === 'EXOATM_COAST' ? 0.0 : targetPt.ki;
      const tF0 = targetPt.notchF0Hz || this.notchF0Hz;
      if (!this.smoothInit) {
        this.smoothKp = tKp;
        this.smoothKd = tKd;
        this.smoothKi = tKi;
        this.smoothNotchF0 = tF0;
        this.smoothInit = true;
      } else if (advanceState) {
        const alpha = dt / (0.7 + dt);
        this.smoothKp += alpha * (tKp - this.smoothKp);
        this.smoothKd += alpha * (tKd - this.smoothKd);
        this.smoothKi += alpha * (tKi - this.smoothKi);
        this.smoothNotchF0 += alpha * (tF0 - this.smoothNotchF0);
      }
      return {
        kp: this.smoothKp,
        kd: this.smoothKd,
        ki: this.smoothKi,
        notchF0Hz: this.smoothNotchF0,
      };
    }

    if (t <= pts[0]!.tS) {
      return { kp: pts[0]!.kp, kd: pts[0]!.kd, ki: pts[0]!.ki, notchF0Hz: pts[0]!.notchF0Hz || this.notchF0Hz };
    }
    const last = pts[pts.length - 1]!;
    if (t >= last.tS) {
      return { kp: last.kp, kd: last.kd, ki: last.ki, notchF0Hz: last.notchF0Hz || this.notchF0Hz };
    }
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (t >= a.tS && t <= b.tS) {
        const u = (t - a.tS) / Math.max(b.tS - a.tS, 1e-6);
        const fA = a.notchF0Hz || this.notchF0Hz;
        const fB = b.notchF0Hz || this.notchF0Hz;
        return {
          kp: a.kp + u * (b.kp - a.kp),
          kd: a.kd + u * (b.kd - a.kd),
          ki: a.ki + u * (b.ki - a.ki),
          notchF0Hz: fA + u * (fB - fA),
        };
      }
    }
    return { kp: this.kp, kd: this.kd, ki: this.ki, notchF0Hz: this.notchF0Hz };
  }

  computeThrottle(t: number, qDynPa: number): number {
    if (this.qLimitPa === null || qDynPa <= this.qBucketStartPa || t > this.tBucketEndS) {
      return 1.0;
    }
    const frac = (qDynPa - this.qBucketStartPa) / Math.max(this.qLimitPa - this.qBucketStartPa, 1.0);
    return Math.max(1.0 - frac * (1.0 - this.throttleMin), this.throttleMin);
  }

  compute(obs: GncObservation, out: GncCommand): void {
    // Direction cible NED (vers le haut : (0, 0, -1))
    let dN = 0.0;
    let dE = 0.0;
    let dD = -1.0;

    if (obs.t > this.tKickS) {
      const frac = Math.min((obs.t - this.tKickS) / this.kickDurationS, 1.0);
      const tilt = this.kickRad * frac;
      const cosTilt = Math.cos(tilt);
      const sinTilt = Math.sin(tilt);
      const kickN = sinTilt * this.horizN;
      const kickE = sinTilt * this.horizE;
      const kickD = -cosTilt;

      const vRef = this.airRelativeGuidance && obs.vAirNed ? obs.vAirNed : obs.vNed;
      const vN = vRef[0]!;
      const vE = vRef[1]!;
      const vD = vRef[2]!;
      const vNorm = Math.hypot(vN, vE, vD);

      if (frac < 1.0 || vNorm < 1.0) {
        dN = kickN;
        dE = kickE;
        dD = kickD;
      } else {
        const invV = 1.0 / vNorm;
        const velN = vN * invV;
        const velE = vE * invV;
        const velD = vD * invV;
        // dot(d_vel, up) = -velD
        if (-velD > cosTilt) {
          dN = kickN;
          dE = kickE;
          dD = kickD;
        } else {
          dN = velN;
          dE = velE;
          dD = velD;
        }
      }
    }

    // Projection d_b = C_{B/NED} * d_ned
    const c = obs.cBNed;
    const dBx = c[0]! * dN + c[1]! * dE + c[2]! * dD;
    const dBy = c[3]! * dN + c[4]! * dE + c[5]! * dD;
    const dBz = c[6]! * dN + c[7]! * dE + c[8]! * dD;

    const ePitch = Math.atan2(-dBz, dBx);
    const eYaw = Math.atan2(dBy, dBx);
    // Contamination IMU par les pentes modales de flexion 3D (Pack B1)
    const ePitchMeas = ePitch - (obs.imuFlexPitchRad ?? 0.0);
    const eYawMeas = eYaw - (obs.imuFlexYawRad ?? 0.0);
    const omegaYMeas = obs.omegaB[1]! + (obs.imuFlexPitchRateRadS ?? 0.0);
    const omegaZMeas = obs.omegaB[2]! + (obs.imuFlexYawRateRadS ?? 0.0);

    // Mise à jour continue de l'automate physique Stateflow (indépendant du temps t)
    const stateId = this.stateflow.update({
      altM: obs.altM,
      vVertMS: -obs.vNed[2]!,
      qDynPa: obs.qDynPa,
      mach: obs.mach ?? 0.0,
      thrustN: obs.thrustN ?? ((obs.controlAuthorityRadS2 ?? 1.0) > 0.01 ? obs.massKg * 14.0 : 0.0), // poussée réelle du noyau ; substitut masse × 14 N/kg seulement pour une observation construite à la main (fiche 66)
      massKg: obs.massKg,
      towerHeightM: this.towerHeightM,
    });

    const advanceState = this.lastT >= 0.0 && obs.t > this.lastT + 1e-9;
    const dt = advanceState ? Math.min(obs.t - this.lastT, 0.05) : 0.0;
    const g = this.sampleGains(obs.t, stateId, dt, advanceState);

    // Pack B2 : Gain Scheduling physique par autorité μ_c(t) = T·l_g / I_yy
    let kpEff = g.kp;
    let kdEff = g.kd;
    let kiEff = g.ki;
    if (this.authorityGainScheduling && obs.controlAuthorityRadS2 !== undefined && obs.controlAuthorityRadS2 > 0.05) {
      if (this.authorityRefRadS2 <= 0.0) {
        this.authorityRefRadS2 = obs.controlAuthorityRadS2;
      }
      const rawScale = clamp(this.authorityRefRadS2 / obs.controlAuthorityRadS2, AUTHORITY_SCALE_MIN, AUTHORITY_SCALE_MAX);
      if (advanceState) {
        const alphaSmooth = dt / (0.6 + dt);
        this.authorityScale += alphaSmooth * (rawScale - this.authorityScale);
      }
      kpEff *= this.authorityScale;
      kdEff *= this.authorityScale;
      kiEff *= this.authorityScale;
    }

    if (kiEff > 0.0 && advanceState) {
      this.intPitch = clamp(this.intPitch + ePitchMeas * dt, -this.integralLimitRad, this.integralLimitRad);
      this.intYaw = clamp(this.intYaw + eYawMeas * dt, -this.integralLimitRad, this.integralLimitRad);
    }

    let uPitch = -(kpEff * ePitchMeas + kiEff * this.intPitch - kdEff * omegaYMeas);
    let uYaw = -(kpEff * eYawMeas + kiEff * this.intYaw - kdEff * omegaZMeas);

    if (this.useNotch) {
      // Fiche 61 (revue indépendante, puis mesure) : la forme directe II transposée donne y(tₙ) = b₀·x(tₙ) + S(tₙ) puis avance l'état vers S(tₙ₊₁). Un second appel AU MÊME INSTANT
      // (k3 après k2, k1 après k4 d'un pas RK4) doit réutiliser S(tₙ), pas l'état déjà avancé : sinon la sortie est celle du pas SUIVANT (avance d'un demi-pas) et le creux de
      // f₀ était 2,2 fois trop peu profond sur la moitié des poids RK4. Les coefficients sont aussi ceux du dernier pas avancé (dt, f₀), pas 4 ms en dur.
      const f0Cur = g.notchF0Hz;
      let dtFilter: number;
      let fFilter: number;
      let sp1: number, sp2: number, sy1: number, sy2: number;
      if (advanceState) {
        dtFilter = dt;
        fFilter = f0Cur;
        sp1 = this.notchPitchS1; sp2 = this.notchPitchS2; sy1 = this.notchYawS1; sy2 = this.notchYawS2;
      } else {
        dtFilter = this.lastFilterDt;
        fFilter = this.lastFilterF0;
        sp1 = this.prevNotchPitchS1; sp2 = this.prevNotchPitchS2; sy1 = this.prevNotchYawS1; sy2 = this.prevNotchYawS2;
        if (this.lastT < 0.0) { sp1 = this.notchPitchS1; sp2 = this.notchPitchS2; sy1 = this.notchYawS1; sy2 = this.notchYawS2; fFilter = f0Cur; }
      }
      const np = this.applyNotchAxis(uPitch, dtFilter, fFilter, sp1, sp2);
      const ny = this.applyNotchAxis(uYaw, dtFilter, fFilter, sy1, sy2);
      uPitch = np.y;
      uYaw = ny.y;
      if (advanceState) {
        this.prevNotchPitchS1 = this.notchPitchS1; this.prevNotchPitchS2 = this.notchPitchS2;
        this.prevNotchYawS1 = this.notchYawS1; this.prevNotchYawS2 = this.notchYawS2;
        this.lastFilterDt = dt;
        this.lastFilterF0 = f0Cur;
        this.notchPitchS1 = np.s1Next;
        this.notchPitchS2 = np.s2Next;
        this.notchYawS1 = ny.s1Next;
        this.notchYawS2 = ny.s2Next;
      }
    }

    if (this.lastT < 0.0 || advanceState) {
      this.lastT = obs.t;
    }

    out.betaPitchRad = clamp(uPitch, -this.betaMaxRad, this.betaMaxRad);
    out.betaYawRad = clamp(uYaw, -this.betaMaxRad, this.betaMaxRad);
    out.throttle = this.computeThrottle(obs.t, obs.qDynPa);
  }
}

/** Profil de référence PROGRAMME_N2 du socle N2 (hypothèse : bascule 8° à 8 s, creux 60 % vers 30 kPa). */
export function createProgrammeN2Controller(kp = 0.92, kd = 0.67): GravityTurnController {
  return new GravityTurnController({
    kp,
    kd,
    betaMaxDeg: 6.0,
    tKickS: 8.0,
    kickDeg: 8.0,
    kickDurationS: 6.0,
    azimuthDeg: 90.0,
    qBucketStartPa: 20_000.0,
    qLimitPa: 30_000.0,
    throttleMin: 0.6,
    tBucketEndS: 75.0,
  });
}
