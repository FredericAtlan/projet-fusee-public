import type { InterfacePort, SubsystemManifest } from '@projetfusee/specs';

/**
 * Manifeste explicite des échanges entre sous-systèmes du noyau N1.
 * Audité en CI par `auditInterfaceGraph` (@projetfusee/specs) : aucune sortie morte,
 * aucune double source, unités SI et repères contrôlés.
 */
export const KERNEL_N1_EXTERNAL_INPUTS: readonly InterfacePort[] = [
  { signal: 't', unit: 's', frame: 'scalar' },
  { signal: 'dr_eci', unit: 'm', frame: 'ECI' },
  { signal: 'r_eci_0', unit: 'm', frame: 'ECI' },
  { signal: 'v_eci', unit: 'm/s', frame: 'ECI' },
  { signal: 'q_b_eci', unit: '1', frame: 'ECI->BODY' },
  { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
  { signal: 'mass', unit: 'kg', frame: 'scalar' },
];

export const KERNEL_N1_EXTERNAL_OUTPUTS: readonly string[] = [
  'dr_eci_dot',
  'v_eci_dot',
  'q_b_eci_dot',
  'omega_b_dot',
  'mass_dot',
  'lat_lon_alt',
  'mach',
  'alpha_total',
  'x_sep_m',
  'side_load_n',
];

export const KERNEL_N1_SUBSYSTEM_MANIFESTS: readonly SubsystemManifest[] = [
  {
    id: 'geodesy_frames',
    description: 'Recomposition r_eci = r_eci_0 + dr_eci, conversions WGS-84 ECI/ECEF/NED et DCM corps',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'dr_eci', unit: 'm', frame: 'ECI' },
      { signal: 'r_eci_0', unit: 'm', frame: 'ECI' },
      { signal: 'v_eci', unit: 'm/s', frame: 'ECI' },
      { signal: 'q_b_eci', unit: '1', frame: 'ECI->BODY' },
    ],
    outputs: [
      { signal: 'r_eci', unit: 'm', frame: 'ECI' },
      { signal: 'lat_lon_alt', unit: 'rad,rad,m', frame: 'WGS84' },
      { signal: 'alt_m', unit: 'm', frame: 'WGS84' },
      { signal: 'c_b_eci', unit: '1', frame: 'ECI->BODY' },
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'v_ned', unit: 'm/s', frame: 'NED' },
    ],
  },
  {
    id: 'gravity_wgs84',
    description: 'Gravité terrestre ECI avec harmonique zonale J2 (ou sphérique)',
    inputs: [{ signal: 'r_eci', unit: 'm', frame: 'ECI' }],
    outputs: [{ signal: 'g_eci', unit: 'm/s^2', frame: 'ECI' }],
  },
  {
    id: 'atmosphere_us76',
    description: 'Atmosphère standard US 1976 (densité, pression, vitesse du son)',
    inputs: [{ signal: 'alt_m', unit: 'm', frame: 'WGS84' }],
    outputs: [
      { signal: 'rho_air', unit: 'kg/m^3', frame: 'scalar' },
      { signal: 'p_amb', unit: 'Pa', frame: 'scalar' },
      { signal: 'sound_speed', unit: 'm/s', frame: 'scalar' },
    ],
  },
  {
    id: 'aerodynamics_3d',
    description: 'Efforts et moments aérodynamiques 3D (Jorgensen 0–180°, linéaire ou Cd constant)',
    inputs: [
      { signal: 'v_ned', unit: 'm/s', frame: 'NED' },
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'rho_air', unit: 'kg/m^3', frame: 'scalar' },
      { signal: 'sound_speed', unit: 'm/s', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'f_aero_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_aero_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_dyn', unit: 'Pa', frame: 'scalar' },
      { signal: 'mach', unit: '1', frame: 'scalar' },
      { signal: 'alpha_total', unit: 'rad', frame: 'scalar' },
    ],
  },
  {
    id: 'gnc_controller',
    description: 'Loi de guidage et pilotage interchangeable (braquages TVC + modulation poussée)',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'alt_m', unit: 'm', frame: 'WGS84' },
      { signal: 'q_dyn', unit: 'Pa', frame: 'scalar' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'v_ned', unit: 'm/s', frame: 'NED' },
    ],
    outputs: [
      { signal: 'beta_tvc', unit: 'rad', frame: 'BODY' },
      { signal: 'throttle', unit: '1', frame: 'scalar' },
    ],
  },
  {
    id: 'propulsion_tvc',
    description: 'Table moteur 0D/1D, poussée orientée par cardan et moment TVC',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'p_amb', unit: 'Pa', frame: 'scalar' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'beta_tvc', unit: 'rad', frame: 'BODY' },
      { signal: 'throttle', unit: '1', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'f_thrust_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_tvc_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'mdot_eject', unit: 'kg/s', frame: 'scalar' },
      { signal: 'x_sep_m', unit: 'm', frame: 'BODY' },
      { signal: 'side_load_n', unit: 'N', frame: 'BODY' },
    ],
  },
  {
    id: 'rigid_6dof_eom',
    description: 'Équations Newton-Euler 6-DOF à masse variable, Jet Damping d’Eke et cinématique quaternion',
    inputs: [
      { signal: 'v_eci', unit: 'm/s', frame: 'ECI' },
      { signal: 'q_b_eci', unit: '1', frame: 'ECI->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'c_b_eci', unit: '1', frame: 'ECI->BODY' },
      { signal: 'g_eci', unit: 'm/s^2', frame: 'ECI' },
      { signal: 'f_aero_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_aero_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'f_thrust_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_tvc_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'mdot_eject', unit: 'kg/s', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'dr_eci_dot', unit: 'm/s', frame: 'ECI' },
      { signal: 'v_eci_dot', unit: 'm/s^2', frame: 'ECI' },
      { signal: 'q_b_eci_dot', unit: '1/s', frame: 'ECI->BODY' },
      { signal: 'omega_b_dot', unit: 'rad/s^2', frame: 'BODY' },
      { signal: 'mass_dot', unit: 'kg/s', frame: 'scalar' },
    ],
  },
];

