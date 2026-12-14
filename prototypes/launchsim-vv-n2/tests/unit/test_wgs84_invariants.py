"""Invariants 6-DOF WGS-84 : gravité J2, quaternions S^3, Jet Damping et ascension générique."""
from __future__ import annotations

import numpy as np

from launchsim.core.solver import run_generic_vertical_ascent
from launchsim.core.wgs84 import (
    WGS84_J2,
    WGS84_MU,
    WGS84_RE,
    gravity_j2_eci,
    jet_damping_torque_pitch_yaw,
    quat_step_exact,
)


def test_wgs84_j2_equator_vs_pole() -> None:
    """Vérifie l'amplitude exacte de g_J2 à l'équateur et au pôle."""
    g_eq = gravity_j2_eci(np.array([WGS84_RE, 0.0, 0.0]))
    g_pole = gravity_j2_eci(np.array([0.0, 0.0, WGS84_RE]))
    g0 = WGS84_MU / WGS84_RE**2
    assert np.isclose(np.linalg.norm(g_eq), g0 * (1.0 + 1.5 * WGS84_J2), rtol=1e-12)
    assert np.isclose(np.linalg.norm(g_pole), g0 * (1.0 - 3.0 * WGS84_J2), rtol=1e-12)


def test_quaternion_unit_norm_preservation() -> None:
    """Maintient | ||q|| - 1 | < 1e-14 sur 50 s de rotation 3 axes."""
    q = np.array([1.0, 0.0, 0.0, 0.0])
    omega = np.array([0.12, -0.35, 0.08])
    for _ in range(10_000):
        q = quat_step_exact(q, omega, 0.005)
    assert abs(np.linalg.norm(q) - 1.0) < 1e-14


def test_jet_damping_stabilizing_and_zero_roll_artifact() -> None:
    """Vérifie le signe stabilisant d'Eke en tangage/lacet et l'absence d'artefact en roulis."""
    omega = np.array([0.2, -0.1, 1.5])
    mdot = 80.0
    i_dot = -mdot * (4.0**2)
    tau = jet_damping_torque_pitch_yaw(
        omega, mdot_eject=mdot, l_exit=7.0, r_exit=0.38, i_dot_transverse=i_dot
    )
    assert tau[0] < 0.0
    assert tau[1] > 0.0
    assert tau[2] == 0.0


def test_generic_vertical_ascent_smoke() -> None:
    """Vérifie l'ascension verticale 6-DOF du micro-lanceur générique sur 30 s."""
    res = run_generic_vertical_ascent(t_eval=np.linspace(0.0, 30.0, 61))
    assert 1_200.0 < res["alt_m"][-1] < 1_600.0
    assert res["mass"][-1] < res["mass"][0] - 2_000.0
    assert float(res["max_q_norm_err"][0]) < 1e-12
