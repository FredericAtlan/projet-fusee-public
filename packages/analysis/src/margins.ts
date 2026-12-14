import { RAD_TO_DEG } from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  EmaActuator5thOrder,
  type ClosedLoopGustGains,
  type HoldDownPadParams,
} from '@projetfusee/kernel';
import {
  brentRoot,
  cAbs,
  cDiv,
  cMul,
  eigenvaluesQR,
  solveResolventComplex,
  type Complex,
} from './linalg.js';

export interface LinearPlant15 {
  readonly aP: number[][];
  readonly bP: number[];
  readonly cP: [number[], number[]];
}

/**
 * Linéarisation par différences centrées de la plante couplée 15 états [q(5), q_dot(5), x_ema(5)].
 * Entrée : beta_cmd_rad. Sorties : [theta_imu, q_gy].
 */
export function linearizePlant15(
  vehicle: CoupledFlexibleRocket,
  ema: EmaActuator5thOrder,
  eps = 1e-6,
): LinearPlant15 {
  const x = new Float64Array(15);
  const fPlus = new Float64Array(15);
  const fMinus = new Float64Array(15);
  const qDdot = new Float64Array(5);
  const emaRhs = new Float64Array(5);

  const evalRhs = (st: Float64Array, u: number, out: Float64Array): void => {
    const betaDdot = ema.rhs(st, 10, u, emaRhs, 0);
    vehicle.accelerations(st, 0, st, 5, st[10]!, betaDdot, 0.0, 0.0, qDdot, 0);
    for (let i = 0; i < 5; i += 1) {
      out[i] = st[5 + i]!;
      out[5 + i] = qDdot[i]!;
      out[10 + i] = emaRhs[i]!;
    }
  };

  const aP: number[][] = Array.from({ length: 15 }, () => new Array<number>(15).fill(0.0));
  const bP: number[] = new Array<number>(15).fill(0.0);
  const c0: number[] = new Array<number>(15).fill(0.0);
  const c1: number[] = new Array<number>(15).fill(0.0);

  for (let j = 0; j < 15; j += 1) {
    x.fill(0.0);
    x[j] = eps;
    evalRhs(x, 0.0, fPlus);
    const [thP, qgP] = vehicle.imuMeasurement(x, 0, x, 5);

    x.fill(0.0);
    x[j] = -eps;
    evalRhs(x, 0.0, fMinus);
    const [thM, qgM] = vehicle.imuMeasurement(x, 0, x, 5);

    for (let i = 0; i < 15; i += 1) {
      aP[i]![j] = (fPlus[i]! - fMinus[i]!) / (2.0 * eps);
    }
    c0[j] = (thP - thM) / (2.0 * eps);
    c1[j] = (qgP - qgM) / (2.0 * eps);
  }

  x.fill(0.0);
  evalRhs(x, eps, fPlus);
  evalRhs(x, -eps, fMinus);
  for (let i = 0; i < 15; i += 1) {
    bP[i] = (fPlus[i]! - fMinus[i]!) / (2.0 * eps);
  }

  return { aP, bP, cP: [c0, c1] };
}

export interface OpenLoop17 {
  readonly a17: number[][];
  readonly b17: number[];
  readonly c17: number[];
}

/**
 * Assemble la boucle ouverte 17 états (plante 15 + notch 2), convention A_cl = A - k*B*C.
 */
export function assembleOpenLoop17(plant: LinearPlant15, gains: ClosedLoopGustGains): OpenLoop17 {
  const w0 = 2.0 * Math.PI * gains.notchF0Hz;
  const cPd = new Array<number>(15);
  for (let j = 0; j < 15; j += 1) {
    cPd[j] = gains.kp * plant.cP[0][j]! + gains.kd * plant.cP[1][j]!;
  }

  const a17: number[][] = Array.from({ length: 17 }, () => new Array<number>(17).fill(0.0));
  for (let i = 0; i < 15; i += 1) {
    for (let j = 0; j < 15; j += 1) {
      a17[i]![j] = plant.aP[i]![j]!;
    }
  }
  a17[15]![16] = 1.0;
  for (let j = 0; j < 15; j += 1) {
    a17[16]![j] = cPd[j]!;
  }
  a17[16]![15] = -(w0 * w0);
  a17[16]![16] = -2.0 * gains.notchZetaDen * w0;

  const b17 = new Array<number>(17).fill(0.0);
  for (let i = 0; i < 15; i += 1) b17[i] = plant.bP[i]!;

  const c17 = new Array<number>(17).fill(0.0);
  for (let j = 0; j < 15; j += 1) c17[j] = -cPd[j]!;
  c17[16] = -2.0 * (gains.notchZetaNum - gains.notchZetaDen) * w0;

  return { a17, b17, c17 };
}

