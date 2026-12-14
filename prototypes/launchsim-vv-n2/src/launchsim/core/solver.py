"""Propagateur 6-DOF complet WGS-84 à masse variable (trajectoires génériques et sphère Coriolis).

Vecteur d'état 6-DOF (14 états) :
  y = [r_eci(3), v_eci(3), q_b_eci(4), omega_b(3), mass(1)]
  - r_eci    : position géocentrique inertielle [m]
  - v_eci    : vitesse inertielle [m/s]
  - q_b_eci  : quaternion unitaire ECI -> Body [w, x, y, z] (Shuster 1993)
  - omega_b  : vitesse angulaire du corps dans le repère corps [rad/s]
  - mass     : masse instantanée du lanceur [kg]
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable

import numpy as np
from scipy.integrate import solve_ivp

from launchsim.core.atmosphere import us76_atmosphere
from launchsim.core.wgs84 import (
    OMEGA_EARTH_ECI,
    WGS84_OMEGA_E,
    dcm_b_ned_to_euler_zyx,
    dcm_ecef_to_ned,
    dcm_eci_to_ecef,
    dcm_to_quat,
    ecef_to_geodetic,
    geodetic_to_ecef,
    gravity_j2_eci,
    jet_damping_torque_pitch_yaw,
    quat_derivative,
    quat_to_dcm,
)


@dataclass
class Vehicle6DOFConfig:
    """Configuration d'un véhicule 6-DOF rigide à masse et inertie variables."""

    mass_0: float = 18_500.0
    mass_dry: float = 2_400.0
    i_0_body: np.ndarray = field(default_factory=lambda: np.array([1.2e4, 3.2e5, 3.2e5]))
    i_dry_body: np.ndarray = field(default_factory=lambda: np.array([2.5e3, 4.5e4, 4.5e4]))
    s_ref_m2: float = 2.01
    l_ref_m: float = 1.60
    cd_0: float = 0.35
    c_na: float = 3.2
    cm_q: float = -8.0
    x_cg_to_cp_m: float = -1.2     # < 0 => stable (CP derrière CG) ; > 0 => instable
    l_exit_m: float = 7.0          # Distance CG -> plan de sortie tuyère [m]
    r_exit_m: float = 0.33         # Rayon de sortie tuyère [m]
    enable_j2: bool = True
    enable_earth_rotation: bool = True
    enable_atmosphere: bool = True
    enable_jet_damping: bool = True
    # Socle N2 : "lineaire" (v6, C_N = c_na·α, CP fixe) ou "jorgensen" (effort normal 0–180° du véhicule)
    aero_model: str = "lineaire"
    aero_normal_fn: Callable[[float], tuple[float, float]] | None = None   # α_total -> (C_N, bras CP devant CG)
    cd_fn: Callable[[float], float] | None = None                          # Mach -> C_D axial à α = 0


def _inertia_and_dot(cfg: Vehicle6DOFConfig, mass: float, mdot_eject: float) -> tuple[np.ndarray, np.ndarray]:
    """Interpolation linéaire de l'inertie entre masse initiale et masse sèche + dérivée temporelle."""
    dm_tot = max(cfg.mass_0 - cfg.mass_dry, 1e-6)
    frac = float(np.clip((mass - cfg.mass_dry) / dm_tot, 0.0, 1.0))
    i_vec = cfg.i_dry_body + frac * (cfg.i_0_body - cfg.i_dry_body)
    if mdot_eject > 0.0 and mass > cfg.mass_dry:
        i_dot = -(mdot_eject / dm_tot) * (cfg.i_0_body - cfg.i_dry_body)
    else:
        i_dot = np.zeros(3, dtype=float)
    return i_vec, i_dot


