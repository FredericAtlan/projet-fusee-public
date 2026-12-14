/**
 * Références INDÉPENDANTES du noyau pour les forces et moments (fiche 47) : aérodynamique de Jorgensen, jet damping, braquage de tuyère.
 * Aucune importation du noyau, des specs ni du GNC.
 *
 * Source de l'aérodynamique : Jorgensen, L. H., « Prediction of static aerodynamic characteristics for slender bodies alone and with
 * lifting surfaces to very high angles of attack », NASA TR R-474, 1977 (copie conservée dans apps/public/preuves/nasa/), équations
 * (2.12), (2.13) et (2.14), page 10 du rapport (page 20 du PDF), lues sur l'image numérisée et sur sa couche de texte OCR.
 */

export interface BodyGeometry {
  readonly lengthM: number;
  readonly diameterM: number;
  readonly volumeM3: number;
  readonly sRefM2: number;
  readonly planformM2: number;
  readonly xPlanformCentroidM: number;
}

/**
 * Équations (2.12) à (2.14) de TR R-474 pour un corps de révolution à culot plat de section égale à la surface de référence (A_b = A_r),
 * telles qu'IMPRIMÉES (lues sur l'image de la page 10 du rapport, pas seulement sur son OCR) :
 *   C_N = (A_b/A_r) sin 2α' cos(α'/2) + η C_dn (A_p/A_r) sin² α'                                         (0° ≤ α ≤ 180°)   (2.12)
 *   C_m =  [(V − A_b(ℓ − x_m))/(A_r X)] sin 2α' cos(α'/2) + η C_dn (A_p/A_r) ((x_m − x_c)/X) sin² α'    (0° ≤ α ≤ 90°)    (2.13)
 *   C_m = −[(V − A_b x_m)/(A_r X)]      sin 2α' cos(α'/2) + η C_dn (A_p/A_r) ((x_m − x_c)/X) sin² α'    (90° ≤ α ≤ 180°)  (2.14)
 * avec α' = α si α ≤ 90°, 180° − α sinon ; X = longueur de référence (le diamètre) ; x_m = position du centre de moments depuis le nez.
 * NB : le coefficient potentiel de (2.14) est (V − A_b x_m), PAS (V − A_b(ℓ − x_m)) : pour un écoulement venant de l'arrière, le centre de poussée
 * potentiel (Munk) passe du nez au culot. Vérification sur un cylindre (V = A_b ℓ) : (2.13) donne un bras x_m (centre de poussée au nez) et
 * (2.14) donne un bras ℓ − x_m (centre de poussée au culot).
 */
export function jorgensenReference(alphaRad: number, g: BodyGeometry, etaCdn: number, xMomentM: number): { cN: number; cM: number; xCpFromMomentCenterM: number } {
  const a = Math.abs(alphaRad);
  const forward = a <= Math.PI / 2;
  const ap = forward ? a : Math.PI - a;
  const pot = Math.sin(2 * ap) * Math.cos(ap / 2);
  const visc = etaCdn * (g.planformM2 / g.sRefM2) * Math.sin(ap) ** 2;
  const cN = pot + visc; // A_b / A_r = 1
  const kForward = (g.volumeM3 - g.sRefM2 * (g.lengthM - xMomentM)) / (g.sRefM2 * g.diameterM);
  const kBackward = (g.volumeM3 - g.sRefM2 * xMomentM) / (g.sRefM2 * g.diameterM);
  const cM = (forward ? kForward : -kBackward) * pot + visc * ((xMomentM - g.xPlanformCentroidM) / g.diameterM);
  // Distance du centre de poussée AU-DESSUS du centre de moments (vers le nez) : N·ℓ = C_m·q·A_r·X
  const ell = Math.abs(cN) > 1e-12 ? (cM / cN) * g.diameterM : NaN;
  return { cN, cM, xCpFromMomentCenterM: ell };
}

/**
 * Moment cinétique par unité de masse emporté par un gaz éjecté en un point (−l, y, z) du plan de sortie, dans un corps qui tourne à
 * ω = (0, ω_y, 0) : r × (ω × r) selon y, vaut ω_y (l² + z²). Moyenne sur un disque de rayon R par quadrature polaire (point milieu).
 * Renvoie le coefficient C tel que le couple de jet damping vaut −ṁ·C·ω_y. Valeur exacte : l² + R²/4.
 */
