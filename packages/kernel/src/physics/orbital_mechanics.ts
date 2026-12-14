import { RAD_TO_DEG, WGS84_MU, WGS84_RE } from '@projetfusee/specs';

/**
 * Mécanique orbitale Képlérienne osculatrice & bilan énergétique/ΔV (Tsiolkovski + pertes).
 * Zéro allocation sur la voie chaude : écrit directement dans `out`.
 *
 * Références :
 * - Bate, Mueller & White, Fundamentals of Astrodynamics (chap. 1–2).
 * - Vallado, Fundamentals of Astrodynamics and Applications (RV2COE).
 */

export interface OrbitalElementsOut {
  /** Énergie mécanique spécifique ε = v²/2 − μ/r [J/kg]. */
  specificEnergyJKg: number;
  /** Norme du moment cinétique spécifique ||h|| = ||r × v|| [m²/s]. */
  angularMomentumM2S: number;
  /** Demi-grand axe a [m] (< 0 si hyperbolique). */
  semiMajorAxisM: number;
  /** Excentricité osculatrice e [-]. */
  eccentricity: number;
  /** Altitude d'apogée osculatrice h_a = r_a − R_E [m]. */
  apogeeAltM: number;
  /** Altitude de périgée osculatrice h_p = r_p − R_E [m]. */
  perigeeAltM: number;
  /** Inclinaison orbitale i = arccos(h_z / ||h||) [deg]. */
  inclinationDeg: number;
}

/**
 * Calcule les éléments orbitaux osculateurs Képlériens instantanés à partir de (r_ECI, v_ECI).
 * Robuste aussi en trajectoire suborbitale (e < 1 avec périgée négatif sous la surface terrestre).
 */
export function computeOsculatingOrbit(
  rx: number,
  ry: number,
  rz: number,
  vx: number,
  vy: number,
  vz: number,
  out: OrbitalElementsOut,
): void {
  const r = Math.hypot(rx, ry, rz);
  const v2 = vx * vx + vy * vy + vz * vz;
  if (r < 1e3) {
    out.specificEnergyJKg = 0;
    out.angularMomentumM2S = 0;
    out.semiMajorAxisM = 0;
    out.eccentricity = 0;
    out.apogeeAltM = 0;
    out.perigeeAltM = -WGS84_RE;
    out.inclinationDeg = 0;
    return;
  }

  // Moment cinétique spécifique h = r × v
  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const h = Math.hypot(hx, hy, hz);

  // Énergie spécifique ε = v²/2 - μ/r
  const eps = 0.5 * v2 - WGS84_MU / r;

  // Vecteur excentricité e = (v × h)/μ - r/|r|
  const vxhX = vy * hz - vz * hy;
  const vxhY = vz * hx - vx * hz;
  const vxhZ = vx * hy - vy * hx;
  const invMu = 1.0 / WGS84_MU;
  const invR = 1.0 / r;
  const ex = vxhX * invMu - rx * invR;
  const ey = vxhY * invMu - ry * invR;
  const ez = vxhZ * invMu - rz * invR;
  const ecc = Math.hypot(ex, ey, ez);

  const a = Math.abs(eps) > 1e-6 ? -WGS84_MU / (2.0 * eps) : 1e12;
  let rApogee = r;
  let rPerigee = r;
  if (ecc < 1.0 - 1e-9 && a > 0) {
    rApogee = a * (1.0 + ecc);
    rPerigee = a * (1.0 - ecc);
  } else {
    // Trajectoire parabolique / hyperbolique
    const p = (h * h) * invMu;
    rPerigee = p / (1.0 + ecc);
    rApogee = 1e9;
  }

  const incDeg = h > 1e-6 ? Math.acos(Math.max(-1.0, Math.min(1.0, hz / h))) * RAD_TO_DEG : 0.0;

  out.specificEnergyJKg = eps;
  out.angularMomentumM2S = h;
  out.semiMajorAxisM = a;
  out.eccentricity = ecc;
  out.apogeeAltM = rApogee - WGS84_RE;
  out.perigeeAltM = rPerigee - WGS84_RE;
  out.inclinationDeg = incDeg;
}

/**
 * Formule analytique de Tsiolkovski : ΔV = Isp * g0 * ln(m0 / m) [m/s].
 */
export function tsiolkovskyDeltaV(ispEffS: number, m0Kg: number, mFinalKg: number, g0 = 9.80665): number {
  if (mFinalKg <= 0 || m0Kg <= mFinalKg) return 0;
  return ispEffS * g0 * Math.log(m0Kg / mFinalKg);
}
