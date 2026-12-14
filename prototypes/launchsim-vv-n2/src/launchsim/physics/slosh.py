"""Ballottement des ergols : AIAA JSR 2021 (correction SP-106) + cloisons de Miles."""
from __future__ import annotations

import math
from dataclasses import dataclass

XI_MODES = (1.841183781340659, 5.331442773525033, 8.536316366346285, 11.705995679164502)


@dataclass(frozen=True)
class SloshModeParams:
    mode: int
    omega_rad_s: float
    mass_kg: float
    pendulum_length_m: float
    height_from_bottom_aiaa2021_m: float
    height_from_bottom_sp106_spring_m: float
    zeta_miles: float


def compute_cylindrical_slosh_mode(
    radius_m: float,
    fill_height_m: float,
    liquid_mass_kg: float,
    a_axial_m_s2: float,
    mode: int = 1,
    baffle_width_m: float = 0.0,
    baffle_depth_m: float = 0.1,
    wave_amp_m: float = 0.05,
) -> SloshModeParams:
    """Calcule les paramètres d'un mode antisymétrique en réservoir cylindrique."""
    xi = XI_MODES[mode - 1]
    h_over_r = max(fill_height_m / radius_m, 1e-4)
    th_full = math.tanh(xi * h_over_r)
    th_half = math.tanh(0.5 * xi * h_over_r)

    omega = math.sqrt(max(a_axial_m_s2, 0.1) * xi / radius_m * th_full)
    l_pend = radius_m / (xi * th_full)
    m_n = liquid_mass_kg * (2.0 * radius_m / (xi * (xi * xi - 1.0) * max(fill_height_m, 1e-4))) * th_full

    # AIAA JSR 2021 (DOI 10.2514/1.A35098) : valide jusqu'aux faibles remplissages h/R < 2.24
    h_aiaa = fill_height_m - (radius_m / xi) * th_half
    # Formule historique NASA SP-106 masse-ressort (diverge sous h/R = 2.24)
    h_sp106_spring = fill_height_m - (2.0 * radius_m / xi) * th_half

    # Amortissement des cloisons annulaires (J. W. Miles, 1958)
    if baffle_width_m > 0.0:
        w_r = baffle_width_m / radius_m
        alpha = w_r * (2.0 - w_r)
        zeta = 2.83 * math.exp(-4.60 * (baffle_depth_m / radius_m)) * (alpha**1.5) * math.sqrt(
            max(wave_amp_m, 1e-5) / radius_m
        )
    else:
        zeta = 0.002

    return SloshModeParams(
        mode=mode,
        omega_rad_s=omega,
        mass_kg=m_n,
        pendulum_length_m=l_pend,
        height_from_bottom_aiaa2021_m=h_aiaa,
        height_from_bottom_sp106_spring_m=h_sp106_spring,
        zeta_miles=zeta,
    )
