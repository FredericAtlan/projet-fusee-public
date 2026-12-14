#!/usr/bin/env python3
"""Régénère apps/public/preuves/MANIFEST.json : liste des copies de sources conservées, avec taille, sha256, origine et droits.

Usage : python3 scripts/preuves_manifest.py   (bibliothèque standard uniquement)
Chaque entrée dit : où est la copie, d'où elle vient, quand, quelles sources de catalogue/verifications/_sources.json elle prouve,
et ce que l'on peut en faire. Les copies sont des ARCHIVES (aucune modification) ; leur empreinte permet de détecter toute altération.
"""
import hashlib, json, os, sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, "apps", "public", "preuves")
DL = "2026-12-12"
NESC = "https://nescacademy.nasa.gov"
US_GOV = "Œuvre du gouvernement des États-Unis (NASA) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution."

E = []  # (chemin relatif à BASE, url, sources, droits, note)
for n, name in [("01", "Atmos_01_DroppedSphere"), ("04", "Atmos_04_DroppedSphereRoundNonRotation"), ("05", "Atmos_05_DroppedSphereRoundRotation"),
                ("06", "Atmos_06_DroppedSphereEllipsoidalNoWind"), ("09", "Atmos_09_EastwardCannonball"), ("10", "Atmos_10_NorthwardCannonball"), ("17", "Atmos_17_TwoStageRocketToOrbit")]:
    used = {"01": "épreuve terre-nasa-cas1", "06": "enveloppe data/reference/nasa/atmos_06_envelope.json (Gemini) et sa reconstruction ; épreuve atm-nasa-bas", "09": "épreuves terre-nasa-cas9 et atm-nasa-bas", "10": "épreuves terre-nasa-cas10 et atm-nasa-bas", "17": "épreuves atm-nasa-fusee et atm-haute-altitude (atmosphère vue par trois outils, 0 à 251 km)"}.get(n, "non utilisé : le noyau n'a pas de Terre ronde (cas 4 et 5)")
    E.append((f"nasa/datasets/{name}.zip", f"{NESC}/src/flightsim/Datasets/{name}.zip", ["V21"] if n == "17" else ["V19"], US_GOV, f"CSV de {'trois' if n == '17' else 'six'} outils NASA ; utilisé par : {used}"))
E.append(("noaa/US_Standard_Atmosphere_1976_NASA-TM-X-74335.pdf", "https://www.ngdc.noaa.gov/stp/space-weather/online-publications/miscellaneous/us-standard-atmosphere-1976/us-standard-atmosphere_st76-1562_noaa.pdf", ["V20"],
          "Document du gouvernement des États-Unis (NOAA, NASA, USAF) : en principe sans droit d'auteur ; copie d'un numérisé (texte OCR peu fiable : les valeurs ont été lues sur les images)", "NOAA-S/T 76-1562 = NASA-TM-X-74335, 243 pages ; tableaux 2 à 4 (p. 2-3), tableau I (p. 51 à 69), erratum joint"))
E.append(("nasa/propulsion/NASA_CR-205359_Bradley_AIAA-97-2687_SSME_start.pdf", "https://ntrs.nasa.gov/api/citations/19970028362/downloads/19970028362.pdf", ["V28"],
          "Œuvre financée par la NASA (NASA CR-205359) ; copyright AIAA 1997 mentionné sur le document : copie d'archive pour vérification, redistribution à vérifier.", "AIAA 97-2687, 16 pages ; figures 12 et 14 : démarrage du SSME"))
E.append(("nasa/propulsion/NASA_CR-195478_Binder_RL10A-3-3A_transient_model.pdf", "https://ntrs.nasa.gov/api/citations/19950022693/downloads/19950022693.pdf", ["V29"],
          "Œuvre du gouvernement des États-Unis (NASA CR-195478) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution.", "26 pages ; figure 8 : démarrage d'un essai au sol du RL10A-3-3A, simulation contre mesure"))
