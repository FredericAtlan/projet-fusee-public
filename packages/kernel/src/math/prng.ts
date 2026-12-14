/**
 * Générateur pseudo-aléatoire déterministe (Mulberry32 + Box-Muller).
 * Interdiction de Math.random() dans le noyau physique.
 */
export class SeededPrng {
  private state: number;
  private hasSpare = false;
  private spare = 0.0;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  reset(seed: number): void {
    this.state = seed >>> 0;
    this.hasSpare = false;
    this.spare = 0.0;
  }

  /** Retourne un flottant uniforme dans [0, 1). */
  nextUniform(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  }

  /** Retourne un tirage normal centré réduit N(0, 1). */
  nextGaussian(): number {
    if (this.hasSpare) {
      this.hasSpare = false;
      return this.spare;
    }
    let u1 = this.nextUniform();
    if (u1 < 1e-12) u1 = 1e-12;
    const u2 = this.nextUniform();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = 2.0 * Math.PI * u2;
    this.spare = mag * Math.sin(angle);
    this.hasSpare = true;
    return mag * Math.cos(angle);
  }
}