export interface ExactMarginsReport {
  readonly stable: boolean;
  readonly maxClosedLoopRe: number;
  readonly maxOscillatoryRe: number;
  readonly lfgmDb: number;
  readonly hfgmDb: number;
  readonly phaseMarginDeg: number;
  readonly delayMarginMs: number;
  readonly kCritLow: number | null;
  readonly kCritHigh: number | null;
}

/**
 * Évalue L(jw) = -(kp * G_th(jw) + kd * G_q(jw)) * H_notch(jw) par résolution directe
 * de (jw*I - A_14) x = B_14 (aucune inversion de vecteurs propres).
 */
export function evaluateOpenLoopFrfDirect(
  a14: readonly (readonly number[])[],
  b14: readonly number[],
  c0_14: readonly number[],
  c1_14: readonly number[],
  gains: ClosedLoopGustGains,
  wRadS: number,
  useNotch = true,
): Complex {
  const x = solveResolventComplex(a14, b14, wRadS);
  let gThRe = 0.0;
  let gThIm = 0.0;
  let gQRe = 0.0;
  let gQIm = 0.0;
  for (let i = 0; i < x.length; i += 1) {
    gThRe += c0_14[i]! * x[i]!.re;
    gThIm += c0_14[i]! * x[i]!.im;
    gQRe += c1_14[i]! * x[i]!.re;
    gQIm += c1_14[i]! * x[i]!.im;
  }
  const pd: Complex = {
    re: -(gains.kp * gThRe + gains.kd * gQRe),
    im: -(gains.kp * gThIm + gains.kd * gQIm),
  };
  if (!useNotch) return pd;

  const w0 = 2.0 * Math.PI * gains.notchF0Hz;
  const w02 = w0 * w0;
  const w2 = wRadS * wRadS;
  const num: Complex = { re: w02 - w2, im: 2.0 * gains.notchZetaNum * w0 * wRadS };
  const den: Complex = { re: w02 - w2, im: 2.0 * gains.notchZetaDen * w0 * wRadS };
  return cMul(pd, cDiv(num, den));
}

function buildFrequencyGrid(f1Hz: number, f2Hz: number): number[] {
  const w1 = 2.0 * Math.PI * f1Hz;
  const w2 = 2.0 * Math.PI * f2Hz;
  const pts: number[] = [];
  // Log 0.05..10
  for (let i = 0; i < 80; i += 1) {
    pts.push(0.05 * Math.pow(10.0 / 0.05, i / 79));
  }
  // Fin autour de f1
  for (let i = 0; i < 120; i += 1) {
    pts.push(w1 * (0.85 + (0.3 * i) / 119));
  }
  // Fin autour de f2
  for (let i = 0; i < 50; i += 1) {
    pts.push(w2 * (0.92 + (0.16 * i) / 49));
  }
  // Log 10..300
  for (let i = 0; i < 80; i += 1) {
    pts.push(10.0 * Math.pow(300.0 / 10.0, i / 79));
  }
  pts.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const w of pts) {
    if (uniq.length === 0 || w - uniq[uniq.length - 1]! > 1e-6) {
      uniq.push(w);
    }
  }
  return uniq;
}

/**
 * Calcule exactement pôles boucle fermée, LFGM, HFGM (A - k*B*C + Brent), PM et DM (FRF directe + Brent).
 */
