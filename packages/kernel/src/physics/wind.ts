import { DEG_TO_RAD } from '@projetfusee/specs';
import { SeededPrng } from '../math/prng.js';

/**
 * Rafale discrète 1-cosinus MIL-F-8785C / MIL-HDBK-1797B sur 0 <= s <= d_gust.
 */
export function gust1MinusCos(s: number, wPeakMS: number, duration: number): number {
  if (s <= 0.0 || s >= duration || duration <= 0.0) {
    return 0.0;
  }
  return 0.5 * wPeakMS * (1.0 - Math.cos((2.0 * Math.PI * s) / duration));
}

/**
 * Filtre de turbulence latérale de Dryden discret normalisé par sqrt(pi / dt) (Madden, NASA 2019).
 *
 * H_v(s) = sigma * sqrt(L / (pi * V)) * (1 + sqrt(3) * tau * s) / (1 + tau * s)^2, tau = L / V.
 * Déterministe via SeededPrng (aucun Math.random()).
 */
export class DrydenLateralTurbulence {
  readonly sigmaMS: number;
  readonly scaleLengthM: number;
  private readonly prng: SeededPrng;
  private z0 = 0.0;
  private z1 = 0.0;

  constructor(sigmaMS = 2.0, scaleLengthM = 200.0, seed = 42) {
    this.sigmaMS = sigmaMS;
    this.scaleLengthM = scaleLengthM;
    this.prng = new SeededPrng(seed);
  }

  reset(seed?: number): void {
    if (seed !== undefined) {
      this.prng.reset(seed);
    }
    this.z0 = 0.0;
    this.z1 = 0.0;
  }

  get state0(): number {
    return this.z0;
  }

  get state1(): number {
    return this.z1;
  }

  step(vAirMS: number, dt: number): number {
    if (this.sigmaMS <= 0.0) {
      return 0.0;
    }
    const vEff = Math.max(vAirMS, 5.0);
    const tau = this.scaleLengthM / vEff;
    const u = this.prng.nextGaussian() * Math.sqrt(Math.PI / Math.max(dt, 1e-6));
    const gain = this.sigmaMS * Math.sqrt(this.scaleLengthM / (Math.PI * vEff));
    const invTau2 = 1.0 / (tau * tau);

    // Intégration RK2 sur la forme compagne
    const k10 = this.z1;
    const k11 = (u - this.z0 - 2.0 * tau * this.z1) * invTau2;

    const p0 = this.z0 + dt * k10;
    const p1 = this.z1 + dt * k11;
    const k20 = p1;
    const k21 = (u - p0 - 2.0 * tau * p1) * invTau2;

    this.z0 += 0.5 * dt * (k10 + k20);
    this.z1 += 0.5 * dt * (k11 + k21);
    return gain * (this.z0 + Math.SQRT2 * Math.sqrt(1.5) * tau * this.z1);
  }
}

export interface WindFieldConfig {
  /** Vent moyen au sol (à 10 m) [m/s]. */
  readonly meanSurfaceMS: number;
  /** Azimut d'où souffle le vent vers lequel il pousse (direction vecteur vent en NED : 0=Nord, 90=Est) [deg]. */
  readonly directionDeg: number;
  /** Exposant de loi puissance de couche limite (typ. 0.143 = 1/7). */
  readonly shearExponent?: number;
  /** Écart-type turbulence de Dryden [m/s] (0 = désactivé). */
  readonly drydenSigmaMS?: number;
  readonly drydenScaleLengthM?: number;
  readonly seed?: number;
  /** Rafale discrète 1-cosinus optionnelle. */
  readonly gustPeakMS?: number;
  readonly gustStartS?: number;
  readonly gustDurationS?: number;
  readonly gustDirectionDeg?: number;
  /** Jet-Stream d'altitude 3D (Cap Canaveral / tropopause ~12 km) : pic [m/s] (0 = désactivé). */
  readonly jetStreamPeakMS?: number;
  /** Altitude centrale du Jet-Stream [m] (défaut 12 000 m). */
  readonly jetStreamAltM?: number;
  /** Demi-largeur gaussienne du Jet-Stream [m] (défaut 3 200 m). */
  readonly jetStreamWidthM?: number;
  /** Azimut du cœur du Jet-Stream [deg] (défaut 90° = flux zonal vers l'Est). */
  readonly jetStreamDirDeg?: number;
  /** Rotation d'azimut du vent avec l'altitude (veer) [deg/km] (défaut 4.5 deg/km). */
  readonly jetStreamVeerDegPerKm?: number;
}

/**
 * Champ de vent 3D NED (profil moyen + turbulence de Dryden 2 axes + rafale 1-cosinus).
 * Zéro allocation à l'évaluation.
 */
export class WindField3D {
  private readonly cfg: Required<WindFieldConfig>;
  private readonly drydenN: DrydenLateralTurbulence;
  private readonly drydenE: DrydenLateralTurbulence;
  private readonly dirN: number;
  private readonly dirE: number;
  private readonly gustN: number;
  private readonly gustE: number;
  private turbN = 0.0;
  private turbE = 0.0;

