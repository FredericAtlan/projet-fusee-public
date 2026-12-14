import {
  DEG_TO_RAD,
  G0,
  type LandingGuidanceCommand,
  type LandingGuidanceLaw,
  type LandingGuidanceObservation,
  type LandingRegulatorParams,
} from '@projetfusee/specs';
import { NeuralLandingGuidance } from './neural_controller.js';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** PD d'attitude commun aux lois d'atterrissage (gains adaptés à la poussée courante, ωn et ζ fixes). */
function computeGimbalForTilt(
  obs: LandingGuidanceObservation,
  throttle: number,
  targetTiltRad: number,
  wn = 2.0,
  zeta = 0.8,
): number {
  const inertia = (obs.mEstKg * obs.stageLengthM * obs.stageLengthM) / 12.0;
  const b = (throttle * obs.thrust1NominalN * obs.lEngineM) / Math.max(inertia, 1.0);
  if (b <= 1e-6) return 0.0;
  const raw = (wn * wn * (obs.thetaRad - targetTiltRad) + 2.0 * zeta * wn * obs.omegaRadS) / b;
  return clamp(raw, -obs.gimbalMaxRad, obs.gimbalMaxRad);
}

/** Critère d'allumage prudent au milieu du couloir [ralenti + traînée ; plein gaz sans traînée], incluant le freinage horizontal. */
function corridorShouldIgnite(obs: LandingGuidanceObservation, corridorFrac: number): boolean {
  if (obs.vzMS >= 0.0) return false;
  const zSafe = Math.max(obs.zM, 0.1);
  const tgo = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
  const aReq = Math.hypot((obs.vzMS * obs.vzMS) / (2.0 * zSafe) + G0, obs.vxMS / Math.max(tgo - 2.0, 1.0)) - G0;
  const aMax = obs.thrust1NominalN / obs.mEstKg - G0;
  const aMin = (obs.minThrottle * obs.thrust1NominalN + Math.abs(obs.dragZEstN)) / obs.mEstKg - G0;
  return aReq >= aMin + corridorFrac * (aMax - aMin);
}

// ============================================================================
// Loi 1 : Hoverslam 1D vertical seul (référence de base, sans guidage latéral)
// ============================================================================

export class VerticalHoverslamGuidance implements LandingGuidanceLaw {
  readonly name = 'hoverslam-1d-vertical';
  private readonly corridorFrac: number;

  constructor(corridorFrac = 0.5) {
    this.corridorFrac = corridorFrac;
  }

  reset(): void {}

  shouldIgnite(obs: LandingGuidanceObservation): boolean {
    return corridorShouldIgnite(obs, this.corridorFrac);
  }

  compute(obs: LandingGuidanceObservation, out: LandingGuidanceCommand): void {
    const zSafe = Math.max(obs.zM, 0.1);
    const aZ = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
    const f = clamp((obs.mEstKg * (aZ + G0) - obs.dragZEstN) / obs.thrust1NominalN, obs.minThrottle, 1.0);
    out.throttle = f;
    out.targetTiltRad = 0.0;
    out.gimbalRad = computeGimbalForTilt(obs, f, 0.0);
    out.tGoEstS = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
  }
}

// ============================================================================
// Loi 2 : Forme fermée « ressort amorti lent » (acquis vérifié de la fiche 28)
// ============================================================================

export interface SpringGuidanceOptions {
  readonly corridorFrac?: number;
  readonly wLat?: number;
  readonly zetaLat?: number;
  readonly maxTiltDeg?: number;
  readonly straightenAltM?: number;
}

export class SpringClosedFormGuidance implements LandingGuidanceLaw {
  readonly name = 'closed-form-spring';
  private readonly corridorFrac: number;
  private readonly wLat: number;
  private readonly zetaLat: number;
  private readonly maxTiltRad: number;
  private readonly straightenAltM: number;

  constructor(opts: SpringGuidanceOptions = {}) {
    this.corridorFrac = opts.corridorFrac ?? 0.5;
    this.wLat = opts.wLat ?? 0.5;
    this.zetaLat = opts.zetaLat ?? 0.95;
    this.maxTiltRad = (opts.maxTiltDeg ?? 12.0) * DEG_TO_RAD;
    this.straightenAltM = opts.straightenAltM ?? 100.0;
  }

