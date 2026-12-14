/**
 * Moteur-fusée liquide 0D/1D instationnaire en TypeScript : démarrage, tuyère, décollement, charges latérales.
 *
 * PORTAGE de `prototypes/launchsim-vv-n2/src/launchsim/physics/propulsion_0d.py` (oracle Python de Gemini), pour que le moteur tourne à 100 %
 * dans le navigateur. Mêmes équations, mêmes constantes, mêmes régularisations C². Le portage est VALIDÉ par recoupement avec l'oracle
 * (verification_runs_moteur_live.ts, tests/engine_0d_port.test.ts) ; ce fichier ne dit pas que le modèle est juste, seulement qu'il calcule
 * la même chose que l'oracle.
 *
 * Références citées par l'oracle et NON ouvertes par ce projet : Seymour et al. (NASA MSFC 2003), Gordon & McBride (NASA RP-1311, 1994),
 * Schmucker (NASA TM-77396, ouvert), Stark (DLR), Summerfield, Kalt-Bendall, Östlund, Dumnov.
 */
import { tr } from '@projetfusee/specs';
import { Radau5 } from '../math/radau.js';

export const R_UNIVERSAL = 8314.462618; // J/(kmol·K), CODATA 2018

// ---------------------------------------------------------------------------------------------------------- régularisations C²
export const softPos = (x: number, eps = 1e-2): number => 0.5 * (x + Math.sqrt(x * x + eps * eps));
export const softMax = (x: number, floor: number, eps = 1e-2): number => floor + softPos(x - floor, eps);
export const softAbs = (x: number, eps = 1e-3): number => Math.sqrt(x * x + eps * eps);
export function smoothStep(x: number, x0: number, width: number): number {
  let z = (x - x0) / Math.max(width, 1e-9);
  z = Math.max(-40, Math.min(40, z));
  return 1 / (1 + Math.exp(-z));
}
export function smoothClamp(x: number, lo: number, hi: number, eps = 1e-3): number {
  const span = Math.max(hi - lo, 1e-9);
  const k = eps * span;
  const xLo = lo + 0.5 * (x - lo + Math.sqrt((x - lo) ** 2 + k * k));
  return hi - 0.5 * (hi - xLo + Math.sqrt((hi - xLo) ** 2 + k * k));
}
function smoothRampC2(t: number, t0: number, dur: number, vMin = 2e-3): number {
  if (t <= t0) return vMin;
  if (t >= t0 + dur) return 1;
  const xi = (t - t0) / dur;
  const s5 = xi * xi * xi * (xi * (xi * 6 - 15) + 10);
  return vMin + (1 - vMin) * s5;
}

// --------------------------------------------------------------------------------------------- spline cubique « not-a-knot » 1D
/**
 * Spline cubique interpolante avec conditions « not-a-knot » (dérivée troisième continue au 2e et à l'avant-dernier nœud).
 * C'est la spline d'interpolation de FITPACK (scipy.RectBivariateSpline, s = 0, degré 3) : pour 4 points, un seul polynôme cubique ;
 * pour 5 points, deux morceaux raccordés au point central. Résolution dense des dérivées secondes (n petit).
 */
export class NotAKnotSpline {
  private readonly x: number[];
  private readonly a: number[];
  private readonly b: number[];
  private readonly c: number[];
  private readonly d: number[];

