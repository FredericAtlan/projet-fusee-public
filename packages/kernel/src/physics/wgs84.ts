import {
  WGS84_E2,
  WGS84_J2,
  WGS84_MU,
  WGS84_OMEGA_E,
  WGS84_RE,
  WGS84_RP,
} from '@projetfusee/specs';

export interface GeodeticOut {
  latRad: number;
  lonRad: number;
  altM: number;
}

export interface EulerZyxOut {
  phiRad: number;
  thetaRad: number;
  psiRad: number;
}

/** Accélération gravitationnelle ECI avec harmonique zonale J2 (NASA/TM-2015-218675 Vol. II). */
export function gravityJ2Eci(rx: number, ry: number, rz: number, out: Float64Array): void {
  const r2 = rx * rx + ry * ry + rz * rz;
  const r = Math.sqrt(r2);
  const factor = -WGS84_MU / (r2 * r);
  const j2 = (1.5 * WGS84_J2 * WGS84_RE * WGS84_RE) / (r2 * r2);
  const z2 = rz * rz;
  const xyTerm = 1.0 - j2 * (5.0 * z2 - r2);
  out[0] = factor * rx * xyTerm;
  out[1] = factor * ry * xyTerm;
  out[2] = factor * rz * (1.0 - j2 * (5.0 * z2 - 3.0 * r2));
}

/** Accélération gravitationnelle centrale sphérique ECI (sans J2). */
export function gravitySphericalEci(rx: number, ry: number, rz: number, out: Float64Array): void {
  const r2 = rx * rx + ry * ry + rz * rz;
  const factor = -WGS84_MU / (r2 * Math.sqrt(r2));
  out[0] = factor * rx;
  out[1] = factor * ry;
  out[2] = factor * rz;
}

/** Convertit (lat_rad, lon_rad, alt_m) -> r_ECEF [m]. */
export function geodeticToEcef(latRad: number, lonRad: number, altM: number, out: Float64Array): void {
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const nRad = WGS84_RE / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
  out[0] = (nRad + altM) * cosLat * Math.cos(lonRad);
  out[1] = (nRad + altM) * cosLat * Math.sin(lonRad);
  out[2] = (nRad * (1.0 - WGS84_E2) + altM) * sinLat;
}

/** Convertit r_ECEF [m] -> (lat_rad, lon_rad, alt_m) par itération de Bowring (< 1e-9 m). */
export function ecefToGeodetic(x: number, y: number, z: number, out: GeodeticOut): void {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  if (p < 1e-10) {
    out.latRad = z >= 0 ? 0.5 * Math.PI : -0.5 * Math.PI;
    out.lonRad = lon;
    out.altM = Math.abs(z) - WGS84_RP;
    return;
  }

  let lat = Math.atan2(z, p * (1.0 - WGS84_E2));
  for (let i = 0; i < 8; i += 1) {
    const sinLat = Math.sin(lat);
    const nRad = WGS84_RE / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
    const latNext = Math.atan2(z + WGS84_E2 * nRad * sinLat, p);
    if (Math.abs(latNext - lat) < 1e-14) {
      lat = latNext;
      break;
    }
    lat = latNext;
  }

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const nRad = WGS84_RE / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
  const alt =
    Math.abs(cosLat) > 1e-6
      ? p / cosLat - nRad
      : Math.abs(z) / Math.abs(sinLat) - nRad * (1.0 - WGS84_E2);

  out.latRad = lat;
  out.lonRad = lon;
  out.altM = alt;
}

/** Matrice C_{ECEF/ECI}(t) de rotation autour de Z (row-major 3x3). */
export function dcmEciToEcef(tS: number, omegaE: number, out: Float64Array): void {
  const th = omegaE * tS;
  const c = Math.cos(th);
  const s = Math.sin(th);
  out[0] = c;
  out[1] = s;
  out[2] = 0.0;
  out[3] = -s;
  out[4] = c;
  out[5] = 0.0;
  out[6] = 0.0;
  out[7] = 0.0;
  out[8] = 1.0;
}

