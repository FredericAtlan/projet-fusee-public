import type { AeroModelKind, VehicleSpec } from '@projetfusee/specs';

export interface JorgensenOut {
  cN: number;
  cM: number;
  xAcM: number;
  armCpAheadCgM: number;
}

/**
 * Migration continue du centre de gravité x_CG(m) depuis le nez [m] pendant la vidange des ergols.
 * À m = m0 (fillFrac = 1), retourne exactement `vehicle.geometry.xCgFromNoseM`.
 * À mesure que le 1er étage se vide, le CG remonte vers le nez (étage supérieur / coiffe),
 * allongeant le bras de levier TVC l_g(m) et réduisant le bras déstabilisant du CP.
 */
export function computeDynamicCgM(massKg: number, vehicle: VehicleSpec): number {
  const g = vehicle.geometry;
  const dmTot = Math.max(vehicle.mass.m0Kg - vehicle.mass.mDryKg, 1e-6);
  const fillFrac = Math.max(0.0, Math.min(1.0, (massKg - vehicle.mass.mDryKg) / dmTot));
  const xCgFull = g.xCgFromNoseM;
  const xCgDry = Math.max(0.25 * g.lengthM, xCgFull - 0.14 * g.lengthM);
  return xCgDry + fillFrac * (xCgFull - xCgDry);
}

/**
 * Saut transsonique du centre de poussée aérodynamique Δx_CP(M) vers le nez [m] (> 0 = avance vers le nez).
 * Modélise l'avancée du CP au passage Mach 0.85–1.30 (ondes de choc de coiffe / épaulement),
 * suivie d'une légère reculée stabilisante en supersonique (M > 1.6).
 */
export function transonicCpShiftM(mach: number, vehicle: VehicleSpec): number {
  const L = vehicle.geometry.lengthM;
  const xTrans = (mach - 1.05) / 0.22;
  const forwardJump = 0.055 * L * Math.exp(-xTrans * xTrans);
  const supersonicAft = mach > 1.35 ? 0.025 * L * Math.tanh((mach - 1.55) / 0.75) : 0.0;
  return forwardJump - Math.max(0.0, supersonicAft);
}

/**
 * Aérodynamique grand angle 0–180° de Jorgensen (NASA TR R-474, 1977).
 * Zéro allocation : écrit dans `out`.
 */
export function jorgensenNormalAndMoment(
  alphaRad: number,
  vehicle: VehicleSpec,
  out: JorgensenOut,
  cgFromNoseOverrideM?: number,
  cpShiftAheadM = 0.0,
): void {
  const g = vehicle.geometry;
  const a = vehicle.aero;
  const xCg = cgFromNoseOverrideM ?? g.xCgFromNoseM;
  const alpha = Math.abs(alphaRad);
  const halfPi = 0.5 * Math.PI;
  const alphaP = alpha <= halfPi ? alpha : Math.PI - alpha;

  const sinAlphaP = Math.sin(alphaP);
  const potTerm = Math.sin(2.0 * alphaP) * Math.cos(0.5 * alphaP);
  const viscTerm = a.etaFiniteCyl * a.cDnCrossflow * (g.planformM2 / g.sRefM2) * sinAlphaP * sinAlphaP;

  // Corps cylindrique à culot égal à la section de référence (area_base == s_ref)
  const cN = potTerm + viscTerm;
  // Équations (2.13) et (2.14) de NASA TR R-474 : le coefficient potentiel du moment change avec le sens de l'écoulement.
  //  0° ≤ α ≤ 90°  : +(V − A_b(ℓ − x_m))/(A_r X)   (centre de poussée potentiel vers le nez)
  //  90° < α ≤ 180° : −(V − A_b·x_m)/(A_r X)        (centre de poussée potentiel vers le culot)
  // Les deux vérifient dC_m/dx_m = C_N/X (transport d'un moment : le centre de poussée ne dépend pas du centre de moments).
  // Avant le 12/12/2026 le noyau gardait (V − A_b(ℓ − x_m)) pour α > 90° (fiche 47) : cette identité n'était alors pas vérifiée.
  const potCoefficient =
    alpha <= halfPi
      ? (g.volumeM3 - g.sRefM2 * (g.lengthM - xCg)) / (g.sRefM2 * g.diameterM)
      : -(g.volumeM3 - g.sRefM2 * xCg) / (g.sRefM2 * g.diameterM);
  const cM = potCoefficient * potTerm + viscTerm * ((xCg - g.xPlanformCentroidFromNoseM) / g.diameterM);

  const xAcBaseM =
    Math.abs(cN) > 1e-8 ? xCg - (cM / cN) * g.diameterM : g.xPlanformCentroidFromNoseM;
  const xAcM = Math.max(0.05 * g.lengthM, Math.min(0.95 * g.lengthM, xAcBaseM - cpShiftAheadM));

  out.cN = cN;
  out.cM = cM;
  out.xAcM = xAcM;
  out.armCpAheadCgM = xCg - xAcM;
}