  reset(): void {}

  shouldIgnite(obs: LandingGuidanceObservation): boolean {
    return corridorShouldIgnite(obs, this.corridorFrac);
  }

  compute(obs: LandingGuidanceObservation, out: LandingGuidanceCommand): void {
    const zSafe = Math.max(obs.zM, 0.1);
    const tgo = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
    const aZ = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
    const fZ = obs.mEstKg * (aZ + G0) - obs.dragZEstN;
    const iDispo = fZ >= obs.thrust1NominalN ? 0.0 : Math.acos(clamp(fZ / obs.thrust1NominalN, 0.0, 1.0));

    let aX: number;
    let iMax: number;
    if (obs.zM > 150.0) {
      // Phase haute : ZEM/ZEV avec marge temporelle de 2,5 s avant contact (freinage horizontal complet)
      const T = Math.max(tgo - 2.5, 1.0);
      aX = (-6.0 * obs.xM) / (T * T) - (4.0 * obs.vxMS) / T;
      iMax = Math.min(32.0 * DEG_TO_RAD, iDispo);
    } else {
      // Phase basse : ressort amorti lent avec priorité verticale et redressement progressif
      aX = -this.wLat * this.wLat * obs.xM - 2.0 * this.zetaLat * this.wLat * obs.vxMS;
      iMax = Math.min(this.maxTiltRad * clamp(obs.zM / this.straightenAltM, 0.25, 1.0), iDispo);
    }

    const fX = obs.mEstKg * aX - obs.dragXEstN;
    const phi = clamp(Math.atan2(fX, Math.max(fZ, 1.0)), -iMax, iMax);
    const f = clamp(fZ / (Math.cos(phi) * obs.thrust1NominalN), obs.minThrottle, 1.0);

    out.throttle = f;
    out.targetTiltRad = phi;
    out.gimbalRad = computeGimbalForTilt(obs, f, phi);
    out.tGoEstS = tgo;
  }
}

// ============================================================================
// Loi 3 : Guidage par optimisation convexe à temps final libre t_f* (G-FOLD 2D)
// ============================================================================
// Résout la cause de fond du 07/12 (T_min / W > 1 qui cassait la convexification
// sans perte à temps fixe) :
//   1. Boucle externe 1D sur le temps final libre t_f dans [t_f_min, t_f_max].
//   2. Pour chaque t_f candidat, évalue le profil de poussée convexe optimal
//      (effort minimal L2 vérifiant les conditions limites exactes r(tf)=0, v(tf)=0)
//      sur N=12 nœuds en vérifiant strictement les contraintes physiques :
//      a_min <= ||u_k|| <= a_max ET |phi_k| <= phi_max (ZÉRO tranche de poussée nulle !).
//   3. Choisit t_f* optimal (minimisant le coût carburant + pénalité de bord de couloir)
//      et recalcule en horizon fuyant, avec porte verticale douce sous 35 m.

export interface ConvexFreeTfOptions {
  readonly corridorFrac?: number;
  readonly maxTiltDeg?: number;
  readonly gateAltM?: number;
  readonly nNodes?: number;
  readonly replanPeriodS?: number;
  readonly lateralLeadS?: number;
}

export interface ConvexPlanEvaluation {
  readonly feasible: boolean;
  readonly tfS: number;
  readonly fuelCost: number;
  readonly minNormMargin: number;
  readonly maxNormMargin: number;
  readonly ux0: number;
  readonly uz0: number;
}

/**
 * Évalue la solution analytique du problème convexe d'effort minimal L2 à temps final t_f fixé
 * (Açıkmeşe/Blackmore) sur N nœuds de collocation, sous contraintes strictes [a_min, a_max]
 * et cône d'inclinaison |phi| <= phi_max (sans relâchement artificiel ||u|| < sigma).
 */
