"""Socle N2 : un seul véhicule pour tous les modules (VehicleSpec), poussée du moteur 0D, Jorgensen et vent
dans le 6-DOF, gains par phase. Chaque test vérifie un branchement ou un invariant, pas une valeur réglée."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest

from launchsim.analysis import monte_carlo as mc
from launchsim.contracts import TVCGainsContract
from launchsim.core.solver import SixDOFPropagator, make_vertical_pad_state, run_vertical_ascent_n2
from launchsim.core.wind import WindField
from launchsim.physics.propulsion_0d import LiquidEngine0DModel, evaluate_nozzle_1d
from launchsim.vehicle import P_SL, load_default_vehicle

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def spec():
    return load_default_vehicle()


def test_un_seul_vehicule_pour_tous_les_modules(spec) -> None:
    """Masse, inertie, géométrie et tuyère des adaptateurs viennent toutes du même fichier."""
    cfg = spec.to_6dof_config()
    pad = spec.to_pad_params()
    eng = spec.engine_curves()
    assert cfg.mass_0 == pad.mass_kg == spec.m0_kg
    assert cfg.i_0_body[1] == pad.i_yy_kg_m2
    assert pad.z_cg_above_pad_m == pytest.approx(spec.length_m - spec.x_cg_from_nose_m)
    assert cfg.s_ref_m2 == pytest.approx(math.pi * 0.8**2)
    assert cfg.r_exit_m == pytest.approx(math.sqrt(eng.area_exit_m2 / math.pi))
    # le modèle souple au temps t a la masse que donne le débit du moteur, et la poussée de régime
    flex = spec.to_flex_params(50.0, p_amb_pa=30_000.0)
    assert flex.m_fixed + flex.tank_liquid_mass_kg == pytest.approx(spec.m0_kg - 50.0 * eng.mdot_ss_kg_s)
    assert flex.thrust_n == pytest.approx(eng.thrust_ss(30_000.0))
    assert flex.c_na_per_rad == pytest.approx(spec.aero_linear()[0])


def test_poussee_de_regime_coherente_avec_la_tuyere_1d(spec) -> None:
    """F(p) = F_vide − p·A_e reproduit le calcul 1D de la tuyère (amorcée) à toute pression."""
    eng = spec.engine_curves()
    model = LiquidEngine0DModel(thermo=__import__("launchsim.contracts", fromlist=["x"]).EngineThermoTable.from_json(
        ROOT / "data/manual/engine_tables.json"))
    res = model.simulate_startup(t_span=(0.0, spec.t_regime_s), dt_out=0.5)
    pc, mr = float(res["pc_pa"][-1]), float(res["mr"][-1])
    tc, gam, r_gas, _ = model.thermo.query(pc, mr)
    for p in (P_SL, 50_000.0, 10_000.0, 1_000.0):
        s = evaluate_nozzle_1d(pc, tc, gam, r_gas, p, model.params.nozzle)
        assert not s.separated
        assert eng.thrust_ss(p) == pytest.approx(s.thrust_axial_n, rel=2e-3)
    # régime établi atteint : la poussée ne varie plus de plus de 0,1 % sur la dernière seconde
    tail = eng.thrust_sl_n[eng.t_s >= spec.t_regime_s - 1.0]
    assert (tail.max() - tail.min()) / tail.max() < 1e-3
    assert eng.isp_ss(0.0) > eng.isp_ss(P_SL)


def test_lacher_des_pinces_quand_la_poussee_depasse_le_poids(spec) -> None:
    """Le lâcher à 90 % du régime tombe après que la poussée a dépassé le poids (pas de chute sur la table)."""
    eng = spec.engine_curves()
    t_rel = eng.time_to_fraction(spec.release_thrust_fraction)
    weight = spec.m0_kg * 9.80665
    assert eng.thrust_startup(t_rel) == pytest.approx(0.9 * eng.thrust_sl_ss_n, rel=1e-3)
    assert eng.thrust_startup(t_rel) > 1.2 * weight
    # avec le lâcher v6 à heure fixe (2,000 s), le moteur 0D ne porterait pas encore le lanceur
    assert eng.thrust_startup(2.0) < weight


def test_jorgensen_lineaire_a_petite_incidence_et_vent_au_sol(spec) -> None:
    """Petite incidence : C_N ≈ 2α (corps élancé). 90° : traversier η·C_dn·A_plan/A_ref, au centroïde en plan,
    ce qui est exactement l'effort de vent au sol du modèle de pas de tir v6."""
    c_na, arm = spec.aero_linear()
    assert c_na == pytest.approx(2.0, rel=0.02)
    # CP du terme potentiel à L − V/A_base depuis le nez : bras devant le CG
    assert arm == pytest.approx(spec.x_cg_from_nose_m - (spec.length_m - spec.volume_m3 / spec.s_ref_m2), rel=1e-3)
    c_n90, arm90 = spec.aero_normal(0.5 * math.pi)
    f_pad = mc.PAD_ETA_FINITE_CYL * mc.PAD_CDN_CROSSFLOW * mc.PAD_A_PLANFORM_M2
    assert c_n90 * spec.s_ref_m2 == pytest.approx(f_pad, rel=1e-9)
    assert arm90 == pytest.approx(mc.PAD_CP_ABOVE_CG_M, rel=1e-9)


