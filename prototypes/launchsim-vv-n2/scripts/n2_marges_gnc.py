"""Socle N2 : marges de stabilité GNC aux points de vol de l'ascension N2 (véhicule unique).

La synthèse v6 (`stage1_design_gnc.py`) vérifiait ses gains sur 3 points de vol définis par (q, V) seulement,
avec un véhicule souple fixe (21,2 t, 220 kN, C_Nα 3,2, CP 3 m devant le CG). Ici, les 3 points sont pris sur
l'ascension N2 aux mêmes niveaux de q (4 kPa, 16 kPa en montée, puis le Max-Q réel), et le modèle souple est
dérivé du fichier véhicule à l'instant correspondant (masse, inertie, poussée à la pression locale, aéro de
Jorgensen linéarisée). Même grille de dispersion (f1 ×9, pente IMU ×3) et même calcul exact des marges.

Usage :
  python scripts/n2_marges_gnc.py                 # vérifie les gains du contrat
  python scripts/n2_marges_gnc.py --synthese      # re-synthétise kp, kd, notch sur la grille N2
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import stage1_design_gnc as s1  # noqa: E402

from launchsim.contracts import TVCGainsContract  # noqa: E402
from launchsim.core.atmosphere import us76_atmosphere  # noqa: E402
from launchsim.core.solver import PROGRAMME_N2, run_vertical_ascent_n2  # noqa: E402
from launchsim.physics.coupled_flex import (  # noqa: E402
    CoupledFlexibleRocket,
    evaluate_exact_margins_17,
    precompute_plant_modal_frf,
)
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams  # noqa: E402
from launchsim.vehicle import load_default_vehicle  # noqa: E402

Q_LEVELS = (("post_liftoff", 4_000.0), ("pre_maxq", 16_000.0))


def flight_points_n2(spec, program=PROGRAMME_N2) -> list[dict]:
    """Points de vol aux mêmes niveaux de q que la v6, sur la montée N2 (virage gravitaire par défaut)."""
    t = np.arange(0.0, 90.0 + 0.25, 0.25)
    r = run_vertical_ascent_n2(t, spec=spec, wind=None, rtol=1e-8, atol=1e-10, program=program)
    v = np.linalg.norm(r["v_ned_m_s"], axis=1)
    atm = [us76_atmosphere(float(h)) for h in r["alt_m"]]
    q = np.array([0.5 * a.density_kg_m3 * vv * vv for a, vv in zip(atm, v)])
    i_max = int(np.argmax(q))
    pts = []
    for name, q_lvl in Q_LEVELS:
        i = int(np.nonzero(q[: i_max + 1] >= q_lvl)[0][0])
        pts.append((name, i))
    pts.append(("maxq", i_max))
    thr = (lambda i: program.throttle(float(t[i]), float(q[i]))) if program is not None else (lambda i: 1.0)
    return [{"nom": n, "t_s": float(t[i]), "q_pa": float(q[i]), "v_m_s": float(v[i]), "alt_m": float(r["alt_m"][i]),
             "p_amb_pa": float(atm[i].pressure_pa), "masse_kg": float(r["mass"][i]), "poussee_frac": thr(i)}
            for n, i in pts]


def build_plants(spec, points):
    ema = EMAActuator5thOrder(EMAParams())
    plants = []
    for pt in points:
        base = spec.to_flex_params(pt["t_s"], pt["p_amb_pa"], q_dyn_pa=pt["q_pa"], v_air_m_s=pt["v_m_s"],
                                   mass_kg=pt["masse_kg"], throttle=pt["poussee_frac"])
        for f1 in s1.F1_SCALES:
            for psi in s1.PSI_SCALES:
                from dataclasses import replace
                p = replace(base, freq_modes_hz=(3.6 * f1, 10.2), psi_imu=(0.0020 * psi, 0.0010 * psi))
                plants.append((pt["nom"], f1, psi, precompute_plant_modal_frf(CoupledFlexibleRocket(params=p), ema)))
    return plants


def evaluate(plants, kp, kd, f0, zn, zd):
    recs = []
    for name, f1, psi, pd in plants:
        m = evaluate_exact_margins_17(pd, kp, kd, f0, zn, zd)
        recs.append({"flight_point": name, "f1_scale": f1, "psi_imu_scale": psi,
                     "lfgm_dB": m["lfgm_dB"], "hfgm_dB": m["hfgm_dB"], "phase_margin_deg": m["phase_margin_deg"],
                     "delay_margin_ms": m["delay_margin_ms"], "max_closed_loop_re_s_inv": m["max_closed_loop_re_s_inv"],
                     "max_oscillatory_re_s_inv": m["max_oscillatory_re_s_inv"]})
    return recs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--synthese", action="store_true")
    ap.add_argument("--depart-n2", action="store_true", help="re-synthèse depuis les gains vol_n2 du contrat")
    ap.add_argument("--out", type=Path, default=Path("outputs/n2_marges_gnc.json"))
    ap.add_argument("--vertical", action="store_true", help="montée verticale (sans virage gravitaire)")
    a = ap.parse_args()
    spec = load_default_vehicle()
    pts = flight_points_n2(spec, program=None if a.vertical else PROGRAMME_N2)
    plants = build_plants(spec, pts)
    g = TVCGainsContract.from_json("data/generated/tvc_gains.json")
    res = {"points_de_vol": pts, "seuils": s1.THRESHOLDS}
    sets = {"gains_v6": (g.kp, g.kd, g.notch_f0_hz, g.notch_zeta_num, g.notch_zeta_den)}
    if g.flight_n2 is not None:
        f = g.flight_n2
        sets["gains_vol_n2_contrat"] = (f.kp, f.kd, f.notch_f0_hz, f.notch_zeta_num, f.notch_zeta_den)
    if a.synthese:
        # Point de départ : les gains v6 (stables sur la grille N2). Le x0 de la v6, (1,2 ; 0,8 ; 3,6 ; 1,0), est
        # instable sur la grille N2 : Nelder-Mead y reste coincé sur le plateau de pénalité.
        s1.X0_START = (g.kp, g.kd, g.notch_f0_hz, g.notch_zeta_den)
        if "--depart-n2" in sys.argv and g.flight_n2 is not None:
            f = g.flight_n2
            s1.X0_START = (f.kp, f.kd, f.notch_f0_hz, f.notch_zeta_den)
        (kp, kd, f0, zd), meta = s1.synthesize_controller(plants)
        sets["synthese_n2"] = (kp, kd, f0, s1.ZETA_NUM_FIXED, zd)
        res["synthese_meta"] = meta
    for nom, gs in sets.items():
        recs = evaluate(plants, *gs)
        nom_env, _ = s1.summarize_envelope([r for r in recs if r["f1_scale"] == 1.0 and r["psi_imu_scale"] == 1.0])
        disp_env, worst = s1.summarize_envelope(recs)
        ok = (disp_env["lfgm_min_dB"] >= 6 and disp_env["hfgm_min_dB"] >= 6 and disp_env["phase_margin_min_deg"] >= 30
              and disp_env["delay_margin_min_ms"] >= 100 and disp_env["worst_closed_loop_re_s_inv"] < -0.01)
        par_point = {}
        for pt in pts:
            sub = [r for r in recs if r["flight_point"] == pt["nom"]]
            e, _ = s1.summarize_envelope(sub)
            par_point[pt["nom"]] = e
        res[nom] = {"gains": dict(zip(["kp", "kd", "f0_hz", "zeta_num", "zeta_den"], gs)), "conforme": ok,
                    "enveloppe_nominale": nom_env, "enveloppe_dispersee": disp_env, "pires_cas": worst,
                    "par_point_disperse": par_point}
        print(nom, "conforme" if ok else "NON CONFORME", json.dumps(res[nom]["gains"]))
        for k, v in par_point.items():
            print("  ", k, v)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(pts, indent=1))


if __name__ == "__main__":
    main()
