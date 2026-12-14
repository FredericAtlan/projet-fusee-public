#!/usr/bin/env python3
"""Audit indépendant du moteur 0D de l'oracle Python (`launchsim.physics.propulsion_0d`) — fiche 48.

Ce script LIT le modèle de Gemini sans le modifier et en tire des mesures que la page de vérification affiche (résultats PRÉCALCULÉS : Python ne tourne
pas dans le navigateur). Toutes les références sont écrites ici, indépendamment des fonctions du modèle (relations isentropiques, bissection de la
relation aire-Mach, formules imprimées des critères de décollement).

Usage (depuis la racine du dépôt) :
  python3 prototypes/audit-independant-12-12/audit_moteur_0d.py
Sortie : data/reference/engine0d_audit.json (empreinte du modèle et des tables d'entrée, versions Python/NumPy/SciPy, commande, date).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import platform
import sys
from pathlib import Path

import numpy as np
import scipy
from scipy.integrate import solve_ivp
from scipy.optimize import root

REPO = Path(__file__).resolve().parents[2]
N2 = REPO / "prototypes" / "launchsim-vv-n2"
sys.path.insert(0, str(N2 / "src"))

from launchsim.contracts import EngineThermoTable  # noqa: E402
from launchsim.physics import propulsion_0d as p0d  # noqa: E402
from launchsim.physics.propulsion_0d import LiquidEngine0DModel, evaluate_nozzle_1d, separation_pressure_ratio  # noqa: E402

TABLE = N2 / "data" / "manual" / "engine_tables.json"
MODEL_FILE = N2 / "src" / "launchsim" / "physics" / "propulsion_0d.py"
R_UNIV_CODATA = 8314.462618  # J/(kmol·K), CODATA 2018


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ------------------------------------------------------------------------------------- références isentropiques (écrites ici)
def cstar_ideal(gamma: float, r_gas: float, t_c: float) -> float:
    """c* = √(γ R T_c) / (γ · (2/(γ+1))^((γ+1)/(2(γ−1)))) : relation isentropique du col bloqué (Sutton & Biblarz ; formule standard)."""
    return math.sqrt(gamma * r_gas * t_c) / (gamma * (2.0 / (gamma + 1.0)) ** ((gamma + 1.0) / (2.0 * (gamma - 1.0))))


def area_ratio(mach: float, gamma: float) -> float:
    g1, gm1 = gamma + 1.0, gamma - 1.0
    return (1.0 / mach) * ((2.0 / g1) * (1.0 + 0.5 * gm1 * mach * mach)) ** (g1 / (2.0 * gm1))


def mach_exit(eps: float, gamma: float) -> float:
    """Branche supersonique de la relation aire-Mach par BISSECTION (le modèle utilise un Newton : méthode différente)."""
    lo, hi = 1.0 + 1e-12, 30.0
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        if area_ratio(mid, gamma) < eps:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def main() -> None:
    out: dict = {"schema": "audit-moteur-0d/1"}
    thermo = EngineThermoTable.from_json(TABLE)
    raw = json.loads(TABLE.read_text(encoding="utf-8"))
    cea = raw["cea"]

    # 1. Constante universelle
    out["r_universel"] = {"modele": p0d.__dict__.get("R_UNIVERSAL", None) or __import__("launchsim.contracts", fromlist=["R_UNIVERSAL"]).R_UNIVERSAL, "codata_2018": R_UNIV_CODATA}

    # 2. Cohérence de la grille thermochimique (saisie à la main) : c* tabulé contre c* isentropique de (T_c, γ, M)
    pc_bar = np.asarray(cea["pc_bar"])
    mr = np.asarray(cea["mr"])
    grid = []
    for i, pcb in enumerate(pc_bar):
        for j, m in enumerate(mr):
            tc = cea["Tc_K"][i][j]
            g = cea["gamma_chamber"][i][j]
            mw = cea["mol_wt_g_mol"][i][j]
            cs_tab = cea["cstar_m_s"][i][j]
            cs_id = cstar_ideal(g, R_UNIV_CODATA / mw, tc)
            grid.append({"pc_bar": float(pcb), "mr": float(m), "tc_k": tc, "gamma": g, "mw": mw, "cstar_tab": cs_tab, "cstar_ideal": cs_id, "ratio": cs_tab / cs_id})
    ratios = [g["ratio"] for g in grid]
    out["grille_thermo"] = {"points": grid, "ratio_min": min(ratios), "ratio_max": max(ratios), "ratio_moyen": float(np.mean(ratios))}

    # 3. Démarrage 0 → 8 s : intégration par défaut (Radau, rtol 1e-6) puis deux autres méthodes plus serrées
    model = LiquidEngine0DModel(thermo=thermo)
    runs = {}
    for name, meth, rtol, atol in [("radau_defaut", "Radau", 1e-6, 1e-8), ("radau_serre", "Radau", 1e-10, 1e-12), ("bdf_serre", "BDF", 1e-10, 1e-12), ("lsoda_serre", "LSODA", 1e-10, 1e-12)]:
        r = model.simulate_startup(t_span=(0.0, 8.0), dt_out=0.01, method=meth, rtol=rtol, atol=atol)
        runs[name] = r
    ref = runs["radau_serre"]

    def reldiff(a: np.ndarray, b: np.ndarray) -> float:
        scale = np.maximum(np.abs(b), 1e-3 * np.max(np.abs(b)))
        return float(np.max(np.abs(a - b) / scale))

    out["integrateur"] = {
        k: {"nfev": int(v["nfev"][0]), "ecart_pc": reldiff(v["pc_pa"], ref["pc_pa"]), "ecart_poussee": reldiff(v["thrust_n"], ref["thrust_n"]), "ecart_omega": reldiff(v["omega_tp"], ref["omega_tp"])}
        for k, v in runs.items()
        if k != "radau_serre"
    }

    # 4. État final : point fixe ? (résidu du second membre et racine voisine)
    res = runs["radau_serre"]
    yend = np.array([res["rho_c"][-1], res["rho_u_c"][-1], res["mdot_ox"][-1], res["mdot_fuel"][-1], res["omega_tp"][-1], res["y_ox"][-1]])
    f_end = model.rhs(8.0, yend)
    scales = np.maximum(np.abs(yend), 1e-6)
    out["regime_etabli"] = {"residu_relatif_max_par_seconde": float(np.max(np.abs(f_end) / scales)), "etat_final": yend.tolist()}
    sol = root(lambda y: model.rhs(8.0, y) / scales, yend, method="hybr", tol=1e-14)
    out["regime_etabli"]["racine_voisine_ecart_relatif"] = float(np.max(np.abs(sol.x - yend) / scales))

    # 5. Identités physiques de l'état final recalculées ici
    rho_c, rho_u, mox, mfu, om, yox = yend
    p = model.params
    yox_s = float(p0d.smooth_clamp(yox, 0.45, 0.90, eps=0.01))
    mr_end = yox_s / (1.0 - yox_s)
    _, g_est, _, _ = thermo.query(max(0.15 * rho_u, 101325.0), mr_end)
    pc_est = max((g_est - 1.0) * rho_u, 0.5 * 101325.0)
    t_ad, gamma, r_gas, cstar_tab = thermo.query(pc_est, mr_end)
    pc = max((gamma - 1.0) * rho_u, 0.5 * 101325.0)
    t_c = max(pc / (max(rho_c, 0.05) * r_gas), 220.0)
    a_t = p.nozzle.area_throat
    mdot_in = mox + mfu
    mdot_noz = float(p0d.compute_throat_mdot(pc, t_c, gamma, r_gas, 101325.0, a_t))
    cstar_implied = pc * a_t / mdot_noz
    cstar_formula = cstar_ideal(gamma, r_gas, t_c)
    out["identites_etat_final"] = {
        "pc_pa": pc, "tc_k": t_c, "t_ad_k": t_ad, "gamma": gamma, "r_gas": r_gas, "mr": mr_end, "cstar_table_interpole": cstar_tab,
        "debit_entrant": mdot_in, "debit_col": mdot_noz, "bilan_masse_ecart_relatif": (mdot_in - mdot_noz) / mdot_noz,
        "cstar_implicite_pc_At_sur_mdot": cstar_implied, "cstar_isentropique": cstar_formula, "ecart_cstar_relatif": cstar_implied / cstar_formula - 1.0,
        "rapport_tc_sur_tad": t_c / t_ad, "attendu_tc_sur_tad": 1.0 - p.q_wall_frac,
        "cstar_implicite_sur_table": cstar_implied / cstar_tab,
        "aire_col_m2": a_t, "aire_sortie_m2": p.nozzle.area_exit, "rapport_detente": p.nozzle.expansion_ratio,
    }
    # équilibre de l'arbre : couple turbine = couple pompe + frottement
    w_pos = float(p0d._soft_pos(om, eps=2.0))
    p_pump = p.p_tank_ox + p.k_pump_ox * w_pos**2
    dp_ox = float(p0d._soft_pos(p_pump - p.p_tank_ox, eps=1e3))
    dp_fu = float(p0d._soft_pos(p.p_tank_fuel + p.k_pump_fuel * w_pos**2 - p.p_tank_fuel, eps=1e3))
    p_hyd = max(mox, 0) * dp_ox / thermo.rho_ox + max(mfu, 0) * dp_fu / thermo.rho_fuel
    tau_pump = p_hyd / (p.eta_pump * max(w_pos, 50.0))
    droop = float(p0d._soft_pos(1.0 - w_pos / p.omega_runaway, eps=0.02))
    tau_turb = p.k_turb_pc * float(p0d._soft_pos(pc - 101325.0, eps=2e3)) * droop
    out["identites_etat_final"]["arbre"] = {"omega_rad_s": om, "tau_turbine": tau_turb, "tau_pompe": tau_pump, "frottement": p.b_shaft * om, "residu_relatif": (tau_turb - tau_pump - p.b_shaft * om) / tau_turb}
    # équilibre hydraulique de chaque conduite
    for nom, m_dot, rho, r_open, tank in (("ox", mox, thermo.rho_ox, p.r_hyd_ox_open, p.p_tank_ox), ("fuel", mfu, thermo.rho_fuel, p.r_hyd_fuel_open, p.p_tank_fuel)):
        dp = tank + (p.k_pump_ox if nom == "ox" else p.k_pump_fuel) * w_pos**2 - pc
        loss = r_open * m_dot * abs(m_dot) / (2.0 * rho)
        out["identites_etat_final"][f"hydraulique_{nom}"] = {"dp_disponible": dp, "perte_vannes": loss, "residu_relatif": (dp - loss) / dp}

    # 6. Théorie isentropique indépendante de la tuyère, à l'état final
    eps = p.nozzle.expansion_ratio
    me = mach_exit(eps, gamma)
    te = t_c / (1.0 + 0.5 * (gamma - 1.0) * me * me)
    pe = pc * (1.0 + 0.5 * (gamma - 1.0) * me * me) ** (-gamma / (gamma - 1.0))
    ve = me * math.sqrt(gamma * r_gas * te)
    lam = p.nozzle.divergence_factor
    a_e = p.nozzle.area_exit
    f_vac_ideal_attendu = lam * mdot_noz * ve + pe * a_e
    # le modèle à p_amb = 0 (vide) et à p_amb = 101325 Pa (niveau de la mer)
    ns_vac = evaluate_nozzle_1d(pc_pa=pc, t_chamber_k=t_c, gamma=gamma, r_gas=r_gas, p_amb=0.0, nozzle=p.nozzle, criterion=model.criterion, params=p)
    ns_sl = evaluate_nozzle_1d(pc_pa=pc, t_chamber_k=t_c, gamma=gamma, r_gas=r_gas, p_amb=101325.0, nozzle=p.nozzle, criterion=model.criterion, params=p)
    tab = json.loads((REPO / "data" / "tables" / "propulsion_0d_generique.json").read_text(encoding="utf-8"))["steady_state"]
    out["tuyere_isentropique"] = {
        "mach_sortie": me, "t_sortie_k": te, "p_sortie_pa": pe, "v_sortie_m_s": ve, "facteur_divergence": lam,
        "cf_vide_ideal_sans_divergence": (mdot_noz * ve + pe * a_e) / (pc * a_t), "cf_vide_attendu_avec_divergence": f_vac_ideal_attendu / (pc * a_t),
        "poussee_vide_attendue_n": f_vac_ideal_attendu, "poussee_vide_modele_n": ns_vac.thrust_axial_n, "poussee_sol_modele_n": ns_sl.thrust_axial_n,
        "poussee_sol_table_n": tab["thrust_sl_ss_n"], "poussee_vide_table_n": tab["thrust_vac_ss_n"],
        "decolle_au_sol": bool(ns_sl.separated), "x_sep_sol_m": ns_sl.x_sep_active, "longueur_m": p.nozzle.length,
        "mach_sortie_modele": float(ns_vac.mach_profile[-1]), "isp_vide_s": ns_vac.thrust_axial_n / (mdot_noz * 9.80665), "isp_sol_s": ns_sl.thrust_axial_n / (mdot_noz * 9.80665),
        "cf_vide_ideal_courant_g": (mdot_noz * ve + pe * a_e) / (pc * a_t),
    }

    # 7. Critères de décollement : valeurs du modèle contre les formules IMPRIMÉES de NASA TM-77396 (Schmucker 1974), éq. (10) et (11)
    machs = np.array([1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0])
    npr = 85.0
    crit = {}
    for c in ("schmucker", "stark", "summerfield", "kalt_badal"):
        crit[c] = separation_pressure_ratio(machs, npr * 101325.0, 101325.0, c).tolist()
    printed_sch = (np.maximum(1.88 * machs - 1.0, 1e-9) ** -0.64).tolist()
    printed_kb = [0.667 * npr ** -0.2] * len(machs)
    out["criteres_decollement"] = {"mach": machs.tolist(), "npr": npr, "modele": crit, "imprime_schmucker_eq11": printed_sch, "imprime_kalt_bendall_eq10": printed_kb, "summerfield_modele": 0.35, "summerfield_imprime_tm77396_p37": 0.4,
                                  "stark_modele_formule": "pi/(3 M) borné à 0,95 ; NON vérifié (article de Stark non ouvert)"}

    # 8. Chronologie du démarrage (information)
    t = res["t"]
    pc_arr = res["pc_pa"]
    pcf = pc_arr[-1]
    def first_above(frac):
        idx = np.where(pc_arr >= frac * pcf)[0]
        return float(t[idx[0]]) if idx.size else None
    out["chronologie"] = {"pc_final_pa": float(pcf), "t_50pct_s": first_above(0.5), "t_90pct_s": first_above(0.9), "t_99pct_s": first_above(0.99), "depassement_pc_relatif": float(np.max(pc_arr) / pcf - 1.0),
                          "poussee_finale_n": float(res["thrust_n"][-1]), "debit_final_kg_s": float(res["mdot_noz"][-1]), "pic_charge_laterale_n": float(np.max(np.abs(res["side_load_n"]))),
                          "decollement_pendant_le_demarrage": bool(np.any(res["x_sep_m"] < p.nozzle.length - 1e-9))}
    # courbes sous-échantillonnées pour la page (tous les 0,1 s)
    sl = slice(0, None, 10)
    out["courbes"] = {"t": res["t"][sl].tolist(), "pc_bar": (res["pc_pa"][sl] / 1e5).tolist(), "poussee_kn": (res["thrust_n"][sl] / 1e3).tolist(), "debit_col": res["mdot_noz"][sl].tolist(), "debit_entrant": (res["mdot_ox"][sl] + res["mdot_fuel"][sl]).tolist()}

    # 8 bis. Conservation de la masse de la chambre sur tout le transitoire : Δ(ρ_c·V) = ∫(ṁ_entrant − ṁ_col) dt (quadrature trapézoïdale, dt = 10 ms)
    t_all = res["t"]
    m_in_all = res["mdot_ox"] + res["mdot_fuel"]
    m_in_pos = np.maximum(m_in_all, 0.0)
    integ = float(np.trapz(m_in_pos - res["mdot_noz"], t_all))
    dm_chambre = float((res["rho_c"][-1] - res["rho_c"][0]) * p.v_chamber)
    out["conservation_masse"] = {"variation_masse_chambre_kg": dm_chambre, "integrale_debits_kg": integ, "ecart_kg": integ - dm_chambre, "masse_totale_entree_kg": float(np.trapz(m_in_pos, t_all))}

    # 8 ter. Contour de la tuyère (Bézier d'ordre 2 « de Rao ») : propriétés géométriques écrites ici
    nz = p.nozzle
    dr = np.diff(nz.r) / np.diff(nz.x)
    out["contour_tuyere"] = {
        "rapport_aire_col": float(nz.area_ratio[0]), "rapport_aire_sortie": float(nz.area_ratio[-1]), "rapport_detente_demande": float(nz.expansion_ratio),
        "rayon_sortie_m": float(nz.r[-1]), "rayon_sortie_attendu_m": float(nz.r_throat * math.sqrt(nz.expansion_ratio)),
        "pente_initiale_deg": float(math.degrees(math.atan(dr[0]))), "pente_finale_deg": float(math.degrees(math.atan(dr[-1]))), "theta_n_demande_deg": nz.theta_n_deg, "theta_e_demande_deg": nz.theta_e_deg,
        "longueur_m": float(nz.x[-1]), "monotone": bool(np.all(dr > 0)),
    }

    # 8 quater. Position du décollement : algorithme indépendant (Mach par bissection station par station, critères imprimés) contre le modèle
    seps = []
    for pc_bar_test in (4.0, 8.0, 15.0, 30.0, 60.0):
        pct = pc_bar_test * 1e5
        mr_t = 3.35
        _, gam, rg, _ = thermo.query(pct, mr_t)
        tc_t = 3500.0
        ns = evaluate_nozzle_1d(pc_pa=pct, t_chamber_k=tc_t, gamma=gam, r_gas=rg, p_amb=101325.0, nozzle=nz, criterion="schmucker", params=p)
        # référence : première station dont la pression pariétale idéale passe sous (p_amb · (1,88 M − 1)^−0,64) [éq. (11) du rapport]
        x_ref = nz.length
        for k in range(nz.n_stations):
            m_k = max(mach_exit(max(float(nz.area_ratio[k]), 1.0 + 1e-9), gam), 1.05) if nz.area_ratio[k] > 1.0 + 1e-9 else 1.0
            p_w = pct * (1.0 + 0.5 * (gam - 1.0) * m_k * m_k) ** (-gam / (gam - 1.0))
            crit_k = 101325.0 * max(1.88 * max(m_k, 1.05) - 1.0, 0.15) ** -0.64
            if p_w < crit_k:
                x_ref = float(nz.x[k])
                break
        seps.append({"pc_bar": pc_bar_test, "x_sep_modele_m": float(ns.x_sep_schmucker), "x_sep_reference_m": x_ref, "decolle_modele": bool(ns.separated)})
    out["position_decollement"] = seps

    # 8 quinquies. Données de référence pour VALIDER le portage TypeScript (packages/kernel/src/physics/engine_0d.ts) : le Python est l'oracle
    samples = []
    for pcb, mrv in [(10.0, 2.6), (13.7, 2.9), (30.0, 3.0), (45.0, 3.2), (60.0, 3.4), (71.3, 3.0), (86.0, 3.35), (90.0, 3.8), (105.0, 3.1), (120.0, 3.8), (4.0, 3.35), (150.0, 3.35), (86.0, 2.0), (86.0, 4.5)]:
        tad, gam, rg, cs = thermo.query(pcb * 1e5, mrv)
        samples.append({"pc_bar": pcb, "mr": mrv, "t_ad": tad, "gamma": gam, "r_gas": rg, "cstar": cs})
    nozzle_samples = []
    for pct, tct, gam_t, rg_t, pa in [(8.6e6, 3554.0, 1.145, 370.5, 101325.0), (30e5, 3400.0, 1.14, 380.0, 101325.0), (12e5, 3300.0, 1.15, 390.0, 101325.0), (4e5, 3000.0, 1.16, 400.0, 101325.0), (8.6e6, 3554.0, 1.145, 370.5, 0.0), (60e5, 3500.0, 1.145, 372.0, 101325.0)]:
        for crit in ("nominal_mid", "schmucker"):
            ns = evaluate_nozzle_1d(pc_pa=pct, t_chamber_k=tct, gamma=gam_t, r_gas=rg_t, p_amb=pa, nozzle=nz, t_sim=0.37, criterion=crit, params=p)
            nozzle_samples.append({"pc": pct, "tc": tct, "gamma": gam_t, "r_gas": rg_t, "p_amb": pa, "critere": crit, "t_sim": 0.37, "poussee": ns.thrust_axial_n, "debit": ns.mdot_nozzle, "x_sep": ns.x_sep_active, "decolle": bool(ns.separated), "side_load": ns.side_load_total_n, "mach_sortie": float(ns.mach_profile[-1])})
    dflt = runs["radau_defaut"]
    keep = slice(0, None, 10)
    out["reference_portage"] = {
        "thermo": samples, "tuyere": nozzle_samples,
        "demarrage_radau_defaut": {k: dflt[k][keep].tolist() for k in ("t", "pc_pa", "tc_k", "thrust_n", "mdot_noz", "omega_tp", "mr", "x_sep_m", "side_load_n", "mdot_ox", "mdot_fuel", "rho_c", "rho_u_c", "y_ox")},
        "demarrage_radau_serre": {k: ref[k][keep].tolist() for k in ("t", "pc_pa", "thrust_n", "omega_tp")},
        "valeurs_courtes": {"t": dflt["t"][:41:4].tolist(), "side_load_n": dflt["side_load_n"][:41:4].tolist()},
    }

    # 9. Provenance
    out["provenance"] = {
        "outil": "prototypes/audit-independant-12-12/audit_moteur_0d.py",
        "commande": "python3 prototypes/audit-independant-12-12/audit_moteur_0d.py",
        "python": platform.python_version(), "numpy": np.__version__, "scipy": scipy.__version__,
        "genere_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sha256_modele": sha(MODEL_FILE), "sha256_table_entree": sha(TABLE),
    }
    dest = REPO / "data" / "reference" / "engine0d_audit.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("écrit", dest, round(dest.stat().st_size / 1024, 1), "Ko")


if __name__ == "__main__":
    main()
