"""Validation de la simplification N2 du pas de tir (raideurs de pénalité et lâcher à heure fixe)."""
from __future__ import annotations

import numpy as np

from launchsim.physics.pad_release import (
    HoldDownPadParams,
    PadHoldDownSystem,
    simulate_pad_liftoff_twang,
)


def test_pad_static_equilibrium_and_unilateral_liftoff() -> None:
    """Vérifie l'équilibre statique initial sur pinces et l'annulation des réactions après décollage."""
    p = HoldDownPadParams(dgs_cryo_preload_n=(0.0, 0.0, 0.0, 0.0))
    pad = PadHoldDownSystem(p)
    z_eq = -(p.mass_kg * 9.80665) / (p.n_posts * p.k_axial_post)
    r_eq = pad.compute_pad_reactions(0.0, z_eq, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
    assert abs(float(r_eq["f_z"]) - p.mass_kg * 9.80665) < 1e-6

    # Après libération (t > 2.0 s) et z_up > 0.5 m (ombilical arraché) : réactions strictement nulles
    r_air = pad.compute_pad_reactions(2.5, 0.8, 2.0, 0.05, 0.1, 0.01, 0.02, 0.01, 0.0)
    assert float(r_air["f_z"]) == 0.0
    assert float(r_air["f_y"]) == 0.0
    assert float(r_air["m_theta"]) == 0.0


def test_twang_buildup_and_clean_liftoff() -> None:
    """Vérifie la montée du twang avant lâcher à t=2.0 s puis le décollage positif sans re-contact."""
    res = simulate_pad_liftoff_twang(t_span=(0.0, 3.2), dt_out=0.002)
    t = res["t"]

    # Avant séparation : le lanceur reste retenu (|z_up| < 3 cm) mais accumule de la flexion twang
    pre = t < 1.99
    assert float(np.max(np.abs(res["z_up"][pre]))) < 0.03
    assert float(np.max(np.abs(res["eta_twang"][pre]))) > 1e-3

    # Après séparation à t=2.0 s : accélération verticale nette et décollage franc
    assert res["z_up"][-1] > 2.0
    assert res["z_dot"][-1] > 3.0


def test_asynchronous_hold_down_release_induces_pitch_impulse() -> None:
    """Un retard de 30 ms sur une pince induit une vitesse angulaire de tangage mesurable au décollage."""
    p_sync = HoldDownPadParams(release_times_s=(2.000, 2.000, 2.000, 2.000))
    p_async = HoldDownPadParams(release_times_s=(2.000, 2.000, 2.030, 2.000))  # Pince -x en retard de 30 ms

    r_sync = simulate_pad_liftoff_twang(p_sync, t_span=(0.0, 2.5), dt_out=0.002)
    r_async = simulate_pad_liftoff_twang(p_async, t_span=(0.0, 2.5), dt_out=0.002)

    diff_rate = abs(float(r_async["theta_dot_deg_s"][-1] - r_sync["theta_dot_deg_s"][-1]))
    assert diff_rate > 0.05  # Impulsion angulaire asymétrique détectée
