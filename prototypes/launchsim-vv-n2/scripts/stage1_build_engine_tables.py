"""Étage 1 : génère data/generated/engine_tables.json via RocketCEA et CoolProp.

Exécution hors ligne uniquement (dépendances optionnelles [precompute], RocketCEA est GPL-3.0) :
  `python scripts/stage1_build_engine_tables.py`
"""
from __future__ import annotations

from datetime import datetime, timezone
import importlib.metadata
import json
from pathlib import Path
import platform

import CoolProp.CoolProp as CP
import numpy as np
from rocketcea.cea_obj_w_units import CEA_Obj

OUT_PATH = Path("data/generated/engine_tables.json")


def build_cea_grid(ox: str = "LOX", fuel: str = "CH4", eps: float = 16.0) -> dict:
    cea = CEA_Obj(
        oxName=ox,
        fuelName=fuel,
        pressure_units="Pa",
        cstar_units="m/s",
        temperature_units="K",
        sonic_velocity_units="m/s",
        enthalpy_units="J/kg",
        density_units="kg/m^3",
        specific_heat_units="J/kg-K",
    )
    pc_bar = np.linspace(10.0, 120.0, 23)
    mr_grid = np.linspace(2.4, 4.0, 9)

    tc_mat, gamma_mat, mw_mat, cstar_mat = [], [], [], []
    for pc in pc_bar:
        pc_pa = float(pc * 1e5)
        r_tc, r_g, r_mw, r_cs = [], [], [], []
        for mr in mr_grid:
            mr_f = float(mr)
            r_tc.append(round(cea.get_Tcomb(Pc=pc_pa, MR=mr_f), 2))
            mw, gamma = cea.get_Chamber_MolWt_gamma(Pc=pc_pa, MR=mr_f, eps=eps)
            r_g.append(round(gamma, 5))
            r_mw.append(round(mw, 4))
            r_cs.append(round(cea.get_Cstar(Pc=pc_pa, MR=mr_f), 2))
        tc_mat.append(r_tc)
        gamma_mat.append(r_g)
        mw_mat.append(r_mw)
        cstar_mat.append(r_cs)

    return {
        "propellants": {"ox": ox, "fuel": fuel},
        "expansion_ratio": eps,
        "pc_bar": [round(float(x), 2) for x in pc_bar],
        "mr": [round(float(x), 3) for x in mr_grid],
        "Tc_K": tc_mat,
        "gamma_chamber": gamma_mat,
        "mol_wt_g_mol": mw_mat,
        "cstar_m_s": cstar_mat,
    }


def build_propellant_feedline_props() -> dict:
    cases = {
        "LOX": {"fluid": "Oxygen", "T_K": 90.0, "P_Pa": 4.0e5},
        "LCH4": {"fluid": "Methane", "T_K": 111.0, "P_Pa": 4.0e5},
    }
    out = {}
    for key, cfg in cases.items():
        rho = CP.PropsSI("D", "T", cfg["T_K"], "P", cfg["P_Pa"], cfg["fluid"])
        a_sound = CP.PropsSI("A", "T", cfg["T_K"], "P", cfg["P_Pa"], cfg["fluid"])
        visc = CP.PropsSI("V", "T", cfg["T_K"], "P", cfg["P_Pa"], cfg["fluid"])
        p_vap = CP.PropsSI("P", "T", cfg["T_K"], "Q", 0, cfg["fluid"])
        out[key] = {
            "T_K": cfg["T_K"],
            "P_tank_Pa": cfg["P_Pa"],
            "rho_kg_m3": round(rho, 3),
            "sound_speed_m_s": round(a_sound, 2),
            "viscosity_Pa_s": float(f"{visc:.4e}"),
            "vapor_pressure_Pa": round(p_vap, 1),
        }
    return out


def main() -> None:
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema_version": "1.0",
        "origin": "généré par scripts/stage1_build_engine_tables.py",
        "provenance": {
            "tool": "scripts/stage1_build_engine_tables.py",
            "python_version": platform.python_version(),
            "rocketcea_version": importlib.metadata.version("rocketcea"),
            "coolprop_version": importlib.metadata.version("CoolProp"),
            "command": "python scripts/stage1_build_engine_tables.py",
            "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        "cea": build_cea_grid(),
        "feedline_fluids": build_propellant_feedline_props(),
    }
    OUT_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Écrit : {OUT_PATH}")


if __name__ == "__main__":
    main()