def test_jorgensen_sans_vent_reproduit_la_montee_lineaire(spec) -> None:
    """Sans vent, l'incidence reste nulle : les deux modèles aéro donnent la même montée."""
    t = np.arange(0.0, 40.01, 2.0)
    a = run_vertical_ascent_n2(t, spec=spec, aero_model="jorgensen", rtol=1e-8, atol=1e-10)
    b = run_vertical_ascent_n2(t, spec=spec, aero_model="lineaire", rtol=1e-8, atol=1e-10)
    assert np.max(np.abs(a["alt_m"] - b["alt_m"])) < 0.05
    assert a["alt_m"][-1] > 5_000.0


def test_corps_nu_instable_sans_tvc_stable_avec(spec) -> None:
    """CP devant le CG : sans tuyère orientable, la petite incidence née de la rotation terrestre diverge ;
    avec la loi de maintien, l'axe reste vertical à mieux que 0,5°."""
    t = np.arange(0.0, 40.01, 2.0)
    libre = run_vertical_ascent_n2(t, spec=spec, tvc_gains=None, rtol=1e-8, atol=1e-10)
    tenu = run_vertical_ascent_n2(t, spec=spec, tvc_gains=(0.92, 0.67), rtol=1e-8, atol=1e-10)
    assert np.min(libre["theta_deg"]) < 60.0
    assert np.min(tenu["theta_deg"]) > 89.5


def test_vent_dryden_fige_statistiques_et_regularite() -> None:
    """Écart type du champ de Dryden déroulé en altitude proche de sigma ; vent moyen en loi puissance."""
    w = WindField(speed_ref_m_s=0.0, sigma_turb_m_s=2.0, scale_length_m=200.0, h_max_m=60_000.0, ds_m=5.0, seed=7)
    _, tn, te = w.turbulence_samples
    assert 1.6 < np.std(tn) < 2.4 and 1.6 < np.std(te) < 2.4
    w2 = WindField(speed_ref_m_s=10.0, sigma_turb_m_s=0.0)
    assert np.linalg.norm(w2(0.0, 10.0)) == pytest.approx(10.0)
    assert np.linalg.norm(w2(0.0, 1_280.0)) == pytest.approx(10.0 * 128.0 ** (1 / 7), rel=1e-9)


def test_vent_de_travers_au_decollage_force_jorgensen_egale_pas_de_tir(spec) -> None:
    """Au premier instant (vitesse nulle, vent de 10 m/s), l'effort latéral du 6-DOF Jorgensen est celui du pas
    de tir : 0,5·ρ·w²·η·C_dn·A_plan."""
    cfg = spec.to_6dof_config(enable_earth_rotation=False)
    wind = WindField(speed_ref_m_s=10.0, h_ref_m=0.5, shear_exponent=0.0, direction_from_north_rad=0.0)
    y0 = make_vertical_pad_state(28.5, -80.6, 0.5, cfg.mass_0, rotating_earth=False)
    prop = SixDOFPropagator(cfg, wind_ned_fn=wind)
    dy = prop.rhs(0.0, y0)
    # accélération horizontale (hors gravité) dans le plan local : seule l'aéro agit (pas de poussée)
    from launchsim.core.wgs84 import dcm_ecef_to_ned, ecef_to_geodetic, gravity_j2_eci
    lat, lon, _ = ecef_to_geodetic(y0[0:3])
    a_ned = dcm_ecef_to_ned(lat, lon) @ (dy[3:6] - gravity_j2_eci(y0[0:3]))
    rho = __import__("launchsim.core.atmosphere", fromlist=["x"]).us76_atmosphere(0.5).density_kg_m3
    f_pad = 0.5 * rho * 10.0**2 * mc.PAD_ETA_FINITE_CYL * mc.PAD_CDN_CROSSFLOW * mc.PAD_A_PLANFORM_M2
    assert a_ned[0] * cfg.mass_0 == pytest.approx(f_pad, rel=1e-3)   # le vent pousse vers le nord
    assert abs(a_ned[1]) * cfg.mass_0 < 1e-6 * f_pad


def test_gains_par_phase_dans_le_contrat() -> None:
    g = TVCGainsContract.from_json(ROOT / "data/generated/tvc_gains.json")
    assert g.pad is not None
    assert (g.pad.kp, g.pad.kd, g.pad.ky, g.pad.kyd) == (2.8, 1.8, 0.04, 0.08)
    assert (g.kp, g.kd) == (pytest.approx(0.9204), pytest.approx(0.6676))   # Max-Q inchangé