  constructor(x: readonly number[], y: readonly number[]) {
    const n = x.length;
    if (n < 4) throw new Error(tr('NotAKnotSpline : au moins 4 points', 'NotAKnotSpline: at least 4 points required'));
    this.x = [...x];
    const h = Array.from({ length: n - 1 }, (_, i) => x[i + 1]! - x[i]!);
    // inconnues : dérivées secondes M_0..M_{n−1}
    const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const rhs = new Array<number>(n).fill(0);
    for (let i = 1; i < n - 1; i += 1) {
      A[i]![i - 1] = h[i - 1]! / 6;
      A[i]![i] = (h[i - 1]! + h[i]!) / 3;
      A[i]![i + 1] = h[i]! / 6;
      rhs[i] = (y[i + 1]! - y[i]!) / h[i]! - (y[i]! - y[i - 1]!) / h[i - 1]!;
    }
    // not-a-knot : (M_1 − M_0)/h_0 = (M_2 − M_1)/h_1 et (M_{n−2} − M_{n−3})/h_{n−3} = (M_{n−1} − M_{n−2})/h_{n−2}
    A[0]![0] = -1 / h[0]!;
    A[0]![1] = 1 / h[0]! + 1 / h[1]!;
    A[0]![2] = -1 / h[1]!;
    A[n - 1]![n - 3] = 1 / h[n - 3]!;
    A[n - 1]![n - 2] = -(1 / h[n - 3]! + 1 / h[n - 2]!);
    A[n - 1]![n - 1] = 1 / h[n - 2]!;
    // Gauss avec pivot partiel
    const M = rhs.slice();
    for (let k = 0; k < n; k += 1) {
      let p = k;
      for (let i = k + 1; i < n; i += 1) if (Math.abs(A[i]![k]!) > Math.abs(A[p]![k]!)) p = i;
      [A[k], A[p]] = [A[p]!, A[k]!];
      [M[k], M[p]] = [M[p]!, M[k]!];
      for (let i = k + 1; i < n; i += 1) {
        const f = A[i]![k]! / A[k]![k]!;
        for (let j = k; j < n; j += 1) A[i]![j] = A[i]![j]! - f * A[k]![j]!;
        M[i] = M[i]! - f * M[k]!;
      }
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      let s = M[i]!;
      for (let j = i + 1; j < n; j += 1) s -= A[i]![j]! * M[j]!;
      M[i] = s / A[i]![i]!;
    }
    this.a = [];
    this.b = [];
    this.c = [];
    this.d = [];
    for (let i = 0; i < n - 1; i += 1) {
      this.a.push(y[i]!);
      this.b.push((y[i + 1]! - y[i]!) / h[i]! - (h[i]! * (2 * M[i]! + M[i + 1]!)) / 6);
      this.c.push(M[i]! / 2);
      this.d.push((M[i + 1]! - M[i]!) / (6 * h[i]!));
    }
  }

  eval(xq: number): number {
    const n = this.x.length;
    let i = n - 2;
    for (let k = 0; k < n - 1; k += 1) {
      if (xq < this.x[k + 1]!) {
        i = k;
        break;
      }
    }
    const dx = xq - this.x[i]!;
    return this.a[i]! + dx * (this.b[i]! + dx * (this.c[i]! + dx * this.d[i]!));
  }
}

/** Spline bicubique tensorielle sur grille (x : pc, y : MR), z[i][j] : équivalent de RectBivariateSpline(kx = 3, ky = 3, s = 0). */
class Bicubic {
  private readonly rows: NotAKnotSpline[];
  constructor(
    private readonly x: readonly number[],
    private readonly y: readonly number[],
    z: readonly (readonly number[])[],
  ) {
    this.rows = z.map((row) => new NotAKnotSpline(y, row));
  }
  eval(xq: number, yq: number): number {
    const col = this.rows.map((r) => r.eval(yq));
    return new NotAKnotSpline(this.x, col).eval(xq);
  }
}

export interface EngineTablesJson {
  readonly origin?: string;
  readonly cea: { pc_bar: number[]; mr: number[]; Tc_K: number[][]; gamma_chamber: number[][]; mol_wt_g_mol: number[][]; cstar_m_s: number[][]; expansion_ratio: number };
  readonly feedline_fluids: { LOX: { rho_kg_m3: number }; LCH4: { rho_kg_m3: number } };
}

