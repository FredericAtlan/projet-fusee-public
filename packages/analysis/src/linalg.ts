import { tr } from '@projetfusee/specs';
/**
 * Algèbre linéaire headless (@projetfusee/analysis) :
 * - Valeurs propres réelles/complexes par QR à double décalage de Francis (équilibrage + Hessenberg).
 * - Résolution de systèmes linéaires complexes (j*w*I - A) x = b par pivotage partiel (FRF directe).
 * - Recherche de racine par méthode de Brent (brentRoot).
 */

export interface Complex {
  readonly re: number;
  readonly im: number;
}

export function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

export function cMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

export function cDiv(a: Complex, b: Complex): Complex {
  const denom = b.re * b.re + b.im * b.im;
  return {
    re: (a.re * b.re + a.im * b.im) / denom,
    im: (a.im * b.re - a.re * b.im) / denom,
  };
}

export function cAbs(a: Complex): number {
  return Math.hypot(a.re, a.im);
}

/**
 * Valeurs propres d'une matrice réelle quelconque n x n (équilibrage + Hessenberg + QR de Francis).
 * Validé contre NumPy à < 1e-14 (hérité de prototypes/fenetre-regulateur/modele.js).
 */
export function eigenvaluesQR(aIn: readonly (readonly number[])[]): Complex[] {
  const n = aIn.length;
  if (n === 0) return [];
  const a: number[][] = aIn.map((row) => row.slice());

  // 1. Équilibrage (balancing)
  const RADIX = 2.0;
  const sqrdx = RADIX * RADIX;
  let done = false;
  while (!done) {
    done = true;
    for (let i = 0; i < n; i += 1) {
      let r = 0.0;
      let c = 0.0;
      for (let j = 0; j < n; j += 1) {
        if (j !== i) {
          c += Math.abs(a[j]![i]!);
          r += Math.abs(a[i]![j]!);
        }
      }
      if (c !== 0.0 && r !== 0.0) {
        let g = r / RADIX;
        let f = 1.0;
        const s = c + r;
        while (c < g) {
          f *= RADIX;
          c *= sqrdx;
        }
        g = r * RADIX;
        while (c > g) {
          f /= RADIX;
          c /= sqrdx;
        }
        if ((c + r) / f < 0.95 * s) {
          done = false;
          g = 1.0 / f;
          for (let j = 0; j < n; j += 1) a[i]![j] = a[i]![j]! * g;
          for (let j = 0; j < n; j += 1) a[j]![i] = a[j]![i]! * f;
        }
      }
    }
  }

  // 2. Réduction de Hessenberg supérieure (élimination avec pivot)
  for (let m = 1; m < n - 1; m += 1) {
    let x = 0.0;
    let i = m;
    for (let j = m; j < n; j += 1) {
      if (Math.abs(a[j]![m - 1]!) > Math.abs(x)) {
        x = a[j]![m - 1]!;
        i = j;
      }
    }
    if (i !== m) {
      for (let j = m - 1; j < n; j += 1) {
        const y = a[i]![j]!;
        a[i]![j] = a[m]![j]!;
        a[m]![j] = y;
      }
      for (let j = 0; j < n; j += 1) {
        const y = a[j]![i]!;
        a[j]![i] = a[j]![m]!;
        a[j]![m] = y;
      }
    }
    if (x !== 0.0) {
      for (i = m + 1; i < n; i += 1) {
        let y = a[i]![m - 1]!;
        if (y !== 0.0) {
          y /= x;
          a[i]![m - 1] = y;
          for (let j = m; j < n; j += 1) a[i]![j] = a[i]![j]! - y * a[m]![j]!;
          for (let j = 0; j < n; j += 1) a[j]![m] = a[j]![m]! + y * a[j]![i]!;
        }
      }
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < i - 1; j += 1) a[i]![j] = 0.0;
  }

  // 3. QR à double décalage (hqr)
  const wr = new Float64Array(n);
  const wi = new Float64Array(n);
  let anorm = 0.0;
  for (let i = 0; i < n; i += 1) {
    for (let j = Math.max(i - 1, 0); j < n; j += 1) anorm += Math.abs(a[i]![j]!);
  }

  let nn = n - 1;
  let t = 0.0;
  let p = 0.0;
  let q = 0.0;
  let r = 0.0;
  let s = 0.0;
  let w = 0.0;
  let x = 0.0;
  let y = 0.0;
  let z = 0.0;

  while (nn >= 0) {
    let its = 0;
    let l: number;
    do {
      for (l = nn; l >= 1; l -= 1) {
        s = Math.abs(a[l - 1]![l - 1]!) + Math.abs(a[l]![l]!);
        if (s === 0.0) s = anorm;
        if (Math.abs(a[l]![l - 1]!) + s === s) {
          a[l]![l - 1] = 0.0;
          break;
        }
      }
      x = a[nn]![nn]!;
      if (l === nn) {
        wr[nn] = x + t;
        wi[nn] = 0.0;
        nn -= 1;
      } else {
        y = a[nn - 1]![nn - 1]!;
        w = a[nn]![nn - 1]! * a[nn - 1]![nn]!;
        if (l === nn - 1) {
          p = 0.5 * (y - x);
          q = p * p + w;
          z = Math.sqrt(Math.abs(q));
          x += t;
          if (q >= 0.0) {
            z = p + (p >= 0.0 ? Math.abs(z) : -Math.abs(z));
            wr[nn - 1] = x + z;
            wr[nn] = z !== 0.0 ? x - w / z : x + z;
            wi[nn - 1] = 0.0;
            wi[nn] = 0.0;
          } else {
            wr[nn - 1] = x + p;
            wr[nn] = x + p;
            wi[nn - 1] = -z;
            wi[nn] = z;
          }
          nn -= 2;
        } else {
          if (its === 80) {
            throw new Error(tr('eigenvaluesQR : absence de convergence', 'eigenvaluesQR: no convergence'));
          }
          if (its === 10 || its === 20 || its === 40) {
            t += x;
            for (let i = 0; i <= nn; i += 1) a[i]![i] = a[i]![i]! - x;
            s = Math.abs(a[nn]![nn - 1]!) + Math.abs(a[nn - 1]![nn - 2]!);
            y = 0.75 * s;
            x = y;
            w = -0.4375 * s * s;
          }
          its += 1;
          let m: number;
          for (m = nn - 2; m >= l; m -= 1) {
            z = a[m]![m]!;
            r = x - z;
            s = y - z;
            p = (r * s - w) / a[m + 1]![m]! + a[m]![m + 1]!;
            q = a[m + 1]![m + 1]! - z - r - s;
            r = a[m + 2]![m + 1]!;
            s = Math.abs(p) + Math.abs(q) + Math.abs(r);
            p /= s;
            q /= s;
            r /= s;
            if (m === l) break;
            const u = Math.abs(a[m]![m - 1]!) * (Math.abs(q) + Math.abs(r));
            const v =
              Math.abs(p) *
              (Math.abs(a[m - 1]![m - 1]!) + Math.abs(z) + Math.abs(a[m + 1]![m + 1]!));
            if (u + v === v) break;
          }
          for (let i = m + 2; i <= nn; i += 1) {
            a[i]![i - 2] = 0.0;
            if (i !== m + 2) a[i]![i - 3] = 0.0;
          }
          for (let k = m; k <= nn - 1; k += 1) {
            if (k !== m) {
              p = a[k]![k - 1]!;
              q = a[k + 1]![k - 1]!;
              r = k !== nn - 1 ? a[k + 2]![k - 1]! : 0.0;
              x = Math.abs(p) + Math.abs(q) + Math.abs(r);
              if (x !== 0.0) {
                p /= x;
                q /= x;
                r /= x;
              }
            }
            const sq = Math.sqrt(p * p + q * q + r * r);
            s = p >= 0.0 ? sq : -sq;
            if (s !== 0.0) {
              if (k === m) {
                if (l !== m) a[k]![k - 1] = -a[k]![k - 1]!;
              } else {
                a[k]![k - 1] = -s * x;
              }
              p += s;
              x = p / s;
              y = q / s;
              z = r / s;
              q /= p;
              r /= p;
              for (let j = k; j <= nn; j += 1) {
                p = a[k]![j]! + q * a[k + 1]![j]!;
                if (k !== nn - 1) {
                  p += r * a[k + 2]![j]!;
                  a[k + 2]![j] = a[k + 2]![j]! - p * z;
                }
                a[k + 1]![j] = a[k + 1]![j]! - p * y;
                a[k]![j] = a[k]![j]! - p * x;
              }
              const mmin = nn < k + 3 ? nn : k + 3;
              for (let i = l; i <= mmin; i += 1) {
                p = x * a[i]![k]! + y * a[i]![k + 1]!;
                if (k !== nn - 1) {
                  p += z * a[i]![k + 2]!;
                  a[i]![k + 2] = a[i]![k + 2]! - p * r;
                }
                a[i]![k + 1] = a[i]![k + 1]! - p * q;
                a[i]![k] = a[i]![k]! - p;
              }
            }
          }
        }
      }
    } while (l < nn - 1);
  }

  const out: Complex[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ re: wr[i]!, im: wi[i]! });
  }
  return out;
}

