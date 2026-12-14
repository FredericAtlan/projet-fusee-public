"""Constantes WGS-84, conversions ECI/ECEF/NED, gravité J2, quaternions et Jet Damping."""
from __future__ import annotations

import math

import numpy as np

WGS84_RE = 6_378_137.0           # Demi-grand axe équatorial [m]
WGS84_F = 1.0 / 298.257223563    # Aplatissement [-]
WGS84_RP = WGS84_RE * (1.0 - WGS84_F)  # Demi-petit axe polaire [m]
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)   # Première excentricité au carré [-]
WGS84_MU = 3.986004418e14        # GM terrestre [m^3/s^2]
WGS84_OMEGA_E = 7.292115e-5      # Rotation sidérale [rad/s]
WGS84_J2 = 1.08263e-3            # Harmonique zonale J2 [-]
OMEGA_EARTH_ECI = np.array([0.0, 0.0, WGS84_OMEGA_E], dtype=float)


def gravity_j2_eci(r_eci: np.ndarray) -> np.ndarray:
    """Accélération gravitationnelle ECI incluant J2 (NASA/TM-2015-218675 Vol. II)."""
    x, y, z = float(r_eci[0]), float(r_eci[1]), float(r_eci[2])
    r2 = x * x + y * y + z * z
    r = math.sqrt(r2)
    factor = -WGS84_MU / (r2 * r)
    j2 = 1.5 * WGS84_J2 * (WGS84_RE * WGS84_RE) / (r2 * r2)
    z2 = z * z
    return np.array(
        [
            factor * x * (1.0 - j2 * (5.0 * z2 - r2)),
            factor * y * (1.0 - j2 * (5.0 * z2 - r2)),
            factor * z * (1.0 - j2 * (5.0 * z2 - 3.0 * r2)),
        ],
        dtype=float,
    )


def geodetic_to_ecef(lat_rad: float, lon_rad: float, alt_m: float) -> np.ndarray:
    """Convertit (latitude géodésique, longitude, altitude ellipsoïdale) -> r_ECEF [m]."""
    sin_lat = math.sin(lat_rad)
    cos_lat = math.cos(lat_rad)
    n_rad = WGS84_RE / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    x = (n_rad + alt_m) * cos_lat * math.cos(lon_rad)
    y = (n_rad + alt_m) * cos_lat * math.sin(lon_rad)
    z = (n_rad * (1.0 - WGS84_E2) + alt_m) * sin_lat
    return np.array([x, y, z], dtype=float)


def ecef_to_geodetic(r_ecef: np.ndarray) -> tuple[float, float, float]:
    """Convertit r_ECEF [m] -> (lat_rad, lon_rad, alt_m) par itération de Bowring (< 1e-9 m)."""
    x, y, z = float(r_ecef[0]), float(r_ecef[1]), float(r_ecef[2])
    lon = math.atan2(y, x)
    p = math.hypot(x, y)
    if p < 1e-10:
        lat = math.copysign(0.5 * math.pi, z)
        alt = abs(z) - WGS84_RP
        return lat, lon, alt

    lat = math.atan2(z, p * (1.0 - WGS84_E2))
    for _ in range(8):
        sin_lat = math.sin(lat)
        n_rad = WGS84_RE / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        lat_next = math.atan2(z + WGS84_E2 * n_rad * sin_lat, p)
        if abs(lat_next - lat) < 1e-14:
            lat = lat_next
            break
        lat = lat_next

    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    n_rad = WGS84_RE / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    alt = p / cos_lat - n_rad if abs(cos_lat) > 1e-6 else abs(z) / abs(sin_lat) - n_rad * (1.0 - WGS84_E2)
    return lat, lon, alt


def dcm_eci_to_ecef(t_s: float, omega_e: float = WGS84_OMEGA_E) -> np.ndarray:
    """Matrice C_{ECEF/ECI}(t) de rotation autour de Z."""
    th = omega_e * t_s
    c, s = math.cos(th), math.sin(th)
    return np.array([[c, s, 0.0], [-s, c, 0.0], [0.0, 0.0, 1.0]], dtype=float)


def dcm_ecef_to_ned(lat_rad: float, lon_rad: float) -> np.ndarray:
    """Matrice C_{NED/ECEF} : projette un vecteur ECEF en local Nord-Est-Bas."""
    sl, cl = math.sin(lat_rad), math.cos(lat_rad)
    sp, cp = math.sin(lon_rad), math.cos(lon_rad)
    return np.array(
        [
            [-sl * cp, -sl * sp, cl],
            [-sp, cp, 0.0],
            [-cl * cp, -cl * sp, -sl],
        ],
        dtype=float,
    )


def quat_to_dcm(q: np.ndarray) -> np.ndarray:
    """Convertit quaternion unitaire q=[w,x,y,z] (ECI->Body) en DCM C_{B/I} (Shuster 1993)."""
    w, x, y, z = q / np.linalg.norm(q)
    return np.array(
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y)],
            [2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x)],
            [2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y)],
        ],
        dtype=float,
    )


