# Preuves conservées (sources de la page de vérification)

Copies **non modifiées** des documents sur lesquels s'appuient les pages de vérification (`catalogue/verifications/`), avec leur
origine, leur date de téléchargement, leur empreinte sha256 et leurs droits : voir `MANIFEST.json` (régénéré par
`python3 scripts/preuves_manifest.py`). Vérifier une copie : `shasum -a 256 <fichier>` doit donner l'empreinte du manifeste.

- `nasa/` : rapport NASA/TM-2015-218675 (volumes I et II), pages du site NESC Academy, archives ZIP des cas atmosphériques (CSV des outils NASA).
- `nga/` : NIMA TR8350.2, définition du WGS-84 (copie Internet Archive de 2016).
- `noaa/` : « U.S. Standard Atmosphere, 1976 » (NOAA / NASA / USAF, 243 pages, numérisé : texte OCR inexploitable, valeurs lues sur les images).
- `wikipedia/` : texte source des révisions exactes lues (CC BY-SA 4.0).
- `geographiclib/` : documentation et code de la bibliothèque GeographicLib (MIT/X11).
- Une copie locale non redistribuée (article de Persson) est hors dépôt : voir la section « copies locales » du manifeste.

Ces fichiers sont servis tels quels par l'application (`/preuves/…`). **Avant toute publication du site**, décider quels fichiers lourds
embarquer (le volume II du rapport NASA pèse 16,8 Mo) : un lien vers l'URL d'origine peut suffire.
