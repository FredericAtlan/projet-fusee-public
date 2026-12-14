"""Outil du catalogue des physiques embarquées.

  python3 catalogue/outil_catalogue.py verifier   # chaque renvoi pointe vers un fichier et une ligne qui existent
  python3 catalogue/outil_catalogue.py fiche      # régénère connaissances/22-catalogue-physiques.md

À lancer depuis la racine du projet. Le JSON est la source ; la fiche .md est générée, ne pas l'éditer à la main.
"""
import json
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parents[1]
CAT = json.loads((RACINE / "catalogue/physiques.json").read_text(encoding="utf-8"))


def verifier() -> int:
    erreurs = 0
    ids = set()
    for ph in CAT["phenomenes"]:
        if ph["id"] in ids:
            print("id en double :", ph["id"]); erreurs += 1
        ids.add(ph["id"])
        for cle, ref in (("pieces", CAT["pieces"]), ("exterieurs", CAT["exterieurs"])):
            for p in ph[cle]:
                if p not in ref:
                    print(f"{ph['id']} : {cle} inconnu {p}"); erreurs += 1
        for st in [i["statut"] for i in ph["implementations"]] + [p["statut"] for p in ph["parametres"]]:
            if st not in CAT["statuts"]:
                print(f"{ph['id']} : statut inconnu {st}"); erreurs += 1
        for f in ph["fiches"]:
            if not (RACINE / "connaissances" / f).exists():
                print(f"{ph['id']} : fiche absente {f}"); erreurs += 1
        for im in ph["implementations"]:
            chemin = RACINE / im["fichier"]
            if not chemin.exists():
                print(f"{ph['id']} : fichier absent {im['fichier']}"); erreurs += 1; continue
            lignes = chemin.read_text(encoding="utf-8").splitlines()
            n = im["ligne"]
            if not (1 <= n <= len(lignes)) or im["extrait"] not in lignes[n - 1]:
                trouve = [i + 1 for i, l in enumerate(lignes) if im["extrait"] in l]
                print(f"{ph['id']} : {im['fichier']}:{n} ne contient pas « {im['extrait']} » (trouvé aux lignes {trouve[:5]})")
                erreurs += 1
    print(f"{len(CAT['phenomenes'])} phénomènes, {erreurs} erreur(s)")
    return erreurs


def fiche() -> None:
    st = CAT["statuts"]
    o = ["# Catalogue des physiques embarquées", "",
         "> **Fichier généré** par `catalogue/outil_catalogue.py fiche` depuis `catalogue/physiques.json` (la source).",
         "> Ne pas éditer ici. Idée de la page : [21](21-page-physiques-embarquees.md).", "",
         f"Mis à jour : {CAT['mis_a_jour']}. Statuts : " + " ; ".join(f"**{k}** = {v}" for k, v in st.items()) + ".", "",
         "| Phénomène | Catégorie | Niveau | En bref |", "|---|---|---|---|"]
    for ph in CAT["phenomenes"]:
        o.append(f"| [{ph['titre']}](#{ph['id']}) | {CAT['categories'][ph['categorie']]} | {ph['niveau']} | {ph['en_bref']} |")
    for ph in CAT["phenomenes"]:
        o += ["", f'<a id="{ph["id"]}"></a>', f"## {ph['titre']}", "", f"*{ph['en_bref']}*", "", ph["explication"], ""]
        pieces = [CAT["pieces"][p] for p in ph["pieces"]] + [CAT["exterieurs"][p] for p in ph["exterieurs"]]
        if pieces:
            o.append("**Pièces et éléments concernés** : " + ", ".join(pieces) + ".")
            o.append("")
        o.append("**Équations**")
        o.append("")
        for e in ph["equations"]:
            o.append(f"- $${e['latex']}$$ — {e['lecture']}")
        if ph["parametres"]:
            o += ["", "**Paramètres**", "", "| Nom | Valeur | Unité | Statut | Source |", "|---|---|---|---|---|"]
            for p in ph["parametres"]:
                o.append(f"| {p['nom']} | {p['valeur']} | {p['unite']} | {p['statut']} | {p.get('source', '')} |")
        o += ["", "**Où c'est programmé**", "", "| Auteur | Fichier : ligne | Symbole | Statut | Note |", "|---|---|---|---|---|"]
        for im in ph["implementations"]:
            o.append(f"| {im['auteur']} ({im['version']}) | `{im['fichier']}:{im['ligne']}` | `{im['symbole']}` | {im['statut']} | {im.get('note', '')} |")
        for titre, cle in (("Vérifications", "verifications"), ("Limites", "limites")):
            if ph[cle]:
                o += ["", f"**{titre}** : " + " ".join(ph[cle])]
        o += ["", "Fiches : " + ", ".join(f"[{f[:2]}]({f})" for f in ph["fiches"])]
    (RACINE / "connaissances/22-catalogue-physiques.md").write_text("\n".join(o) + "\n", encoding="utf-8")
    print("écrit : connaissances/22-catalogue-physiques.md")


if __name__ == "__main__":
    {"verifier": lambda: sys.exit(1 if verifier() else 0), "fiche": fiche}[sys.argv[1]]()