def make_vertical_pad_state(
    lat_deg: float,
    lon_deg: float,
    alt_m: float,
    mass_0: float,
    azimuth_deg: float = 90.0,
    pitch_deg: float = 90.0,
    v_ned_0: np.ndarray | None = None,
    omega_b_0: np.ndarray | None = None,
    rotating_earth: bool = True,
) -> np.ndarray:
    """Initialise l'état 6-DOF (14 variables) au pas de tir WGS-84 (à t = 0, ECI == ECEF)."""
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    r_ecef = geodetic_to_ecef(lat, lon, alt_m)
    c_ned_ecef = dcm_ecef_to_ned(lat, lon)

    # Vitesse inertielle = V_rel_NED transformée en ECEF + Omega_E x r
    v_rel_ecef = c_ned_ecef.T @ (np.zeros(3) if v_ned_0 is None else np.asarray(v_ned_0, dtype=float))
    v_eci = v_rel_ecef + (np.cross(OMEGA_EARTH_ECI, r_ecef) if rotating_earth else np.zeros(3))

    # Orientation C_{B/NED} depuis (yaw=azimuth, pitch=pitch_deg, roll=0)
    psi = math.radians(azimuth_deg)
    th = math.radians(pitch_deg)
    cp, sp = math.cos(psi), math.sin(psi)
    ct, st = math.cos(th), math.sin(th)
    c_b_ned = np.array(
        [
            [ct * cp, ct * sp, -st],
            [-sp, cp, 0.0],
            [st * cp, st * sp, ct],
        ],
        dtype=float,
    )
    c_b_eci = c_b_ned @ c_ned_ecef
    q_b_eci = dcm_to_quat(c_b_eci)
    w_b = np.zeros(3) if omega_b_0 is None else np.asarray(omega_b_0, dtype=float)
    return np.concatenate([r_ecef, v_eci, q_b_eci, w_b, [mass_0]])