export function evaluateExactMargins17(
  vehicle: CoupledFlexibleRocket,
  ema: EmaActuator5thOrder,
  gains: ClosedLoopGustGains,
  useNotch = true,
): ExactMarginsReport {
  const plant = linearizePlant15(vehicle, ema);
  const ol = assembleOpenLoop17(plant, gains);

  // Sous-matrice 16x16 (hors z rigide libre à valeur propre nulle)
  const a16: number[][] = Array.from({ length: 16 }, (_, i) => ol.a17[i + 1]!.slice(1));
  const bc16: number[][] = Array.from({ length: 16 }, (_, i) =>
    Array.from({ length: 16 }, (_, j) => ol.b17[i + 1]! * ol.c17[j + 1]!),
  );

  // Si sans notch : remplacer c17 par -cPd pur (14 états)
  const a14: number[][] = Array.from({ length: 14 }, (_, i) => plant.aP[i + 1]!.slice(1));
  const b14 = plant.bP.slice(1);
  const c0_14 = plant.cP[0].slice(1);
  const c1_14 = plant.cP[1].slice(1);

  const closedLoopMaxRe = (k: number): { maxRe: number; oscRe: number } => {
    const dim = useNotch ? 16 : 14;
    const mat: number[][] = Array.from({ length: dim }, (_, i) =>
      Array.from({ length: dim }, (_, j) => {
        if (useNotch) {
          return a16[i]![j]! - k * bc16[i]![j]!;
        }
        const cPdJ = gains.kp * c0_14[j]! + gains.kd * c1_14[j]!;
        return a14[i]![j]! + k * b14[i]! * cPdJ;
      }),
    );
    const eigs = eigenvaluesQR(mat);
    let maxRe = -Infinity;
    let oscRe = -Infinity;
    for (const ev of eigs) {
      if (ev.re > maxRe) maxRe = ev.re;
      if (Math.abs(ev.im) > 2.0 && ev.re > oscRe) oscRe = ev.re;
    }
    return { maxRe, oscRe: oscRe === -Infinity ? maxRe : oscRe };
  };

  const nom = closedLoopMaxRe(1.0);
  if (nom.maxRe >= 0.0) {
    return {
      stable: false,
      maxClosedLoopRe: nom.maxRe,
      maxOscillatoryRe: nom.oscRe,
      lfgmDb: 0.0,
      hfgmDb: 0.0,
      phaseMarginDeg: 0.0,
      delayMarginMs: 0.0,
      kCritLow: null,
      kCritHigh: null,
    };
  }

  // 1. LFGM (descente de gain k < 1)
  let lfgmDb = Infinity;
  let kCritLow: number | null = null;
  const kLoPts = [1.0, 0.75, 0.55, 0.4, 0.28, 0.18, 0.1, 0.05, 0.02, 0.005];
  for (let idx = 0; idx < kLoPts.length - 1; idx += 1) {
    const kHi = kLoPts[idx]!;
    const kLo = kLoPts[idx + 1]!;
    if (closedLoopMaxRe(kLo).maxRe >= 0.0) {
      kCritLow = brentRoot((k) => closedLoopMaxRe(k).maxRe, kLo, kHi, 1e-6);
      lfgmDb = -20.0 * Math.log10(kCritLow);
      break;
    }
  }

  // 2. HFGM (montée de gain k > 1)
  let hfgmDb = Infinity;
  let kCritHigh: number | null = null;
  const kHiPts = [1.0, 1.25, 1.55, 1.95, 2.5, 3.3, 4.5, 6.5, 10.0, 20.0];
  for (let idx = 0; idx < kHiPts.length - 1; idx += 1) {
    const kLo = kHiPts[idx]!;
    const kHi = kHiPts[idx + 1]!;
    if (closedLoopMaxRe(kHi).maxRe >= 0.0) {
      kCritHigh = brentRoot((k) => closedLoopMaxRe(k).maxRe, kLo, kHi, 1e-6);
      hfgmDb = 20.0 * Math.log10(kCritHigh);
      break;
    }
  }

  // 3. PM & DM par FRF directe sur tous les croisements |L(jw)| = 1
  const wGrid = buildFrequencyGrid(vehicle.p.freqModesHz[0], vehicle.p.freqModesHz[1]);
  const mags = wGrid.map((w) => cAbs(evaluateOpenLoopFrfDirect(a14, b14, c0_14, c1_14, gains, w, useNotch)));

  let minPm = Infinity;
  let minDm = Infinity;
  for (let i = 0; i < wGrid.length - 1; i += 1) {
    const m0 = mags[i]! - 1.0;
    const m1 = mags[i + 1]! - 1.0;
    if (m0 * m1 <= 0.0) {
      const wG = brentRoot(
        (w) => cAbs(evaluateOpenLoopFrfDirect(a14, b14, c0_14, c1_14, gains, w, useNotch)) - 1.0,
        wGrid[i]!,
        wGrid[i + 1]!,
        1e-7,
      );
      const lG = evaluateOpenLoopFrfDirect(a14, b14, c0_14, c1_14, gains, wG, useNotch);
      const angDeg = Math.atan2(lG.im, lG.re) * RAD_TO_DEG;
      const cwDeg = (((angDeg + 180.0) % 360.0) + 360.0) % 360.0;
      const pmDeg = Math.min(cwDeg, 360.0 - cwDeg);
      const dmMs = ((cwDeg / RAD_TO_DEG) / wG) * 1000.0;
      if (pmDeg < minPm) minPm = pmDeg;
      if (dmMs < minDm) minDm = dmMs;
    }
  }

  return {
    stable: nom.maxRe < 0.0,
    maxClosedLoopRe: nom.maxRe,
    maxOscillatoryRe: nom.oscRe,
    lfgmDb,
    hfgmDb,
    phaseMarginDeg: minPm === Infinity ? 0.0 : minPm,
    delayMarginMs: minDm === Infinity ? 0.0 : minDm,
    kCritLow,
    kCritHigh,
  };
}