E.append(("nasa/propulsion/NASA_TM-77396_Schmucker_1984.pdf", "https://ntrs.nasa.gov/api/citations/19840011402/downloads/19840011402.pdf", ["V26"],
          "Œuvre du gouvernement des États-Unis (NASA) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution.", "NASA TM-77396 (1984, traduction de Schmucker, « Flow processes in overexpanded chemical rocket nozzles. Part 1: Flow separation »), 55 pages, couche de texte OCR ; critères de décollement p. 37-38 (PDF p. 43-44)"))
E.append(("nasa/aerodynamique/NASA_TN_D-2829_Carter_1965_Saturn_IB_transonic.pdf", "https://ntrs.nasa.gov/api/citations/19650015946/downloads/19650015946.pdf", ["V30"],
          "Œuvre du gouvernement des États-Unis (NASA TN D-2829) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution.", "26 pages, scan ; figure 11 : C_Nα, C_mα et x_cp/d selon le Mach de 0,5 à 1,2"))
E.append(("nasa/aerodynamique/NASA_TN_D-1956_Hanson_Doggett_1963_Saturn_SA-1_bending.pdf", "https://ntrs.nasa.gov/api/citations/19630011177/downloads/19630011177.pdf", ["V31"],
          "Œuvre du gouvernement des États-Unis (NASA TN D-1956) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution.", "36 pages ; tableau I (propriétés plein échelle du Saturn SA-1) et figure 5 (première déformée de flexion)"))
E.append(("nasa/aerodynamique/NASA_TR_R-474_Jorgensen_1977.pdf", "https://ntrs.nasa.gov/api/citations/19770026166/downloads/19770026166.pdf", ["V24"],
          "Œuvre du gouvernement des États-Unis (NASA) : en principe sans droit d'auteur ; vérifier les conditions du site avant redistribution.", "NASA TR R-474 (1977), 246 pages, numérisé avec une couche de texte OCR imparfaite : les équations 2.12 à 2.14 ont été lues sur l'image de la page 10 (PDF p. 20)"))
for f, note in [("NASA-TM-2015-218675-EOM_checkcase_summary_vol1.pdf", "Volume I, 31 pages (résumé)"), ("NASA-TM-2015-218675-EOM_checkcase_appendices_vol2.pdf", "Volume II, 616 pages (modèles, conditions initiales, résultats détaillés)")]:
    E.append((f"nasa/rapports/{f}", f"{NESC}/src/flightsim/Reports/{f}", ["V10"], US_GOV, note))
for f in sorted(os.listdir(os.path.join(BASE, "nasa", "pages-nesc"))):
    path = f[:-5].replace("_", "/") if f != "index.html" else ""
    E.append((f"nasa/pages-nesc/{f}", f"{NESC}/flightsim/2015/{path}".rstrip("/"), ["V13"], US_GOV, "capture HTML de la page du site NESC Academy"))
E.append(("nga/NIMA_TR8350.2_wgs84fin_archive2016.pdf", "https://web.archive.org/web/20161214054445/https://earth-info.nga.mil/GandG/publications/tr8350.2/wgs84fin.pdf", ["V1"],
          "NIMA TR8350.2 : « Distribution is unlimited » (mention portée par le document) ; document du gouvernement des États-Unis.", "3e édition, amendement 1 (janvier 2000) ; capture Internet Archive du 16/12/2016"))
WIKI = {"World_Geodetic_System": ["V2"], "Gravity_of_Earth": ["V3"], "Geodetic_datum": ["V4"], "Theoretical_gravity": ["V15"], "Nodal_precession": ["V5"],
        "Geopotential_spherical_harmonic_model": ["V6"], "Runge%E2%80%93Kutta_methods": ["V7"], "E%C3%B6tv%C3%B6s_effect": ["V8"], "Coriolis_force": ["V9"], "Geodetic_Reference_System_1980": ["V16"]}
for f in sorted(os.listdir(os.path.join(BASE, "wikipedia"))):
    title, old = f[:-9].rsplit("_oldid", 1)
    E.append((f"wikipedia/{f}", f"https://en.wikipedia.org/w/index.php?title={title}&oldid={old}", WIKI[title], "Wikipedia : CC BY-SA 4.0 (attribution : auteurs de l'article « %s », révision %s)" % (title.replace("_", " "), old), "texte source (wikitext) de la révision exacte"))