/** Interpolateur (p_c [Pa], MR) → (T_ad, γ, R_gaz, c*) avec les mêmes bornes régularisées que l'oracle. */
export class EngineThermoTable {
  readonly rhoOx: number;
  readonly rhoFuel: number;
  readonly expansionRatio: number;
  private readonly pcBar: number[];
  private readonly mr: number[];
  private readonly tc: Bicubic;
  private readonly gamma: Bicubic;
  private readonly mw: Bicubic;
  private readonly cstar: Bicubic;

  constructor(raw: EngineTablesJson) {
    const c = raw.cea;
    this.pcBar = c.pc_bar;
    this.mr = c.mr;
    this.tc = new Bicubic(c.pc_bar, c.mr, c.Tc_K);
    this.gamma = new Bicubic(c.pc_bar, c.mr, c.gamma_chamber);
    this.mw = new Bicubic(c.pc_bar, c.mr, c.mol_wt_g_mol);
    this.cstar = new Bicubic(c.pc_bar, c.mr, c.cstar_m_s);
    this.rhoOx = raw.feedline_fluids.LOX.rho_kg_m3;
    this.rhoFuel = raw.feedline_fluids.LCH4.rho_kg_m3;
    this.expansionRatio = c.expansion_ratio;
  }

  /** (T_ad [K], γ, R_gaz [J/(kg·K)], c* [m/s]). */
  query(pcPa: number, mr: number): [number, number, number, number] {
    const pcB = smoothClamp(pcPa * 1e-5, this.pcBar[0]!, this.pcBar[this.pcBar.length - 1]!, 0.01);
    const mrC = smoothClamp(mr, this.mr[0]!, this.mr[this.mr.length - 1]!, 0.01);
    const tc = this.tc.eval(pcB, mrC);
    const gamma = this.gamma.eval(pcB, mrC);
    const mw = this.mw.eval(pcB, mrC);
    const cstar = this.cstar.eval(pcB, mrC);
    return [tc, gamma, R_UNIVERSAL / mw, cstar];
  }
}

// ------------------------------------------------------------------------------------------------------------------ tuyère
export class NozzleGeometry {
  readonly x: Float64Array;
  readonly r: Float64Array;
  readonly areaRatio: Float64Array;
  constructor(
    readonly rThroat = 0.082,
    readonly expansionRatio = 16,
    readonly length = 1.05,
    readonly thetaNDeg = 30,
    readonly thetaEDeg = 8,
    readonly nStations = 80,
  ) {
    const rE = rThroat * Math.sqrt(expansionRatio);
    const tN = Math.tan((thetaNDeg * Math.PI) / 180);
    const tE = Math.tan((thetaEDeg * Math.PI) / 180);
    const denom = Math.max(tN - tE, 1e-4);
    const xCtrl = Math.min(Math.max((rE - rThroat - tE * length) / denom, 0.15 * length), 0.65 * length);
    const rCtrl = rThroat + tN * xCtrl;
    this.x = new Float64Array(nStations);
    this.r = new Float64Array(nStations);
    this.areaRatio = new Float64Array(nStations);
    for (let i = 0; i < nStations; i += 1) {
      const s = i / (nStations - 1);
      this.x[i] = 2 * (1 - s) * s * xCtrl + s * s * length;
      this.r[i] = (1 - s) ** 2 * rThroat + 2 * (1 - s) * s * rCtrl + s * s * rE;
      this.areaRatio[i] = (this.r[i]! / rThroat) ** 2;
    }
  }
  get areaThroat(): number {
    return Math.PI * this.rThroat ** 2;
  }
  get areaExit(): number {
    return this.areaThroat * this.expansionRatio;
  }
  get divergenceFactor(): number {
    const alphaEff = 0.5 * (((this.thetaNDeg + this.thetaEDeg) * Math.PI) / 180);
    return 0.5 * (1 + Math.cos(alphaEff));
  }
}

