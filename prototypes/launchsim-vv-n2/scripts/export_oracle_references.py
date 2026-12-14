"""Exporte les tables et scénarios de référence S1–S5 de l'oracle Python `launchsim-vv-n2` vers `data/`.

Respecte la règle n° 4 de AGENTS.md (vérité des fichiers) : chaque fichier généré embarque sa
provenance réelle (outil, versions Python/NumPy/SciPy, commande exacte, date UTC, et statut des
données d'entrée).

Usage :
  python3 prototypes/launchsim-vv-n2/scripts/export_oracle_references.py
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import platform
import shutil
import sys
from pathlib import Path

import numpy as np
import scipy

N2_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = N2_ROOT.parents[1]
SRC_DIR = N2_ROOT / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from launchsim.contracts import EngineThermoTable, TVCGainsContract  # noqa: E402
from launchsim.core.atmosphere import us76_atmosphere  # noqa: E402
from launchsim.core.solver import (  # noqa: E402
    PROGRAMME_N2,
    run_falling_sphere_wgs84_coriolis,
    run_vertical_ascent_n2,
)
from launchsim.physics.coupled_flex import (  # noqa: E402
    CoupledFlexibleRocket,
    simulate_closed_loop_gust,
)
from launchsim.physics.ema_tvc import EMAParams  # noqa: E402
from launchsim.physics.pad_release import simulate_pad_liftoff_twang  # noqa: E402
from launchsim.physics.propulsion_0d import LiquidEngine0DModel  # noqa: E402
from launchsim.vehicle import P_SL, load_default_vehicle  # noqa: E402


def make_provenance(extra: dict | None = None) -> dict:
    prov = {
        "tool": "prototypes/launchsim-vv-n2/scripts/export_oracle_references.py",
        "command": "python3 prototypes/launchsim-vv-n2/scripts/export_oracle_references.py",
        "python_version": platform.python_version(),
        "numpy_version": np.__version__,
        "scipy_version": scipy.__version__,
        "generated_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    if extra:
        prov.update(extra)
    return prov


def write_csv(path: Path, headers: list[str], rows: list[list[float]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(headers)
        for row in rows:
            w.writerow([f"{v:.10g}" for v in row])


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def export_propulsion_table_and_s3(data_dir: Path) -> dict:
    thermo_path = N2_ROOT / "data" / "manual" / "engine_tables.json"
    thermo = EngineThermoTable.from_json(thermo_path)
    model = LiquidEngine0DModel(thermo=thermo)
    res = model.simulate_startup(t_span=(0.0, 8.0), dt_out=0.01, method="Radau", rtol=1e-6, atol=1e-8)

    t = np.asarray(res["t"], dtype=float)
    pc = np.asarray(res["pc_pa"], dtype=float)
    tc = np.asarray(res["tc_k"], dtype=float)
    thrust = np.asarray(res["thrust_n"], dtype=float)
    mdot = np.asarray(res["mdot_noz"], dtype=float)
    x_sep = np.asarray(res["x_sep_m"], dtype=float)
    side_load = np.asarray(res["side_load_n"], dtype=float)

    a_e = float(model.params.nozzle.area_exit)
    r_e = math.sqrt(a_e / math.pi)
    thrust_sl_ss = float(thrust[-1])
    thrust_vac_ss = thrust_sl_ss + P_SL * a_e
    mdot_ss = float(mdot[-1])
    pc_ss = float(pc[-1])

    # Instant 90 % du régime établi
    target = 0.9 * thrust_sl_ss
    idx = int(np.nonzero(thrust >= target)[0][0])
    t0, t1 = float(t[idx - 1]), float(t[idx])
    f0, f1 = float(thrust[idx - 1]), float(thrust[idx])
    t_rel_90 = t0 + (target - f0) * (t1 - t0) / max(f1 - f0, 1e-9)

    _trapz = getattr(np, "trapezoid", None) or np.trapz
    total_impulse_ns = float(_trapz(thrust, t))
    burned_mass_kg = float(_trapz(mdot, t))

    table_payload = {
        "schema_version": "1.0",
        "origin": "généré par l'oracle Python launchsim.physics.propulsion_0d (Radau)",
        "statut_entrees": "Table thermochimique d'entrée (engine_tables.json) saisie à la main ; courbes 0D/1D intégrées numériquement.",
        "provenance": make_provenance({"thermo_input": "prototypes/launchsim-vv-n2/data/manual/engine_tables.json"}),
        "steady_state": {
            "t_regime_s": 8.0,
            "pc_ss_pa": pc_ss,
            "thrust_sl_ss_n": thrust_sl_ss,
            "thrust_vac_ss_n": thrust_vac_ss,
            "mdot_ss_kg_s": mdot_ss,
            "area_exit_m2": a_e,
            "r_exit_m": r_e,
            "p_sl_pa": P_SL,
            "t_release_90pct_s": t_rel_90,
        },
        "integrals_0_to_8s": {
            "total_impulse_sl_n_s": total_impulse_ns,
            "burned_mass_kg": burned_mass_kg,
            "nfev_radau": int(res["nfev"][0]),
        },
        "startup_table": {
            "dt_s": 0.01,
            "t_s": [round(float(v), 6) for v in t],
            "pc_pa": [round(float(v), 3) for v in pc],
            "thrust_sl_n": [round(float(v), 3) for v in thrust],
            "mdot_kg_s": [round(float(v), 6) for v in mdot],
            "x_sep_m": [round(float(v), 6) for v in x_sep],
            "side_load_n": [round(float(v), 3) for v in side_load],
        },
    }
    write_json(data_dir / "tables" / "propulsion_0d_generique.json", table_payload)

    # S3 : export CSV (pas 0.02 s) + JSON métadonnées
    step = 2
    headers = ["t_s", "pc_pa", "tc_k", "thrust_sl_n", "mdot_kg_s", "x_sep_m", "side_load_n"]
    rows = [
        [float(t[i]), float(pc[i]), float(tc[i]), float(thrust[i]), float(mdot[i]), float(x_sep[i]), float(side_load[i])]
        for i in range(0, len(t), step)
    ]
    write_csv(data_dir / "reference" / "s3_engine_0d_startup.csv", headers, rows)
    s3_meta = {
        "scenario_id": "S3",
        "title": "Démarrage moteur 0D/1D LOX/LCH4 (Radau, 0 à 8 s)",
        "provenance": make_provenance(),
        "inputs": {"t_span_s": [0.0, 8.0], "dt_out_s": 0.02, "method": "Radau", "rtol": 1e-6, "atol": 1e-8},
        "invariants": {
            "total_impulse_sl_n_s": total_impulse_ns,
            "burned_mass_kg": burned_mass_kg,
            "thrust_sl_ss_n": thrust_sl_ss,
            "thrust_vac_ss_n": thrust_vac_ss,
            "mdot_ss_kg_s": mdot_ss,
            "t_release_90pct_s": t_rel_90,
        },
        "tolerances": {"total_impulse_rel": 1e-3, "burned_mass_rel": 1e-3},
        "csv_file": "s3_engine_0d_startup.csv",
        "n_rows": len(rows),
    }
    write_json(data_dir / "reference" / "s3_engine_0d_startup.json", s3_meta)
    return s3_meta


def export_s1(data_dir: Path) -> dict:
    res = run_falling_sphere_wgs84_coriolis(t_span=(0.0, 30.0), dt_out=0.5, lat_deg=0.0, alt_0_m=9_144.0)
    t = res["t"]
    headers = ["t_s", "alt_m", "lat_deg", "lon_deg", "v_ned_n", "v_ned_e", "v_ned_d", "r_eci_x", "r_eci_y", "r_eci_z"]
    rows = [
        [
            float(t[i]),
            float(res["alt_m"][i]),
            float(res["lat_deg"][i]),
            float(res["lon_deg"][i]),
            float(res["v_ned_m_s"][i, 0]),
            float(res["v_ned_m_s"][i, 1]),
            float(res["v_ned_m_s"][i, 2]),
            float(res["r_eci"][i, 0]),
            float(res["r_eci"][i, 1]),
            float(res["r_eci"][i, 2]),
        ]
        for i in range(len(t))
    ]
    write_csv(data_dir / "reference" / "s1_coriolis_sphere.csv", headers, rows)
    meta = {
        "scenario_id": "S1",
        "title": "Sphère en chute libre sur Terre WGS-84 tournante avec J2 et traînée US76 (proche cas NASA 6)",
        "provenance": make_provenance(),
        "inputs": {
            "t_span_s": [0.0, 30.0],
            "dt_out_s": 0.5,
            "lat_deg": 0.0,
            "lon_deg": 0.0,
            "alt_0_m": 9144.0,
            "mass_kg": 14.5939,
            "s_ref_m2": 0.01824,
            "cd_0": 0.10,
            "enable_j2": True,
            "enable_earth_rotation": True,
            "enable_atmosphere": True,
            "enable_jet_damping": False,
        },
        "invariants": {
            "final_alt_m": float(res["alt_m"][-1]),
            "final_lon_deg": float(res["lon_deg"][-1]),
            "final_v_down_m_s": float(res["v_ned_m_s"][-1, 2]),
            "max_q_norm_err": float(res["max_q_norm_err"][0]),
        },
        "tolerances": {"pos_m": 1e-3, "vel_m_s": 1e-4, "q_norm_err": 1e-12},
        "csv_file": "s1_coriolis_sphere.csv",
        "n_rows": len(rows),
    }
    write_json(data_dir / "reference" / "s1_coriolis_sphere.json", meta)
    return meta


def export_s2(data_dir: Path) -> dict:
    spec = load_default_vehicle()
    t_eval = np.arange(0.0, 120.0 + 0.125, 0.25)
    res = run_vertical_ascent_n2(t_eval, spec=spec, wind=None, tvc_gains=(0.92, 0.67), aero_model="jorgensen",
                                 rtol=1e-8, atol=1e-10, program=PROGRAMME_N2)
    headers = [
        "t_s", "alt_m", "lat_deg", "lon_deg", "v_ned_n", "v_ned_e", "v_ned_d",
        "mass_kg", "theta_deg", "q_dyn_pa", "p_amb_pa", "mach", "throttle",
    ]
    rows = []
    q_max = 0.0
    t_maxq = 0.0
    for i in range(len(t_eval)):
        h = float(res["alt_m"][i])
        vn = res["v_ned_m_s"][i]
        v_norm = float(np.linalg.norm(vn))
        atm = us76_atmosphere(h)
        q_dyn = 0.5 * atm.density_kg_m3 * v_norm * v_norm
        mach = v_norm / max(atm.sound_speed_m_s, 1.0)
        thr = PROGRAMME_N2.throttle(float(t_eval[i]), q_dyn)
        if q_dyn > q_max:
            q_max = q_dyn
            t_maxq = float(t_eval[i])
        rows.append([
            float(t_eval[i]), h, float(res["lat_deg"][i]), float(res["lon_deg"][i]),
            float(vn[0]), float(vn[1]), float(vn[2]),
            float(res["mass"][i]), float(res["theta_deg"][i]),
            q_dyn, float(atm.pressure_pa), mach, thr,
        ])
    write_csv(data_dir / "reference" / "s2_ascent_n2.csv", headers, rows)
    meta = {
        "scenario_id": "S2",
        "title": "Ascension 6-DOF socle N2 (véhicule générique, moteur 0D, Jorgensen, virage gravitaire 8° + creux 60 %)",
        "provenance": make_provenance(),
        "inputs": {
            "vehicle": "data/vehicles/generique.json",
            "t_span_s": [0.0, 120.0],
            "dt_out_s": 0.25,
            "lat_deg": 28.5,
            "lon_deg": -80.6,
            "azimuth_deg": 90.0,
            "pitch_deg": 90.0,
            "aero_model": "jorgensen",
            "tvc_gains": {"kp": 0.92, "kd": 0.67, "beta_max_deg": 6.0},
            "program": {
                "t_kick_s": PROGRAMME_N2.t_kick_s,
                "kick_deg": PROGRAMME_N2.kick_deg,
                "kick_duration_s": PROGRAMME_N2.kick_duration_s,
                "azimuth_deg": PROGRAMME_N2.azimuth_deg,
                "q_bucket_start_pa": PROGRAMME_N2.q_bucket_start_pa,
                "q_limit_pa": PROGRAMME_N2.q_limit_pa,
                "throttle_min": PROGRAMME_N2.throttle_min,
                "t_bucket_end_s": PROGRAMME_N2.t_bucket_end_s,
            },
            "wind": None,
        },
        "invariants": {
            "max_q_pa": q_max,
            "t_max_q_s": t_maxq,
            "final_alt_m": float(res["alt_m"][-1]),
            "final_mass_kg": float(res["mass"][-1]),
            "final_theta_deg": float(res["theta_deg"][-1]),
            "max_q_norm_err": float(res["max_q_norm_err"][0]),
        },
        "tolerances": {"alt_rel": 1e-4, "mass_kg": 1e-2, "max_q_pa": 50.0},
        "csv_file": "s2_ascent_n2.csv",
        "n_rows": len(rows),
    }
    write_json(data_dir / "reference" / "s2_ascent_n2.json", meta)
    return meta


def export_s4(data_dir: Path) -> dict:
    spec = load_default_vehicle()
    release_times = (2.000, 2.010, 2.020, 2.030)
    pad_params = spec.to_pad_params(release_times_s=release_times)
    res = simulate_pad_liftoff_twang(
        params=pad_params,
        thrust_max_n=245_000.0,
        t_thrust_ramp_s=1.6,
        t_span=(0.0, 3.2),
        dt_out=0.005,
    )
    t = res["t"]
    headers = ["t_s", "z_up_m", "y_lat_m", "theta_deg", "theta_dot_deg_s", "eta_twang", "z_dot_m_s"]
    rows = [
        [
            float(t[i]), float(res["z_up"][i]), float(res["y_lat"][i]),
            float(res["theta_deg"][i]), float(res["theta_dot_deg_s"][i]),
            float(res["eta_twang"][i]), float(res["z_dot"][i]),
        ]
        for i in range(len(t))
    ]
    write_csv(data_dir / "reference" / "s4_pad_twang.csv", headers, rows)
    meta = {
        "scenario_id": "S4",
        "title": "Pas de tir : montée en poussée sur 4 pinces, twang et lâcher asynchrone (+30 ms)",
        "provenance": make_provenance(),
        "inputs": {
            "vehicle": "data/vehicles/generique.json",
            "release_times_s": list(release_times),
            "thrust_max_n": 245000.0,
            "t_thrust_ramp_s": 1.6,
            "t_span_s": [0.0, 3.2],
            "dt_out_s": 0.005,
            "k_axial_post": pad_params.k_axial_post,
            "c_axial_post": pad_params.c_axial_post,
            "k_lat_post": pad_params.k_lat_post,
            "c_lat_post": pad_params.c_lat_post,
            "r_pad_m": pad_params.r_pad_m,
            "dgs_cryo_preload_n": list(pad_params.dgs_cryo_preload_n),
            "f_twang_hz": pad_params.f_twang_hz,
            "zeta_twang": pad_params.zeta_twang,
            "phi_base_twang": pad_params.phi_base_twang,
            "psi_base_twang": pad_params.psi_base_twang,
            "thrust_offset_m": pad_params.thrust_offset_m,
            "umbilical_buzz_n": pad_params.umbilical_buzz_n,
            "umbilical_buzz_hz": pad_params.umbilical_buzz_hz,
            "umbilical_disconnect_z_m": pad_params.umbilical_disconnect_z_m,
        },
        "invariants": {
            "z_eq_0_m": float(res["z_up"][0]),
            "final_z_up_m": float(res["z_up"][-1]),
            "final_y_lat_m": float(res["y_lat"][-1]),
            "max_abs_theta_deg": float(np.max(np.abs(res["theta_deg"]))),
            "max_abs_eta_twang": float(np.max(np.abs(res["eta_twang"]))),
        },
        "tolerances": {"pos_m": 1e-2, "theta_deg": 0.05},
        "csv_file": "s4_pad_twang.csv",
        "n_rows": len(rows),
    }
    write_json(data_dir / "reference" / "s4_pad_twang.json", meta)
    return meta


def export_s5(data_dir: Path) -> dict:
    spec = load_default_vehicle()
    gains_raw = TVCGainsContract.from_json(N2_ROOT / "data" / "generated" / "tvc_gains.json")
    assert gains_raw.flight_n2 is not None, "Section phases.vol_n2 absente de tvc_gains.json"
    fn2 = gains_raw.flight_n2

    # Point Max-Q N2 (t = 46.0 s, PROGRAMME_N2) issu de tvc_gains.json
    raw_json = json.loads((N2_ROOT / "data" / "generated" / "tvc_gains.json").read_text(encoding="utf-8"))
    pt_maxq = [p for p in raw_json["phases"]["vol_n2"]["points_de_vol"] if p["nom"] == "maxq"][0]

    flex_params = spec.to_flex_params(
        t_flight_s=pt_maxq["t_s"],
        p_amb_pa=pt_maxq["p_amb_pa"],
        q_dyn_pa=pt_maxq["q_pa"],
        v_air_m_s=pt_maxq["v_m_s"],
        mass_kg=pt_maxq["masse_kg"],
        throttle=pt_maxq["poussee_frac"],
    )
    vehicle = CoupledFlexibleRocket(params=flex_params, aero_enabled=True)
    from dataclasses import replace as dc_replace

    gains_n2 = dc_replace(
        gains_raw,
        kp=fn2.kp,
        kd=fn2.kd,
        notch_f0_hz=fn2.notch_f0_hz,
        notch_zeta_num=fn2.notch_zeta_num,
        notch_zeta_den=fn2.notch_zeta_den,
    )
    ema_params = EMAParams()
    res = simulate_closed_loop_gust(
        vehicle=vehicle,
        gains=gains_n2,
        ema_params=ema_params,
        use_notch=True,
        wind_gust_m_s=15.0,
        t_span=(0.0, 6.0),
        dt_out=0.005,
    )
    t = res["t"]
    headers = ["t_s", "z_m", "theta_deg", "rho_s_m", "eta_1", "eta_2", "beta_deg", "i_q_a"]
    rows = [
        [
            float(t[i]), float(res["z"][i]), float(res["theta_deg"][i]), float(res["rho_s"][i]),
            float(res["eta_1"][i]), float(res["eta_2"][i]), float(res["beta_deg"][i]), float(res["i_q"][i]),
        ]
        for i in range(len(t))
    ]
    write_csv(data_dir / "reference" / "s5_maxq_gust_17states.csv", headers, rows)
    meta = {
        "scenario_id": "S5",
        "title": "Rafale 1-cosinus (15 m/s) à Max-Q N2 sur modèle couplé 17 états (Orr + EMA ordre 5 + notch + PD)",
        "provenance": make_provenance(),
        "inputs": {
            "flight_point": pt_maxq,
            "flex_params": {
                "m_fixed": flex_params.m_fixed,
                "i_fixed": flex_params.i_fixed,
                "thrust_n": flex_params.thrust_n,
                "l_gimbal": flex_params.l_gimbal,
                "tank_liquid_mass_kg": flex_params.tank_liquid_mass_kg,
                "q_dyn_pa": flex_params.q_dyn_pa,
                "v_air_m_s": flex_params.v_air_m_s,
                "s_ref_m2": flex_params.s_ref_m2,
                "c_na_per_rad": flex_params.c_na_per_rad,
                "x_cp_m": flex_params.x_cp_m,
                "freq_modes_hz": list(flex_params.freq_modes_hz),
                "zeta_modes": list(flex_params.zeta_modes),
                "psi_imu": list(flex_params.psi_imu),
            },
            "gains_vol_n2": {
                "kp": fn2.kp,
                "kd": fn2.kd,
                "notch_f0_hz": fn2.notch_f0_hz,
                "notch_zeta_num": fn2.notch_zeta_num,
                "notch_zeta_den": fn2.notch_zeta_den,
            },
            "use_notch": True,
            "wind_gust_m_s": 15.0,
            "gust_window_s": [0.5, 2.0],
            "t_span_s": [0.0, 6.0],
            "dt_out_s": 0.005,
        },
        "invariants": {
            "max_abs_theta_deg": float(np.max(np.abs(res["theta_deg"]))),
            "max_abs_beta_deg": float(np.max(np.abs(res["beta_deg"]))),
            "max_abs_eta_1": float(np.max(np.abs(res["eta_1"]))),
            "max_abs_iq_a": float(np.max(np.abs(res["i_q"]))),
            "final_abs_theta_deg": float(abs(res["theta_deg"][-1])),
            "nfev_radau": int(res["nfev"][0]),
        },
        "tolerances": {"theta_deg": 0.05, "beta_deg": 0.05},
        "csv_file": "s5_maxq_gust_17states.csv",
        "n_rows": len(rows),
    }
    write_json(data_dir / "reference" / "s5_maxq_gust_17states.json", meta)
    return meta


def main() -> None:
    data_dir = REPO_ROOT / "data"
    (data_dir / "vehicles").mkdir(parents=True, exist_ok=True)
    (data_dir / "gnc").mkdir(parents=True, exist_ok=True)
    (data_dir / "tables").mkdir(parents=True, exist_ok=True)
    (data_dir / "reference").mkdir(parents=True, exist_ok=True)

    # Copier le contrat véhicule unique et les gains GNC dans data/
    veh_raw = json.loads((N2_ROOT / "data" / "vehicle" / "generique.json").read_text(encoding="utf-8"))
    veh_raw["propulsion"]["table_generee"] = "data/tables/propulsion_0d_generique.json"
    write_json(data_dir / "vehicles" / "generique.json", veh_raw)
    shutil.copyfile(N2_ROOT / "data" / "generated" / "tvc_gains.json", data_dir / "gnc" / "tvc_gains_generique.json")

    s3 = export_propulsion_table_and_s3(data_dir)
    s1 = export_s1(data_dir)
    s2 = export_s2(data_dir)
    s4 = export_s4(data_dir)
    s5 = export_s5(data_dir)

    manifest = {
        "schema_version": "1.0",
        "description": "Références exportées par l'oracle Python launchsim-vv-n2 pour la validation du noyau TypeScript.",
        "provenance": make_provenance(),
        "scenarios": {s["scenario_id"]: {"title": s["title"], "invariants": s["invariants"], "n_rows": s["n_rows"]}
                      for s in (s1, s2, s3, s4, s5)},
    }
    write_json(data_dir / "reference" / "manifest.json", manifest)
    print(json.dumps(manifest, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
