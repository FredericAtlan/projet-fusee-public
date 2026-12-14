import { DEG_TO_RAD } from '@projetfusee/specs';

/**
 * Actionneur TVC électromécanique (EMA) d'ordre 5 (Farì et al., DLR/ESA, EUCASS 2023).
 *
 * Vecteur d'état x = [beta, beta_dot, theta_m, theta_m_dot, i_q] :
 *   0: beta        [rad]
 *   1: beta_dot    [rad/s]
 *   2: theta_m     [rad]
 *   3: theta_m_dot [rad/s]
 *   4: i_q         [A]
 *
 * Intégration multi-cadence sans raideur : les 4 états mécaniques avancent en RK4 et
 * le courant stator raide (pôle −k_pI/L_M = −2 321 s^-1 pour le courant seul, −2 094 s^-1 une fois couplé ; −160 s^-1 en saturation de tension)
 * est intégré par formule analytique exponentielle exacte. Fiche 60 : modes du système linéaire complet = suivi à 8,8 Hz (ζ = 0,62) et mécanique à 52 Hz (ζ = 0,25) ;
 * `complianceFreqHz` (28,9 Hz) suppose le rotor bloqué et n'est PAS un pôle du système complet.
 */

export interface EmaParams {
  readonly jE: number;
  readonly mE: number;
  readonly lE: number;
  readonly kE: number;
  readonly bE: number;
  readonly lA: number;
  readonly lG: number;
  readonly kS: number;
  readonly etaE: number;
  readonly jA: number;
  readonly bA: number;
  readonly tauCoulomb: number;
  readonly kT: number;
  readonly kBemf: number;
  readonly rM: number;
  readonly lM: number;
  readonly betaMaxRad: number;
  readonly vMax: number;
  readonly iMax: number;
  readonly kpPos: number;
  readonly kpVel: number;
  readonly kpCur: number;
}