export interface EngineParams {
  vChamber: number;
  nozzle: NozzleGeometry;
  aOverLOx: number;
  aOverLFuel: number;
  rHydOxOpen: number;
  rHydFuelOpen: number;
  pTankOx: number;
  pTankFuel: number;
  iShaft: number;
  omegaNom: number;
  omegaRunaway: number;
  kPumpOx: number;
  kPumpFuel: number;
  etaPump: number;
  kTurbPc: number;
  bShaft: number;
  tauStarterPeak: number;
  tStarterEnd: number;
  tValveOxStart: number;
  tValveOxDur: number;
  tValveFuelStart: number;
  tValveFuelDur: number;
  tIgnStart: number;
  tIgnTau: number;
  qWallFrac: number;
  sideLoadFreqHz: number;
  fssRssNprCenter: number;
  fssRssNprWidth: number;
}

/** Paramètres de l'oracle (moteur LOX/CH₄ ~ 86 bar, ~ 290 kN au sol, MR ≈ 3,35). Toutes ces constantes sont des HYPOTHÈSES sans source ouverte. */
export function defaultEngineParams(): EngineParams {
  return {
    vChamber: 0.035,
    nozzle: new NozzleGeometry(),
    aOverLOx: 0.0025,
    aOverLFuel: 0.0016,
    rHydOxOpen: 2.05e6,
    rHydFuelOpen: 8.55e6,
    pTankOx: 4.0e5,
    pTankFuel: 4.0e5,
    iShaft: 0.38,
    omegaNom: 2600,
    omegaRunaway: 5200,
    kPumpOx: 1.35,
    kPumpFuel: 1.35,
    etaPump: 0.72,
    kTurbPc: 2.25e-4,
    bShaft: 0.004,
    tauStarterPeak: 750,
    tStarterEnd: 0.9,
    tValveOxStart: 0.05,
    tValveOxDur: 0.45,
    tValveFuelStart: 0.12,
    tValveFuelDur: 0.45,
    tIgnStart: 0.18,
    tIgnTau: 0.1,
    qWallFrac: 0.03,
    sideLoadFreqHz: 14.5,
    fssRssNprCenter: 28,
    fssRssNprWidth: 4.5,
  };
}

/** Débit massique isentropique au col, régularisé C² autour du seuil d'amorçage. */
export function computeThroatMdot(pcPa: number, tChamberK: number, gamma: number, rGas: number, pAmb: number, areaThroat: number): number {
  const pCritRatio = (2 / (gamma + 1)) ** (gamma / (gamma - 1));
  const rtSafe = softMax(rGas * tChamberK, 100, 1);
  const pcSafe = softMax(pcPa, pAmb, 250);
  const prRaw = pAmb / pcSafe;
  const prEff = smoothClamp(prRaw, pCritRatio, 1, 0.015);
  const term = softPos(1 - prEff ** ((gamma - 1) / gamma), 1e-5);
  const mdotSv = pcSafe * areaThroat * Math.sqrt((2 * gamma) / ((gamma - 1) * rtSafe)) * prEff ** (1 / gamma) * Math.sqrt(term);
  const gate = smoothStep(pcPa - pAmb, 400, 200);
  return gate * mdotSv;
}

/** Branche supersonique de la relation aire-Mach (Newton, mêmes itérations que l'oracle). */
export function solveSupersonicMach(areaRatio: ArrayLike<number>, gamma: number): Float64Array {
  const g1 = gamma + 1;
  const gm1 = gamma - 1;
  const expP = g1 / (2 * gm1);
  const coeff = (2 / g1) ** expP;
  const n = areaRatio.length;
  const eps = new Float64Array(n);
  const M = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    eps[i] = Math.max(areaRatio[i]!, 1);
    M[i] = eps[i]! <= 1 + 1e-9 ? 1 : 1 + Math.sqrt(Math.max(eps[i]! - 1, 0)) * 1.65;
  }
  for (let it = 0; it < 18; it += 1) {
    let maxStep = 0;
    for (let i = 0; i < n; i += 1) {
      const term = 1 + 0.5 * gm1 * M[i]! * M[i]!;
      const f = (coeff / M[i]!) * term ** expP - eps[i]!;
      const df = coeff * term ** (expP - 1) * ((expP * gm1 * M[i]!) / M[i]! - term / (M[i]! * M[i]!));
      const step = eps[i]! <= 1 + 1e-9 ? 0 : f / (Math.abs(df) > 1e-12 ? df : 1e-12);
      M[i] = Math.max(1 + 1e-6, M[i]! - step);
      maxStep = Math.max(maxStep, Math.abs(step));
    }
    if (maxStep < 1e-10) break;
  }
  for (let i = 0; i < n; i += 1) if (eps[i]! <= 1 + 1e-9) M[i] = 1;
  return M;
}