def dcm_to_quat(c: np.ndarray) -> np.ndarray:
    """Convertit une DCM C_{B/I} en quaternion unitaire q=[w,x,y,z] (méthode de Shepperd)."""
    tr = float(np.trace(c))
    if tr > 0.0:
        s = 2.0 * math.sqrt(tr + 1.0)
        w = 0.25 * s
        x = (c[1, 2] - c[2, 1]) / s
        y = (c[2, 0] - c[0, 2]) / s
        z = (c[0, 1] - c[1, 0]) / s
    elif c[0, 0] > c[1, 1] and c[0, 0] > c[2, 2]:
        s = 2.0 * math.sqrt(1.0 + c[0, 0] - c[1, 1] - c[2, 2])
        w = (c[1, 2] - c[2, 1]) / s
        x = 0.25 * s
        y = (c[0, 1] + c[1, 0]) / s
        z = (c[2, 0] + c[0, 2]) / s
    elif c[1, 1] > c[2, 2]:
        s = 2.0 * math.sqrt(1.0 + c[1, 1] - c[0, 0] - c[2, 2])
        w = (c[2, 0] - c[0, 2]) / s
        x = (c[0, 1] + c[1, 0]) / s
        y = 0.25 * s
        z = (c[1, 2] + c[2, 1]) / s
    else:
        s = 2.0 * math.sqrt(1.0 + c[2, 2] - c[0, 0] - c[1, 1])
        w = (c[0, 1] - c[1, 0]) / s
        x = (c[2, 0] + c[0, 2]) / s
        y = (c[1, 2] + c[2, 1]) / s
        z = 0.25 * s
    q = np.array([w, x, y, z], dtype=float)
    return q / np.linalg.norm(q)


def dcm_b_ned_to_euler_zyx(c_b_ned: np.ndarray) -> tuple[float, float, float]:
    """Extrait les angles d'Euler 3-2-1 (phi_roll, theta_pitch, psi_yaw) [rad] depuis C_{B/NED}."""
    s_th = float(np.clip(-c_b_ned[0, 2], -1.0, 1.0))
    theta = math.asin(s_th)
    if abs(abs(s_th) - 1.0) < 1e-10:
        phi = 0.0
        psi = math.atan2(-c_b_ned[1, 0], c_b_ned[1, 1])
    else:
        phi = math.atan2(c_b_ned[1, 2], c_b_ned[2, 2])
        psi = math.atan2(c_b_ned[0, 1], c_b_ned[0, 0])
    return phi, theta, psi


def quat_derivative(q: np.ndarray, omega_body: np.ndarray) -> np.ndarray:
    """Dérivée cinématique du quaternion scalaire-premier q = [w, x, y, z] (Shuster 1993)."""
    w, x, y, z = q
    p, q_r, r = omega_body
    return 0.5 * np.array(
        [
            -x * p - y * q_r - z * r,
            w * p + y * r - z * q_r,
            w * q_r - x * r + z * p,
            w * r + x * q_r - y * p,
        ],
        dtype=float,
    )


def quat_step_exact(q: np.ndarray, omega_body: np.ndarray, dt: float) -> np.ndarray:
    """Propagation géométrique sur S^3 à vitesse angulaire constante sur dt (Andrle & Crassidis 2013)."""
    w_norm = float(np.linalg.norm(omega_body))
    if w_norm < 1e-15:
        return q / np.linalg.norm(q)
    half_angle = 0.5 * w_norm * dt
    axis = omega_body / w_norm
    dq = np.array([math.cos(half_angle), *(axis * math.sin(half_angle))], dtype=float)
    w1, x1, y1, z1 = q
    w2, x2, y2, z2 = dq
    q_next = np.array(
        [
            w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
            w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
            w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
            w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        ],
        dtype=float,
    )
    return q_next / np.linalg.norm(q_next)


def jet_damping_torque_pitch_yaw(
    omega_body: np.ndarray,
    mdot_eject: float,
    l_exit: float,
    r_exit: float,
    i_dot_transverse: float,
) -> np.ndarray:
    """Couple combiné d'inertie variable et de Jet Damping (Eke NASA/CR-208246).

    Convention :
    - mdot_eject > 0 : débit massique éjecté (= -dm_f/dt).
    - i_dot_transverse < 0 : dérivée temporelle de l'inertie transverse I_xx = I_yy.
    - Axe z (roulis) = 0 : pas d'artefact en dJ/dt (van der Ha & Janssens, JGCD 2005).
    """
    coeff = -(i_dot_transverse + mdot_eject * (l_exit**2 + 0.25 * r_exit**2))
    return np.array([coeff * omega_body[0], coeff * omega_body[1], 0.0], dtype=float)