class SixDOFPropagator:
    """Propagateur 6-DOF WGS-84 (corps rigide masse variable + atmosphère + TVC + Jet Damping)."""

    def __init__(
        self,
        cfg: Vehicle6DOFConfig,
        thrust_fn: Callable[[float, float, float], tuple[float, float]] | None = None,
        tvc_fn: Callable[[float, np.ndarray, np.ndarray, np.ndarray], tuple[float, float]] | None = None,
        wind_ned_fn: Callable[[float, float], np.ndarray] | None = None,
        throttle_fn: Callable[[float, float], float] | None = None,
    ) -> None:
        self.cfg = cfg
        # thrust_fn(t, p_amb, mass) -> (thrust_N, mdot_eject_kg_s)
        self.thrust_fn = thrust_fn or (lambda _t, _pa, _m: (0.0, 0.0))
        # tvc_fn(t, c_b_ned, omega_b, v_ned) -> (beta_pitch_rad, beta_yaw_rad)
        self.tvc_fn = tvc_fn or (lambda _t, _c, _w, _v: (0.0, 0.0))
        # wind_ned_fn(t, alt_m) -> wind_ned [m/s]
        self.wind_ned_fn = wind_ned_fn or (lambda _t, _h: np.zeros(3))
        # throttle_fn(t, q_dyn) -> fraction de poussée et de débit (socle N2 : creux de poussée à Max-Q)
        self.throttle_fn = throttle_fn

    def rhs(self, t: float, y: np.ndarray) -> np.ndarray:
        cfg = self.cfg
        r_eci = y[0:3]
        v_eci = y[3:6]
        q_raw = y[6:10]
        q_norm = float(np.linalg.norm(q_raw))
        q = q_raw / max(q_norm, 1e-12)
        omega_b = y[10:13]
        mass = max(float(y[13]), cfg.mass_dry)

        # 1. Géodésie et repères
        omega_e = WGS84_OMEGA_E if cfg.enable_earth_rotation else 0.0
        c_ecef_eci = dcm_eci_to_ecef(t, omega_e)
        r_ecef = c_ecef_eci @ r_eci
        lat, lon, alt_m = ecef_to_geodetic(r_ecef)
        c_ned_ecef = dcm_ecef_to_ned(lat, lon)
        c_b_eci = quat_to_dcm(q)
        c_b_ned = c_b_eci @ c_ecef_eci.T @ c_ned_ecef.T

        # 2. Gravité ECI (WGS-84 J2 ou sphérique centrale)
        if cfg.enable_j2:
            g_eci = gravity_j2_eci(r_eci)
        else:
            r2 = float(np.dot(r_eci, r_eci))
            g_eci = -(3.986004418e14 / (r2 * math.sqrt(r2))) * r_eci

        # 3. Atmosphère et aérodynamique corps
        atm = us76_atmosphere(alt_m)
        v_rot_eci = np.cross(OMEGA_EARTH_ECI, r_eci) if cfg.enable_earth_rotation else np.zeros(3)
        v_rel_ecef = c_ecef_eci @ (v_eci - v_rot_eci)
        v_ned = c_ned_ecef @ v_rel_ecef
        w_ned = self.wind_ned_fn(t, alt_m)
        v_air_ned = v_ned - w_ned
        v_air_b = c_b_ned @ v_air_ned
        v_air_mag = float(np.linalg.norm(v_air_b))

        f_aero_b = np.zeros(3)
        m_aero_b = np.zeros(3)
        if cfg.enable_atmosphere and v_air_mag > 1e-3 and atm.density_kg_m3 > 1e-12:
            q_dyn = 0.5 * atm.density_kg_m3 * (v_air_mag**2)
            mach = v_air_mag / max(atm.sound_speed_m_s, 1.0)
            # Pic de traînée transsonique autour de M = 1 (Hoerner / DATCOM simplifié)
            cd_trans = 0.22 * math.exp(-((mach - 1.05) / 0.25) ** 2)
            cd = cfg.cd_0 + cd_trans

            u_b, v_b, w_b = v_air_b
            if cfg.aero_model == "jorgensen" and cfg.aero_normal_fn is not None:
                # Incidence totale α_t ∈ [0, π] (vent de travers au sol : α_t ≈ 90°) ; effort normal opposé à la
                # composante transverse de la vitesse air, appliqué au CP de Jorgensen ; axial ∝ cos α_t |cos α_t|.
                if cfg.cd_fn is not None:
                    cd = cfg.cd_fn(mach)
                v_cross = math.hypot(v_b, w_b)
                alpha_t = math.atan2(v_cross, u_b)
                c_n, arm_cp = cfg.aero_normal_fn(alpha_t)
                cos_a = u_b / v_air_mag
                f_x_aero = -q_dyn * cfg.s_ref_m2 * cd * cos_a * abs(cos_a)
                if v_cross > 1e-9:
                    f_n = q_dyn * cfg.s_ref_m2 * c_n
                    f_y_aero = -f_n * v_b / v_cross
                    f_z_aero = -f_n * w_b / v_cross
                else:
                    f_y_aero = f_z_aero = 0.0
                f_aero_b = np.array([f_x_aero, f_y_aero, f_z_aero])
                x_cp_rel = arm_cp   # > 0 : CP devant le CG
            else:
                alpha = math.atan2(w_b, max(abs(u_b), 1e-3))
                beta_slip = math.atan2(v_b, max(abs(u_b), 1e-3))
                f_drag = -q_dyn * cfg.s_ref_m2 * cd * (v_air_b / v_air_mag)
                f_y_aero = -q_dyn * cfg.s_ref_m2 * cfg.c_na * beta_slip
                f_z_aero = -q_dyn * cfg.s_ref_m2 * cfg.c_na * alpha
                f_aero_b = f_drag + np.array([0.0, f_y_aero, f_z_aero])
                x_cp_rel = cfg.x_cg_to_cp_m

            # Moments aérodynamiques (statique + amortissement tangage/lacet C_mq)
            m_damp_y = q_dyn * cfg.s_ref_m2 * cfg.l_ref_m * cfg.cm_q * (cfg.l_ref_m / (2.0 * v_air_mag)) * omega_b[1]
            m_damp_z = q_dyn * cfg.s_ref_m2 * cfg.l_ref_m * cfg.cm_q * (cfg.l_ref_m / (2.0 * v_air_mag)) * omega_b[2]
            m_aero_b = np.array(
                [
                    0.0,
                    -x_cp_rel * f_z_aero + m_damp_y,
                    x_cp_rel * f_y_aero + m_damp_z,
                ],
                dtype=float,
            )

        # 4. Propulsion & TVC
        thrust_n, mdot_eject = self.thrust_fn(t, atm.pressure_pa, mass)
        if self.throttle_fn is not None:
            frac_thr = self.throttle_fn(t, 0.5 * atm.density_kg_m3 * v_air_mag * v_air_mag)
            thrust_n, mdot_eject = thrust_n * frac_thr, mdot_eject * frac_thr
        if mass <= cfg.mass_dry + 1e-9:
            thrust_n, mdot_eject = 0.0, 0.0
        beta_p, beta_y = self.tvc_fn(t, c_b_ned, omega_b, v_ned)
        f_thrust_b = np.array(
            [
                thrust_n * math.cos(beta_p) * math.cos(beta_y),
                thrust_n * math.sin(beta_y),
                -thrust_n * math.sin(beta_p) * math.cos(beta_y),
            ],
            dtype=float,
        )
        m_tvc_b = np.array(
            [
                0.0,
                cfg.l_exit_m * f_thrust_b[2],
                -cfg.l_exit_m * f_thrust_b[1],
            ],
            dtype=float,
        )

        # 5. Translation ECI
        f_total_eci = c_b_eci.T @ (f_thrust_b + f_aero_b)
        a_eci = g_eci + f_total_eci / mass

        # 6. Rotation corps (Euler + Jet Damping d'Eke, sans artefact en roulis)
        i_vec, i_dot = _inertia_and_dot(cfg, mass, mdot_eject)
        m_jet_b = (
            jet_damping_torque_pitch_yaw(
                omega_body=np.array([omega_b[1], omega_b[2], omega_b[0]]),
                mdot_eject=mdot_eject,
                l_exit=cfg.l_exit_m,
                r_exit=cfg.r_exit_m,
                i_dot_transverse=float(i_dot[1]),
            )
            if cfg.enable_jet_damping and mdot_eject > 0.0
            else np.zeros(3)
        )
        # Remapping [pitch(y), yaw(z), roll(x)] -> repère corps [x(roll), y(pitch), z(yaw)]
        m_jet_body_xyz = np.array([m_jet_b[2], m_jet_b[0], m_jet_b[1]], dtype=float)
        m_total_b = m_tvc_b + m_aero_b + m_jet_body_xyz
        gyro = np.cross(omega_b, i_vec * omega_b)
        omega_dot = (m_total_b - gyro) / i_vec

        # 7. Cinématique quaternion (avec terme de Baumgarte doux de rappel vers ||q|| = 1)
        q_dot = quat_derivative(q_raw, omega_b) + 0.5 * (1.0 - q_norm) * q_raw
        dm_dt = -mdot_eject

        return np.concatenate([v_eci, a_eci, q_dot, omega_dot, [dm_dt]])

    def propagate(
        self,
        y0: np.ndarray,
        t_eval: np.ndarray,
        method: str = "DOP853",
        rtol: float = 1e-10,
        atol: float = 1e-12,
    ) -> dict[str, np.ndarray]:
        """Intègre la trajectoire 6-DOF et renvoie les grandeurs ECI/ECEF/NED/Euler."""
        sol = solve_ivp(
            self.rhs,
            max_step=0.5,
            t_span=(float(t_eval[0]), float(t_eval[-1])),
            y0=y0,
            method=method,
            t_eval=t_eval,
            rtol=rtol,
            atol=atol,
        )
        if not sol.success:
            raise RuntimeError(f"Échec solve_ivp({method}) : {sol.message}")

        n = sol.t.size
        alt_arr = np.zeros(n)
        lat_arr = np.zeros(n)
        lon_arr = np.zeros(n)
        v_ecef_arr = np.zeros((n, 3))
        v_ned_arr = np.zeros((n, 3))
        theta_deg_arr = np.zeros(n)
        q_norm_err = np.zeros(n)

        omega_e = WGS84_OMEGA_E if self.cfg.enable_earth_rotation else 0.0
        for i in range(n):
            t_i = float(sol.t[i])
            r_eci = sol.y[0:3, i]
            v_eci = sol.y[3:6, i]
            q_i = sol.y[6:10, i]
            q_norm_err[i] = abs(float(np.linalg.norm(q_i)) - 1.0)

            c_ecef_eci = dcm_eci_to_ecef(t_i, omega_e)
            r_ecef = c_ecef_eci @ r_eci
            lat, lon, alt = ecef_to_geodetic(r_ecef)
            c_ned_ecef = dcm_ecef_to_ned(lat, lon)

            v_rot_eci = np.cross(OMEGA_EARTH_ECI, r_eci) if self.cfg.enable_earth_rotation else np.zeros(3)
            v_ecef = c_ecef_eci @ (v_eci - v_rot_eci)
            v_ned = c_ned_ecef @ v_ecef

            c_b_eci = quat_to_dcm(q_i)
            c_b_ned = c_b_eci @ c_ecef_eci.T @ c_ned_ecef.T
            _, theta_rad, _ = dcm_b_ned_to_euler_zyx(c_b_ned)

            alt_arr[i] = alt
            lat_arr[i] = math.degrees(lat)
            lon_arr[i] = math.degrees(lon)
            v_ecef_arr[i] = v_ecef
            v_ned_arr[i] = v_ned
            theta_deg_arr[i] = math.degrees(theta_rad)

        return {
            "t": sol.t,
            "r_eci": sol.y[0:3].T,
            "v_eci": sol.y[3:6].T,
            "q_b_eci": sol.y[6:10].T,
            "omega_b": sol.y[10:13].T,
            "mass": sol.y[13],
            "alt_m": alt_arr,
            "lat_deg": lat_arr,
            "lon_deg": lon_arr,
            "v_ecef_m_s": v_ecef_arr,
            "v_ned_m_s": v_ned_arr,
            "theta_deg": theta_deg_arr,
            "max_q_norm_err": np.array([float(np.max(q_norm_err))]),
        }


