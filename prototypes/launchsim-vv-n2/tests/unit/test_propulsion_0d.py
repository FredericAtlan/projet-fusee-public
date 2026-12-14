"""Validation du transitoire 0D/1D (Seymour et al.), décollement Schmucker–Stark et side-loads."""
from __future__ import annotations

from pathlib import Path

import numpy as np

from launchsim.contracts import EngineThermoTable
from launchsim.physics.propulsion_0d import (
    LiquidEngine0DModel,
    NozzleGeometry,
    separation_pressure_ratio,
    solve_supersonic_mach,
)

TABLE_PATH = Path(__file__).resolve().parents[2] / "data" / "manual" / "engine_tables.json"


def _trapezoid(y: np.ndarray, x: np.ndarray) -> float:
    """Compatibilité NumPy 1.x et NumPy >= 2.4 sans évaluer np.trapz à l'import."""
    fn = getattr(np, "trapezoid", None)
    if fn is None:
        fn = getattr(np, "trapz")
    return float(fn(y, x))


def test_schmucker_bounds_stark_envelope() -> None:
    """Pour M >= 2.4, Schmucker constitue la borne haute et Stark la borne basse."""
    mach = np.linspace(2.4, 4.2, 20)
    p_sch = separation_pressure_ratio(mach, pc_pa=60e5, p_amb=101_325.0, criterion="schmucker")
    p_stk = separation_pressure_ratio(mach, pc_pa=60e5, p_amb=101_325.0, criterion="stark")
    assert np.all(p_sch > p_stk)


def test_supersonic_area_mach_inversion() -> None:
    """Vérifie la précision de l'inversion Newton-Raphson de la relation Aire-Mach."""
    gamma = 1.15
    noz = NozzleGeometry(expansion_ratio=16.0)
    mach = solve_supersonic_mach(noz.area_ratio, gamma)
    g1, gm1 = gamma + 1.0, gamma - 1.0
    exp_p = g1 / (2.0 * gm1)
    recomputed = (1.0 / mach) * ((2.0 / g1) * (1.0 + 0.5 * gm1 * mach**2)) ** exp_p
    assert np.max(np.abs(recomputed - noz.area_ratio)) < 1e-8


def test_radau_startup_transient_physics_and_mass_conservation() -> None:
    """Vérifie la convergence Radau, la montée en pression, x_sep et la conservation de masse."""
    thermo = EngineThermoTable.from_json(TABLE_PATH)
    model = LiquidEngine0DModel(thermo=thermo)
    res = model.simulate_startup(t_span=(0.0, 3.0), dt_out=0.01, method="Radau")

    assert res["pc_pa"][0] < 1.1e5
    assert res["pc_pa"][-1] > 40e5
    assert res["thrust_n"][-1] > 120e3

    assert res["x_sep_m"][0] == 0.0
    assert res["x_sep_m"][-1] > res["x_sep_m"][10]
    assert np.all(res["x_sep_stark_m"] >= res["x_sep_schmucker_m"] - 1e-9)

    assert np.max(np.abs(res["side_load_n"])) > 100.0

    t = res["t"]
    mdot_in = np.maximum(res["mdot_ox"], 0.0) + np.maximum(res["mdot_fuel"], 0.0)
    mass_integrated = _trapezoid(mdot_in - res["mdot_noz"], t)
    mass_delta_cv = float((res["rho_c"][-1] - res["rho_c"][0]) * model.params.v_chamber)
    total_throughput = _trapezoid(mdot_in, t)
    assert abs(mass_integrated - mass_delta_cv) / max(total_throughput, 1.0) < 1e-3


def test_c2_smoothing_keeps_radau_fast() -> None:
    """Vérifie que l'interpolation C^2 (RectBivariateSpline) garde Radau sous 3000 evals RHS."""
    thermo = EngineThermoTable.from_json(TABLE_PATH)
    model = LiquidEngine0DModel(thermo=thermo)
    res = model.simulate_startup(t_span=(0.0, 3.0), dt_out=0.01, method="Radau")
    assert int(res["nfev"][0]) < 3000
