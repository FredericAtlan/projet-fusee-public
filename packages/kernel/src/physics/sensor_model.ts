/**
 * Capteur d'attitude réaliste (fiche 85) : échantillonnage à fréquence fixe avec maintien, bruit blanc, biais constant du gyromètre, retard entier en
 * échantillons. DÉSACTIVÉ par défaut : le noyau fournit alors la vérité au régulateur. Toutes les valeurs sont des HYPOTHÈSES sans source.
 */
import { SeededPrng } from '../math/prng.js';

export interface SensorModelSpec {
  /** Fréquence d'échantillonnage [Hz] (défaut 100). */
  readonly sampleRateHz?: number;
  /** Écart-type du bruit du gyromètre par axe [rad/s]. */
  readonly gyroNoiseRadS?: number;
  /** Biais constant du gyromètre par axe [rad/s]. */
  readonly gyroBiasRadS?: number;
  /** Écart-type du bruit d'attitude par axe [rad] (petite rotation appliquée à la matrice d'attitude). */
  readonly attNoiseRad?: number;
  /** Retard pur [s], arrondi à un nombre entier d'échantillons. */
  readonly delayS?: number;
  readonly seed?: number;
}

export class SensorModel {
  readonly periodS: number;
  readonly delaySamples: number;
  private readonly prng: SeededPrng;
  private readonly spec: SensorModelSpec;
  private nextSampleT = 0.0;
  private t0 = 0.0;
  private k = 0;
  private readonly ring: Array<{ w: [number, number, number]; c: Float64Array }> = [];
  private held: { w: [number, number, number]; c: Float64Array } | null = null;
  /** Nombre d'échantillons pris (pour les épreuves). */
  samples = 0;

  constructor(spec: SensorModelSpec) {
    this.spec = spec;
    this.periodS = 1.0 / Math.max(spec.sampleRateHz ?? 100.0, 1e-3);
    this.delaySamples = Math.max(0, Math.round((spec.delayS ?? 0.0) / this.periodS));
    this.prng = new SeededPrng(spec.seed ?? 12345);
  }

  reset(): void {
    this.prng.reset(this.spec.seed ?? 12345);
    this.nextSampleT = 0.0;
    this.t0 = 0.0;
    this.k = 0;
    this.ring.length = 0;
    this.held = null;
    this.samples = 0;
  }

  /** Renvoie la mesure tenue (éventuellement retardée) à l'instant t ; un nouvel échantillon est pris quand t atteint la prochaine échéance. */
  observe(t: number, omega: Float64Array, cBn: Float64Array, outOmega: Float64Array, outC: Float64Array): void {
    if (this.held === null || t >= this.nextSampleT - 1e-9) {
      if (this.held === null) { this.t0 = t; this.k = 0; }
      this.takeSample(omega, cBn);
      // échéance suivante calculée à partir de l'entier d'échantillons (pas de dérive d'arrondi)
      this.k = Math.max(this.k + 1, Math.floor((t - this.t0) / this.periodS + 1e-6) + 1);
      this.nextSampleT = this.t0 + this.k * this.periodS;
    }
    const h = this.held!;
    outOmega[0] = h.w[0];
    outOmega[1] = h.w[1];
    outOmega[2] = h.w[2];
    for (let i = 0; i < 9; i += 1) outC[i] = h.c[i]!;
  }

  private takeSample(omega: Float64Array, cBn: Float64Array): void {
    const g = this.spec.gyroNoiseRadS ?? 0.0;
    const b = this.spec.gyroBiasRadS ?? 0.0;
    const a = this.spec.attNoiseRad ?? 0.0;
    const w: [number, number, number] = [omega[0]! + b + g * this.prng.nextGaussian(), omega[1]! + b + g * this.prng.nextGaussian(), omega[2]! + b + g * this.prng.nextGaussian()];
    // C' = (I − [δ]×)·C avec δ petit vecteur de rotation
    const d0 = a * this.prng.nextGaussian();
    const d1 = a * this.prng.nextGaussian();
    const d2 = a * this.prng.nextGaussian();
    const c = new Float64Array(9);
    for (let j = 0; j < 3; j += 1) {
      const c0 = cBn[j]!; const c1 = cBn[3 + j]!; const c2 = cBn[6 + j]!;
      c[j] = c0 + d2 * c1 - d1 * c2;
      c[3 + j] = c1 - d2 * c0 + d0 * c2;
      c[6 + j] = c2 + d1 * c0 - d0 * c1;
    }
    this.ring.push({ w, c });
    this.samples += 1;
    while (this.ring.length > this.delaySamples + 1) this.ring.shift();
    this.held = this.ring[0]!;
  }
}
