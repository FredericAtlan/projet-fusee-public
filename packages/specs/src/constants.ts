/**
 * Constantes physiques SI, géodésie WGS-84 et layout contigu du bus d'états Float64Array.
 *
 * Références :
 * - WGS-84 : NIMA TR8350.2 / NASA/TM-2015-218675 Vol. II.
 * - Bus d'états : Docs/architecture-ts.md §3.2.
 */

export const G0 = 9.80665; // Gravité standard [m/s^2]
export const P_SL = 101_325.0; // Pression au niveau de la mer [Pa]
export const R_AIR = 287.05287; // Constante spécifique de l'air sec [J/(kg*K)]
export const GAMMA_AIR = 1.4; // Rapport des chaleurs spécifiques [-]
export const R_EARTH_STD = 6_356_766.0; // Rayon terrestre standard US76 [m]

// Constantes WGS-84
export const WGS84_RE = 6_378_137.0; // Demi-grand axe équatorial [m]
export const WGS84_F = 1.0 / 298.257223563; // Aplatissement [-]
export const WGS84_RP = WGS84_RE * (1.0 - WGS84_F); // Demi-petit axe polaire [m]
export const WGS84_E2 = WGS84_F * (2.0 - WGS84_F); // Première excentricité au carré [-]
export const WGS84_MU = 3.986004418e14; // GM terrestre [m^3/s^2]
export const WGS84_OMEGA_E = 7.292115e-5; // Rotation sidérale [rad/s]
export const WGS84_J2 = 1.08263e-3; // J₂ de GRS 80 (« 108263×10⁻⁸ »), valeur de WGS 84 d'origine arrondie. J₂ géométrique WGS-84 = −√5·C̄₂,₀ = 1,0826298213×10⁻³ (NGA TR8350.2, tableau 3.3) : écart relatif 1,65×10⁻⁷, sans effet visible (fiche 44).

export const DEG_TO_RAD = Math.PI / 180.0;
export const RAD_TO_DEG = 180.0 / Math.PI;

/**
 * Taille du vecteur d'état contigu (44 états continus, Docs/architecture-ts.md §3.2).
 * Indices 0..13 : noyau N1 (6-DOF relatif au pas de tir + masse).
 * Indices 14..43 : réservés N2/N3 (ballottement 3D, flexion 3D, EMA ordre 5, notch, Dryden).
 */
export const N_STATES = 44;

export const STATE_INDEX = {
  // Déplacement relatif au pas de tir en repère ECI : r_eci(t) = r_eci_0 + dr_eci(t) [m]
  DR_ECI_X: 0,
  DR_ECI_Y: 1,
  DR_ECI_Z: 2,
  // Vitesse inertielle ECI [m/s]
  V_ECI_X: 3,
  V_ECI_Y: 4,
  V_ECI_Z: 5,
  // Quaternion ECI -> Body q = [w, x, y, z] (Shuster 1993) [-]
  Q_W: 6,
  Q_X: 7,
  Q_Y: 8,
  Q_Z: 9,
  // Vitesse angulaire dans le repère corps [p(roll), q(pitch), r(yaw)] [rad/s]
  OMEGA_X: 10,
  OMEGA_Y: 11,
  OMEGA_Z: 12,
  // Masse instantanée [kg]
  MASS: 13,
  // Slots N2/N3 (réservés pour Étape 2)
  SLOSH_START: 14,
  FLEX_START: 18,
  EMA_START: 26,
  NOTCH_START: 36,
  DRYDEN_START: 40,
} as const;

/**
 * Layout du vecteur diagnostics lecture seule (`KernelStateView.diag`).
 */
export const N_DIAG = 41;

export const DIAG_INDEX = {
  ALT_M: 0,
  LAT_DEG: 1,
  LON_DEG: 2,
  V_NED_N: 3,
  V_NED_E: 4,
  V_NED_D: 5,
  V_AIR_M_S: 6,
  MACH: 7,
  Q_DYN_PA: 8,
  P_AMB_PA: 9,
  ALPHA_RAD: 10,
  Q_ALPHA_PA_DEG: 11,
  THETA_DEG: 12,
  THRUST_N: 13,
  MDOT_KG_S: 14,
  THROTTLE: 15,
  BETA_PITCH_RAD: 16,
  BETA_YAW_RAD: 17,
  LOAD_FACTOR_G: 18,
  TWR: 19,
  DOWNRANGE_M: 20,
  CROSSRANGE_M: 21,
  ROLL_DEG: 22,
  YAW_DEG: 23,
  LOCAL_EAST_M: 24,
  // Bilan ΔV Tsiolkovski + pertes exactes [m/s]
  DV_IDEAL_M_S: 25,
  DV_GRAV_LOSS_M_S: 26,
  DV_DRAG_LOSS_M_S: 27,
  DV_STEER_LOSS_M_S: 28,
  // Éléments orbitaux osculateurs Képlériens (ECI)
  APOGEE_KM: 29,
  PERIGEE_KM: 30,
  ECCENTRICITY: 31,
  INCLINATION_DEG: 32,
  SPEC_ENERGY_MJ_KG: 33,
  // Migration continue CG/CP + autorité de contrôle + couplage N3
  CG_FROM_NOSE_M: 34,
  CP_FROM_NOSE_M: 35,
  STATIC_MARGIN_M: 36,
  CONTROL_AUTHORITY_RAD_S2: 37,
  FLEX_TIP_DEFLECTION_M: 38,
  SLOSH_FREQ_HZ: 39,
  WIND_SPEED_M_S: 40,
} as const;