  constructor(cfg: WindFieldConfig) {
    this.cfg = {
      meanSurfaceMS: cfg.meanSurfaceMS,
      directionDeg: cfg.directionDeg,
      shearExponent: cfg.shearExponent ?? 0.143,
      drydenSigmaMS: cfg.drydenSigmaMS ?? 0.0,
      drydenScaleLengthM: cfg.drydenScaleLengthM ?? 200.0,
      seed: cfg.seed ?? 2026,
      gustPeakMS: cfg.gustPeakMS ?? 0.0,
      gustStartS: cfg.gustStartS ?? 0.0,
      gustDurationS: cfg.gustDurationS ?? 0.0,
      gustDirectionDeg: cfg.gustDirectionDeg ?? cfg.directionDeg,
      jetStreamPeakMS: cfg.jetStreamPeakMS ?? 0.0,
      jetStreamAltM: cfg.jetStreamAltM ?? 12_000.0,
      jetStreamWidthM: cfg.jetStreamWidthM ?? 3_200.0,
      jetStreamDirDeg: cfg.jetStreamDirDeg ?? 90.0,
      jetStreamVeerDegPerKm: cfg.jetStreamVeerDegPerKm ?? 4.5,
    };
    this.dirN = Math.cos(this.cfg.directionDeg * DEG_TO_RAD);
    this.dirE = Math.sin(this.cfg.directionDeg * DEG_TO_RAD);
    this.gustN = Math.cos(this.cfg.gustDirectionDeg * DEG_TO_RAD);
    this.gustE = Math.sin(this.cfg.gustDirectionDeg * DEG_TO_RAD);
    this.drydenN = new DrydenLateralTurbulence(this.cfg.drydenSigmaMS, this.cfg.drydenScaleLengthM, this.cfg.seed);
    this.drydenE = new DrydenLateralTurbulence(
      this.cfg.drydenSigmaMS,
      this.cfg.drydenScaleLengthM,
      (this.cfg.seed ^ 0x9e3779b9) >>> 0,
    );
  }

  reset(seed?: number): void {
    const s = seed ?? this.cfg.seed;
    this.drydenN.reset(s);
    this.drydenE.reset((s ^ 0x9e3779b9) >>> 0);
    this.turbN = 0.0;
    this.turbE = 0.0;
  }

  /** Avance les états de turbulence Dryden d'un pas dt et copie l'état dans `state[offset..offset+3]`. */
  stepTurbulence(vAirMS: number, dt: number, state?: Float64Array, offset = 40): void {
    this.turbN = this.drydenN.step(vAirMS, dt);
    this.turbE = this.drydenE.step(vAirMS, dt);
    if (state) {
      state[offset] = this.drydenN.state0;
      state[offset + 1] = this.drydenN.state1;
      state[offset + 2] = this.drydenE.state0;
      state[offset + 3] = this.drydenE.state1;
    }
  }

  /** Écrit le vecteur vent NED [wN, wE, wD] dans `out` [m/s]. */
  evaluateNed(tS: number, altM: number, out: Float64Array): void {
    const hEff = Math.max(altM, 1.0);
    // Loi puissance bornée à la stratosphère (alt <= 15 km), atténuée au-dessus
    const shearFactor =
      hEff <= 15_000.0
        ? Math.pow(hEff / 10.0, this.cfg.shearExponent)
        : Math.pow(1500.0, this.cfg.shearExponent) * Math.exp(-(hEff - 15_000.0) / 8_000.0);
    const meanMag = this.cfg.meanSurfaceMS * shearFactor;
    const gustMag = gust1MinusCos(tS - this.cfg.gustStartS, this.cfg.gustPeakMS, this.cfg.gustDurationS);
    const turbAtten = hEff <= 20_000.0 ? 1.0 : Math.exp(-(hEff - 20_000.0) / 8_000.0);

    let jetN = 0.0;
    let jetE = 0.0;
    if (this.cfg.jetStreamPeakMS !== 0.0 && this.cfg.jetStreamWidthM > 1.0) {
      const dz = (hEff - this.cfg.jetStreamAltM) / this.cfg.jetStreamWidthM;
      const jetMag = this.cfg.jetStreamPeakMS * Math.exp(-dz * dz);
      const jetAzRad =
        (this.cfg.jetStreamDirDeg + this.cfg.jetStreamVeerDegPerKm * ((hEff - this.cfg.jetStreamAltM) * 1e-3)) *
        DEG_TO_RAD;
      jetN = jetMag * Math.cos(jetAzRad);
      jetE = jetMag * Math.sin(jetAzRad);
    }

    out[0] = meanMag * this.dirN + gustMag * this.gustN + jetN + this.turbN * turbAtten;
    out[1] = meanMag * this.dirE + gustMag * this.gustE + jetE + this.turbE * turbAtten;
    out[2] = 0.0;
  }
}