export type SeparationCriterion = 'schmucker' | 'stark' | 'nominal_mid' | 'summerfield' | 'kalt_badal';

/** Rapport critique p_sep / p_a. Schmucker : (1,88 M − 1)^−0,64 (NASA TM-77396, éq. 11, ouvert) ; Kalt-Bendall 2/3·NPR^−0,2 ; Stark π/(3M) : NON vérifié ; Summerfield 0,35 (le rapport dit 0,4). */
export function separationPressureRatio(mach: ArrayLike<number>, pcPa: number, pAmb: number, criterion: SeparationCriterion = 'nominal_mid'): Float64Array {
  const npr = Math.max(pcPa / Math.max(pAmb, 1), 1.01);
  const out = new Float64Array(mach.length);
  for (let i = 0; i < mach.length; i += 1) {
    const m = Math.max(mach[i]!, 1.05);
    const schmucker = Math.max(1.88 * m - 1, 0.15) ** -0.64;
    const stark = Math.min(Math.PI / (3 * m), 0.95);
    if (criterion === 'schmucker') out[i] = schmucker;
    else if (criterion === 'stark') out[i] = stark;
    else if (criterion === 'summerfield') out[i] = 0.35;
    else if (criterion === 'kalt_badal') out[i] = (2 / 3) * npr ** -0.2;
    else out[i] = 0.5 * (schmucker + stark);
  }
  return out;
}

export interface NozzleFlowState {
  machProfile: Float64Array;
  pWallIdeal: Float64Array;
  pWallActual: Float64Array;
  tStatic: Float64Array;
  xSepSchmucker: number;
  xSepStark: number;
  xSepActive: number;
  separated: boolean;
  thrustAxialN: number;
  sideLoadFssN: number;
  sideLoadRssPulseN: number;
  sideLoadTotalN: number;
  mdotNozzle: number;
}