export function evaluateConvexProfileForTf(
  x0: number,
  z0: number,
  vx0: number,
  vz0: number,
  aMin: number,
  aMax: number,
  maxTiltRad: number,
  dragXAcc: number,
  dragZAcc: number,
  tf: number,
  nNodes = 12,
  lateralLeadS = 2.5,
): ConvexPlanEvaluation {
  const tf2 = tf * tf;
  const tf3 = tf2 * tf;

  // Temps cible latéral avancé de lateralLeadS (2,5 s) afin d'arriver à x=0, vx=0
  // avant la phase de redressement vertical terminal (technique G-FOLD / Blackmore).
  const tfLat = Math.max(tf - lateralLeadS, 0.45 * tf);
  const tfLat2 = tfLat * tfLat;
  const tfLat3 = tfLat2 * tfLat;

  // Profil de commande convexe optimal u(t) = c0 + c1 * t annulant exactement r(tf)=0, v(tf)=0
  // sous accélération externe moyenne (g_eff = [dragXAcc * 0.35, -G0 + dragZAcc * 0.35]).
  // Le facteur 0.35 reflète la décroissance quadratique de la traînée (v^2 -> 0) pendant le freinage.
  const gX = dragXAcc * 0.35;
  const gZ = -G0 + dragZAcc * 0.35;

  const c0x = (-6.0 * x0) / tfLat2 - (4.0 * vx0) / tfLat - gX;
  const c1x = (12.0 * x0) / tfLat3 + (6.0 * vx0) / tfLat2;
  const c0z = (-6.0 * z0) / tf2 - (4.0 * vz0) / tf - gZ;
  const c1z = (12.0 * z0) / tf3 + (6.0 * vz0) / tf2;

  let feasible = true;
  let fuelCost = 0.0;
  let minMargin = Infinity;
  let maxMargin = Infinity;
  const dtNode = tf / nNodes;

  for (let k = 0; k <= nNodes; k += 1) {
    const tk = k * dtNode;
    const ux = tk <= tfLat ? c0x + c1x * tk : 0.0;
    const uz = c0z + c1z * tk;
    const uNorm = Math.hypot(ux, uz);
    const tilt = Math.abs(Math.atan2(ux, Math.max(uz, 1e-6)));

    const lowM = uNorm - aMin;
    const highM = aMax - uNorm;
    if (lowM < minMargin) minMargin = lowM;
    if (highM < maxMargin) maxMargin = highM;

    if (uz <= 0.0 || uNorm < aMin || uNorm > aMax || tilt > maxTiltRad) {
      feasible = false;
    }
    const weight = k === 0 || k === nNodes ? 0.5 : 1.0;
    fuelCost += weight * uNorm * dtNode;
  }

  return {
    feasible,
    tfS: tf,
    fuelCost,
    minNormMargin: minMargin,
    maxNormMargin: maxMargin,
    ux0: c0x,
    uz0: c0z,
  };
}

/**
 * Recherche 1D sur le temps final libre t_f* optimisant le coût carburant tout en restant
 * au centre de l'enveloppe faisable [a_min, a_max] (zéro tranche de poussée nulle).
 */
export function solveFreeTfConvexGuidance(
  x0: number,
  z0: number,
  vx0: number,
  vz0: number,
  aMin: number,
  aMax: number,
  maxTiltRad: number,
  dragXAcc: number,
  dragZAcc: number,
  nNodes = 12,
  lateralLeadS = 2.5,
): ConvexPlanEvaluation | null {
  const vzAbs = Math.max(-vz0, 1.0);
  const tfNominal = (2.0 * Math.max(z0, 1.0)) / vzAbs;
  const tfLo = Math.max(1.5, tfNominal * 0.55);
  const tfHi = Math.max(tfLo + 2.0, tfNominal * 1.45);

  const nGrid = 24;
  let best: ConvexPlanEvaluation | null = null;
  let bestScore = Infinity;

  const evalScore = (ev: ConvexPlanEvaluation): number => {
    // Minimise le carburant tout en gardant de la marge des deux côtés du couloir [a_min, a_max]
    const edgeMargin = Math.min(ev.minNormMargin, ev.maxNormMargin);
    return ev.fuelCost - 2.0 * Math.min(edgeMargin, 4.0);
  };

  for (let i = 0; i <= nGrid; i += 1) {
    const tf = tfLo + ((tfHi - tfLo) * i) / nGrid;
    const ev = evaluateConvexProfileForTf(
      x0,
      z0,
      vx0,
      vz0,
      aMin,
      aMax,
      maxTiltRad,
      dragXAcc,
      dragZAcc,
      tf,
      nNodes,
      lateralLeadS,
    );
    if (ev.feasible) {
      const sc = evalScore(ev);
      if (sc < bestScore) {
        bestScore = sc;
        best = ev;
      }
    }
  }

  if (!best) return null;

  // Raffinement local par recherche dorée autour du meilleur t_f de la grille
  const step = (tfHi - tfLo) / nGrid;
  let a = Math.max(tfLo, best.tfS - step);
  let b = Math.min(tfHi, best.tfS + step);
  const phiG = 0.6180339887498949;
  for (let iter = 0; iter < 10; iter += 1) {
    const c = b - phiG * (b - a);
    const d = a + phiG * (b - a);
    const evC = evaluateConvexProfileForTf(x0, z0, vx0, vz0, aMin, aMax, maxTiltRad, dragXAcc, dragZAcc, c, nNodes, lateralLeadS);
    const evD = evaluateConvexProfileForTf(x0, z0, vx0, vz0, aMin, aMax, maxTiltRad, dragXAcc, dragZAcc, d, nNodes, lateralLeadS);
    const scC = evC.feasible ? evalScore(evC) : Infinity;
    const scD = evD.feasible ? evalScore(evD) : Infinity;
    if (scC < bestScore) {
      bestScore = scC;
      best = evC;
    }
    if (scD < bestScore) {
      bestScore = scD;
      best = evD;
    }
    if (scC < scD) b = d;
    else a = c;
  }

  return best;
}