def run_falling_sphere_wgs84_coriolis(
    t_span: tuple[float, float] = (0.0, 30.0),
    dt_out: float = 0.5,
    lat_deg: float = 0.0,
    alt_0_m: float = 9_144.0,  # 30 000 ft (NASA/TM-2015-218675 Atmos Case 04)
) -> dict[str, np.ndarray]:
    """Sphère en chute libre avec traînée sur Terre ellipsoïdale WGS-84 tournante (proche Cas NASA #06)."""
    cfg = Vehicle6DOFConfig(
        mass_0=14.5939,   # 1 slug
        mass_dry=14.5939,
        # Inertie du site NESC Academy : 3,6 slug·ft² = 4,881 kg·m² (l'ancienne valeur 0,0488 était 100 fois trop faible ; sans effet sur la translation)
        i_0_body=np.array([4.881, 4.881, 4.881]),
        i_dry_body=np.array([4.881, 4.881, 4.881]),
        s_ref_m2=0.01824, # sphère diam. 6 in
        cd_0=0.10,
        c_na=0.0,
        cm_q=0.0,
        enable_j2=True,
        enable_earth_rotation=True,
        enable_atmosphere=True,
        enable_jet_damping=False,
    )
    y0 = make_vertical_pad_state(lat_deg=lat_deg, lon_deg=0.0, alt_m=alt_0_m, mass_0=cfg.mass_0)
    t_eval = np.arange(t_span[0], t_span[1] + 0.5 * dt_out, dt_out)
    return SixDOFPropagator(cfg).propagate(y0, t_eval=t_eval)


