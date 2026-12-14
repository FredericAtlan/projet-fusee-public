"""Validation du système couplé Orr (2011), zéros TWD, énergie, EMA ordre 5 et marges dispersées."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp

from launchsim.contracts import TVCGainsContract
from launchsim.physics.coupled_flex import (
    BiquadNotchFilter,
    CoupledFlexibleRocket,
    FlexibleVehicleParams,
    assemble_open_loop_17,
    evaluate_exact_margins_17,
    precompute_plant_modal_frf,
    simulate_closed_loop_gust,
)
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams

GAINS_PATH = Path(__file__).resolve().parents[2] / "data" / "generated" / "tvc_gains.json"


def _closed_loop_eigs(
    veh: CoupledFlexibleRocket,
    gains: TVCGainsContract,
    use_notch: bool,
) -> np.ndarray:
    ema = EMAActuator5thOrder(EMAParams())
    notch = BiquadNotchFilter(gains.notch_f0_hz, gains.notch_zeta_num, gains.notch_zeta_den)

    def f(y: np.ndarray) -> np.ndarray:
        q, qd, xe, zn = y[0:5], y[5:10], y[10:15], y[15:17]
        th, qg = veh.imu_measurement(q, qd)
        u_pd = gains.kp * th + gains.kd * qg
        dzn, u_f = notch.rhs_and_output(zn, u_pd)
        dxe = ema.rhs(xe, beta_cmd_rad=(u_f if use_notch else u_pd))
        qdd = veh.accelerations(q, qd, beta=float(xe[0]), beta_ddot=float(dxe[1]))
        return np.concatenate([qd, qdd, dxe, dzn])

    y0 = np.zeros(17, dtype=float)
    eps = 1e-6
    j_mat = np.zeros((17, 17), dtype=float)
    for j in range(17):
        dy = np.zeros(17, dtype=float)
        dy[j] = eps
        j_mat[:, j] = (f(y0 + dy) - f(y0 - dy)) / (2.0 * eps)
    return np.linalg.eigvals(j_mat)


def test_mass_matrix_symmetric_positive_definite() -> None:
    """Vérifie la symétrie et la définie-positivité (Cholesky) de la matrice de masse 5x5."""
    veh = CoupledFlexibleRocket()
    m_mat = veh.mass_matrix()
    assert np.allclose(m_mat, m_mat.T, atol=1e-12)
    chol = np.linalg.cholesky(m_mat)
    assert np.all(np.diag(chol) > 0.0)


def test_tail_wags_dog_exact_zeros_force_and_moment() -> None:
    """Vérifie l'annulation exacte de la force et du moment aux fréquences TWD analytiques."""
    veh = CoupledFlexibleRocket()
    p = veh.p
    q_zero = np.zeros(5)

    beta = 0.05
    q_f = veh.tvc_and_twd_forces(beta=beta, beta_ddot=-(p.omega_twd_force**2) * beta, q=q_zero)
    assert abs(q_f[0]) < 1e-9

    q_m = veh.tvc_and_twd_forces(beta=beta, beta_ddot=-(p.omega_twd_moment**2) * beta, q=q_zero)
    assert abs(q_m[1]) < 1e-9

    f_twd_m_hz = p.omega_twd_moment / (2.0 * math.pi)
    assert 6.5 < f_twd_m_hz < 8.0


def test_undamped_free_coupled_energy_conservation() -> None:
    """Sans amortissement, poussée ni aéro, l'énergie mécanique totale est conservée à < 1e-7."""
    p = FlexibleVehicleParams(thrust_n=0.0)
    veh = CoupledFlexibleRocket(params=p, aero_enabled=False, damping_enabled=False)

    q0 = np.array([0.0, 0.02, 0.08, 0.15, -0.05])
    qd0 = np.array([0.1, -0.05, 0.25, -0.4, 0.3])
    y0 = np.concatenate([q0, qd0])
    e0 = veh.mechanical_energy(q0, qd0)

    def rhs(_t: float, y: np.ndarray) -> np.ndarray:
        q, qd = y[0:5], y[5:10]
        qdd = veh.accelerations(q, qd, beta=0.0, beta_ddot=0.0)
        return np.concatenate([qd, qdd])

    sol = solve_ivp(rhs, (0.0, 4.0), y0, method="DOP853", rtol=1e-11, atol=1e-13)
    energies = np.array([veh.mechanical_energy(sol.y[0:5, i], sol.y[5:10, i]) for i in range(sol.t.size)])
    rel_drift = float(np.max(np.abs(energies - e0)) / e0)
    assert rel_drift < 1e-7


def test_ema_5th_order_step_tracking_and_limits() -> None:
    """Vérifie le suivi d'échelon de l'EMA d'ordre 5 et le respect des saturations courant/angle."""
    ema = EMAActuator5thOrder(EMAParams())
    cmd_rad = math.radians(5.0)
    sol = solve_ivp(
        lambda _t, x: ema.rhs(x, beta_cmd_rad=cmd_rad),
        (0.0, 0.4),
        np.zeros(5),
        method="Radau",
        rtol=1e-6,
        atol=1e-8,
    )
    assert sol.success
    assert abs(sol.y[0, -1] - cmd_rad) < math.radians(0.05)
    assert float(np.max(np.abs(sol.y[4]))) <= ema.p.i_max + 2.0