export class ConvexFreeTfGuidance implements LandingGuidanceLaw {
  readonly name = 'convex-free-tf';
  private readonly corridorFrac: number;
  private readonly maxTiltRad: number;
  private readonly gateAltM: number;
  private readonly nNodes: number;
  private readonly replanPeriodS: number;
  private readonly lateralLeadS: number;

  private lastPlanTime = -Infinity;
  private cachedPlan: ConvexPlanEvaluation | null = null;
  private cachedPlanStartT = 0.0;

  constructor(opts: ConvexFreeTfOptions = {}) {
    this.corridorFrac = opts.corridorFrac ?? 0.5;
    this.maxTiltRad = (opts.maxTiltDeg ?? 32.0) * DEG_TO_RAD;
    this.gateAltM = opts.gateAltM ?? 70.0;
    this.nNodes = opts.nNodes ?? 12;
    this.replanPeriodS = opts.replanPeriodS ?? 0.2; // recalcul 5 Hz
    this.lateralLeadS = opts.lateralLeadS ?? 2.5;
  }

  reset(): void {
    this.lastPlanTime = -Infinity;
    this.cachedPlan = null;
    this.cachedPlanStartT = 0.0;
  }

  shouldIgnite(obs: LandingGuidanceObservation): boolean {
    // Respect strict du couloir hoverslam (T_min/W > 1 interdit tout allumage trop précoce qui causerait un arrêt en l'air)
    return corridorShouldIgnite(obs, this.corridorFrac);
  }

