"""Aide au téléchargement des pages et CSV officiels NASA/TM-2015-218675 (NESC-RP-12-00770).

Portail officiel : https://nescacademy.nasa.gov/flightsim
Pages atmosphériques :
  - Cas 01 : https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc01
  - Cas 04 : https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc04
  - Cas 06 : https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc06
  - Cas 17 : https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc17

Les noms exacts des fichiers CSV par simulateur (ex. `Atmos_17_sim_04/05/06.csv`,
absence éventuelle de `sim_01`) ainsi que les noms exacts de colonnes S-119-2011 sont
**à vérifier au téléchargement** sur les pages NESC ci-dessus.

Note : le véhicule bi-étage exact du Cas 17 n'est pas encore implémenté dans `launchsim`.
"""
from __future__ import annotations

from pathlib import Path

DEST_DIR = Path("data/nasa_tm_2015_218675")
PAGES = {
    "acc01": "https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc01",
    "acc04": "https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc04",
    "acc06": "https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc06",
    "acc17": "https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc17",
}


def main() -> None:
    DEST_DIR.mkdir(parents=True, exist_ok=True)
    print("Téléchargez les CSV officiels depuis les pages NESC Academy :")
    for case_id, url in PAGES.items():
        print(f"  - {case_id} : {url}")
    print("Vérifiez les noms exacts des fichiers CSV et colonnes au téléchargement.")
    print(f"Placez les fichiers CSV téléchargés dans : {DEST_DIR.resolve()}")


if __name__ == "__main__":
    main()
