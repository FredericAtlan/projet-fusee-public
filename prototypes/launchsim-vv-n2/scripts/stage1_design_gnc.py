"""Étage 1 : synthèse GNC reproductible par optimisation sous contraintes sur 81 cas dispersés.

Méthode de synthèse (Option a) :
  - Variables de décision : x = [kp, kd, f0_hz, zeta_den] (zeta_num = 0,02 fixé, -34 dB au centre).
  - Point de départ explicite : x0 = [1.2, 0.8, 3.6, 1.0] (f0 = f1 nominal = 3,6 Hz).
  - Domaine admissible : kp in [0.5, 3.5], kd in [0.3, 2.0], f0 in [2.8, 5.0] Hz, zeta_den in [0.4, 2.5].
  - Grille dispersée (81 cas) : 3 points de vol (post_liftoff, pre_maxq, maxq)
    x 9 facteurs sur f1 ([0.80..1.20]) x 3 facteurs sur psi_imu ([0.75, 1.00, 1.25]).
  - Algorithme : Nelder-Mead (`scipy.optimize.minimize`) maximisant le plus faible ratio de marge
    normalisée min(LFGM/6 dB, HFGM/6 dB, PM/30 deg, DM/100 ms) sur les 81 cas, sous pénalité
    de stabilité Re(lambda) < -0.01 s^-1.
  - Vérification post-synthèse indépendante : balayage exact du gain k dans A - k*B*C affiné par
    `brentq` (LFGM, HFGM) et croisements |L(jw)| = 1 affinés par `brentq` (PM distance à -1,
    DM rotation horaire dans [0, 360°)) sur les 81 cas, avec assertions sur le pire cas dispersé.

Exécution : `python scripts/stage1_design_gnc.py`
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import math
from pathlib import Path
import platform

import numpy as np
import scipy
from scipy import linalg, optimize

from launchsim.physics.coupled_flex import (
    CoupledFlexibleRocket,
    FlexibleVehicleParams,
    assemble_open_loop_17,
    evaluate_exact_margins_17,
    precompute_plant_modal_frf,
)
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams

OUT_PATH = Path("data/generated/tvc_gains.json")

FLIGHT_POINTS = (
    ("post_liftoff", 4_000.0, 120.0),
    ("pre_maxq", 16_000.0, 210.0),
    ("maxq", 28_000.0, 260.0),
)
F1_SCALES = tuple(round(float(x), 3) for x in np.linspace(0.80, 1.20, 9))
PSI_SCALES = (0.75, 1.00, 1.25)

ZETA_NUM_FIXED = 0.02
X0_START = (1.2, 0.8, 3.6, 1.0)
BOUNDS = {
    "kp": (0.5, 3.5),
    "kd": (0.3, 2.0),
    "f0_hz": (2.8, 5.0),
    "zeta_den": (0.4, 2.5),
}
THRESHOLDS = {
    "lfgm_min_dB": 6.0,
    "hfgm_min_dB": 6.0,
    "phase_margin_min_deg": 30.0,
    "delay_margin_min_ms": 100.0,
    "max_closed_loop_re_s_inv": -0.01,
}


def build_dispersed_plants() -> list[tuple[str, float, float, dict[str, np.ndarray]]]:
    """Pré-calcule les 81 plantes linéarisées 15 états et leurs FRF modales exactes."""
    ema = EMAActuator5thOrder(EMAParams())
    plants: list[tuple[str, float, float, dict[str, np.ndarray]]] = []
    for pt_name, q_dyn, v_air in FLIGHT_POINTS:
        for f1_sc in F1_SCALES:
            for psi_sc in PSI_SCALES:
                veh = CoupledFlexibleRocket(
                    params=FlexibleVehicleParams(
                        q_dyn_pa=q_dyn,
                        v_air_m_s=v_air,
                        freq_modes_hz=(3.6 * f1_sc, 10.2),
                        psi_imu=(0.0020 * psi_sc, 0.0010 * psi_sc),
                    )
                )
                plants.append((pt_name, f1_sc, psi_sc, precompute_plant_modal_frf(veh, ema)))
    return plants


def synthesize_controller(
    plants: list[tuple[str, float, float, dict[str, np.ndarray]]],
) -> tuple[tuple[float, float, float, float], dict]:
    """Synthétise [kp, kd, f0_hz, zeta_den] par Nelder-Mead sur la grille dispersée de 81 cas."""

    def objective(x: np.ndarray) -> float:
        kp, kd, f0_hz, z_den = (float(x[0]), float(x[1]), float(x[2]), float(x[3]))
        if not (
            BOUNDS["kp"][0] <= kp <= BOUNDS["kp"][1]
            and BOUNDS["kd"][0] <= kd <= BOUNDS["kd"][1]
            and BOUNDS["f0_hz"][0] <= f0_hz <= BOUNDS["f0_hz"][1]
            and BOUNDS["zeta_den"][0] <= z_den <= BOUNDS["zeta_den"][1]
        ):
            return 1e6

        w0 = 2.0 * math.pi * f0_hz
        min_lfgm = float("inf")
        min_hfgm = float("inf")
        min_pm = float("inf")
        min_dm = float("inf")

        for _, _, _, pd in plants:
            a_mat, b_mat, c_mat = assemble_open_loop_17(
                pd["a_p"], pd["b_p"], pd["c_p"], kp, kd, f0_hz, ZETA_NUM_FIXED, z_den
            )
            eigs = linalg.eigvals(a_mat[1:, 1:] - b_mat[1:, :] @ c_mat[:, 1:])
            mre = max(float(ev.real) for ev in eigs)
            if mre >= THRESHOLDS["max_closed_loop_re_s_inv"]:
                return 1e3 + 1e3 * max(mre - THRESHOLDS["max_closed_loop_re_s_inv"], 0.0)

            w_grid = pd["w_grid"]
            s_vec = 1j * w_grid
            h_nf = (s_vec * s_vec + 2.0 * ZETA_NUM_FIXED * w0 * s_vec + w0 * w0) / (
                s_vec * s_vec + 2.0 * z_den * w0 * s_vec + w0 * w0
            )
            l_vec = -(kp * pd["g_th"] + kd * pd["g_q"]) * h_nf
            re = l_vec.real
            im = l_vec.imag
            mag = np.abs(l_vec)

            p_idxs = np.where((im[:-1] * im[1:] <= 0.0) & ((re[:-1] < 0.0) | (re[1:] < 0.0)))[0]
            for i in p_idxs:
                frac = abs(im[i]) / max(abs(im[i]) + abs(im[i + 1]), 1e-18)
                re_c = float(re[i] + frac * (re[i + 1] - re[i]))
                if re_c < -1.0:
                    min_lfgm = min(min_lfgm, 20.0 * math.log10(abs(re_c)))
                elif -1.0 < re_c < 0.0:
                    min_hfgm = min(min_hfgm, -20.0 * math.log10(abs(re_c)))

            g_idxs = np.where((mag[:-1] - 1.0) * (mag[1:] - 1.0) <= 0.0)[0]
            for i in g_idxs:
                frac = abs(mag[i] - 1.0) / max(abs(mag[i] - mag[i + 1]), 1e-18)
                w_g = float(w_grid[i] + frac * (w_grid[i + 1] - w_grid[i]))
                l_g = l_vec[i] + frac * (l_vec[i + 1] - l_vec[i])
                ang_deg = math.degrees(math.atan2(l_g.imag, l_g.real))
                cw_deg = (ang_deg + 180.0) % 360.0
                min_pm = min(min_pm, min(cw_deg, 360.0 - cw_deg))
                min_dm = min(min_dm, (math.radians(cw_deg) / w_g) * 1000.0)

        ratios = [
            min_lfgm / THRESHOLDS["lfgm_min_dB"],
            min_hfgm / THRESHOLDS["hfgm_min_dB"],
            min_pm / THRESHOLDS["phase_margin_min_deg"],
            min_dm / THRESHOLDS["delay_margin_min_ms"],
        ]
        return -min(ratios) - 0.01 * sum(ratios)

    opt = optimize.minimize(
        objective,
        np.array(X0_START, dtype=float),
        method="Nelder-Mead",
        options={"maxiter": 250, "xatol": 1e-3, "fatol": 1e-4},
    )
    kp, kd, f0_hz, z_den = (round(float(v), 4) for v in opt.x)
    meta = {
        "method": "scipy.optimize.minimize(method='Nelder-Mead')",
        "starting_point_x0": {
            "kp": X0_START[0],
            "kd": X0_START[1],
            "f0_hz": X0_START[2],
            "zeta_den": X0_START[3],
        },
        "fixed_parameters": {"zeta_num": ZETA_NUM_FIXED},
        "bounds": {k: list(v) for k, v in BOUNDS.items()},
        "objective": "maximiser min(LFGM/6 dB, HFGM/6 dB, PM/30 deg, DM/100 ms) + 0.01*sum(ratios) sur 81 cas",
        "options": {"maxiter": 250, "xatol": 1e-3, "fatol": 1e-4},
        "converged": bool(opt.success),
        "nit": int(opt.nit),
        "nfev": int(opt.nfev),
    }
    return (kp, kd, f0_hz, z_den), meta


def summarize_envelope(records: list[dict]) -> tuple[dict, dict]:
    """Calcule l'enveloppe pire cas et identifie le cas dimensionnant pour chaque critère."""
    env: dict[str, float] = {}
    worst_tags: dict[str, dict] = {}

    min_keys = (
        ("lfgm_dB", "lfgm_min_dB", 2),
        ("hfgm_dB", "hfgm_min_dB", 2),
        ("phase_margin_deg", "phase_margin_min_deg", 2),
        ("delay_margin_ms", "delay_margin_min_ms", 1),
    )
    for src_k, dst_k, ndigits in min_keys:
        best_rec = min(records, key=lambda r: r[src_k])
        env[dst_k] = round(float(best_rec[src_k]), ndigits)
        worst_tags[dst_k] = {
            "flight_point": best_rec["flight_point"],
            "f1_scale": best_rec["f1_scale"],
            "psi_imu_scale": best_rec["psi_imu_scale"],
            "value": env[dst_k],
        }

    max_keys = (
        ("max_closed_loop_re_s_inv", "worst_closed_loop_re_s_inv", 5),
        ("max_oscillatory_re_s_inv", "worst_oscillatory_re_s_inv", 5),
    )
    for src_k, dst_k, ndigits in max_keys:
        best_rec = max(records, key=lambda r: r[src_k])
        env[dst_k] = round(float(best_rec[src_k]), ndigits)
        worst_tags[dst_k] = {
            "flight_point": best_rec["flight_point"],
            "f1_scale": best_rec["f1_scale"],
            "psi_imu_scale": best_rec["psi_imu_scale"],
            "value": env[dst_k],
        }

    return env, worst_tags