def run_generic_vertical_ascent(t_eval: np.ndarray) -> dict[str, np.ndarray]:
    """Ascension verticale 6-DOF du micro-lanceur générique (18,5 t, 260 kN vide, mono-étage).

    Ce runner NE modélise PAS le lanceur bi-étage (314 t + 99 t) du Cas 17 de NASA/TM-2015-218675.
    """
    cfg = Vehicle6DOFConfig(
        mass_0=18_500.0,
        mass_dry=2_400.0,
        enable_j2=True,
        enable_earth_rotation=True,
        enable_atmosphere=True,
        enable_jet_damping=True,
    )

    def _thrust(_t: float, p_amb: float, mass: float) -> tuple[float, float]:
        if mass <= cfg.mass_dry:
            return 0.0, 0.0
        # Poussée ~260 kN vide, A_e = 0.34 m^2, mdot = 78 kg/s
        return max(260_000.0 - p_amb * 0.34, 0.0), 78.0

    y0 = make_vertical_pad_state(
        lat_deg=28.5,
        lon_deg=-80.6,
        alt_m=0.0,
        mass_0=cfg.mass_0,
        azimuth_deg=90.0,
        pitch_deg=90.0,
    )
    return SixDOFPropagator(cfg, thrust_fn=_thrust).propagate(y0, t_eval=t_eval)