/**
 * Linéarisation 9 états du pas de tir [theta, eta_twang, theta_dot, eta_dot, ema(5)]
 * avec FRF directe (jw*I - A_p)^{-1} B_p (évite la singularité du bloc de Jordan lambda = 0
 * identifiée dans le diagnostic A de Gemini).
 */
export function evaluatePadLinearStability(
  padParams: HoldDownPadParams,
  ema: EmaActuator5thOrder,
  opts: {
    thrustN: number;
    lGimbalM: number;
    psiImuTwang: number;
    kp: number;
    kd: number;
    notch?: { f0Hz: number; zetaNum: number; zetaDen: number } | null;
  },
): {
  readonly stable: boolean;
  readonly maxClosedLoopRe: number;
  readonly phaseMarginDeg: number;
  readonly delayMarginMs: number;
  readonly hfgmDb: number;
} {
  const wTwang = 2.0 * Math.PI * padParams.fTwangHz;
  const eps = 1e-6;
  const x = new Float64Array(9);
  const fP = new Float64Array(9);
  const fM = new Float64Array(9);
  const emaRhs = new Float64Array(5);

  // Plante pas de tir libre (juste après lâcher, q_dyn = 0) : double intégrateur en theta + mode twang
  const rhs = (st: Float64Array, u: number, out: Float64Array): void => {
    const eta = st[1]!;
    const thDot = st[2]!;
    const etaDot = st[3]!;
    const beta = st[4]!;
    ema.rhs(st, 4, u, emaRhs, 0);

    const fLat = opts.thrustN * beta;
    const mTh = -opts.lGimbalM * fLat;
    out[0] = thDot;
    out[1] = etaDot;
    out[2] = mTh / padParams.iYyKgM2;
    out[3] =
      padParams.phiBaseTwang * fLat -
      2.0 * padParams.zetaTwang * wTwang * etaDot -
      wTwang * wTwang * eta;
    for (let i = 0; i < 5; i += 1) out[4 + i] = emaRhs[i]!;
  };

  const a9: number[][] = Array.from({ length: 9 }, () => new Array<number>(9).fill(0.0));
  const b9 = new Array<number>(9).fill(0.0);
  const cTh = new Array<number>(9).fill(0.0);
  const cQ = new Array<number>(9).fill(0.0);
  cTh[0] = 1.0;
  cTh[1] = opts.psiImuTwang;
  cQ[2] = 1.0;
  cQ[3] = opts.psiImuTwang;

  for (let j = 0; j < 9; j += 1) {
    x.fill(0.0);
    x[j] = eps;
    rhs(x, 0.0, fP);
    x.fill(0.0);
    x[j] = -eps;
    rhs(x, 0.0, fM);
    for (let i = 0; i < 9; i += 1) a9[i]![j] = (fP[i]! - fM[i]!) / (2.0 * eps);
  }
  x.fill(0.0);
  rhs(x, eps, fP);
  rhs(x, -eps, fM);
  for (let i = 0; i < 9; i += 1) b9[i] = (fP[i]! - fM[i]!) / (2.0 * eps);

  const notch = opts.notch ?? null;
  const gains: ClosedLoopGustGains = {
    kp: opts.kp,
    kd: opts.kd,
    notchF0Hz: notch?.f0Hz ?? 2.8,
    notchZetaNum: notch?.zetaNum ?? 0.02,
    notchZetaDen: notch?.zetaDen ?? 1.0,
  };

  const closedMaxRe = (k: number): number => {
    const dim = notch ? 11 : 9;
    const mat: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0.0));
    for (let i = 0; i < 9; i += 1) {
      for (let j = 0; j < 9; j += 1) mat[i]![j] = a9[i]![j]!;
    }
    if (!notch) {
      for (let i = 0; i < 9; i += 1) {
        for (let j = 0; j < 9; j += 1) {
          mat[i]![j] = mat[i]![j]! + k * b9[i]! * (opts.kp * cTh[j]! + opts.kd * cQ[j]!);
        }
      }
    } else {
      const w0 = 2.0 * Math.PI * notch.f0Hz;
      mat[9]![10] = 1.0;
      for (let j = 0; j < 9; j += 1) mat[10]![j] = opts.kp * cTh[j]! + opts.kd * cQ[j]!;
      mat[10]![9] = -(w0 * w0);
      mat[10]![10] = -2.0 * notch.zetaDen * w0;
      for (let i = 0; i < 9; i += 1) {
        for (let j = 0; j < 9; j += 1) {
          mat[i]![j] = mat[i]![j]! + k * b9[i]! * (opts.kp * cTh[j]! + opts.kd * cQ[j]!);
        }
        mat[i]![10] = k * b9[i]! * (2.0 * (notch.zetaNum - notch.zetaDen) * w0);
      }
    }
    const eigs = eigenvaluesQR(mat);
    return Math.max(...eigs.map((e) => e.re));
  };

  const maxRe = closedMaxRe(1.0);
  if (maxRe >= 0.0) {
    return { stable: false, maxClosedLoopRe: maxRe, phaseMarginDeg: 0, delayMarginMs: 0, hfgmDb: 0 };
  }

  let hfgmDb = Infinity;
  const kPts = [1.0, 1.3, 1.8, 2.6, 4.0, 7.0, 12.0];
  for (let i = 0; i < kPts.length - 1; i += 1) {
    if (closedMaxRe(kPts[i + 1]!) >= 0.0) {
      const kc = brentRoot(closedMaxRe, kPts[i]!, kPts[i + 1]!, 1e-5);
      hfgmDb = 20.0 * Math.log10(kc);
      break;
    }
  }

  // FRF directe (aucune singularité malgré le double intégrateur en lambda = 0)
  const wGrid = buildFrequencyGrid(padParams.fTwangHz, 10.0);
  const mags = wGrid.map((w) => cAbs(evaluateOpenLoopFrfDirect(a9, b9, cTh, cQ, gains, w, notch !== null)));
  let minPm = Infinity;
  let minDm = Infinity;
  for (let i = 0; i < wGrid.length - 1; i += 1) {
    if ((mags[i]! - 1.0) * (mags[i + 1]! - 1.0) <= 0.0) {
      const wG = brentRoot(
        (w) => cAbs(evaluateOpenLoopFrfDirect(a9, b9, cTh, cQ, gains, w, notch !== null)) - 1.0,
        wGrid[i]!,
        wGrid[i + 1]!,
        1e-6,
      );
      const lG = evaluateOpenLoopFrfDirect(a9, b9, cTh, cQ, gains, wG, notch !== null);
      const angDeg = Math.atan2(lG.im, lG.re) * RAD_TO_DEG;
      const cwDeg = (((angDeg + 180.0) % 360.0) + 360.0) % 360.0;
      const pmDeg = Math.min(cwDeg, 360.0 - cwDeg);
      const dmMs = ((cwDeg / RAD_TO_DEG) / wG) * 1000.0;
      if (pmDeg < minPm) minPm = pmDeg;
      if (dmMs < minDm) minDm = dmMs;
    }
  }

  return {
    stable: maxRe < 0.0,
    maxClosedLoopRe: maxRe,
    phaseMarginDeg: minPm === Infinity ? 0 : minPm,
    delayMarginMs: minDm === Infinity ? 0 : minDm,
    hfgmDb,
  };
}