/**
 * Manifeste complet du couplage N2/N3 (vent Dryden 3D, pas de tir/pinces, aéro D1 répartie,
 * dynamique souple Orr + ballottement + TWD, IMU contaminée, notch, EMA ordre 5).
 */
export const KERNEL_N2_EXTERNAL_INPUTS: readonly InterfacePort[] = [
  ...KERNEL_N1_EXTERNAL_INPUTS,
  { signal: 'slosh_state', unit: 'm,m/s', frame: 'BODY' },
  { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
  { signal: 'ema_state', unit: 'rad,rad/s,A', frame: 'ACTUATOR' },
  { signal: 'notch_state', unit: '1', frame: 'GNC' },
];

export const KERNEL_N2_EXTERNAL_OUTPUTS: readonly string[] = [
  ...KERNEL_N1_EXTERNAL_OUTPUTS,
  'slosh_dot',
  'flex_dot',
  'ema_dot',
  'notch_dot',
  'tower_clearance_m',
];

export const KERNEL_N2_SUBSYSTEM_MANIFESTS: readonly SubsystemManifest[] = [
  ...KERNEL_N1_SUBSYSTEM_MANIFESTS.filter(
    (m) => m.id !== 'aerodynamics_3d' && m.id !== 'gnc_controller' && m.id !== 'propulsion_tvc' && m.id !== 'rigid_6dof_eom',
  ),
  {
    id: 'wind_dryden_3d',
    description: 'Profil de vent moyen + rafale 1-cosinus + turbulence de Dryden normalisée Madden',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'alt_m', unit: 'm', frame: 'WGS84' },
    ],
    outputs: [{ signal: 'wind_ned', unit: 'm/s', frame: 'NED' }],
  },
  {
    id: 'aerodynamics_3d_distributed',
    description: 'Jorgensen 0–180° + charges aéro réparties (D1 >= 5 tronçons) excitant les modes souples',
    inputs: [
      { signal: 'v_ned', unit: 'm/s', frame: 'NED' },
      { signal: 'wind_ned', unit: 'm/s', frame: 'NED' },
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
      { signal: 'rho_air', unit: 'kg/m^3', frame: 'scalar' },
      { signal: 'sound_speed', unit: 'm/s', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'f_aero_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_aero_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_aero_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'q_dyn', unit: 'Pa', frame: 'scalar' },
      { signal: 'mach', unit: '1', frame: 'scalar' },
      { signal: 'alpha_total', unit: 'rad', frame: 'scalar' },
    ],
  },
  {
    id: 'pad_holddown_twang',
    description: '4 pinces unilatérales/bilatérales, précharges DGS, ombilical et dégagement tour en Δr_ECI',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'dr_eci', unit: 'm', frame: 'ECI' },
      { signal: 'v_ned', unit: 'm/s', frame: 'NED' },
      { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
    ],
    outputs: [
      { signal: 'f_pad_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_pad_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_pad_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'tower_clearance_m', unit: 'm', frame: 'NED' },
    ],
  },
  {
    id: 'imu_sensor',
    description: 'Mesure IMU contaminée par les pentes modales de flexion (Ganet-Schoeller 2017)',
    inputs: [
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
    ],
    outputs: [{ signal: 'imu_meas', unit: 'rad,rad/s', frame: 'BODY' }],
  },
  {
    id: 'gnc_scheduled_notch',
    description: 'Gains programmés C² (pas de tir -> vol) + filtre coupe-bande biquad',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'alt_m', unit: 'm', frame: 'WGS84' },
      { signal: 'q_dyn', unit: 'Pa', frame: 'scalar' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'imu_meas', unit: 'rad,rad/s', frame: 'BODY' },
      { signal: 'notch_state', unit: '1', frame: 'GNC' },
    ],
    outputs: [
      { signal: 'beta_cmd', unit: 'rad', frame: 'BODY' },
      { signal: 'throttle', unit: '1', frame: 'scalar' },
      { signal: 'notch_dot', unit: '1/s', frame: 'GNC' },
    ],
  },
  {
    id: 'ema_actuator_5th',
    description: 'Actionneur électromécanique ordre 5 (Farì 2023) avec courant i_q exponentiel exact',
    inputs: [
      { signal: 'beta_cmd', unit: 'rad', frame: 'BODY' },
      { signal: 'ema_state', unit: 'rad,rad/s,A', frame: 'ACTUATOR' },
    ],
    outputs: [
      { signal: 'beta_tvc', unit: 'rad', frame: 'BODY' },
      { signal: 'beta_ddot', unit: 'rad/s^2', frame: 'BODY' },
      { signal: 'ema_dot', unit: 'rad/s,rad/s^2,A/s', frame: 'ACTUATOR' },
    ],
  },
  {
    id: 'propulsion_tvc_twd',
    description: 'Table moteur 0D/1D, poussée orientée, follower force et couplage inertiel Tail-Wags-Dog',
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'p_amb', unit: 'Pa', frame: 'scalar' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'beta_tvc', unit: 'rad', frame: 'BODY' },
      { signal: 'beta_ddot', unit: 'rad/s^2', frame: 'BODY' },
      { signal: 'throttle', unit: '1', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'f_thrust_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_tvc_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_tvc_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'mdot_eject', unit: 'kg/s', frame: 'scalar' },
      { signal: 'x_sep_m', unit: 'm', frame: 'BODY' },
      { signal: 'side_load_n', unit: 'N', frame: 'BODY' },
    ],
  },
  {
    id: 'coupled_6dof_orr_eom',
    description: 'Équations 6-DOF + Orr couplé (ballottement AIAA 2021/Miles + flexion 3D + Jet Damping)',
    inputs: [
      { signal: 'v_eci', unit: 'm/s', frame: 'ECI' },
      { signal: 'q_b_eci', unit: '1', frame: 'ECI->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'mass', unit: 'kg', frame: 'scalar' },
      { signal: 'slosh_state', unit: 'm,m/s', frame: 'BODY' },
      { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
      { signal: 'c_b_eci', unit: '1', frame: 'ECI->BODY' },
      { signal: 'g_eci', unit: 'm/s^2', frame: 'ECI' },
      { signal: 'f_aero_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_aero_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_aero_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'f_pad_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_pad_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_pad_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'f_thrust_b', unit: 'N', frame: 'BODY' },
      { signal: 'm_tvc_b', unit: 'N*m', frame: 'BODY' },
      { signal: 'q_tvc_modal', unit: 'N/sqrt(kg)', frame: 'MODAL' },
      { signal: 'mdot_eject', unit: 'kg/s', frame: 'scalar' },
    ],
    outputs: [
      { signal: 'dr_eci_dot', unit: 'm/s', frame: 'ECI' },
      { signal: 'v_eci_dot', unit: 'm/s^2', frame: 'ECI' },
      { signal: 'q_b_eci_dot', unit: '1/s', frame: 'ECI->BODY' },
      { signal: 'omega_b_dot', unit: 'rad/s^2', frame: 'BODY' },
      { signal: 'mass_dot', unit: 'kg/s', frame: 'scalar' },
      { signal: 'slosh_dot', unit: 'm/s,m/s^2', frame: 'BODY' },
      { signal: 'flex_dot', unit: 'm*sqrt(kg)/s,m*sqrt(kg)/s^2', frame: 'MODAL' },
    ],
  },
];
