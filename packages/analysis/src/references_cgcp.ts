/**
 * Références INDÉPENDANTES du noyau pour la migration du centre de gravité et du centre de poussée (fiche 49). Aucune importation du noyau.
 */

/**
 * Centre de gravité d'un lanceur dont le propergol forme UNE colonne uniforme de hauteur h, dont le fond est à x_b du nez, et se vide par le HAUT :
 * sous poussée, le liquide restant se tasse au fond de la colonne. Les masses et les deux positions extrêmes viennent du fichier du véhicule.
 *   CG(φ) = (m_sec·x_sec + m_p·φ·(x_b − φ h/2)) / (m_sec + m_p·φ),   φ = fraction de propergol restante.
 * HYPOTHÈSE de layout : le fichier du véhicule ne décrit pas les réservoirs. Cette référence ne dit pas ce qu'est le vrai CG du Falcon 9 ; elle montre
 * ce que donne la mécanique des masses dès que le liquide se tasse, pour la même masse et les mêmes extrémités que le noyau.
 */
export function columnCg(phi: number, mDryKg: number, mPropKg: number, xDry: number, xBottom: number, height: number): number {
  const mp = mPropKg * phi;
  return (mDryKg * xDry + mp * (xBottom - (phi * height) / 2)) / (mDryKg + mp);
}

/** Hauteur de colonne pour que le CG plein soit `xFull` quand le fond de la colonne est en `xBottom` (extrémités du noyau respectées). */
export function columnHeightForEndpoints(mDryKg: number, mPropKg: number, xDry: number, xFull: number, xBottom: number): number {
  const mTot = mDryKg + mPropKg;
  const xPropCenter = (xFull * mTot - mDryKg * xDry) / mPropKg;
  return 2 * (xBottom - xPropCenter);
}

/**
 * Déplacement du centre de poussée mesuré en soufflerie sur un lanceur AILÉ (Saturn IB-Apollo, NASA TN D-2829, figure 11, configuration 1, α = 0°,
 * Mach 0,5 à 1,2), lu À L'ŒIL : x_cp/d [diamètres en avant de la station du cardan des moteurs], variation par rapport au plateau subsonique (≈ 2,6 d).
 * Incertitude de lecture ±0,2 d. Les ailerons portent ≈ 50 % de la force normale de ce véhicule : le Falcon 9 n'en a pas.
 */
export const SATURN_IB_CP_EXCURSION: readonly { mach: number; dXcpOverD: number }[] = [
  { mach: 0.5, dXcpOverD: 0 },
  { mach: 0.7, dXcpOverD: 0 },
  { mach: 0.8, dXcpOverD: -0.1 },
  { mach: 0.9, dXcpOverD: -0.4 },
  { mach: 1.0, dXcpOverD: -0.1 },
  { mach: 1.1, dXcpOverD: 0.4 },
  { mach: 1.2, dXcpOverD: 0.3 },
];
