"""Validation du ballottement AIAA JSR 2021 vs SP-106 et de Jorgensen 0-180°."""
from __future__ import annotations

import math

from launchsim.physics.aero_pad import jorgensen_normal_and_moment
from launchsim.physics.slosh import compute_cylindrical_slosh_mode


def test_slosh_aiaa2021_fixes_sp106_at_low_fill() -> None:
    """Sous h/R < 2.24, H1/R corrigé reste strictement positif et physiquement borné."""
    r = 0.8
    h = 0.4  # h/R = 0.5
    s = compute_cylindrical_slosh_mode(
        radius_m=r,
        fill_height_m=h,
        liquid_mass_kg=1200.0,
        a_axial_m_s2=15.0,
        baffle_width_m=0.08,
        baffle_depth_m=0.08,
        wave_amp_m=0.08,
    )
    assert 0.25 < (s.height_from_bottom_aiaa2021_m / r) < 0.30
    assert (s.height_from_bottom_sp106_spring_m / r) < 0.05  # Erreur SP-106 documentée
    assert 0.64 < (s.mass_kg / 1200.0) < 0.68
    assert 0.04 < s.zeta_miles < 0.055  # ~4.68 % pour w/R=d/R=eta/R=0.10


def test_jorgensen_crossflow_at_90_deg() -> None:
    """À alpha = 90° (vent traversier au sol), le terme potentiel s'annule et le crossflow domine."""
    c_n, _, x_ac = jorgensen_normal_and_moment(
        alpha_rad=0.5 * math.pi,
        area_ref=2.0,
        area_base=2.0,
        area_planform=30.0,
        volume=34.0,
        length=19.0,
        x_ref_len=1.6,
        x_moment_center=10.0,
        x_planform_centroid=9.5,
        c_dn=1.2,
        eta_finite_cyl=0.72,
    )
    assert math.isclose(c_n, 0.72 * 1.2 * (30.0 / 2.0), rel_tol=1e-9)
    assert math.isclose(x_ac, 9.5, rel_tol=1e-9)