def make_attitude_hold_tvc(kp: float, kd: float, beta_max_rad: float = math.radians(6.0)):
    """Loi TVC simple du socle N2 : tenir l'axe du lanceur à la verticale locale (PD tangage et lacet).

    L'erreur est le produit vectoriel axe_corps × verticale, exprimé dans le repère corps ; le braquage est
    borné à ±beta_max (EMA v6 : butée ±8°, consigne ±6°).
    """
    up_ned = np.array([0.0, 0.0, -1.0])

    def tvc(_t: float, c_b_ned: np.ndarray, omega_b: np.ndarray, _v_ned: np.ndarray) -> tuple[float, float]:
        up_b = c_b_ned @ up_ned
        # composantes transverses de la verticale dans le repère corps : à corriger vers 0
        e_pitch = math.atan2(-up_b[2], up_b[0])   # verticale « sous » l'axe x corps -> cabrer
        e_yaw = math.atan2(up_b[1], up_b[0])
        b_p = float(np.clip(-(kp * e_pitch - kd * omega_b[1]), -beta_max_rad, beta_max_rad))
        b_y = float(np.clip(-(kp * e_yaw - kd * omega_b[2]), -beta_max_rad, beta_max_rad))
        return b_p, b_y

    return tvc


def make_direction_tracking_tvc(target_ned_fn, kp: float, kd: float, beta_max_rad: float = math.radians(6.0)):
    """Comme `make_attitude_hold_tvc`, mais l'axe du lanceur suit une direction cible NED variable :
    target_ned_fn(t, v_ned) -> vecteur unitaire NED (vers le haut au départ : (0, 0, −1))."""

    def tvc(t: float, c_b_ned: np.ndarray, omega_b: np.ndarray, v_ned: np.ndarray) -> tuple[float, float]:
        d_b = c_b_ned @ target_ned_fn(t, v_ned)
        e_pitch = math.atan2(-d_b[2], d_b[0])
        e_yaw = math.atan2(d_b[1], d_b[0])
        b_p = float(np.clip(-(kp * e_pitch - kd * omega_b[1]), -beta_max_rad, beta_max_rad))
        b_y = float(np.clip(-(kp * e_yaw - kd * omega_b[2]), -beta_max_rad, beta_max_rad))
        return b_p, b_y

    return tvc


@dataclass(frozen=True)
class GravityTurnProgram:
    """Programme de virage gravitaire (hypothèse de profil, réglable) :

    1. montée verticale jusqu'à `t_kick_s` ;
    2. bascule : l'axe s'incline linéairement vers l'azimut de tir jusqu'à `kick_deg` sous la verticale, en
       `kick_duration_s` ;
    3. tenue de cette inclinaison jusqu'à ce que la vitesse soit aussi inclinée ;
    4. virage gravitaire : l'axe suit la vitesse (incidence nulle visée), c'est la gravité qui courbe la
       trajectoire.
    """

    t_kick_s: float = 8.0
    kick_deg: float = 10.0
    kick_duration_s: float = 6.0
    azimuth_deg: float = 90.0
    # creux de poussée (hypothèse) : la poussée baisse linéairement de 100 % à `throttle_min` quand q passe de
    # q_bucket_start à q_limit ; None = plein régime tout le long
    q_limit_pa: float | None = None
    q_bucket_start_pa: float = 20_000.0
    throttle_min: float = 0.6
    t_bucket_end_s: float = 75.0    # au-delà, plein régime (sinon la trajectoire plate garderait q élevé)

    def throttle(self, t: float, q_dyn: float) -> float:
        if self.q_limit_pa is None or q_dyn <= self.q_bucket_start_pa or t > self.t_bucket_end_s:
            return 1.0
        frac = (q_dyn - self.q_bucket_start_pa) / max(self.q_limit_pa - self.q_bucket_start_pa, 1.0)
        return max(1.0 - frac * (1.0 - self.throttle_min), self.throttle_min)

    def target_ned(self, t: float, v_ned: np.ndarray) -> np.ndarray:
        az = math.radians(self.azimuth_deg)
        horiz = np.array([math.cos(az), math.sin(az), 0.0])
        up = np.array([0.0, 0.0, -1.0])
        if t <= self.t_kick_s:
            return up
        frac = min((t - self.t_kick_s) / max(self.kick_duration_s, 1e-6), 1.0)
        tilt = math.radians(self.kick_deg) * frac
        d_kick = math.cos(tilt) * up + math.sin(tilt) * horiz
        v = np.asarray(v_ned, dtype=float)
        nv = float(np.linalg.norm(v))
        if frac < 1.0 or nv < 1.0:
            return d_kick
        d_vel = v / nv
        # tenir la bascule tant que la vitesse est plus verticale que l'axe
        if float(np.dot(d_vel, up)) > math.cos(tilt):
            return d_kick
        return d_vel


