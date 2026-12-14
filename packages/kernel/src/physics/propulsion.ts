import type { PropulsionMode, PropulsionTableSpec } from '@projetfusee/specs';

export interface PropulsionOut {
  thrustN: number;
  mdotKgS: number;
  xSepM: number;
  sideLoadN: number;
}

/**
 * Lecteur et interpolateur de table propulsion 0D générée par l'oracle Python.
 * Zéro allocation en boucle interne.
 */
export class PropulsionTableModel {
  readonly spec: PropulsionTableSpec;
  private readonly tS: Float64Array;
  private readonly thrustSlN: Float64Array;
  private readonly mdotKgS: Float64Array;
  private readonly xSepM: Float64Array;
  private readonly sideLoadN: Float64Array;

  constructor(spec: PropulsionTableSpec) {
    this.spec = spec;
    this.tS = Float64Array.from(spec.startupTable.tS);
    this.thrustSlN = Float64Array.from(spec.startupTable.thrustSlN);
    this.mdotKgS = Float64Array.from(spec.startupTable.mdotKgS);
    this.xSepM = Float64Array.from(spec.startupTable.xSepM);
    this.sideLoadN = Float64Array.from(spec.startupTable.sideLoadN);
  }

  get rExitM(): number {
    return this.spec.steadyState.rExitM;
  }

  get areaExitM2(): number {
    return this.spec.steadyState.areaExitM2;
  }

  /** Évalue poussée [N], débit [kg/s], décollement [m] et side-load [N] à (t, p_amb). */
  evaluate(tS: number, pAmbPa: number, mode: PropulsionMode, out: PropulsionOut): void {
    if (mode === 'none') {
      out.thrustN = 0.0;
      out.mdotKgS = 0.0;
      out.xSepM = 0.0;
      out.sideLoadN = 0.0;
      return;
    }

    const ss = this.spec.steadyState;
    if (mode === 'steady_only' || tS >= this.tS[this.tS.length - 1]!) {
      out.thrustN = Math.max(ss.thrustVacSsN - pAmbPa * ss.areaExitM2, 0.0);
      out.mdotKgS = ss.mdotSsKgS;
      out.xSepM = this.xSepM[this.xSepM.length - 1]!;
      out.sideLoadN = 0.0;
      return;
    }

    if (tS <= this.tS[0]!) {
      out.thrustN = this.thrustSlN[0]!;
      out.mdotKgS = this.mdotKgS[0]!;
      out.xSepM = this.xSepM[0]!;
      out.sideLoadN = this.sideLoadN[0]!;
      return;
    }

    // Recherche binaire dans tS (strictement croissant)
    let lo = 0;
    let hi = this.tS.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.tS[mid]! <= tS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const t0 = this.tS[lo]!;
    const t1 = this.tS[hi]!;
    const frac = (tS - t0) / Math.max(t1 - t0, 1e-15);

    const thrustSl = this.thrustSlN[lo]! + frac * (this.thrustSlN[hi]! - this.thrustSlN[lo]!);
    const pressureCorrection = (ss.pSlPa - pAmbPa) * ss.areaExitM2;
    out.thrustN = Math.max(thrustSl + pressureCorrection, 0.0);
    out.mdotKgS = this.mdotKgS[lo]! + frac * (this.mdotKgS[hi]! - this.mdotKgS[lo]!);
    out.xSepM = this.xSepM[lo]! + frac * (this.xSepM[hi]! - this.xSepM[lo]!);
    out.sideLoadN = this.sideLoadN[lo]! + frac * (this.sideLoadN[hi]! - this.sideLoadN[lo]!);
  }

  /** Calcule l'impulsion totale au sol et la masse brûlée sur [0, t_end] par trapèzes. */
  integrateStartupInvariants(tEndS: number, dtS = 0.005): {
    totalImpulseSlNs: number;
    burnedMassKg: number;
  } {
    const out: PropulsionOut = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
    const pSl = this.spec.steadyState.pSlPa;
    const nSteps = Math.max(1, Math.round(tEndS / dtS));
    const h = tEndS / nSteps;
    let impulse = 0.0;
    let mass = 0.0;

    this.evaluate(0.0, pSl, 'startup_and_steady', out);
    let prevF = out.thrustN;
    let prevMdot = out.mdotKgS;

    for (let i = 1; i <= nSteps; i += 1) {
      this.evaluate(i * h, pSl, 'startup_and_steady', out);
      impulse += 0.5 * (prevF + out.thrustN) * h;
      mass += 0.5 * (prevMdot + out.mdotKgS) * h;
      prevF = out.thrustN;
      prevMdot = out.mdotKgS;
    }
    return { totalImpulseSlNs: impulse, burnedMassKg: mass };
  }
}