export function evaluateNozzle1D(pcPa: number, tChamberK: number, gamma: number, rGas: number, pAmb: number, nozzle: NozzleGeometry, tSim = 0, criterion: SeparationCriterion = 'nominal_mid', params?: EngineParams): NozzleFlowState {
  const prm = params ?? defaultEngineParams();
  const aT = nozzle.areaThroat;
  const mdot = computeThroatMdot(pcPa, tChamberK, gamma, rGas, pAmb, aT);
  const pCritRatio = (2 / (gamma + 1)) ** (gamma / (gamma - 1));
  const mach = solveSupersonicMach(nozzle.areaRatio, gamma);
  const n = nozzle.nStations;
  const pWallIdeal = new Float64Array(n);
  const tStatic = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const isenT = 1 + 0.5 * (gamma - 1) * mach[i]! ** 2;
    pWallIdeal[i] = pcPa * isenT ** (-gamma / (gamma - 1));
    tStatic[i] = tChamberK / isenT;
  }
  const locateSep = (crit: SeparationCriterion): [number, number] => {
    if (pcPa <= pAmb / pCritRatio) return [0, 0];
    const ratio = separationPressureRatio(mach, pcPa, pAmb, crit);
    for (let i = 0; i < n; i += 1) if (pWallIdeal[i]! < pAmb * ratio[i]!) return [i, nozzle.x[i]!];
    return [n - 1, nozzle.length];
  };
  const [, xSepSch] = locateSep('schmucker');
  const [, xSepStk] = locateSep('stark');
  const [idxSep, xSepAct] = locateSep(criterion);
  const separated = idxSep < n - 1;

  const pWallActual = Float64Array.from(pWallIdeal);
  if (separated) {
    if (pcPa <= pAmb / pCritRatio) pWallActual.fill(pAmb);
    else {
      const pRecomp = 0.96 * pAmb;
      const len = n - idxSep;
      for (let k = 0; k < len; k += 1) {
        const tail = len > 1 ? k / (len - 1) : 0;
        pWallActual[idxSep + k] = pWallIdeal[idxSep]! + (pRecomp - pWallIdeal[idxSep]!) * (1 - Math.exp(-5 * tail));
      }
    }
  }

  let thrust: number;
  if (pcPa <= pAmb * 1.0001) thrust = 0;
  else if (pcPa <= pAmb / pCritRatio) thrust = Math.max(mdot * Math.sqrt(Math.max(gamma * rGas * tChamberK, 1)) * 0.5, 0);
  else {
    const mEff = mach[idxSep]!;
    const tEff = tStatic[idxSep]!;
    const vEff = mEff * Math.sqrt(Math.max(gamma * rGas * tEff, 1));
    const aEff = Math.PI * nozzle.r[idxSep]! ** 2;
    const pEff = pWallIdeal[idxSep]!;
    let fSep = 0;
    if (separated) {
      for (let k = idxSep; k < n - 1; k += 1) {
        const dArea = Math.PI * nozzle.r[k + 1]! ** 2 - Math.PI * nozzle.r[k]! ** 2;
        const pMid = 0.5 * (pWallActual[k]! + pWallActual[k + 1]!);
        fSep += (pMid - pAmb) * dArea;
      }
    }
    thrust = nozzle.divergenceFactor * mdot * vEff + (pEff - pAmb) * aEff + fSep;
  }

  let sideFss = 0;
  let sideRss = 0;
  if (separated && pcPa > pAmb / pCritRatio && idxSep > 1) {
    const dpDx = Math.abs(pWallIdeal[idxSep]! - pWallIdeal[idxSep - 1]!) / Math.max(nozzle.x[idxSep]! - nozzle.x[idxSep - 1]!, 1e-4);
    const rSep = nozzle.r[idxSep]!;
    const deltaPShock = Math.max(pAmb - pWallIdeal[idxSep]!, 0);
    const gradFactor = Math.min(Math.max((dpDx * nozzle.length) / Math.max(pcPa, 1e5), 0.1), 2.5);
    const ampFss = 0.08 * deltaPShock * (2 * rSep * 0.14 * nozzle.length) * gradFactor;
    const w1 = 2 * Math.PI * prm.sideLoadFreqHz;
    sideFss = ampFss * (0.72 * Math.sin(w1 * tSim) + 0.28 * Math.sin(1.618 * w1 * tSim + 0.9));
    const npr = pcPa / Math.max(pAmb, 1);
    const gauss = Math.exp(-0.5 * ((npr - prm.fssRssNprCenter) / prm.fssRssNprWidth) ** 2);
    sideRss = 0.032 * Math.max(thrust, 1e4) * gauss * Math.sin(0.5 * w1 * tSim + 0.4);
  }

  return { machProfile: mach, pWallIdeal, pWallActual, tStatic, xSepSchmucker: xSepSch, xSepStark: xSepStk, xSepActive: xSepAct, separated, thrustAxialN: Math.max(thrust, 0), sideLoadFssN: sideFss, sideLoadRssPulseN: sideRss, sideLoadTotalN: sideFss + sideRss, mdotNozzle: mdot };
}

// --------------------------------------------------------------------------------------------------------------- modèle 0D
export interface StartupResult {
  t: Float64Array;
  rhoC: Float64Array;
  rhoUC: Float64Array;
  mdotOx: Float64Array;
  mdotFuel: Float64Array;
  omegaTp: Float64Array;
  yOx: Float64Array;
  mr: Float64Array;
  pcPa: Float64Array;
  tcK: Float64Array;
  thrustN: Float64Array;
  mdotNoz: Float64Array;
  xSepM: Float64Array;
  sideLoadN: Float64Array;
  nfev: number;
}

