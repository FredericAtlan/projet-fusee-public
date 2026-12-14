#!/usr/bin/env python3
"""Extrait des archives NASA (NESC Academy) l'atmosphère que chaque outil de simulation a utilisée le long de sa trajectoire.

Pour chaque cas et chaque outil : altitude, densité, pression, température, vitesse du son, en SI, échantillonnés à pas fixe.
Conversions exactes : 1 ft = 0,3048 m ; 1 slug/ft³ = 515,378818393 kg/m³ ; 1 lbf/ft² = 47,8802589804 Pa ; T[K] = T[°R]·5/9.
Provenance (outil, commande, date, sha256 de l'archive) écrite dans chaque fichier. Bibliothèque standard uniquement.

Usage : python3 build_atmosphere_series.py <dossier_des_zip> <dossier_de_sortie>
"""
import csv, hashlib, io, json, os, platform, sys, zipfile
from datetime import datetime, timezone

FT, SLUG_FT3, LBF_FT2 = 0.3048, 515.378818393, 47.8802589804
CASES = {  # numéro : (archive, pas d'échantillonnage en s)
    "06": ("Atmos_06_DroppedSphereEllipsoidalNoWind.zip", 0.5),
    "09": ("Atmos_09_EastwardCannonball.zip", 0.5),
    "10": ("Atmos_10_NorthwardCannonball.zip", 0.5),
    "17": ("Atmos_17_TwoStageRocketToOrbit.zip", 2.0),
}
COLS = {"alt_m": ("altitudeMsl_ft", FT), "rho_kg_m3": ("airDensity_slug_ft3", SLUG_FT3), "p_pa": ("ambientPressure_lbf_ft2", LBF_FT2),
        "t_k": ("ambientTemperature_dgR", 5.0 / 9.0), "a_m_s": ("speedOfSound_ft_s", FT)}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def main():
    src, out = sys.argv[1], sys.argv[2]
    for c, (fn, step) in CASES.items():
        zpath = os.path.join(src, fn)
        tools = {}
        with zipfile.ZipFile(zpath) as z:
            for name in sorted(z.namelist()):
                if "__MACOSX" in name or not name.endswith(".csv"):
                    continue
                rows = list(csv.DictReader(io.StringIO(z.read(name).decode("utf-8"))))
                if not all(col in rows[0] for col, _ in COLS.values()):
                    continue
                t = [float(r["time"]) for r in rows]
                pick, series = 0, {k: [] for k in COLS}
                times = []
                n = int(round(float(rows[-1]["time"]) / step))
                for i in range(n + 1):
                    target = i * step
                    j = min(range(len(rows)), key=lambda k: abs(t[k] - target)) if len(rows) < 400 else min(range(max(0, int(target / (t[1] - t[0])) - 3), min(len(rows), int(target / (t[1] - t[0])) + 4)), key=lambda k: abs(t[k] - target))
                    if abs(t[j] - target) > 1e-4:
                        continue
                    times.append(round(target, 6))
                    for k, (col, f) in COLS.items():
                        series[k].append(round(float(rows[j][col]) * f, 9))
                tools[os.path.basename(name)[:-4]] = {"t_s": times, **series}
        data = {
            "schema_version": "1.0",
            "case_id": f"NASA_Atmos_{c}_atmosphere",
            "source": {"report": "NASA/TM-2015-218675 (NESC-RP-12-00770)", "url": "https://nescacademy.nasa.gov/src/flightsim/Datasets/" + fn,
                       "archive_sha256": sha256(zpath), "archive_bytes": os.path.getsize(zpath),
                       "note": "atmosphère US 1976 telle que chaque outil l'a calculée (tables interpolées ou équations selon l'outil) ; les CSV ne disent pas quel outil est quel fichier"},
            "provenance": {"tool": "data/reference/nasa/build_atmosphere_series.py", "command": "python3 data/reference/nasa/build_atmosphere_series.py <dossier_zip> data/reference/nasa",
                           "python_version": platform.python_version(), "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "sampling_s": step},
            "tools": tools,
        }
        with open(os.path.join(out, f"atmos_{c}_atmosphere.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
            f.write("\n")
        print(c, {k: len(v["t_s"]) for k, v in tools.items()})


if __name__ == "__main__":
    main()