/** Traînée axiale à incidence nulle, avec bosse transsonique optionnelle (Hoerner / DATCOM simplifié). */
export function cdAxial(
  mach: number,
  cd0: number,
  cdTransPeak: number,
  enableTransonicBump: boolean,
): number {
  if (!enableTransonicBump || cdTransPeak === 0.0) {
    return cd0;
  }
  const x = (mach - 1.05) / 0.25;
  return cd0 + cdTransPeak * Math.exp(-x * x);
}

/**
 * Calcule efforts et moments aérodynamiques en repère corps (zéro allocation).
 * Retourne l'angle d'attaque total alpha_t [rad].
 */
export function computeAeroBodyForces(
  vAirBx: number,
  vAirBy: number,
  vAirBz: number,
  vAirMag: number,
  qDynPa: number,
  mach: number,
  omegaBy: number,
  omegaBz: number,
  vehicle: VehicleSpec,
  aeroModel: AeroModelKind,
  enableTransonicBump: boolean,
  jorgScratch: JorgensenOut,
  fAeroB: Float64Array,
  mAeroB: Float64Array,
  cgFromNoseOverrideM?: number,
  cpShiftAheadM = 0.0,
): number {
  const sRef = vehicle.geometry.sRefM2;
  const lRef = vehicle.geometry.diameterM;
  const cd = cdAxial(mach, vehicle.aero.cd0, vehicle.aero.cdTransonicPeak, enableTransonicBump);

  if (aeroModel === 'constant_cd') {
    const dragMag = qDynPa * sRef * cd;
    const invV = 1.0 / vAirMag;
    fAeroB[0] = -dragMag * vAirBx * invV;
    fAeroB[1] = -dragMag * vAirBy * invV;
    fAeroB[2] = -dragMag * vAirBz * invV;
    mAeroB[0] = 0.0;
    mAeroB[1] = 0.0;
    mAeroB[2] = 0.0;
    return Math.atan2(Math.hypot(vAirBy, vAirBz), vAirBx);
  }

  let fY = 0.0;
  let fZ = 0.0;
  let xCpRel = 0.0;
  let alphaTotal = 0.0;

  if (aeroModel === 'jorgensen') {
    const vCross = Math.hypot(vAirBy, vAirBz);
    alphaTotal = Math.atan2(vCross, vAirBx);
    jorgensenNormalAndMoment(alphaTotal, vehicle, jorgScratch, cgFromNoseOverrideM, cpShiftAheadM);
    const cosA = vAirBx / vAirMag;
    const fX = -qDynPa * sRef * cd * cosA * Math.abs(cosA);
    if (vCross > 1e-9) {
      const fN = qDynPa * sRef * jorgScratch.cN;
      fY = (-fN * vAirBy) / vCross;
      fZ = (-fN * vAirBz) / vCross;
    }
    fAeroB[0] = fX;
    fAeroB[1] = fY;
    fAeroB[2] = fZ;
    xCpRel = jorgScratch.armCpAheadCgM;
  } else {
    // Modèle linéaire en incidence (compatibilité v6)
    const uSafe = Math.max(Math.abs(vAirBx), 1e-3);
    const alpha = Math.atan2(vAirBz, uSafe);
    const betaSlip = Math.atan2(vAirBy, uSafe);
    alphaTotal = Math.hypot(alpha, betaSlip);
    const dragMag = qDynPa * sRef * cd;
    const invV = 1.0 / vAirMag;
    fAeroB[0] = -dragMag * vAirBx * invV;
    fY = -dragMag * vAirBy * invV - qDynPa * sRef * vehicle.aero.cNaLinear * betaSlip;
    fZ = -dragMag * vAirBz * invV - qDynPa * sRef * vehicle.aero.cNaLinear * alpha;
    fAeroB[1] = fY;
    fAeroB[2] = fZ;
    const cgDelta = cgFromNoseOverrideM !== undefined ? cgFromNoseOverrideM - vehicle.geometry.xCgFromNoseM : 0.0;
    xCpRel = vehicle.aero.xCgToCpFixedM + cgDelta + cpShiftAheadM;
    jorgScratch.xAcM = (cgFromNoseOverrideM ?? vehicle.geometry.xCgFromNoseM) - xCpRel;
    jorgScratch.armCpAheadCgM = xCpRel;
  }

  const dampFactor = qDynPa * sRef * lRef * vehicle.aero.cmQ * (lRef / (2.0 * vAirMag));
  mAeroB[0] = 0.0;
  mAeroB[1] = -xCpRel * fZ + dampFactor * omegaBy;
  mAeroB[2] = xCpRel * fY + dampFactor * omegaBz;
  return alphaTotal;
}
