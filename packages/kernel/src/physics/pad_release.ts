import { G0, RAD_TO_DEG, type VehicleSpec } from '@projetfusee/specs';

/**
 * Simplification N2 du pas de tir : 4 plots de retenue par ressorts de pénalité,
 * précharges DGS, excitation ombilicale, twang et lâcher asynchrone exact.
 *
 * Exactement aligné sur `launchsim.physics.pad_release` pour reproduction S4,
 * et utilisable directement dans la boucle couplée du noyau en déplacement relatif Δr_ECI.
 */

export interface HoldDownPadParams {
  readonly nPosts: number;
  readonly rPadM: number;
  readonly kAxialPost: number;
  readonly cAxialPost: number;
  readonly kLatPost: number;
  readonly cLatPost: number;
  readonly dgsCryoPreloadN: readonly [number, number, number, number];
  readonly releaseTimesS: readonly [number, number, number, number];
  readonly massKg: number;
  readonly iYyKgM2: number;
  readonly zCgAbovePadM: number;
  readonly fTwangHz: number;
  readonly zetaTwang: number;
  readonly phiBaseTwang: number;
  readonly psiBaseTwang: number;
  readonly thrustOffsetM: number;
  readonly umbilicalBuzzN: number;
  readonly umbilicalBuzzHz: number;
  readonly umbilicalDisconnectZM: number;
}

export const DEFAULT_PAD_PARAMS: Readonly<HoldDownPadParams> = {
  nPosts: 4,
  rPadM: 0.95,
  kAxialPost: 2.5e7,
  cAxialPost: 1.2e5,
  kLatPost: 1.5e7,
  cLatPost: 8.0e4,
  dgsCryoPreloadN: [8_000.0, -8_000.0, 2_000.0, -2_000.0],
  releaseTimesS: [2.0, 2.0, 2.0, 2.0],
  massKg: 18_500.0,
  iYyKgM2: 3.2e5,
  zCgAbovePadM: 8.5,
  fTwangHz: 2.8,
  zetaTwang: 0.012,
  phiBaseTwang: 0.014,
  psiBaseTwang: -0.0025,
  thrustOffsetM: 0.08,
  umbilicalBuzzN: 650.0,
  umbilicalBuzzHz: 38.0,
  umbilicalDisconnectZM: 0.35,
};

export function derivePadParamsFromVehicle(
  vehicle: VehicleSpec,
  overrides: Partial<HoldDownPadParams> = {},
): HoldDownPadParams {
  return {
    ...DEFAULT_PAD_PARAMS,
    massKg: vehicle.mass.m0Kg,
    iYyKgM2: vehicle.inertia.fullBodyKgM2[1],
    zCgAbovePadM: vehicle.geometry.lengthM - vehicle.geometry.xCgFromNoseM,
    ...overrides,
  };
}

export interface PadReactionOut {
  fZ: number;
  fY: number;
  mTheta: number;
  qEta: number;
  nClamped: number;
}

export class PadHoldDownSystem {
  readonly p: HoldDownPadParams;
  private readonly postX: Float64Array;

  constructor(params: HoldDownPadParams = DEFAULT_PAD_PARAMS) {
    this.p = params;
    this.postX = new Float64Array(params.nPosts);
    for (let i = 0; i < params.nPosts; i += 1) {
      const a = (2.0 * Math.PI * i) / params.nPosts;
      this.postX[i] = params.rPadM * Math.cos(a);
    }
  }

  /** Équilibre statique gravitaire initial z_eq < 0 [m] sur les 4 pinces. */
  staticEquilibriumZ(): number {
    return -(this.p.massKg * G0) / (this.p.nPosts * this.p.kAxialPost);
  }