export function jetDampingCoefficientQuadrature(lM: number, rExitM: number, nRadial = 400, nAngular = 400): number {
  let sumW = 0;
  let acc = 0;
  for (let i = 0; i < nRadial; i += 1) {
    const rho = ((i + 0.5) / nRadial) * rExitM;
    const w = rho; // poids de l'élément d'aire ρ dρ dθ
    for (let j = 0; j < nAngular; j += 1) {
      const th = ((j + 0.5) / nAngular) * 2 * Math.PI;
      const z = rho * Math.sin(th);
      acc += w * (lM * lM + z * z);
      sumW += w;
    }
  }
  return acc / sumW;
}

/** Force de poussée dans le corps pour des braquages de tuyère β_p (tangage) et β_y (lacet) : R_y(β_p)·R_z(β_y)·x̂ (rotations actives). */
export function gimbalDirection(betaPitch: number, betaYaw: number): [number, number, number] {
  // R_z actif de β_y sur x̂ : (cos β_y, sin β_y, 0) ; R_y actif de β_p : x → (cos β_p, 0, −sin β_p), z → (sin β_p, 0, cos β_p)
  const x1 = Math.cos(betaYaw);
  const y1 = Math.sin(betaYaw);
  return [Math.cos(betaPitch) * x1, y1, -Math.sin(betaPitch) * x1];
}

/**
 * Variante FAUTE du noyau avant le 12/12/2026 (coefficient potentiel de l'éq. 2.13 réutilisé pour α > 90°) : sert uniquement à MONTRER, en trait pointillé,
 * qu'elle rend le centre de poussée dépendant du centre de moments choisi. Position du centre de poussée depuis le nez [m].
 */
export function jorgensenXacOldVariant(alphaRad: number, g: BodyGeometry, etaCdn: number, xMomentM: number): number {
  const a = Math.abs(alphaRad);
  const forward = a <= Math.PI / 2;
  const ap = forward ? a : Math.PI - a;
  const pot = Math.sin(2 * ap) * Math.cos(ap / 2);
  const visc = etaCdn * (g.planformM2 / g.sRefM2) * Math.sin(ap) ** 2;
  const k = (g.volumeM3 - g.sRefM2 * (g.lengthM - xMomentM)) / (g.sRefM2 * g.diameterM);
  const cM = (forward ? k : -k) * pot + visc * ((xMomentM - g.xPlanformCentroidM) / g.diameterM);
  return xMomentM - (cM / (pot + visc)) * g.diameterM;
}

/** Corps de la figure 17(a) de TR R-474 : nez conique de finesse 3 sur cylindre, ℓ/d = 9 (corps 2), d = 1 : géométrie calculée, pas lue. */
export const BODY2_FIG17: BodyGeometry & { readonly xCgM: number } = {
  lengthM: 9,
  diameterM: 1,
  volumeM3: 1.75 * Math.PI, // cône (π/12·d²·3d = 0,25π) + cylindre (π/4·6d³ = 1,5π)
  sRefM2: Math.PI / 4,
  planformM2: 7.5, // cône 1,5 + cylindre 6
  xPlanformCentroidM: 5.2, // (3 + 36)/7,5
  xCgM: 4.5,
};

/**
 * Valeurs de x_ac/ℓ MESURÉES (réf. 63 du rapport, M = 2,9), lues À L'ŒIL sur la figure 17(a) (page 89 du rapport, PDF p. 99, zoom 300 dpi),
 * corps 1 à 3 (ℓ/d = 7, 9, 11) confondus à ±0,03 : α [°], x_ac/ℓ. Incertitude de lecture ±0,03.
 */
export const FIG17A_MEASURED: readonly { alphaDeg: number; xacOverL: number }[] = [
  { alphaDeg: 60, xacOverL: 0.56 },
  { alphaDeg: 100, xacOverL: 0.585 },
  { alphaDeg: 140, xacOverL: 0.62 },
  { alphaDeg: 160, xacOverL: 0.66 },
  { alphaDeg: 170, xacOverL: 0.72 },
];
