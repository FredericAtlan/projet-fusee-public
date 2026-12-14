import { tr, type InterfacePort, type SubsystemManifest } from '@projetfusee/specs';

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
    description: tr('Recomposition r_eci = r_eci_0 + dr_eci, conversions WGS-84 ECI/ECEF/NED et DCM corps', 'Recomposition r_eci = r_eci_0 + dr_eci, WGS-84 ECI/ECEF/NED conversions and body DCM'),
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
    description: tr('Gravité terrestre ECI avec harmonique zonale J2 (ou sphérique)', 'ECI Earth gravity with J2 zonal harmonic (or spherical)'),
    inputs: [{ signal: 'r_eci', unit: 'm', frame: 'ECI' }],
    outputs: [{ signal: 'g_eci', unit: 'm/s^2', frame: 'ECI' }],
  },
  {
    id: 'atmosphere_us76',
    description: tr('Atmosphère standard US 1976 (densité, pression, vitesse du son)', 'US Standard Atmosphere 1976 (density, pressure, speed of sound)'),
    inputs: [{ signal: 'alt_m', unit: 'm', frame: 'WGS84' }],
    outputs: [
      { signal: 'rho_air', unit: 'kg/m^3', frame: 'scalar' },
      { signal: 'p_amb', unit: 'Pa', frame: 'scalar' },
      { signal: 'sound_speed', unit: 'm/s', frame: 'scalar' },
    ],
  },
  {
    id: 'aerodynamics_3d',
    description: tr('Efforts et moments aérodynamiques 3D (Jorgensen 0–180°, linéaire ou Cd constant)', '3D aerodynamic forces and moments (Jorgensen 0–180°, linear or constant Cd)'),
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
    description: tr('Loi de guidage et pilotage interchangeable (braquages TVC + modulation poussée)', 'Interchangeable guidance and control law (TVC deflections + thrust modulation)'),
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
    description: tr('Table moteur 0D/1D, poussée orientée par cardan et moment TVC', '0D/1D engine table, gimbal-oriented thrust and TVC moment'),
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
    description: tr('Équations Newton-Euler 6-DOF à masse variable, Jet Damping d’Eke et cinématique quaternion', 'Variable-mass 6-DOF Newton-Euler equations, Eke jet damping and quaternion kinematics'),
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
    description: tr('Profil de vent moyen + rafale 1-cosinus + turbulence de Dryden normalisée Madden', 'Mean wind profile + 1-cosine gust + Madden-normalized Dryden turbulence'),
    inputs: [
      { signal: 't', unit: 's', frame: 'scalar' },
      { signal: 'alt_m', unit: 'm', frame: 'WGS84' },
    ],
    outputs: [{ signal: 'wind_ned', unit: 'm/s', frame: 'NED' }],
  },
  {
    id: 'aerodynamics_3d_distributed',
    description: tr('Jorgensen 0–180° + charges aéro réparties (D1 >= 5 tronçons) excitant les modes souples', 'Jorgensen 0–180° + distributed aero loads (D1 >= 5 sections) exciting the flexible modes'),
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
    description: tr('4 pinces unilatérales/bilatérales, précharges DGS, ombilical et dégagement tour en Δr_ECI', '4 unilateral/bilateral hold-down clamps, DGS preloads, umbilical and tower clearance in Δr_ECI'),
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
    description: tr('Mesure IMU contaminée par les pentes modales de flexion (Ganet-Schoeller 2017)', 'IMU measurement contaminated by bending mode slopes (Ganet-Schoeller 2017)'),
    inputs: [
      { signal: 'c_b_ned', unit: '1', frame: 'NED->BODY' },
      { signal: 'omega_b', unit: 'rad/s', frame: 'BODY' },
      { signal: 'flex_state', unit: 'm*sqrt(kg),m*sqrt(kg)/s', frame: 'MODAL' },
    ],
    outputs: [{ signal: 'imu_meas', unit: 'rad,rad/s', frame: 'BODY' }],
  },
  {
    id: 'gnc_scheduled_notch',
    description: tr('Gains programmés C² (pas de tir -> vol) + filtre coupe-bande biquad', 'C² scheduled gains (pad -> flight) + biquad notch filter'),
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
    description: tr('Actionneur électromécanique ordre 5 (Farì 2023) avec courant i_q exponentiel exact', '5th-order electromechanical actuator (Farì 2023) with exact exponential i_q current'),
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
    description: tr('Table moteur 0D/1D, poussée orientée, follower force et couplage inertiel Tail-Wags-Dog', '0D/1D engine table, oriented thrust, follower force and Tail-Wags-Dog inertial coupling'),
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
    description: tr('Équations 6-DOF + Orr couplé (ballottement AIAA 2021/Miles + flexion 3D + Jet Damping)', '6-DOF equations + coupled Orr (AIAA 2021/Miles slosh + 3D bending + jet damping)'),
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