export class LiquidEngine0DModel {
  readonly params: EngineParams;

  constructor(
    readonly thermo: EngineThermoTable,
    params?: EngineParams,
    readonly pAmb = 101_325,
    readonly criterion: SeparationCriterion = 'nominal_mid',
  ) {
    this.params = params ?? defaultEngineParams();
  }

  initialState(tAmbK = 290): Float64Array {
    const yOx0 = 0.77;
    const [, gamma0, rGas0] = this.thermo.query(this.pAmb, yOx0 / (1 - yOx0));
    const rho0 = this.pAmb / (rGas0 * tAmbK);
    const rhoU0 = this.pAmb / (gamma0 - 1);
    return Float64Array.from([rho0, rhoU0, 0, 0, 0, yOx0]);
  }

  /** Second membre dy/dt (régularisé C²) : mêmes équations que `LiquidEngine0DModel.rhs` de l'oracle. */
  rhs(t: number, y: Float64Array, dy: Float64Array): void {
    const p = this.params;
    const rhoC = y[0]!;
    const rhoUC = y[1]!;
    const mdotOx = y[2]!;
    const mdotFuel = y[3]!;
    const omegaTp = y[4]!;
    const yOx = y[5]!;
    const rhoSafe = softMax(rhoC, 0.05, 0.01);
    const yOxSafe = smoothClamp(yOx, 0.45, 0.9, 0.01);
    const mr = yOxSafe / (1 - yOxSafe);
    const gammaEst = this.thermo.query(softMax(0.15 * rhoUC, this.pAmb, 5e3), mr)[1];
    const pcEst = softMax((gammaEst - 1) * rhoUC, 0.5 * this.pAmb, 5e3);
    const [tAd, gamma, rGas] = this.thermo.query(pcEst, mr);
    const pcPa = softMax((gamma - 1) * rhoUC, 0.5 * this.pAmb, 5e3);
    const tC = softMax(pcPa / (rhoSafe * rGas), 220, 5);
    const cp = (gamma * rGas) / (gamma - 1);

    const mdotNoz = computeThroatMdot(pcPa, tC, gamma, rGas, this.pAmb, p.nozzle.areaThroat);
    const vOx = smoothRampC2(t, p.tValveOxStart, p.tValveOxDur);
    const vFuel = smoothRampC2(t, p.tValveFuelStart, p.tValveFuelDur);
    const wPos = softPos(omegaTp, 2);
    const pPumpOx = p.pTankOx + p.kPumpOx * wPos ** 2;
    const pPumpFuel = p.pTankFuel + p.kPumpFuel * wPos ** 2;
    const rOx = p.rHydOxOpen / vOx ** 2;
    const rFuel = p.rHydFuelOpen / vFuel ** 2;

    const dMdotOx = p.aOverLOx * (pPumpOx - pcPa - (rOx * mdotOx * softAbs(mdotOx, 0.05)) / (2 * this.thermo.rhoOx));
    const dMdotFuel = p.aOverLFuel * (pPumpFuel - pcPa - (rFuel * mdotFuel * softAbs(mdotFuel, 0.05)) / (2 * this.thermo.rhoFuel));

    const tauStarter = p.tauStarterPeak * Math.exp(-3 * (t / p.tStarterEnd) ** 2);
    const droop = softPos(1 - wPos / p.omegaRunaway, 0.02);
    const tauTurb = p.kTurbPc * softPos(pcPa - this.pAmb, 2e3) * droop;
    const wEff = softMax(wPos, 50, 5);
    const dpOx = softPos(pPumpOx - p.pTankOx, 1e3);
    const dpFuel = softPos(pPumpFuel - p.pTankFuel, 1e3);
    const mdotInOx = softPos(mdotOx, 0.02);
    const mdotInFuel = softPos(mdotFuel, 0.02);
    const pHyd = (mdotInOx * dpOx) / this.thermo.rhoOx + (mdotInFuel * dpFuel) / this.thermo.rhoFuel;
    const tauPump = pHyd / (p.etaPump * wEff);
    const dOmegaTp = (tauStarter + tauTurb - tauPump - p.bShaft * omegaTp) / p.iShaft;

    const mdotIn = mdotInOx + mdotInFuel;
    const dRhoC = (mdotIn - mdotNoz) / p.vChamber;

    const ignProg = smoothStep(t, p.tIgnStart + 0.08, 0.04) * (1 - Math.exp(-softPos(t - p.tIgnStart, 0.01) / p.tIgnTau));
    const tEffIn = 290 + ignProg * (tAd - 290);
    const h0InRate = mdotIn * cp * tEffIn * (1 - p.qWallFrac * ignProg);
    const h0OutRate = mdotNoz * cp * tC;
    const dRhoUC = (h0InRate - h0OutRate) / p.vChamber;

    const mTotalCv = softMax(rhoSafe * p.vChamber, 1e-3, 1e-4);
    const dYOx = (mdotInOx - yOxSafe * mdotIn) / mTotalCv;

    dy[0] = dRhoC;
    dy[1] = dRhoUC;
    dy[2] = dMdotOx;
    dy[3] = dMdotFuel;
    dy[4] = dOmegaTp;
    dy[5] = dYOx;
  }

