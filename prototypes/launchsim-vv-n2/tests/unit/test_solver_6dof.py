"""Validation du noyau 6-DOF WGS-84 : US76, géodésie, Tsiolkovski et Coriolis."""
from __future__ import annotations

import math

import numpy as np

from launchsim.core.atmosphere import DrydenLateralTurbulence, gust_1_minus_cos, us76_atmosphere
from launchsim.core.solver import (
    SixDOFPropagator,
    Vehicle6DOFConfig,
    run_falling_sphere_wgs84_coriolis,
)
from launchsim.core.wgs84 import ecef_to_geodetic, geodetic_to_ecef


def test_wgs84_geodetic_ecef_roundtrip_submillimeter() -> None:
    """Vérifie l'aller-retour géodésique <-> ECEF à < 1e-7 m sur plusieurs latitudes/altitudes."""
    cases = [
        (0.0, 0.0, 0.0),
        (5.236, -52.768, 15.0),
        (28.572, -80.649, 100.0),
        (89.9, 120.0, 50_000.0),
    ]
    for lat_d, lon_d, alt in cases:
        r = geodetic_to_ecef(math.radians(lat_d), math.radians(lon_d), alt)
        lat2, lon2, alt2 = ecef_to_geodetic(r)
        assert abs(math.degrees(lat2) - lat_d) < 1e-10
        assert abs(math.degrees(lon2) - lon_d) < 1e-10
        assert abs(alt2 - alt) < 1e-7


def test_us76_atmosphere_standard_anchors() -> None:
    """Vérifie les points d'ancrage officiels US76/ICAO (0 km et tropopause 11 km)."""
    a0 = us76_atmosphere(0.0, prefer_ambiance=False)
    assert math.isclose(a0.temperature_k, 288.15, rel_tol=1e-9)
    assert math.isclose(a0.pressure_pa, 101_325.0, rel_tol=1e-9)
    assert math.isclose(a0.density_kg_m3, 1.2250, rel_tol=1e-4)

    a11 = us76_atmosphere(11_019.0, prefer_ambiance=False)
    assert abs(a11.temperature_k - 216.65) < 0.05
    assert abs(a11.pressure_pa - 22_632.0) / 22_632.0 < 1e-3


def test_dryden_madden_variance_and_1minuscos_gust() -> None:
    """Vérifie le pic 1-cosinus et la variance spectrale du filtre Dryden normalisé par sqrt(pi/dt)."""
    assert math.isclose(gust_1_minus_cos(50.0, 14.0, 100.0), 14.0, rel_tol=1e-12)
    assert gust_1_minus_cos(0.0, 14.0, 100.0) == 0.0

    sigma_target = 3.0
    filt = DrydenLateralTurbulence(sigma_m_s=sigma_target, scale_length_m=150.0, seed=7)
    samples = np.array([filt.step(v_air_m_s=150.0, dt=0.01) for _ in range(25_000)])
    est_sigma = float(np.std(samples[1000:]))
    assert 0.75 * sigma_target < est_sigma < 1.25 * sigma_target


def test_falling_sphere_wgs84_coriolis_eastward_deflection() -> None:
    """Une sphère lâchée de 9 144 m à l'équateur dévie vers l'Est (~1,8 m en 20 s par Coriolis)."""
    res = run_falling_sphere_wgs84_coriolis(t_span=(0.0, 20.0), dt_out=0.5, lat_deg=0.0, alt_0_m=9_144.0)
    assert res["alt_m"][-1] < res["alt_m"][0] - 1_500.0
    east_shift_m = math.radians(float(res["lon_deg"][-1])) * 6_378_137.0
    assert 1.5 < east_shift_m < 2.1
    assert float(res["max_q_norm_err"][0]) < 1e-12


def test_tsiolkovski_exact_vacuum_zero_g_and_quaternion_norm() -> None:
    """Vérifie le delta-v exact de Tsiolkovski dans le vide sans gravité via le propagateur 6-DOF."""
    isp = 310.0
    g0 = 9.80665
    ve = isp * g0
    mdot = 80.0
    m0 = 18_000.0
    t_burn = 40.0
    mf_exact = m0 - mdot * t_burn
    dv_exact = ve * math.log(m0 / mf_exact)

    cfg = Vehicle6DOFConfig(
        mass_0=m0,
        mass_dry=2_000.0,
        enable_j2=False,
        enable_earth_rotation=False,
        enable_atmosphere=False,
        enable_jet_damping=False,
    )
    y0 = np.array([1e12, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, m0], dtype=float)
    prop = SixDOFPropagator(cfg, thrust_fn=lambda _t, _pa, _m: (mdot * ve, mdot))
    res = prop.propagate(y0, t_eval=np.linspace(0.0, t_burn, 41), method="DOP853", rtol=1e-11, atol=1e-13)

    dv_sim = float(np.linalg.norm(res["v_eci"][-1]))
    assert abs(dv_sim - dv_exact) / dv_exact < 1e-7
    assert abs(float(res["mass"][-1]) - mf_exact) < 1e-9
    assert float(res["max_q_norm_err"][0]) < 1e-13