export interface BodePoint {
  readonly freqHz: number;
  readonly gainDb: number;
  readonly phaseDeg: number;
}

export interface NicholsPoint {
  readonly freqHz: number;
  readonly phaseUnwrappedDeg: number;
  readonly gainDb: number;
}

export interface NicholsExclusionTemplate {
  /** Centre critique (-180°, 0 dB). */
  readonly criticalPhaseDeg: number;
  readonly criticalGainDb: number;
  /** Polygone d'exclusion standard lanceur (±6 dB en gain, ±30° en phase). */
  readonly polygon: readonly { readonly phaseDeg: number; readonly gainDb: number }[];
}

/** Gabarit d'exclusion Nichols lanceur (±6 dB / ±30° autour de -180°, 0 dB — NASA/ESA). */
export function computeNicholsExclusionTemplate(
  gainMarginDb = 6.0,
  phaseMarginDeg = 30.0,
): NicholsExclusionTemplate {
  const cP = -180.0;
  return {
    criticalPhaseDeg: cP,
    criticalGainDb: 0.0,
    polygon: [
      { phaseDeg: cP, gainDb: gainMarginDb },
      { phaseDeg: cP + phaseMarginDeg * 0.85, gainDb: gainMarginDb * 0.55 },
      { phaseDeg: cP + phaseMarginDeg, gainDb: 0.0 },
      { phaseDeg: cP + phaseMarginDeg * 0.85, gainDb: -gainMarginDb * 0.55 },
      { phaseDeg: cP, gainDb: -gainMarginDb },
      { phaseDeg: cP - phaseMarginDeg * 0.85, gainDb: -gainMarginDb * 0.55 },
      { phaseDeg: cP - phaseMarginDeg, gainDb: 0.0 },
      { phaseDeg: cP - phaseMarginDeg * 0.85, gainDb: gainMarginDb * 0.55 },
    ],
  };
}