  /** Démarrage : intégration Radau IIA(5) puis évaluation de la tuyère à chaque instant de sortie (mêmes grandeurs que l'oracle). */
  simulateStartup(tSpan: [number, number] = [0, 3], dtOut = 0.01, rtol = 1e-6, atol = 1e-8): StartupResult {
    const solver = new Radau5((t, y, out) => this.rhs(t, y, out), 6);
    const sol = solver.solve(this.initialState(), tSpan[0], tSpan[1], dtOut, { rtol, atol });
    const nOut = sol.t.length;
    const mk = () => new Float64Array(nOut);
    const res: StartupResult = {
      t: sol.t, rhoC: mk(), rhoUC: mk(), mdotOx: mk(), mdotFuel: mk(), omegaTp: mk(), yOx: mk(), mr: mk(), pcPa: mk(), tcK: mk(), thrustN: mk(), mdotNoz: mk(), xSepM: mk(), sideLoadN: mk(), nfev: sol.nfev,
    };
    for (let i = 0; i < nOut; i += 1) {
      const y = sol.y[i]!;
      res.rhoC[i] = y[0]!;
      res.rhoUC[i] = y[1]!;
      res.mdotOx[i] = y[2]!;
      res.mdotFuel[i] = y[3]!;
      res.omegaTp[i] = y[4]!;
      res.yOx[i] = y[5]!;
      const yOxS = smoothClamp(y[5]!, 0.45, 0.9, 0.01);
      const mr = yOxS / (1 - yOxS);
      const gammaE = this.thermo.query(Math.max(0.15 * y[1]!, this.pAmb), mr)[1];
      const pcE = Math.max((gammaE - 1) * y[1]!, 0.5 * this.pAmb);
      const [, gamma, rGas] = this.thermo.query(pcE, mr);
      const pcPa = Math.max((gamma - 1) * y[1]!, 0.5 * this.pAmb);
      const tC = Math.max(pcPa / (Math.max(y[0]!, 0.05) * rGas), 220);
      const ns = evaluateNozzle1D(pcPa, tC, gamma, rGas, this.pAmb, this.params.nozzle, sol.t[i]!, this.criterion, this.params);
      res.mr[i] = mr;
      res.pcPa[i] = pcPa;
      res.tcK[i] = tC;
      res.thrustN[i] = ns.thrustAxialN;
      res.mdotNoz[i] = ns.mdotNozzle;
      res.xSepM[i] = ns.xSepActive;
      res.sideLoadN[i] = ns.sideLoadTotalN;
    }
    return res;
  }
}