/**
 * Résout le système linéaire complexe (j*w*I - A) x = b directement par pivotage partiel.
 * Fonctionne même si A possède un bloc de Jordan (ex. double intégrateur au pas de tir).
 */
export function solveResolventComplex(
  a: readonly (readonly number[])[],
  b: readonly number[],
  omegaRadS: number,
): Complex[] {
  const n = a.length;
  const mRe = new Float64Array(n * n);
  const mIm = new Float64Array(n * n);
  const rRe = new Float64Array(n);
  const rIm = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    rRe[i] = b[i]!;
    rIm[i] = 0.0;
    for (let j = 0; j < n; j += 1) {
      mRe[i * n + j] = -a[i]![j]!;
      mIm[i * n + j] = i === j ? omegaRadS : 0.0;
    }
  }

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxMag = Math.hypot(mRe[col * n + col]!, mIm[col * n + col]!);
    for (let row = col + 1; row < n; row += 1) {
      const mag = Math.hypot(mRe[row * n + col]!, mIm[row * n + col]!);
      if (mag > maxMag) {
        maxMag = mag;
        pivotRow = row;
      }
    }
    if (maxMag < 1e-18) {
      throw new Error(tr(`solveResolventComplex : matrice singulière à w=${omegaRadS}`, `solveResolventComplex: singular matrix at w=${omegaRadS}`));
    }
    if (pivotRow !== col) {
      for (let c = col; c < n; c += 1) {
        const idx1 = col * n + c;
        const idx2 = pivotRow * n + c;
        const tr = mRe[idx1]!;
        const ti = mIm[idx1]!;
        mRe[idx1] = mRe[idx2]!;
        mIm[idx1] = mIm[idx2]!;
        mRe[idx2] = tr;
        mIm[idx2] = ti;
      }
      const br = rRe[col]!;
      const bi = rIm[col]!;
      rRe[col] = rRe[pivotRow]!;
      rIm[col] = rIm[pivotRow]!;
      rRe[pivotRow] = br;
      rIm[pivotRow] = bi;
    }

    const pRe = mRe[col * n + col]!;
    const pIm = mIm[col * n + col]!;
    const pDen = pRe * pRe + pIm * pIm;

    for (let row = col + 1; row < n; row += 1) {
      const idx = row * n + col;
      const eRe = mRe[idx]!;
      const eIm = mIm[idx]!;
      if (eRe === 0.0 && eIm === 0.0) continue;
      const fRe = (eRe * pRe + eIm * pIm) / pDen;
      const fIm = (eIm * pRe - eRe * pIm) / pDen;
      mRe[idx] = 0.0;
      mIm[idx] = 0.0;
      for (let c = col + 1; c < n; c += 1) {
        const cRe = mRe[col * n + c]!;
        const cIm = mIm[col * n + c]!;
        const tIdx = row * n + c;
        mRe[tIdx] = mRe[tIdx]! - (fRe * cRe - fIm * cIm);
        mIm[tIdx] = mIm[tIdx]! - (fRe * cIm + fIm * cRe);
      }
      rRe[row] = rRe[row]! - (fRe * rRe[col]! - fIm * rIm[col]!);
      rIm[row] = rIm[row]! - (fRe * rIm[col]! + fIm * rRe[col]!);
    }
  }

  const xRe = new Float64Array(n);
  const xIm = new Float64Array(n);
  for (let row = n - 1; row >= 0; row -= 1) {
    let sRe = rRe[row]!;
    let sIm = rIm[row]!;
    for (let c = row + 1; c < n; c += 1) {
      const aRe = mRe[row * n + c]!;
      const aIm = mIm[row * n + c]!;
      sRe -= aRe * xRe[c]! - aIm * xIm[c]!;
      sIm -= aRe * xIm[c]! + aIm * xRe[c]!;
    }
    const dRe = mRe[row * n + row]!;
    const dIm = mIm[row * n + row]!;
    const dDen = dRe * dRe + dIm * dIm;
    xRe[row] = (sRe * dRe + sIm * dIm) / dDen;
    xIm[row] = (sIm * dRe - sRe * dIm) / dDen;
  }

  const out: Complex[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ re: xRe[i]!, im: xIm[i]! });
  }
  return out;
}