for f, src in [("gravity.html", ["V14"]), ("normalgravity.html", ["V18"]), ("Constants_8hpp_source.html", ["V14"]), ("NormalGravity.cpp", ["V18"])]:
    u = "https://raw.githubusercontent.com/geographiclib/geographiclib/main/src/NormalGravity.cpp" if f.endswith(".cpp") else f"https://geographiclib.sourceforge.io/C++/doc/{f}"
    E.append((f"geographiclib/{f}", u, src, "GeographicLib : licence MIT/X11 (C. F. F. Karney)", "documentation ou code de la bibliothèque"))

out = []
for rel, url, srcs, droits, note in E:
    p = os.path.join(BASE, rel)
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        for b in iter(lambda: fh.read(1 << 20), b""):
            h.update(b)
    out.append({"fichier": rel, "url_origine": url, "telecharge_le": DL, "octets": os.path.getsize(p), "sha256": h.hexdigest(), "sources": srcs, "droits": droits, "note": note})
local = os.path.join(ROOT, "data", "reference", "preuves-locales", "persson_2005_coriolis_part1.pdf")
loc = []
if os.path.exists(local):
    h = hashlib.sha256(open(local, "rb").read()).hexdigest()
    loc.append({"fichier": "data/reference/preuves-locales/persson_2005_coriolis_part1.pdf", "url_origine": "http://empslocal.ex.ac.uk/people/staff/gv219/classics.d/persson_on_coriolis05.pdf", "telecharge_le": DL, "octets": os.path.getsize(local), "sha256": h, "sources": ["V17"],
                "droits": "Article universitaire (History of Meteorology 2, 2005) : copie LOCALE, non versionnée et non redistribuée (dossier ignoré par git)", "note": "à rouvrir par l'URL ci-dessus ; l'empreinte permet de vérifier l'exemplaire lu"})
local2 = os.path.join(ROOT, "data", "reference", "preuves-locales", "NASA_SP-106_Abramson_1966.pdf")
if os.path.exists(local2):
    h2 = hashlib.sha256(open(local2, "rb").read()).hexdigest()
    loc.append({"fichier": "data/reference/preuves-locales/NASA_SP-106_Abramson_1966.pdf", "url_origine": "https://ntrs.nasa.gov/api/citations/19670006555/downloads/19670006555.pdf", "telecharge_le": DL, "octets": os.path.getsize(local2), "sha256": h2, "sources": ["V33"],
                "droits": "NASA SP-106 (1966, Southwest Research Institute pour la NASA) : diffusion PUBLIQUE sur ntrs.nasa.gov ; copie LOCALE de 40,8 Mo, non versionnée (dossier ignoré par git)", "note": "livre de 464 pages numérisées ; à rouvrir par l'URL ci-dessus ; l'empreinte permet de vérifier l'exemplaire lu"})
with open(os.path.join(BASE, "MANIFEST.json"), "w", encoding="utf-8") as f:
    json.dump({"schema": "preuves-manifest/1", "genere_le": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "outil": "scripts/preuves_manifest.py", "copies": out, "copies_locales_non_versionnees": loc}, f, ensure_ascii=False, indent=1)
    f.write("\n")
# lien source -> copies conservées, écrit dans le registre des sources (source unique de vérité : ce script)
SRC_FILE = os.path.join(ROOT, "catalogue", "verifications", "_sources.json")
reg = json.load(open(SRC_FILE, encoding="utf-8"))
for sdef in reg["sources"]:
    sdef["preuves"] = [{"fichier": e["fichier"], "octets": e["octets"], "sha256": e["sha256"], "url_origine": e["url_origine"]} for e in out if sdef["id"] in e["sources"]]
    sdef["preuves"] += [{"fichier": e["fichier"], "octets": e["octets"], "sha256": e["sha256"], "url_origine": e["url_origine"], "locale": True} for e in loc if sdef["id"] in e["sources"]]
    if not sdef["preuves"]:
        del sdef["preuves"]
with open(SRC_FILE, "w", encoding="utf-8") as fh:
    json.dump(reg, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
print(len(out), "copies,", len(loc), "locale(s) ;", round(sum(e["octets"] for e in out) / 1e6, 1), "Mo")
