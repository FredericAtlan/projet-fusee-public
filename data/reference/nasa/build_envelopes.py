#!/usr/bin/env python3
"""Construit les enveloppes multi-outils NASA (NESC Academy, NASA/TM-2015-218675) à partir des archives ZIP officielles.

Entrée : les archives `Atmos_NN_*.zip` (CSV par outil, unités US). Sortie : un JSON par cas, en unités SI (1 ft = 0,3048 m exact),
échantillonné tous les 0,5 s, avec pour chaque grandeur la moyenne, le minimum, le maximum et l'étendue sur les outils présents.
Provenance écrite dans chaque fichier : outil, commande, dates, empreinte sha256 de l'archive.

Usage : python3 build_envelopes.py <dossier_des_zip> <dossier_de_sortie> [cas ...]
        (cas : 01 06 09 10 ; par défaut tous)
Bibliothèque standard uniquement.
"""
import csv, glob, hashlib, io, json, os, platform, sys, zipfile
from datetime import datetime, timezone

FT = 0.3048
CASES = {
    "01": ("Atmos_01_DroppedSphere.zip", "NASA_Atmos_01", "Atmospheric Case 01: Dragless Sphere, Rotating Ellipsoidal Earth (WGS-84), J2 gravitation, No Wind"),
    "06": ("Atmos_06_DroppedSphereEllipsoidalNoWind.zip", "NASA_Atmos_06", "Atmospheric Case 06: Dropped Sphere, Rotating Ellipsoidal Earth (WGS-84), No Wind"),
    "09": ("Atmos_09_EastwardCannonball.zip", "NASA_Atmos_09", "Atmospheric Case 09: Sphere launched ballistically eastward along the Equator (WGS-84, constant CD, No Wind)"),
    "10": ("Atmos_10_NorthwardCannonball.zip", "NASA_Atmos_10", "Atmospheric Case 10: Sphere launched ballistically northward along the Prime Meridian (WGS-84, constant CD, No Wind)"),
}
FIELDS = {  # champ de sortie : (colonne CSV, facteur vers SI)
    "alt_m": ("altitudeMsl_ft", FT),
    "lat_deg": ("latitude_deg", 1.0),
    "lon_deg": ("longitude_deg", 1.0),
    "v_ned_n_m_s": ("feVelocity_ft_s_X", FT),
    "v_ned_e_m_s": ("feVelocity_ft_s_Y", FT),
    "v_ned_d_m_s": ("feVelocity_ft_s_Z", FT),
}
STEP_S = 0.5


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def read_sims(zip_path):
    sims = {}
    with zipfile.ZipFile(zip_path) as z:
        for name in sorted(z.namelist()):
            if "__MACOSX" in name or not name.endswith(".csv"):
                continue
            rows = list(csv.DictReader(io.StringIO(z.read(name).decode("utf-8"))))
            sims[os.path.basename(name)[:-4]] = rows
    return sims


def sample(rows, t):
    best = min(rows, key=lambda r: abs(float(r["time"]) - t))
    if abs(float(best["time"]) - t) > 1e-4:
        raise ValueError(f"pas de ligne proche de t={t}")
    return best


def build(zip_path, case_id, title, url_base):
    sims = read_sims(zip_path)
    n_steps = int(round(30.0 / STEP_S))
    series, spread_max = [], {k: 0.0 for k in FIELDS}
    finals = {}
    for i in range(n_steps + 1):
        t = round(i * STEP_S, 6)
        pt = {"t_s": t}
        for key, (col, k) in FIELDS.items():
            vals = []
            for name, rows in sims.items():
                if col in rows[0]:
                    vals.append(float(sample(rows, t)[col]) * k)
            mean = sum(vals) / len(vals)
            lo, hi = min(vals), max(vals)
            pt[key] = {"mean": round(mean, 9), "min": round(lo, 9), "max": round(hi, 9), "spread": round(hi - lo, 9)}
            spread_max[key] = max(spread_max[key], hi - lo)
        series.append(pt)
    for name, rows in sims.items():
        last = rows[-1]
        finals[name] = {key: round(float(last[col]) * k, 6) for key, (col, k) in FIELDS.items() if col in last}
    return {
        "schema_version": "1.1",
        "case_id": case_id,
        "title": title,
        "source": {
            "report": "NASA/TM-2015-218675 (NESC-RP-12-00770)",
            "url": f"{url_base}/{os.path.basename(zip_path)}",
            "archive_sha256": sha256(zip_path),
            "archive_bytes": os.path.getsize(zip_path),
            "units_converted_from": "US customary (ft, ft/s, deg) to SI (m, m/s, deg) with 1 ft = 0.3048 m exactly",
            "tools_present": sorted(sims),
        },
        "provenance": {
            "tool": "data/reference/nasa/build_envelopes.py",
            "command": "python3 data/reference/nasa/build_envelopes.py <dossier_zip> data/reference/nasa " + case_id[-2:],
            "python_version": platform.python_version(),
            "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "sampling": f"toutes les {STEP_S} s, ligne la plus proche (tolérance 1e-4 s) de chaque outil",
        },
        "max_consensus_spread_over_trajectory": {k: round(v, 9) for k, v in spread_max.items()},
        "final_values_per_simulator": finals,
        "envelope_series": series,
    }


def main():
    src, out = sys.argv[1], sys.argv[2]
    wanted = sys.argv[3:] or list(CASES)
    for c in wanted:
        fn, cid, title = CASES[c]
        data = build(os.path.join(src, fn), cid, title, "https://nescacademy.nasa.gov/src/flightsim/Datasets")
        name = f"atmos_{c}_envelope" + ("_regen" if c == "06" else "") + ".json"
        with open(os.path.join(out, name), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write("\n")
        print(name, "outils:", len(data["source"]["tools_present"]), "étendue max alt:", data["max_consensus_spread_over_trajectory"]["alt_m"])


if __name__ == "__main__":
    main()