  computeReactions(
    t: number,
    zUp: number,
    zDot: number,
    yLat: number,
    yDot: number,
    theta: number,
    thetaDot: number,
    eta: number,
    etaDot: number,
    out: PadReactionOut,
  ): void {
    const p = this.p;
    let fZTot = 0.0;
    let fYTot = 0.0;
    let mThTot = 0.0;
    let qEtaTot = 0.0;
    let nClamped = 0;

    const yBase = yLat - p.zCgAbovePadM * theta + p.phiBaseTwang * eta;
    const yBaseDot = yDot - p.zCgAbovePadM * thetaDot + p.phiBaseTwang * etaDot;

    for (let i = 0; i < p.nPosts; i += 1) {
      const xI = this.postX[i]!;
      const zI = zUp - xI * theta;
      const zIDot = zDot - xI * thetaDot;
      const clamped = t < p.releaseTimesS[i]!;

      let fzI = 0.0;
      let fyI = 0.0;
      if (clamped) {
        nClamped += 1;
        fzI = -p.kAxialPost * zI - p.cAxialPost * zIDot + p.dgsCryoPreloadN[i]!;
        fyI = -p.kLatPost * yBase - p.cLatPost * yBaseDot;
      } else if (zI < 0.0) {
        fzI = Math.max(-p.kAxialPost * zI - p.cAxialPost * zIDot, 0.0);
        fyI = -0.25 * p.cLatPost * yBaseDot;
      }

      fZTot += fzI;
      fYTot += fyI;
      mThTot += -xI * fzI - p.zCgAbovePadM * fyI;
      qEtaTot += p.phiBaseTwang * fyI;
    }

    if (zUp < p.umbilicalDisconnectZM) {
      const fBuzz = p.umbilicalBuzzN * Math.sin(2.0 * Math.PI * p.umbilicalBuzzHz * t);
      fYTot += fBuzz;
      qEtaTot += p.phiBaseTwang * fBuzz;
    }

    out.fZ = fZTot;
    out.fY = fYTot;
    out.mTheta = mThTot;
    out.qEta = qEtaTot;
    out.nClamped = nClamped;
  }
}

export interface PadSimResult {
  readonly t: number[];
  readonly zUpM: number[];
  readonly yLatM: number[];
  readonly thetaDeg: number[];
  readonly thetaDotDegS: number[];
  readonly etaTwang: number[];
  readonly zDotMS: number[];
}

/**
 * Simule la montée en poussée sur 4 pinces, twang et lâcher asynchrone (scénario S4).
 * Coupe exactement sur chaque instant de libération `releaseTimesS[i]` avec RK4 à pas fin.
 */