export interface NicholsAlert {
  /** Vrai si la courbe en boucle ouverte pénètre le gabarit d'exclusion (±6 dB, ±30°). */
  readonly hit: boolean;
  /** Fréquence du point le plus profond dans le gabarit [Hz] (0 si pas de pénétration). */
  readonly freqHz: number;
  /** Profondeur relative 1 − ((Δφ/30)² + (G/6)²) du point le plus profond (0 si pas de pénétration). */
  readonly depth: number;
}

/**
 * Alerte (et non critère) : la courbe de Nichols pénètre-t-elle le gabarit ? Test d'appartenance par lancer de rayon,
 * phase prise modulo 360° ; profondeur mesurée par rapport à l'ellipse inscrite de demi-axes (30°, 6 dB).
 */
export function evaluateNicholsAlert(
  nichols: readonly NicholsPoint[],
  template: NicholsExclusionTemplate = computeNicholsExclusionTemplate(),
): NicholsAlert {
  const poly = template.polygon;
  const inside = (ph: number, g: number): boolean => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const a = poly[i]!;
      const b = poly[j]!;
      if (a.gainDb > g !== b.gainDb > g && ph < ((b.phaseDeg - a.phaseDeg) * (g - a.gainDb)) / (b.gainDb - a.gainDb) + a.phaseDeg) c = !c;
    }
    return c;
  };
  const aPh = Math.abs(poly[2]!.phaseDeg - template.criticalPhaseDeg);
  const aG = Math.abs(poly[0]!.gainDb - template.criticalGainDb);
  let best: NicholsAlert = { hit: false, freqHz: 0, depth: 0 };
  for (const q of nichols) {
    const ph0 = ((q.phaseUnwrappedDeg % 360) + 360) % 360 - 360;
    for (const ph of [ph0, ph0 - 360, ph0 + 360]) {
      if (!inside(ph, q.gainDb)) continue;
      const depth = 1 - (((ph - template.criticalPhaseDeg) / aPh) ** 2 + ((q.gainDb - template.criticalGainDb) / aG) ** 2);
      if (depth > best.depth) best = { hit: true, freqHz: q.freqHz, depth };
    }
  }
  return best;
}

