"""Aérodynamique grand angle 0-180° de Jorgensen (NASA TR R-474) + sillage tour."""
from __future__ import annotations

import math


def jorgensen_normal_and_moment(
    alpha_rad: float,
    area_ref: float,
    area_base: float,
    area_planform: float,
    volume: float,
    length: float,
    x_ref_len: float,
    x_moment_center: float,
    x_planform_centroid: float,
    c_dn: float = 1.2,
    eta_finite_cyl: float = 0.72,
) -> tuple[float, float, float]:
    """Calcule (C_N, C_m, x_ac) de 0° à 180° selon Jorgensen (NASA TR R-474, 1977)."""
    alpha = abs(alpha_rad)
    alpha_p = alpha if alpha <= 0.5 * math.pi else math.pi - alpha
    sign_pot = 1.0 if alpha <= 0.5 * math.pi else -1.0

    pot_term = math.sin(2.0 * alpha_p) * math.cos(0.5 * alpha_p)
    visc_term = eta_finite_cyl * c_dn * (area_planform / area_ref) * (math.sin(alpha_p) ** 2)

    c_n = (area_base / area_ref) * pot_term + visc_term
    c_m = (
        sign_pot * ((volume - area_base * (length - x_moment_center)) / (area_ref * x_ref_len)) * pot_term
        + visc_term * ((x_moment_center - x_planform_centroid) / x_ref_len)
    )
    x_ac = x_moment_center - (c_m / c_n) * x_ref_len if abs(c_n) > 1e-8 else x_planform_centroid
    return c_n, c_m, x_ac
