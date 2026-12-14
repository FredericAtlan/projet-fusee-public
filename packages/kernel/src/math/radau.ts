import { tr } from '@projetfusee/specs';
/**
 * Intégrateur implicite Radau IIA d'ordre 5 (3 étages) pour systèmes raides y' = f(t, y), écrit pour le moteur 0D.
 *
 * Choix : méthode L-stable à précision d'étage (même famille que le Radau de scipy.solve_ivp utilisé par l'oracle Python), jacobien par
 * différences finies, itération de Newton simplifiée sur le système couplé de 3n inconnues (n = 6 pour le moteur : matrice 18 × 18, LU dense),
 * contrôle du pas par DOUBLEMENT DE PAS (un pas h contre deux pas h/2 ; estimation d'erreur diff/31 pour une méthode d'ordre 5).
 * Les instants de sortie sont atteints exactement (le pas est borné par l'intervalle de sortie).
 *
 * Coefficients : A(Radau IIA, 3 étages) de Hairer & Wanner, vérifiés par un test (conditions d'ordre : A·1 = c, A·c = c²/2, A·c² = c³/3 …).
 */
const S6 = Math.sqrt(6);
export const RADAU_C: readonly number[] = [(4 - S6) / 10, (4 + S6) / 10, 1];
export const RADAU_A: readonly (readonly number[])[] = [
  [(88 - 7 * S6) / 360, (296 - 169 * S6) / 1800, (-2 + 3 * S6) / 225],
  [(296 + 169 * S6) / 1800, (88 + 7 * S6) / 360, (-2 - 3 * S6) / 225],
  [(16 - S6) / 36, (16 + S6) / 36, 1 / 9],
];

export type Rhs = (t: number, y: Float64Array, out: Float64Array) => void;

/** Résolution A x = b par élimination de Gauss avec pivot partiel (A : n × n row-major, modifiée en place). */
function solveDense(a: Float64Array, b: Float64Array, n: number): boolean {
  for (let k = 0; k < n; k += 1) {
    let piv = k;
    let best = Math.abs(a[k * n + k]!);
    for (let i = k + 1; i < n; i += 1) {
      const v = Math.abs(a[i * n + k]!);
      if (v > best) {
        best = v;
        piv = i;
      }
    }
    if (best < 1e-300) return false;
    if (piv !== k) {
      for (let j = 0; j < n; j += 1) {
        const tmp = a[k * n + j]!;
        a[k * n + j] = a[piv * n + j]!;
        a[piv * n + j] = tmp;
      }
      const tb = b[k]!;
      b[k] = b[piv]!;
      b[piv] = tb;
    }
    const d = a[k * n + k]!;
    for (let i = k + 1; i < n; i += 1) {
      const f = a[i * n + k]! / d;
      if (f === 0) continue;
      for (let j = k; j < n; j += 1) a[i * n + j] = a[i * n + j]! - f * a[k * n + j]!;
      b[i] = b[i]! - f * b[k]!;
    }
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    let s = b[i]!;
    for (let j = i + 1; j < n; j += 1) s -= a[i * n + j]! * b[j]!;
    b[i] = s / a[i * n + i]!;
  }
  return true;
}

export interface RadauOptions {
  readonly rtol: number;
  readonly atol: number;
  /** Pas maximal [s] (par défaut : l'intervalle de sortie). */
  readonly hMax?: number;
  readonly hInit?: number;
}

export interface RadauResult {
  readonly t: Float64Array;
  /** y[k] = état à t[k]. */
  readonly y: Float64Array[];
  readonly nfev: number;
  readonly nSteps: number;
  readonly nRejected: number;
}

export class Radau5 {
  nfev = 0;
  private readonly n: number;
  private readonly f0: Float64Array;
  private readonly f1: Float64Array;
  private readonly jac: Float64Array;
  private readonly tmpY: Float64Array;

  constructor(
    private readonly rhs: Rhs,
    n: number,
  ) {
    this.n = n;
    this.f0 = new Float64Array(n);
    this.f1 = new Float64Array(n);
    this.jac = new Float64Array(n * n);
    this.tmpY = new Float64Array(n);
  }

  private f(t: number, y: Float64Array, out: Float64Array): void {
    this.nfev += 1;
    this.rhs(t, y, out);
  }

  private computeJacobian(t: number, y: Float64Array, f0: Float64Array): void {
    const n = this.n;
    const sqrtEps = Math.sqrt(2.220446049250313e-16);
    for (let j = 0; j < n; j += 1) {
      const yj = y[j]!;
      const dy = sqrtEps * Math.max(Math.abs(yj), 1e-6);
      this.tmpY.set(y);
      this.tmpY[j] = yj + dy;
      this.f(t, this.tmpY, this.f1);
      for (let i = 0; i < n; i += 1) this.jac[i * n + j] = (this.f1[i]! - f0[i]!) / dy;
    }
  }