/** Matrice C_{NED/ECEF} (row-major 3x3). */
export function dcmEcefToNed(latRad: number, lonRad: number, out: Float64Array): void {
  const sl = Math.sin(latRad);
  const cl = Math.cos(latRad);
  const sp = Math.sin(lonRad);
  const cp = Math.cos(lonRad);
  out[0] = -sl * cp;
  out[1] = -sl * sp;
  out[2] = cl;
  out[3] = -sp;
  out[4] = cp;
  out[5] = 0.0;
  out[6] = -cl * cp;
  out[7] = -cl * sp;
  out[8] = -sl;
}

/** Convertit quaternion unitaire q=[w,x,y,z] (ECI->Body) en DCM C_{B/I} (Shuster 1993). */
export function quatToDcm(qw: number, qx: number, qy: number, qz: number, out: Float64Array): void {
  const inv = 1.0 / Math.max(Math.hypot(qw, qx, qy, qz), 1e-15);
  const w = qw * inv;
  const x = qx * inv;
  const y = qy * inv;
  const z = qz * inv;
  out[0] = 1.0 - 2.0 * (y * y + z * z);
  out[1] = 2.0 * (x * y + w * z);
  out[2] = 2.0 * (x * z - w * y);
  out[3] = 2.0 * (x * y - w * z);
  out[4] = 1.0 - 2.0 * (x * x + z * z);
  out[5] = 2.0 * (y * z + w * x);
  out[6] = 2.0 * (x * z + w * y);
  out[7] = 2.0 * (y * z - w * x);
  out[8] = 1.0 - 2.0 * (x * x + y * y);
}

/** Convertit une DCM C_{B/I} (row-major 3x3) en quaternion unitaire q=[w,x,y,z] (Shepperd). */
export function dcmToQuat(c: Float64Array, out: Float64Array): void {
  const c00 = c[0]!;
  const c01 = c[1]!;
  const c02 = c[2]!;
  const c10 = c[3]!;
  const c11 = c[4]!;
  const c12 = c[5]!;
  const c20 = c[6]!;
  const c21 = c[7]!;
  const c22 = c[8]!;
  const tr = c00 + c11 + c22;
  let w: number;
  let x: number;
  let y: number;
  let z: number;

  if (tr > 0.0) {
    const s = 2.0 * Math.sqrt(tr + 1.0);
    w = 0.25 * s;
    x = (c12 - c21) / s;
    y = (c20 - c02) / s;
    z = (c01 - c10) / s;
  } else if (c00 > c11 && c00 > c22) {
    const s = 2.0 * Math.sqrt(1.0 + c00 - c11 - c22);
    w = (c12 - c21) / s;
    x = 0.25 * s;
    y = (c01 + c10) / s;
    z = (c20 + c02) / s;
  } else if (c11 > c22) {
    const s = 2.0 * Math.sqrt(1.0 + c11 - c00 - c22);
    w = (c20 - c02) / s;
    x = (c01 + c10) / s;
    y = 0.25 * s;
    z = (c12 + c21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + c22 - c00 - c11);
    w = (c01 - c10) / s;
    x = (c20 + c02) / s;
    y = (c12 + c21) / s;
    z = 0.25 * s;
  }

  const inv = 1.0 / Math.hypot(w, x, y, z);
  out[0] = w * inv;
  out[1] = x * inv;
  out[2] = y * inv;
  out[3] = z * inv;
}

/** Extrait les angles d'Euler 3-2-1 (roll, pitch, yaw) [rad] depuis C_{B/NED}. */
export function dcmBNedToEulerZyx(c: Float64Array, out: EulerZyxOut): void {
  const sTh = Math.max(-1.0, Math.min(1.0, -c[2]!));
  const theta = Math.asin(sTh);
  if (Math.abs(Math.abs(sTh) - 1.0) < 1e-10) {
    out.phiRad = 0.0;
    out.thetaRad = theta;
    out.psiRad = Math.atan2(-c[3]!, c[4]!);
  } else {
    out.phiRad = Math.atan2(c[5]!, c[8]!);
    out.thetaRad = theta;
    out.psiRad = Math.atan2(c[1]!, c[0]!);
  }
}