export interface ClosedLoopSpectrum17 {
  readonly margins: ExactMarginsReport;
  readonly eigenvalues: readonly Complex[];
  readonly bode: readonly BodePoint[];
  /** Courbe de Nichols (phase déroulée continue autour de -180° vs gain dB). */
  readonly nichols: readonly NicholsPoint[];
  /** Alerte du gabarit de Nichols (fiche 80) : informative, ne modifie ni `margins.stable` ni les critères de conformité. */
  readonly nicholsAlert: NicholsAlert;
}

/**
 * Calcule d'un seul bloc (100 % headless) les marges exactes, les valeurs propres en boucle fermée,
 * le diagramme de Bode et la courbe de Nichols du modèle couplé 17 états.
 */
export function evaluateClosedLoopSpectrum17(
  vehicle: CoupledFlexibleRocket,
  ema: EmaActuator5thOrder,
  gains: ClosedLoopGustGains,
  useNotch = true,
  nBodePts = 140,
): ClosedLoopSpectrum17 {
  const margins = evaluateExactMargins17(vehicle, ema, gains, useNotch);
  const plant = linearizePlant15(vehicle, ema);
  const ol = assembleOpenLoop17(plant, gains);

  const dim = useNotch ? 16 : 14;
  const mat: number[][] = Array.from({ length: dim }, (_, i) =>
    Array.from({ length: dim }, (_, j) => {
      if (useNotch) {
        return ol.a17[i + 1]![j + 1]! - ol.b17[i + 1]! * ol.c17[j + 1]!;
      }
      const cPdJ = gains.kp * plant.cP[0][j + 1]! + gains.kd * plant.cP[1][j + 1]!;
      return plant.aP[i + 1]![j + 1]! + plant.bP[i + 1]! * cPdJ;
    }),
  );
  const eigenvalues = eigenvaluesQR(mat);

  const fMin = 0.08;
  const fMax = 25.0;
  const bode: BodePoint[] = [];
  const nichols: NicholsPoint[] = [];
  let prevUnwrapped: number | null = null;
  for (let i = 0; i < nBodePts; i += 1) {
    const freqHz = fMin * Math.pow(fMax / fMin, i / Math.max(nBodePts - 1, 1));
    const w = 2.0 * Math.PI * freqHz;
    const L = evaluateOpenLoopFrfDirect(plant.aP, plant.bP, plant.cP[0], plant.cP[1], gains, w, useNotch);
    const mag = Math.max(cAbs(L), 1e-12);
    const gainDb = 20.0 * Math.log10(mag);
    const rawPhaseDeg = Math.atan2(L.im, L.re) * RAD_TO_DEG;
    // Ramène la phase initiale dans [-360°, 0°] pour encadrer naturellement le point critique (-180°, 0 dB)
    let phaseDeg = rawPhaseDeg > 0.0 ? rawPhaseDeg - 360.0 : rawPhaseDeg;
    if (prevUnwrapped !== null) {
      while (phaseDeg - prevUnwrapped > 180.0) phaseDeg -= 360.0;
      while (phaseDeg - prevUnwrapped < -180.0) phaseDeg += 360.0;
    }
    prevUnwrapped = phaseDeg;
    bode.push({
      freqHz,
      gainDb,
      phaseDeg: rawPhaseDeg,
    });
    nichols.push({
      freqHz,
      phaseUnwrappedDeg: phaseDeg,
      gainDb,
    });
  }

  return { margins, eigenvalues, bode, nichols, nicholsAlert: evaluateNicholsAlert(nichols) };
}