def test_pas_de_tir_branche_sur_le_moteur_degage_la_tour(spec) -> None:
    """Pire coin (vent 14 m/s vers la tour, poussée 0,96, décalage 0,12 m, gigue 35 ms) avec le moteur 0D et
    les gains par phase : la tour est dégagée de plus d'1 m et l'étage est au-dessus de la tour à la fin."""
    g = TVCGainsContract.from_json(ROOT / "data/generated/tvc_gains.json")
    eng = spec.engine_curves()
    t_rel = eng.time_to_fraction(spec.release_thrust_fraction)
    coin = mc.SampleInput(run_id=0, wind_pad_m_s=14.0, wind_azimuth_rad=0.0, gust_maxq_m_s=22.0, thrust_scale=0.96,
                          thrust_offset_m=0.12, sep_blend=0.5, miles_prefactor=3.0, pin_jitter_ms=35.0,
                          dgs_preload_scale=1.5, psi_imu_scale=1.0, freq_mode1_scale=1.0)
    out: dict = {}
    clr, _, _, _ = mc._eval_pad_tower_clearance(coin, mc.MissionLimits(), g, np.linspace(0, t_rel + 5.0, 401),
                                                engine=eng, pad_params=spec.to_pad_params(), out=out)
    assert out["t_release_s"] == pytest.approx(t_rel)
    assert clr > 1.0
    assert out["z_end_m"] > mc.MissionLimits().tower_height_m
    assert out["peak_beta_pad_deg"] < 6.0


def test_marges_gnc_aux_points_de_vol_n2(spec) -> None:
    """Aux 3 points de la montée N2 de référence (81 cas dispersés), les gains v6 perdent la marge de gain basse fréquence
    à Max-Q ; les gains `vol_n2` du contrat tiennent tous les seuils de la synthèse."""
    import importlib.util

    path = ROOT / "scripts" / "n2_marges_gnc.py"
    spec_mod = importlib.util.spec_from_file_location("n2_marges_gnc", path)
    mod = importlib.util.module_from_spec(spec_mod)
    spec_mod.loader.exec_module(mod)
    pts = mod.flight_points_n2(spec)
    assert [p["nom"] for p in pts] == ["post_liftoff", "pre_maxq", "maxq"]
    assert pts[-1]["q_pa"] > 20_000.0   # montée de référence : virage gravitaire et creux de poussée
    plants = mod.build_plants(spec, pts)
    g = TVCGainsContract.from_json(ROOT / "data/generated/tvc_gains.json")
    env_v6, _ = mod.s1.summarize_envelope(mod.evaluate(plants, g.kp, g.kd, g.notch_f0_hz, g.notch_zeta_num, g.notch_zeta_den))
    assert env_v6["lfgm_min_dB"] < 6.0
    f = g.flight_n2
    env, _ = mod.s1.summarize_envelope(mod.evaluate(plants, f.kp, f.kd, f.notch_f0_hz, f.notch_zeta_num, f.notch_zeta_den))
    assert env["lfgm_min_dB"] >= 6.0 and env["hfgm_min_dB"] >= 6.0
    assert env["phase_margin_min_deg"] >= 30.0 and env["delay_margin_min_ms"] >= 100.0
    assert env["worst_closed_loop_re_s_inv"] < -0.01


def test_virage_gravitaire_et_creux_de_poussee(spec) -> None:
    """Le programme de montée incline la trajectoire sans perte de contrôle ; le creux de poussée abaisse Max-Q
    (le virage seul l'augmente : la trajectoire reste plus longtemps dans l'air dense)."""
    from dataclasses import replace as dc_replace

    from launchsim.core.solver import PROGRAMME_N2, find_maxq_point_n2

    vertical = find_maxq_point_n2(spec)
    virage_seul = find_maxq_point_n2(spec, program=dc_replace(PROGRAMME_N2, q_limit_pa=None))
    avec_creux = find_maxq_point_n2(spec, program=PROGRAMME_N2)
    assert virage_seul["q_pa"] > vertical["q_pa"]
    assert avec_creux["q_pa"] < 0.75 * vertical["q_pa"]
    assert avec_creux["poussee_frac"] < 1.0
    t = np.arange(0.0, 200.0, 2.0)
    r = run_vertical_ascent_n2(t, spec=spec, program=PROGRAMME_N2, rtol=1e-7, atol=1e-9)
    v = r["v_ned_m_s"][-1]
    gamma_fin = math.degrees(math.atan2(-v[2], math.hypot(v[0], v[1])))
    assert 10.0 < gamma_fin < 40.0                       # incliné, mais encore en montée
    assert np.all(np.diff(r["theta_deg"]) < 0.6)         # le nez descend régulièrement, sans culbute
    assert r["mass"][-1] == pytest.approx(spec.m_dry_kg, abs=1.0)