  compute(obs: LandingGuidanceObservation, out: LandingGuidanceCommand): void {
    const zSafe = Math.max(obs.zM, 0.1);
    const tgoVert = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
    const aZVert = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
    const fZVert = obs.mEstKg * (aZVert + G0) - obs.dragZEstN;
    const iDispo = fZVert >= obs.thrust1NominalN ? 0.0 : Math.acos(clamp(fZVert / obs.thrust1NominalN, 0.0, 1.0));

    // Porte terminale sous gateAltM (70 m) : amortissement latéral fort + redressement vertical propre (< 1,5 m/s)
    if (obs.zM <= this.gateAltM) {
      const wG = 0.52;
      const aX = -wG * wG * obs.xM - 2.0 * 1.0 * wG * obs.vxMS;
      const fX = obs.mEstKg * aX - obs.dragXEstN;
      const iMax = Math.min(8.0 * DEG_TO_RAD * clamp(obs.zM / this.gateAltM, 0.3, 1.0), iDispo);
      const phi = clamp(Math.atan2(fX, Math.max(fZVert, 1.0)), -iMax, iMax);
      const f = clamp(fZVert / (Math.cos(phi) * obs.thrust1NominalN), obs.minThrottle, 1.0);
      out.throttle = f;
      out.targetTiltRad = phi;
      out.gimbalRad = computeGimbalForTilt(obs, f, phi);
      out.tGoEstS = tgoVert;
      return;
    }

    const iLim = Math.min(
      obs.zM > 150.0 ? this.maxTiltRad : 14.0 * DEG_TO_RAD * clamp(obs.zM / 120.0, 0.25, 1.0),
      iDispo,
    );

    // Recalcul convexe en horizon fuyant (5 Hz) sur t_f libre
    if (obs.t - this.lastPlanTime >= this.replanPeriodS || this.cachedPlan === null) {
      const aMin = (obs.minThrottle * obs.thrust1NominalN) / obs.mEstKg;
      const aMax = obs.thrust1NominalN / obs.mEstKg;
      this.cachedPlan = solveFreeTfConvexGuidance(
        obs.xM,
        obs.zM,
        obs.vxMS,
        obs.vzMS,
        aMin,
        aMax,
        Math.max(iLim, 4.0 * DEG_TO_RAD),
        obs.dragXEstN / obs.mEstKg,
        obs.dragZEstN / obs.mEstKg,
        this.nNodes,
        this.lateralLeadS,
      );
      this.lastPlanTime = obs.t;
      this.cachedPlanStartT = obs.t;
    }

    let phi: number;
    let f: number;
    let tGo: number;

    if (this.cachedPlan) {
      // Commande issue du plan convexe optimal à t_f* + priorité verticale sur la poussée
      const ux = this.cachedPlan.ux0;
      const uz = Math.max(this.cachedPlan.uz0, 1.0);
      phi = clamp(Math.atan2(ux, uz), -iLim, iLim);
      const fConvex = (obs.mEstKg * Math.hypot(ux, uz)) / obs.thrust1NominalN;
      const fVert = fZVert / (Math.cos(phi) * obs.thrust1NominalN);
      // Priorité verticale renforcée en fin de descente pour garantir l'arrêt exact au sol
      const wVert = obs.zM < 200.0 ? 0.75 : 0.45;
      f = clamp((1.0 - wVert) * fConvex + wVert * fVert, obs.minThrottle, 1.0);
      tGo = Math.max(this.cachedPlan.tfS - (obs.t - this.cachedPlanStartT), 0.5);
    } else {
      // Repli doux (ZEM/ZEV haut ou ressort bas) si hors domaine convexe nominal
      const T = Math.max(tgoVert - 2.0, 1.0);
      const aX =
        obs.zM > 150.0
          ? (-6.0 * obs.xM) / (T * T) - (4.0 * obs.vxMS) / T
          : -0.45 * 0.45 * obs.xM - 2.0 * 0.9 * 0.45 * obs.vxMS;
      const fX = obs.mEstKg * aX - obs.dragXEstN;
      phi = clamp(Math.atan2(fX, Math.max(fZVert, 1.0)), -iLim, iLim);
      f = clamp(fZVert / (Math.cos(phi) * obs.thrust1NominalN), obs.minThrottle, 1.0);
      tGo = tgoVert;
    }

    out.throttle = f;
    out.targetTiltRad = phi;
    out.gimbalRad = computeGimbalForTilt(obs, f, phi);
    out.tGoEstS = tGo;
  }
}

/** Instancie la loi de guidage exacte correspondant à un jeu de paramètres sauvegardé (`LandingRegulatorParams`). */
export function createLandingGuidanceFromParams(params: LandingRegulatorParams): LandingGuidanceLaw {
  if (params.guidanceLaw === 'neural-mlp') {
    return new NeuralLandingGuidance(params);
  }
  if (params.guidanceLaw === 'hoverslam-1d-vertical') {
    return new VerticalHoverslamGuidance(params.corridorFrac);
  }
  if (params.guidanceLaw === 'closed-form-spring') {
    return new SpringClosedFormGuidance({
      corridorFrac: params.corridorFrac,
      wLat: params.wLat,
      zetaLat: params.zetaLat,
      maxTiltDeg: Math.min(params.maxTiltDeg, 18.0),
      straightenAltM: Math.max(params.gateAltM, 50.0),
    });
  }
  return new ConvexFreeTfGuidance({
    corridorFrac: params.corridorFrac,
    maxTiltDeg: params.maxTiltDeg,
    gateAltM: params.gateAltM,
    replanPeriodS: params.replanPeriodS,
    lateralLeadS: params.lateralLeadS,
  });
}
