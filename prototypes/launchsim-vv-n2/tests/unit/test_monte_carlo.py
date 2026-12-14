"""Validation du pipeline Monte Carlo LHS (f1 ± 20 %, vent signé 360°, tous pôles non nuls)."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from launchsim.analysis.monte_carlo import (
    MissionLimits,
    SampleInput,
    _eval_pad_tower_clearance,
    export_campaign_artifacts,
    generate_lhs_samples,
    run_monte_carlo_campaign,
)
from launchsim.contracts import TVCGainsContract

ROOT_DIR = Path(__file__).resolve().parents[2]


def test_lhs_reproducibility_and_bounds() -> None:
    """Vérifie la reproductibilité exacte et le respect des bornes physiques LHS."""
    s1 = generate_lhs_samples(n_samples=16, seed=123)
    s2 = generate_lhs_samples(n_samples=16, seed=123)
    assert s1 == s2
    assert all(2.25 <= s.miles_prefactor <= 4.50 for s in s1)
    assert all(0.0 <= s.sep_blend <= 1.0 for s in s1)
    assert all(0.0 <= s.pin_jitter_ms <= 35.0 for s in s1)
    assert all(0.80 <= s.freq_mode1_scale <= 1.20 for s in s1)
    assert all(0.0 <= s.wind_azimuth_rad <= 2.0 * math.pi for s in s1)


def test_wind_toward_tower_reduces_clearance() -> None:
    """Un vent soufflant vers la tour (azimut 0) doit réduire la marge par rapport au vent opposé (pi)."""
    gains = TVCGainsContract.from_json(ROOT_DIR / "data/generated/tvc_gains.json")
    limits = MissionLimits()
    t_pad = np.linspace(0.0, 6.0, 301)

    s_toward = SampleInput(0, 12.0, 0.0, 10.0, 1.0, 0.05, 0.5, 2.83, 10.0, 1.0, 1.0, 1.0)
    s_away = SampleInput(1, 12.0, math.pi, 10.0, 1.0, 0.05, 0.5, 2.83, 10.0, 1.0, 1.0, 1.0)

    # Gains v6 (PD seul, mêmes gains qu'à Max-Q) : le vent vers la tour coûte plus d'un mètre de marge.
    from dataclasses import replace
    g_v6 = replace(gains, pad=None)
    clr_toward, _, _, _ = _eval_pad_tower_clearance(s_toward, limits, g_v6, t_pad)
    clr_away, _, _, _ = _eval_pad_tower_clearance(s_away, limits, g_v6, t_pad)
    assert clr_toward < clr_away - 1.0
    # Socle N2, gains par phase (PD + dérive) : le vent vers la tour coûte toujours de la marge, mais la
    # consigne d'inclinaison en rattrape une partie (perte < 1 m, marge > 2 m).
    n2_toward, _, _, _ = _eval_pad_tower_clearance(s_toward, limits, gains, t_pad)
    n2_away, _, _, _ = _eval_pad_tower_clearance(s_away, limits, gains, t_pad)
    assert n2_toward < n2_away
    assert n2_toward > clr_toward and n2_toward > 2.0


def test_monte_carlo_small_campaign_and_artifacts(tmp_path: Path) -> None:
    """Exécute une mini-campagne (N=6) vérifiant tous les pôles non nuls et l'export JSON/CSV/PNG."""
    camp = run_monte_carlo_campaign(
        n_samples=6,
        seed=2026,
        engine_table_path=ROOT_DIR / "data/manual/engine_tables.json",
        gains_path=ROOT_DIR / "data/generated/tvc_gains.json",
    )
    metrics = camp["summary"]["metrics"]
    assert camp["summary"]["n_samples"] == 6
    assert metrics["worst_closed_loop_pole_re"]["max"] < 0.0
    assert metrics["worst_oscillatory_pole_re"]["max"] < 0.0
    # Le pire pôle global (tous |λ|>1e-3) doit être >= au pire pôle oscillatoire
    assert metrics["worst_closed_loop_pole_re"]["max"] >= metrics["worst_oscillatory_pole_re"]["max"] - 1e-9
    assert metrics["min_tower_clearance_m"]["min"] > 0.0

    files = export_campaign_artifacts(camp, out_dir=tmp_path)
    assert files["json"].exists()
    assert files["csv"].exists()
    assert files["figure"].exists() and files["figure"].stat().st_size > 10_000