/**
 * Méthode de Brent pour trouver une racine de f(x) = 0 sur [a, b] (f(a)*f(b) <= 0).
 */
export function brentRoot(fn: (x: number) => number, aIn: number, bIn: number, tol = 1e-7, maxIter = 80): number {
  let a = aIn;
  let b = bIn;
  let fa = fn(a);
  let fb = fn(b);
  if (Math.abs(fa) < 1e-15) return a;
  if (Math.abs(fb) < 1e-15) return b;
  if (fa * fb > 0.0) {
    throw new Error(tr(`brentRoot : pas de changement de signe sur [${a}, ${b}] (fa=${fa}, fb=${fb})`, `brentRoot: no sign change on [${a}, ${b}] (fa=${fa}, fb=${fb})`));
  }

  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;

  for (let iter = 0; iter < maxIter; iter += 1) {
    if (fb * fc > 0.0) {
      c = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }
    const tol1 = 2.0 * Number.EPSILON * Math.abs(b) + 0.5 * tol;
    const xm = 0.5 * (c - b);
    if (Math.abs(xm) <= tol1 || fb === 0.0) {
      return b;
    }
    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === c) {
        p = 2.0 * xm * s;
        q = 1.0 - s;
      } else {
        const q1 = fa / fc;
        const r1 = fb / fc;
        p = s * (2.0 * xm * q1 * (q1 - r1) - (b - a) * (r1 - 1.0));
        q = (q1 - 1.0) * (r1 - 1.0) * (s - 1.0);
      }
      if (p > 0.0) q = -q;
      p = Math.abs(p);
      const min1 = 3.0 * xm * q - Math.abs(tol1 * q);
      const min2 = Math.abs(e * q);
      if (2.0 * p < Math.min(min1, min2)) {
        e = d;
        d = p / q;
      } else {
        d = xm;
        e = d;
      }
    } else {
      d = xm;
      e = d;
    }
    a = b;
    fa = fb;
    b += Math.abs(d) > tol1 ? d : xm >= 0.0 ? tol1 : -tol1;
    fb = fn(b);
  }
  return b;
}