/** Dérivée cinématique du quaternion q=[w,x,y,z] (Shuster 1993) + rappel de Baumgarte doux. */
export function quatDerivative(
  qw: number,
  qx: number,
  qy: number,
  qz: number,
  p: number,
  q: number,
  r: number,
  qNorm: number,
  out: Float64Array,
): void {
  const baumgarte = 0.5 * (1.0 - qNorm);
  out[0] = 0.5 * (-qx * p - qy * q - qz * r) + baumgarte * qw;
  out[1] = 0.5 * (qw * p + qy * r - qz * q) + baumgarte * qx;
  out[2] = 0.5 * (qw * q - qx * r + qz * p) + baumgarte * qy;
  out[3] = 0.5 * (qw * r + qx * q - qy * p) + baumgarte * qz;
}

/**
 * Couple d'amortissement de jet et d'inertie variable en repère corps [roll(x), pitch(y), yaw(z)].
 * Références : Eke (NASA/CR-208246) ; van der Ha & Janssens (JGCD 2005) : roulis = 0.
 */
export function jetDampingTorqueBody(
  omegaY: number,
  omegaZ: number,
  mdotEject: number,
  lExit: number,
  rExit: number,
  iDotTransverse: number,
  out: Float64Array,
): void {
  const coeff = -(iDotTransverse + mdotEject * (lExit * lExit + 0.25 * rExit * rExit));
  out[0] = 0.0;
  out[1] = coeff * omegaY;
  out[2] = coeff * omegaZ;
}

/** Produit matrice 3x3 * vecteur 3 -> out (distinct de v). */
export function mat3MulVec(m: Float64Array, vx: number, vy: number, vz: number, out: Float64Array): void {
  out[0] = m[0]! * vx + m[1]! * vy + m[2]! * vz;
  out[1] = m[3]! * vx + m[4]! * vy + m[5]! * vz;
  out[2] = m[6]! * vx + m[7]! * vy + m[8]! * vz;
}

/** Produit matrice 3x3 transposée * vecteur 3 -> out. */
export function mat3TMulVec(m: Float64Array, vx: number, vy: number, vz: number, out: Float64Array): void {
  out[0] = m[0]! * vx + m[3]! * vy + m[6]! * vz;
  out[1] = m[1]! * vx + m[4]! * vy + m[7]! * vz;
  out[2] = m[2]! * vx + m[5]! * vy + m[8]! * vz;
}

/** Produit matrice 3x3 A * B -> out (distinct de A et B). */
export function mat3MulMat3(a: Float64Array, b: Float64Array, out: Float64Array): void {
  for (let row = 0; row < 3; row += 1) {
    const r3 = row * 3;
    const a0 = a[r3]!;
    const a1 = a[r3 + 1]!;
    const a2 = a[r3 + 2]!;
    out[r3] = a0 * b[0]! + a1 * b[3]! + a2 * b[6]!;
    out[r3 + 1] = a0 * b[1]! + a1 * b[4]! + a2 * b[7]!;
    out[r3 + 2] = a0 * b[2]! + a1 * b[5]! + a2 * b[8]!;
  }
}

/** Produit matrice 3x3 A * B^T -> out (distinct de A et B). */
export function mat3MulMat3T(a: Float64Array, b: Float64Array, out: Float64Array): void {
  for (let row = 0; row < 3; row += 1) {
    const r3 = row * 3;
    const a0 = a[r3]!;
    const a1 = a[r3 + 1]!;
    const a2 = a[r3 + 2]!;
    out[r3] = a0 * b[0]! + a1 * b[1]! + a2 * b[2]!;
    out[r3 + 1] = a0 * b[3]! + a1 * b[4]! + a2 * b[5]!;
    out[r3 + 2] = a0 * b[6]! + a1 * b[7]! + a2 * b[8]!;
  }
}

export { WGS84_OMEGA_E };