  /** Un pas Radau IIA(5) de taille h à partir de (t, y) : renvoie y(t+h) dans `out`, ou false si Newton échoue. */
  private step(t: number, y: Float64Array, h: number, out: Float64Array, scale: Float64Array): boolean {
    const n = this.n;
    const N = 3 * n;
    this.f(t, y, this.f0);
    this.computeJacobian(t, y, this.f0);
    // matrice M = I − h (A ⊗ J)
    const M = new Float64Array(N * N);
    const Z = new Float64Array(N);
    const F = new Float64Array(N);
    const G = new Float64Array(N);
    const ytmp = new Float64Array(n);
    const ftmp = new Float64Array(n);
    // factorisation unique : on garde une copie de M pour chaque résolution (N petit)
    const Mbase = new Float64Array(N * N);
    for (let a = 0; a < 3; a += 1) {
      for (let b = 0; b < 3; b += 1) {
        const aab = RADAU_A[a]![b]!;
        for (let i = 0; i < n; i += 1) {
          for (let j = 0; j < n; j += 1) {
            Mbase[(a * n + i) * N + (b * n + j)] = (a === b && i === j ? 1 : 0) - h * aab * this.jac[i * n + j]!;
          }
        }
      }
    }
    let prevNorm = Infinity;
    for (let it = 0; it < 12; it += 1) {
      for (let s = 0; s < 3; s += 1) {
        for (let i = 0; i < n; i += 1) ytmp[i] = y[i]! + Z[s * n + i]!;
        this.f(t + RADAU_C[s]! * h, ytmp, ftmp);
        for (let i = 0; i < n; i += 1) F[s * n + i] = ftmp[i]!;
      }
      for (let a = 0; a < 3; a += 1) {
        for (let i = 0; i < n; i += 1) {
          let acc = 0;
          for (let b = 0; b < 3; b += 1) acc += RADAU_A[a]![b]! * F[b * n + i]!;
          G[a * n + i] = -(Z[a * n + i]! - h * acc);
        }
      }
      M.set(Mbase);
      if (!solveDense(M, G, N)) return false;
      let nrm = 0;
      for (let k = 0; k < N; k += 1) {
        Z[k] = Z[k]! + G[k]!;
        const r = G[k]! / scale[k % n]!;
        nrm += r * r;
      }
      nrm = Math.sqrt(nrm / N);
      if (!Number.isFinite(nrm)) return false;
      if (nrm < 1e-4) {
        for (let i = 0; i < n; i += 1) out[i] = y[i]! + Z[2 * n + i]!; // stiffly accurate : y_{n+1} = y_n + Z_3
        return true;
      }
      if (it > 3 && nrm > 0.9 * prevNorm) return false;
      prevNorm = nrm;
    }
    return false;
  }

  solve(y0: Float64Array, t0: number, tEnd: number, dtOut: number, opts: RadauOptions): RadauResult {
    const n = this.n;
    const nOut = Math.round((tEnd - t0) / dtOut);
    const tOut = new Float64Array(nOut + 1);
    const yOut: Float64Array[] = [];
    const y = Float64Array.from(y0);
    tOut[0] = t0;
    yOut.push(Float64Array.from(y));
    const hMax = opts.hMax ?? dtOut;
    let h = Math.min(opts.hInit ?? dtOut / 10, hMax);
    const scaleOf = (yy: Float64Array, out: Float64Array) => {
      for (let i = 0; i < n; i += 1) out[i] = opts.atol + opts.rtol * Math.abs(yy[i]!);
    };
    const scale = new Float64Array(n);
    const yBig = new Float64Array(n);
    const yMid = new Float64Array(n);
    const yFine = new Float64Array(n);
    let t = t0;
    let nSteps = 0;
    let nRejected = 0;
    for (let k = 1; k <= nOut; k += 1) {
      const target = t0 + k * dtOut;
      let guard = 0;
      while (t < target - 1e-13) {
        guard += 1;
        if (guard > 100000) throw new Error(tr('Radau5 : trop de pas', 'Radau5: too many steps'));
        const hTry = Math.min(h, target - t);
        scaleOf(y, scale);
        const ok1 = this.step(t, y, hTry, yBig, scale);
        let ok2 = false;
        if (ok1) {
          ok2 = this.step(t, y, 0.5 * hTry, yMid, scale);
          if (ok2) ok2 = this.step(t + 0.5 * hTry, yMid, 0.5 * hTry, yFine, scale);
        }
        if (!ok1 || !ok2) {
          nRejected += 1;
          h = 0.25 * hTry;
          if (h < 1e-14) throw new Error(tr('Radau5 : pas trop petit (échec de Newton)', 'Radau5: step too small (Newton failure)'));
          continue;
        }
        let err = 0;
        for (let i = 0; i < n; i += 1) {
          const e = Math.abs(yFine[i]! - yBig[i]!) / 31 / (opts.atol + opts.rtol * Math.max(Math.abs(y[i]!), Math.abs(yFine[i]!)));
          err = Math.max(err, e);
        }
        const fac = err > 0 ? Math.min(4, Math.max(0.2, 0.9 * err ** (-1 / 6))) : 4;
        if (err <= 1) {
          y.set(yFine);
          t += hTry;
          nSteps += 1;
          h = Math.min(hMax, hTry * fac);
        } else {
          nRejected += 1;
          h = hTry * Math.min(0.9, fac);
        }
      }
      t = target;
      tOut[k] = target;
      yOut.push(Float64Array.from(y));
    }
    return { t: tOut, y: yOut, nfev: this.nfev, nSteps, nRejected };
  }
}
