"""Atmosphère standard US 1976 / ICAO 1993 (0-86 km), vent et turbulence de Dryden.

Références :
- U.S. Standard Atmosphere, 1976 (NASA TM-X-74335) / ICAO Doc 7488 (1993).
- Délègue optionnellement à `airinnova/ambiance` si le paquet est installé.
- MIL-F-8785C / M. M. Madden (NASA Langley, 2019, NTRS 20190000875) :
  normalisation exacte sqrt(pi / dt) du bruit blanc discret pour Dryden.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

try:
    from ambiance import Atmosphere as _AmbianceAtmosphere  # type: ignore
except ImportError:
    _AmbianceAtmosphere = None

G0 = 9.80665
R_AIR = 287.05287
GAMMA_AIR = 1.4
R_EARTH_STD = 6_356_766.0

# 7 couches géopotentielles exactes US 1976 / ICAO 1993 : (H_b [m], T_b [K], L_b [K/m], P_b [Pa])
_LAYERS = (
    (0.0, 288.15, -0.0065, 101_325.0),
    (11_000.0, 216.65, 0.0, 22_632.06397346291),
    (20_000.0, 216.65, 0.0010, 5_474.8886696777745),
    (32_000.0, 228.65, 0.0028, 868.0186847552279),
    (47_000.0, 270.65, 0.0, 110.90630555496608),
    (51_000.0, 270.65, -0.0028, 66.93887311868732),
    (71_000.0, 214.65, -0.0020, 3.956420428040732),
)


@dataclass(frozen=True)
class AtmosState:
    temperature_k: float
    pressure_pa: float
    density_kg_m3: float
    sound_speed_m_s: float
    dynamic_viscosity_pa_s: float


def us76_atmosphere(alt_geometric_m: float, prefer_ambiance: bool = True) -> AtmosState:
    """Calcule (T, P, rho, a, mu) de 0 à 86 km (décroissance exponentielle au-delà)."""
    h_geom = max(float(alt_geometric_m), 0.0)

    if prefer_ambiance and _AmbianceAtmosphere is not None and h_geom <= 81_000.0:
        atm = _AmbianceAtmosphere(h_geom)
        return AtmosState(
            temperature_k=float(atm.temperature[0]),
            pressure_pa=float(atm.pressure[0]),
            density_kg_m3=float(atm.density[0]),
            sound_speed_m_s=float(atm.speed_of_sound[0]),
            dynamic_viscosity_pa_s=float(atm.dynamic_viscosity[0]),
        )

    h_geop = (R_EARTH_STD * h_geom) / (R_EARTH_STD + h_geom)
    if h_geop > 84_852.0:
        # Prolongement exponentiel propre en haute atmosphère (thermosphère simplifiée)
        t_top = 186.946
        p_top = 0.37338
        h_scale = 6_000.0
        p = p_top * math.exp(-(h_geop - 84_852.0) / h_scale)
        rho = p / (R_AIR * t_top)
        a = math.sqrt(GAMMA_AIR * R_AIR * t_top)
        mu = 1.458e-6 * (t_top**1.5) / (t_top + 110.4)
        return AtmosState(t_top, p, rho, a, mu)

    layer = _LAYERS[0]
    for candidate in _LAYERS:
        if h_geop >= candidate[0]:
            layer = candidate
        else:
            break

    h_b, t_b, lapse, p_b = layer
    dh = h_geop - h_b
    if abs(lapse) < 1e-12:
        t = t_b
        p = p_b * math.exp(-G0 * dh / (R_AIR * t_b))
    else:
        t = t_b + lapse * dh
        p = p_b * (t / t_b) ** (-G0 / (R_AIR * lapse))

    rho = p / (R_AIR * t)
    a = math.sqrt(GAMMA_AIR * R_AIR * t)
    mu = 1.458e-6 * (t**1.5) / (t + 110.4)  # Loi de Sutherland
    return AtmosState(t, p, rho, a, mu)


def gust_1_minus_cos(s_m: float, w_peak_m_s: float, d_gust_m: float) -> float:
    """Rafale déterministe 1-cosinus MIL-F-8785C sur 0 <= s <= d_gust."""
    if s_m <= 0.0 or s_m >= d_gust_m or d_gust_m <= 0.0:
        return 0.0
    return 0.5 * w_peak_m_s * (1.0 - math.cos(2.0 * math.pi * s_m / d_gust_m))


class DrydenLateralTurbulence:
    """Filtre de turbulence latérale de Dryden discret normalisé par sqrt(pi / dt) (Madden 2019).

    H_v(s) = sigma * sqrt(L / (pi * V)) * (1 + sqrt(3) * tau * s) / (1 + tau * s)^2, tau = L / V.
    """

    def __init__(self, sigma_m_s: float = 2.0, scale_length_m: float = 200.0, seed: int = 42) -> None:
        self.sigma = sigma_m_s
        self.L = scale_length_m
        self.rng = np.random.default_rng(seed)
        self._z = np.zeros(2, dtype=float)

    def step(self, v_air_m_s: float, dt: float) -> float:
        """Avance d'un pas dt et retourne la rafale latérale instantanée [m/s]."""
        v_eff = max(float(v_air_m_s), 5.0)
        tau = self.L / v_eff
        # Normalisation spectrale exacte de Madden (NASA 2019) : u_k = N(0,1) * sqrt(pi / dt)
        u = float(self.rng.standard_normal()) * math.sqrt(math.pi / max(dt, 1e-6))
        gain = self.sigma * math.sqrt(self.L / (math.pi * v_eff))

        # Intégration RK2 sur la forme compagne de H_v(s)
        def _rhs(z: np.ndarray) -> np.ndarray:
            return np.array([z[1], (u - z[0] - 2.0 * tau * z[1]) / (tau * tau)], dtype=float)

        k1 = _rhs(self._z)
        k2 = _rhs(self._z + dt * k1)
        self._z = self._z + 0.5 * dt * (k1 + k2)
        return float(gain * (self._z[0] + math.sqrt(3.0) * tau * self._z[1]))