export const DEFAULT_EMA_PARAMS: Readonly<EmaParams> = {
  jE: 42.0,
  mE: 180.0,
  lE: 0.55,
  kE: 1_200.0,
  bE: 180.0,
  lA: 0.42,
  lG: 0.0025,
  kS: 1.8e7,
  etaE: 0.88,
  jA: 1.8e-3,
  bA: 2.2e-3,
  tauCoulomb: 0.35,
  kT: 0.85,
  kBemf: 0.85,
  rM: 0.45,
  lM: 2.8e-3,
  betaMaxRad: 8.0 * DEG_TO_RAD,
  vMax: 270.0,
  iMax: 95.0,
  kpPos: 42.0,
  kpVel: 0.45,
  kpCur: 6.5,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pas maximal des sous-pas de l'actionneur dans le noyau. Fiche 60 : le schéma de Strang est d'ordre 2 ; l'erreur de la réponse indicielle linéaire vaut 2,3 % à 2 ms
 * (ancien pas maximal), 0,71 % à 1 ms et 0,19 % à 0,5 ms (critère : 1 %).
 */
export const EMA_MAX_SUBSTEP_S = 0.0005;

export class EmaActuator5thOrder {
  readonly p: EmaParams;
  readonly iNozzlePivot: number;
  readonly alpha: number;
  readonly complianceFreqHz: number;

  // Scratch buffers RK4 mécanique (4 états) — zéro allocation
  private readonly k1 = new Float64Array(4);
  private readonly k2 = new Float64Array(4);
  private readonly k3 = new Float64Array(4);
  private readonly k4 = new Float64Array(4);
  private readonly tmp = new Float64Array(4);

  constructor(params: EmaParams = DEFAULT_EMA_PARAMS) {
    this.p = params;
    this.iNozzlePivot = params.jE + params.mE * params.lE * params.lE;
    this.alpha = 1.0 / this.iNozzlePivot;
    this.complianceFreqHz =
      Math.sqrt((params.kE + params.lA * params.lA * params.kS) * this.alpha) / (2.0 * Math.PI);
  }

  /** Calcule la consigne courant interne i_ref [A] à partir de (theta_m, theta_m_dot, beta_cmd). */
  currentReference(thetaM: number, thetaMDot: number, betaCmdRad: number): number {
    const p = this.p;
    const betaRef = clamp(betaCmdRad, -p.betaMaxRad, p.betaMaxRad);
    const thetaMRef = (p.lA / p.lG) * betaRef;
    const wMRef = p.kpPos * (thetaMRef - thetaM);
    return clamp(p.kpVel * (wMRef - thetaMDot), -p.iMax, p.iMax);
  }

  /** Tension de commande stator v_q [V] (boucle cascadée position -> vitesse -> courant). */
  controlVoltage(x: Float64Array, offset: number, betaCmdRad: number): number {
    const p = this.p;
    const thetaM = x[offset + 2]!;
    const thetaMDot = x[offset + 3]!;
    const iQ = x[offset + 4]!;
    const iRef = this.currentReference(thetaM, thetaMDot, betaCmdRad);
    const vQ = p.kpCur * (iRef - iQ) + p.rM * iQ + p.kBemf * thetaMDot;
    return clamp(vQ, -p.vMax, p.vMax);
  }

  /**
   * Équations d'état complètes d'ordre 5 (écrit dans `out[outOffset..outOffset+4]`).
   * Retourne beta_ddot [rad/s^2] pour le couplage Tail-Wags-Dog.
   */
  rhs(
    x: Float64Array,
    offset: number,
    betaCmdRad: number,
    out: Float64Array,
    outOffset = 0,
    tauExtNozzle = 0.0,
    dMotorTorque = 0.0,
  ): number {
    const p = this.p;
    const x1 = x[offset]!;
    const x2 = x[offset + 1]!;
    const x3 = x[offset + 2]!;
    const x4 = x[offset + 3]!;
    const x5 = x[offset + 4]!;

    const vQ = this.controlVoltage(x, offset, betaCmdRad);
    const fElastic = p.kS * (p.lG * x3 - p.lA * x1);

    const dx1 = x2;
    const dx2 = this.alpha * (p.lA * fElastic - p.kE * x1 - p.bE * x2 + tauExtNozzle);

    const tauFric = p.tauCoulomb * Math.tanh(x4 / 1.5);
    const dx3 = x4;
    const dx4 = (-(p.lG / p.etaE) * fElastic - p.bA * x4 - tauFric + p.kT * x5 + dMotorTorque) / p.jA;
    const dx5 = (-p.rM * x5 - p.kBemf * x4 + vQ) / p.lM;

    out[outOffset] = dx1;
    out[outOffset + 1] = dx2;
    out[outOffset + 2] = dx3;
    out[outOffset + 3] = dx4;
    out[outOffset + 4] = dx5;
    return dx2;
  }

  private mechRhs(
    x1: number,
    x2: number,
    x3: number,
    x4: number,
    iQ: number,
    tauExtNozzle: number,
    dMotorTorque: number,
    out4: Float64Array,
  ): void {
    const p = this.p;
    const fElastic = p.kS * (p.lG * x3 - p.lA * x1);
    const tauFric = p.tauCoulomb * Math.tanh(x4 / 1.5);
    out4[0] = x2;
    out4[1] = this.alpha * (p.lA * fElastic - p.kE * x1 - p.bE * x2 + tauExtNozzle);
    out4[2] = x4;
    out4[3] = (-(p.lG / p.etaE) * fElastic - p.bA * x4 - tauFric + p.kT * iQ + dMotorTorque) / p.jA;
  }

  /**
   * Mise à jour analytique exponentielle exacte du courant stator i_q sur un pas dt.
   * Gère la branche linéaire (a = kpCur / lM, b = kpCur * iRef / lM) et la saturation bus DC (±vMax).
   */
  stepCurrentExact(
    thetaM: number,
    thetaMDot: number,
    iQ: number,
    betaCmdRad: number,
    dt: number,
  ): number {
    const p = this.p;
    const iRef = this.currentReference(thetaM, thetaMDot, betaCmdRad);
    const vUnsat = p.kpCur * (iRef - iQ) + p.rM * iQ + p.kBemf * thetaMDot;

    let a: number;
    let b: number;
    if (vUnsat > p.vMax) {
      a = p.rM / p.lM;
      b = (p.vMax - p.kBemf * thetaMDot) / p.lM;
    } else if (vUnsat < -p.vMax) {
      a = p.rM / p.lM;
      b = (-p.vMax - p.kBemf * thetaMDot) / p.lM;
    } else {
      a = p.kpCur / p.lM;
      b = (p.kpCur * iRef) / p.lM;
    }
    const expTerm = Math.exp(-a * dt);
    return iQ * expTerm + (b / a) * (1.0 - expTerm);
  }

  /**
   * Avance les 5 états de l'EMA en place sur `dt` par schéma de Strang (ordre 2 en couplage) :
   * 1) demi-pas exponentiel exact sur i_q (dt/2) ;
   * 2) pas RK4 complet sur les 4 états mécaniques (dt) ;
   * 3) demi-pas exponentiel exact sur i_q (dt/2).
   * Retourne l'accélération tuyère beta_ddot [rad/s^2] en fin de pas.
   */
  stepStrang(
    x: Float64Array,
    offset: number,
    betaCmdRad: number,
    dt: number,
    tauExtNozzle = 0.0,
    dMotorTorque = 0.0,
  ): number {
    const x1 = x[offset]!;
    const x2 = x[offset + 1]!;
    const x3 = x[offset + 2]!;
    const x4 = x[offset + 3]!;
    let iQ = x[offset + 4]!;

    // 1. Demi-pas courant exact (Strang)
    iQ = this.stepCurrentExact(x3, x4, iQ, betaCmdRad, 0.5 * dt);

    // 2. Pas RK4 mécanique à i_q constant (midpoint)
    const halfDt = 0.5 * dt;
    this.mechRhs(x1, x2, x3, x4, iQ, tauExtNozzle, dMotorTorque, this.k1);
    this.tmp[0] = x1 + halfDt * this.k1[0]!;
    this.tmp[1] = x2 + halfDt * this.k1[1]!;
    this.tmp[2] = x3 + halfDt * this.k1[2]!;
    this.tmp[3] = x4 + halfDt * this.k1[3]!;
    this.mechRhs(this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, this.tmp[3]!, iQ, tauExtNozzle, dMotorTorque, this.k2);

    this.tmp[0] = x1 + halfDt * this.k2[0]!;
    this.tmp[1] = x2 + halfDt * this.k2[1]!;
    this.tmp[2] = x3 + halfDt * this.k2[2]!;
    this.tmp[3] = x4 + halfDt * this.k2[3]!;
    this.mechRhs(this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, this.tmp[3]!, iQ, tauExtNozzle, dMotorTorque, this.k3);

    this.tmp[0] = x1 + dt * this.k3[0]!;
    this.tmp[1] = x2 + dt * this.k3[1]!;
    this.tmp[2] = x3 + dt * this.k3[2]!;
    this.tmp[3] = x4 + dt * this.k3[3]!;
    this.mechRhs(this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, this.tmp[3]!, iQ, tauExtNozzle, dMotorTorque, this.k4);

    const sixth = dt / 6.0;
    const nx1 = x1 + sixth * (this.k1[0]! + 2.0 * this.k2[0]! + 2.0 * this.k3[0]! + this.k4[0]!);
    const nx2 = x2 + sixth * (this.k1[1]! + 2.0 * this.k2[1]! + 2.0 * this.k3[1]! + this.k4[1]!);
    const nx3 = x3 + sixth * (this.k1[2]! + 2.0 * this.k2[2]! + 2.0 * this.k3[2]! + this.k4[2]!);
    const nx4 = x4 + sixth * (this.k1[3]! + 2.0 * this.k2[3]! + 2.0 * this.k3[3]! + this.k4[3]!);

    // 3. Second demi-pas courant exact (Strang)
    iQ = this.stepCurrentExact(nx3, nx4, iQ, betaCmdRad, 0.5 * dt);

    x[offset] = nx1;
    x[offset + 1] = nx2;
    x[offset + 2] = nx3;
    x[offset + 3] = nx4;
    x[offset + 4] = iQ;

    const p = this.p;
    const fElastic = p.kS * (p.lG * nx3 - p.lA * nx1);
    return this.alpha * (p.lA * fElastic - p.kE * nx1 - p.bE * nx2 + tauExtNozzle);
  }
}