def main() -> None:
    plants = build_dispersed_plants()
    (kp, kd, f0_hz, z_den), synth_meta = synthesize_controller(plants)

    # Vérification exacte post-synthèse sur les 81 cas (balayage gain k dans A - k*B*C + brentq)
    dispersed_records: list[dict] = []
    for pt_name, f1_sc, psi_sc, pd in plants:
        m = evaluate_exact_margins_17(pd, kp, kd, f0_hz, ZETA_NUM_FIXED, z_den)
        dispersed_records.append(
            {
                "flight_point": pt_name,
                "f1_scale": f1_sc,
                "psi_imu_scale": psi_sc,
                "lfgm_dB": round(m["lfgm_dB"], 2),
                "hfgm_dB": round(m["hfgm_dB"], 2),
                "phase_margin_deg": round(m["phase_margin_deg"], 2),
                "delay_margin_ms": round(m["delay_margin_ms"], 1),
                "max_closed_loop_re_s_inv": round(m["max_closed_loop_re_s_inv"], 5),
                "max_oscillatory_re_s_inv": round(m["max_oscillatory_re_s_inv"], 5),
            }
        )

    nominal_records = [
        r for r in dispersed_records if r["f1_scale"] == 1.0 and r["psi_imu_scale"] == 1.0
    ]
    nom_env, _ = summarize_envelope(nominal_records)
    disp_env, disp_worst = summarize_envelope(dispersed_records)

    # Assertions appliquées au PIRE CAS DISPERSÉ sur les 81 cas
    assert disp_env["lfgm_min_dB"] >= THRESHOLDS["lfgm_min_dB"], f"LFGM dispersée < 6 dB : {disp_env}"
    assert disp_env["hfgm_min_dB"] >= THRESHOLDS["hfgm_min_dB"], f"HFGM dispersée < 6 dB : {disp_env}"
    assert disp_env["phase_margin_min_deg"] >= THRESHOLDS["phase_margin_min_deg"], f"PM dispersée < 30° : {disp_env}"
    assert disp_env["delay_margin_min_ms"] >= THRESHOLDS["delay_margin_min_ms"], f"DM dispersée < 100 ms : {disp_env}"
    assert disp_env["worst_closed_loop_re_s_inv"] < THRESHOLDS["max_closed_loop_re_s_inv"], (
        f"Pôle boucle fermée dispersé >= -0.01 : {disp_env}"
    )

    payload = {
        "schema_version": "3.0",
        "origin": "synthétisé et vérifié par scripts/stage1_design_gnc.py",
        "provenance": {
            "tool": "scripts/stage1_design_gnc.py",
            "model": "launchsim.physics.coupled_flex + launchsim.physics.ema_tvc (17 états)",
            "margin_method": "balayage k dans A - k*B*C + brentq (LFGM/HFGM) ; |L(jw)| = 1 + brentq (PM/DM)",
            "python_version": platform.python_version(),
            "numpy_version": np.__version__,
            "scipy_version": scipy.__version__,
            "command": "python scripts/stage1_design_gnc.py",
            "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        "synthesis": synth_meta,
        "thresholds_applied_to_dispersed_worst_case": THRESHOLDS,
        "controller": {"kp": kp, "kd": kd},
        "notch": {
            "f0_hz": f0_hz,
            "zeta_num": ZETA_NUM_FIXED,
            "zeta_den": z_den,
        },
        "margins_nominal_envelope": nom_env,
        "margins_dispersed_envelope": disp_env,
        "dispersed_worst_cases": disp_worst,
        "flight_points_nominal": nominal_records,
        "dispersed_grid": {
            "flight_points": [pt[0] for pt in FLIGHT_POINTS],
            "f1_scale_grid": list(F1_SCALES),
            "psi_imu_scale_grid": list(PSI_SCALES),
            "n_cases_checked": len(dispersed_records),
            "cases": dispersed_records,
        },
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    # Socle N2 : conserver les gains par phase (section « phases ») déjà présents dans le contrat.
    if OUT_PATH.exists():
        previous = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        if "phases" in previous:
            payload["phases"] = previous["phases"]
    OUT_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Écrit : {OUT_PATH}")
    print(f"Réglage synthétisé : kp={kp}, kd={kd}, f0={f0_hz} Hz, zeta_num={ZETA_NUM_FIXED}, zeta_den={z_den}")
    print("Enveloppe nominale (3 points) :", json.dumps(nom_env, indent=2))
    print("Enveloppe dispersée (81 cas)  :", json.dumps(disp_env, indent=2))
    print("Pires cas dispersés           :", json.dumps(disp_worst, indent=2))


if __name__ == "__main__":
    main()