def test_assembled_17_matches_direct_finite_difference() -> None:
    """Vérifie que l'assemblage 17 états coïncide avec la linéarisation directe à < 1e-7."""
    gains = TVCGainsContract.from_json(GAINS_PATH)
    veh = CoupledFlexibleRocket()
    ema = EMAActuator5thOrder(EMAParams())
    pd = precompute_plant_modal_frf(veh, ema)
    a_mat, b_mat, c_mat = assemble_open_loop_17(
        pd["a_p"],
        pd["b_p"],
        pd["c_p"],
        gains.kp,
        gains.kd,
        gains.notch_f0_hz,
        gains.notch_zeta_num,
        gains.notch_zeta_den,
    )
    eigs_assembled = np.sort_complex(np.linalg.eigvals(a_mat - b_mat @ c_mat))
    eigs_direct = np.sort_complex(_closed_loop_eigs(veh, gains, use_notch=True))
    assert np.allclose(eigs_assembled, eigs_direct, atol=1e-7, rtol=1e-7)


def test_notch_filter_stabilizes_adverse_imu_modal_slope() -> None:
    """Vérifie que le filtre notch stabilise un 1er mode souple instable sous rafale 15 m/s."""
    gains = TVCGainsContract.from_json(GAINS_PATH)
    veh = CoupledFlexibleRocket(params=FlexibleVehicleParams(psi_imu=(0.0020, 0.0010)))

    eigs_no = _closed_loop_eigs(veh, gains, use_notch=False)
    eigs_nf = _closed_loop_eigs(veh, gains, use_notch=True)
    re_no = max(float(ev.real) for ev in eigs_no if abs(ev.imag) > 10.0)
    re_nf = max(float(ev.real) for ev in eigs_nf if abs(ev.imag) > 10.0)
    assert re_no > 0.5
    assert re_nf < -0.10

    res_no = simulate_closed_loop_gust(veh, gains, use_notch=False, wind_gust_m_s=15.0, t_span=(0.0, 8.0))
    res_nf = simulate_closed_loop_gust(veh, gains, use_notch=True, wind_gust_m_s=15.0, t_span=(0.0, 8.0))

    early = (res_nf["t"] > 3.0) & (res_nf["t"] < 4.5)
    late = res_nf["t"] > 6.5
    rms_no_early = float(np.sqrt(np.mean(res_no["eta_1"][early] ** 2)))
    rms_no_late = float(np.sqrt(np.mean(res_no["eta_1"][late] ** 2)))
    rms_nf_early = float(np.sqrt(np.mean(res_nf["eta_1"][early] ** 2)))
    rms_nf_late = float(np.sqrt(np.mean(res_nf["eta_1"][late] ** 2)))
    assert rms_no_late > rms_no_early  # divergence sans notch
    assert rms_nf_late < rms_nf_early  # amortissement avec notch
    assert rms_nf_late < 0.25 * rms_no_late
    assert float(np.max(np.abs(res_nf["theta_deg"]))) < 5.0


def test_gnc_margins_satisfied_across_all_81_dispersed_cases() -> None:
    """Vérifie LFGM >= 6 dB, HFGM >= 6 dB, PM >= 30°, DM >= 100 ms et Re(λ) < -0.01 sur 81 cas."""
    gains = TVCGainsContract.from_json(GAINS_PATH)
    ema = EMAActuator5thOrder(EMAParams())
    flight_pts = (
        ("post_liftoff", 4_000.0, 120.0),
        ("pre_maxq", 16_000.0, 210.0),
        ("maxq", 28_000.0, 260.0),
    )

    for pt_name, q_dyn, v_air in flight_pts:
        for f1_sc in np.linspace(0.80, 1.20, 9):
            for psi_sc in (0.75, 1.00, 1.25):
                veh = CoupledFlexibleRocket(
                    params=FlexibleVehicleParams(
                        q_dyn_pa=q_dyn,
                        v_air_m_s=v_air,
                        freq_modes_hz=(3.6 * float(f1_sc), 10.2),
                        psi_imu=(0.0020 * psi_sc, 0.0010 * psi_sc),
                    )
                )
                pd = precompute_plant_modal_frf(veh, ema)
                m = evaluate_exact_margins_17(
                    pd, gains.kp, gains.kd, gains.notch_f0_hz, gains.notch_zeta_num, gains.notch_zeta_den
                )
                tag = f"({pt_name}, f1*{f1_sc:.2f}, psi*{psi_sc:.2f})"
                assert m["max_closed_loop_re_s_inv"] < -0.01, f"Instable {tag}: {m}"
                assert m["lfgm_dB"] >= 6.0, f"LFGM < 6 dB {tag}: {m}"
                assert m["hfgm_dB"] >= 6.0, f"HFGM < 6 dB {tag}: {m}"
                assert m["phase_margin_deg"] >= 30.0, f"PM < 30° {tag}: {m}"
                assert m["delay_margin_ms"] >= 100.0, f"DM < 100 ms {tag}: {m}"