export function simulatePadLiftoffTwang(
  params: HoldDownPadParams = DEFAULT_PAD_PARAMS,
  opts: {
    thrustMaxN?: number;
    tThrustRampS?: number;
    thrustFn?: (t: number) => number;
    tEndS?: number;
    dtOutS?: number;
    dtInternalS?: number;
  } = {},
): PadSimResult {
  const pad = new PadHoldDownSystem(params);
  const thrustMaxN = opts.thrustMaxN ?? 245_000.0;
  const tThrustRampS = opts.tThrustRampS ?? 1.6;
  const tEndS = opts.tEndS ?? 3.2;
  const dtOutS = opts.dtOutS ?? 0.005;
  const dtIntMax = opts.dtInternalS ?? 0.0005;
  const wTwang = 2.0 * Math.PI * params.fTwangHz;

  const thrustAt =
    opts.thrustFn ??
    ((t: number): number => {
      if (t <= 0.05) return 0.0;
      if (t >= tThrustRampS) return thrustMaxN;
      const xi = (t - 0.05) / Math.max(tThrustRampS - 0.05, 1e-3);
      return thrustMaxN * (xi * xi * (3.0 - 2.0 * xi));
    });

  const reac: PadReactionOut = { fZ: 0, fY: 0, mTheta: 0, qEta: 0, nClamped: 4 };
  const y = new Float64Array([pad.staticEquilibriumZ(), 0, 0, 0, 0, 0, 0, 0]);
  const k1 = new Float64Array(8);
  const k2 = new Float64Array(8);
  const k3 = new Float64Array(8);
  const k4 = new Float64Array(8);
  const yTmp = new Float64Array(8);

  const rhs = (t: number, st: Float64Array, dy: Float64Array): void => {
    const zUp = st[0]!;
    const yLat = st[1]!;
    const theta = st[2]!;
    const eta = st[3]!;
    const zd = st[4]!;
    const yd = st[5]!;
    const thd = st[6]!;
    const etad = st[7]!;

    const thrust = thrustAt(t);
    pad.computeReactions(t, zUp, zd, yLat, yd, theta, thd, eta, etad, reac);

    const fZThrust = thrust * Math.cos(theta);
    const fYThrust = thrust * Math.sin(theta);
    const mTwangExc = thrust * params.thrustOffsetM;

    dy[0] = zd;
    dy[1] = yd;
    dy[2] = thd;
    dy[3] = etad;
    dy[4] = (fZThrust + reac.fZ - params.massKg * G0) / params.massKg;
    dy[5] = (fYThrust + reac.fY) / params.massKg;
    dy[6] = (mTwangExc + reac.mTheta) / params.iYyKgM2;
    dy[7] =
      reac.qEta +
      params.psiBaseTwang * mTwangExc -
      2.0 * params.zetaTwang * wTwang * etad -
      wTwang * wTwang * eta;
  };

  const stepSegment = (tStart: number, tStop: number): void => {
    const span = tStop - tStart;
    if (span <= 0.0) return;
    const nSub = Math.max(1, Math.ceil(span / dtIntMax));
    const h = span / nSub;
    const epsT = 1e-12 * h;
    for (let s = 0; s < nSub; s += 1) {
      const t0 = tStart + s * h;
      rhs(t0 + epsT, y, k1);
      for (let i = 0; i < 8; i += 1) yTmp[i] = y[i]! + 0.5 * h * k1[i]!;
      rhs(t0 + 0.5 * h, yTmp, k2);
      for (let i = 0; i < 8; i += 1) yTmp[i] = y[i]! + 0.5 * h * k2[i]!;
      rhs(t0 + 0.5 * h, yTmp, k3);
      for (let i = 0; i < 8; i += 1) yTmp[i] = y[i]! + h * k3[i]!;
      rhs(t0 + h - epsT, yTmp, k4);
      const sixth = h / 6.0;
      for (let i = 0; i < 8; i += 1) {
        y[i] = y[i]! + sixth * (k1[i]! + 2.0 * k2[i]! + 2.0 * k3[i]! + k4[i]!);
      }
    }
  };

  // Grille d'échantillonnage fusionnée avec les instants de libération exacts
  const nOut = Math.round(tEndS / dtOutS);
  const outTimes: number[] = [];
  for (let i = 0; i <= nOut; i += 1) {
    outTimes.push(Number((i * dtOutS).toFixed(9)));
  }
  const releaseEvents = Array.from(new Set(params.releaseTimesS.filter((tr) => tr > 0 && tr < tEndS))).sort(
    (a, b) => a - b,
  );

  const res: PadSimResult = {
    t: [0.0],
    zUpM: [y[0]!],
    yLatM: [y[1]!],
    thetaDeg: [y[2]! * RAD_TO_DEG],
    thetaDotDegS: [y[6]! * RAD_TO_DEG],
    etaTwang: [y[3]!],
    zDotMS: [y[4]!],
  };

  let tCurr = 0.0;
  for (let i = 1; i < outTimes.length; i += 1) {
    const tTarget = outTimes[i]!;
    // Découpage exact si un événement de lâcher tombe dans (tCurr, tTarget]
    for (const ev of releaseEvents) {
      if (ev > tCurr + 1e-12 && ev < tTarget - 1e-12) {
        stepSegment(tCurr, ev);
        tCurr = ev;
      }
    }
    stepSegment(tCurr, tTarget);
    tCurr = tTarget;
    res.t.push(tTarget);
    res.zUpM.push(y[0]!);
    res.yLatM.push(y[1]!);
    res.thetaDeg.push(y[2]! * RAD_TO_DEG);
    res.thetaDotDegS.push(y[6]! * RAD_TO_DEG);
    res.etaTwang.push(y[3]!);
    res.zDotMS.push(y[4]!);
  }
  return res;
}