# Profil de montée de référence du socle N2 (hypothèse) : bascule de 8° à 8 s, creux de poussée vers 30 kPa.
PROGRAMME_N2 = GravityTurnProgram(kick_deg=8.0, q_limit_pa=30_000.0)


def run_vertical_ascent_n2(
    t_eval: np.ndarray,
    spec=None,
    wind=None,
    tvc_gains: tuple[float, float] | None = (0.92, 0.67),
    aero_model: str = "jorgensen",
    rtol: float = 1e-8,
    atol: float = 1e-10,
    program: "GravityTurnProgram | None" = None,
) -> dict[str, np.ndarray]:
    """Ascension verticale du socle N2 : véhicule, poussée, aéro et vent tirés du fichier véhicule unique.

    - masse, inertie, géométrie : `VehicleSpec` (data/vehicle/generique.json) ;
    - poussée et débit : régime établi du modèle moteur 0D, F(p) = F_vide − p·A_e ;
    - aérodynamique : Jorgensen 0–180° (ou "lineaire", dérivée de Jorgensen à petite incidence) ;
    - vent : `WindField` (profil moyen + Dryden figé) ou aucun ;
    - TVC : maintien de la verticale (gains kp, kd) ou aucune (`tvc_gains=None`).
    """
    from launchsim.vehicle import load_default_vehicle

    spec = spec or load_default_vehicle()
    cfg = spec.to_6dof_config(aero_model=aero_model)
    eng = spec.engine_curves()

    def _thrust(_t: float, p_amb: float, mass: float) -> tuple[float, float]:
        if mass <= cfg.mass_dry:
            return 0.0, 0.0
        return eng.thrust_ss(p_amb), eng.mdot_ss_kg_s

    if tvc_gains is None:
        tvc = None
    elif program is None:
        tvc = make_attitude_hold_tvc(*tvc_gains)
    else:   # virage gravitaire : l'axe suit le programme (socle N2)
        tvc = make_direction_tracking_tvc(program.target_ned, *tvc_gains)
    y0 = make_vertical_pad_state(lat_deg=28.5, lon_deg=-80.6, alt_m=0.0, mass_0=cfg.mass_0,
                                 azimuth_deg=90.0, pitch_deg=90.0)
    prop = SixDOFPropagator(cfg, thrust_fn=_thrust, tvc_fn=tvc, wind_ned_fn=wind,
                            throttle_fn=program.throttle if program is not None else None)
    return prop.propagate(y0, t_eval=t_eval, rtol=rtol, atol=atol)


def find_maxq_point_n2(spec=None, t_end_s: float = 120.0, dt_s: float = 0.5, program=None) -> dict[str, float]:
    """Point de Max-Q de l'ascension N2 sans vent (temps, q, vitesse, altitude, pression, masse)."""
    from launchsim.vehicle import load_default_vehicle

    spec = spec or load_default_vehicle()
    t = np.arange(0.0, t_end_s + 0.5 * dt_s, dt_s)
    r = run_vertical_ascent_n2(t, spec=spec, wind=None, rtol=1e-7, atol=1e-9, program=program)
    v = np.linalg.norm(r["v_ned_m_s"], axis=1)
    atm = [us76_atmosphere(float(h)) for h in r["alt_m"]]
    q = np.array([0.5 * a.density_kg_m3 * vv * vv for a, vv in zip(atm, v)])
    i = int(np.argmax(q))
    thr = program.throttle(float(t[i]), float(q[i])) if program is not None else 1.0
    return {"t_s": float(t[i]), "q_pa": float(q[i]), "v_m_s": float(v[i]), "alt_m": float(r["alt_m"][i]),
            "p_amb_pa": float(atm[i].pressure_pa), "masse_kg": float(r["mass"][i]), "poussee_frac": thr,
            "profil": "virage gravitaire" if program is not None else "vertical"}
