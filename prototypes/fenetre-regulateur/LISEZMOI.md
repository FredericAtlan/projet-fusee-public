# Fenêtre régulateur — prototype

Ouvrir `index.html` dans un navigateur (aucun serveur, aucune dépendance externe).

- `modele.js` : modèle linéarisé de tangage + simulation RK4 (pas 2 ms) + analyses (valeurs propres, Bode, marges,
  balayages). Utilisable dans Node (`require('./modele.js')`) pour les tests.
- `index.html` : schéma-blocs cliquable, réglages par bloc, courbes temporelles, cartographies de gains, Bode,
  pôles, lieu et robustesse.

**Modèle illustratif, valeurs non sourcées** (pas Falcon 9). Spécification et vérifications :
[`connaissances/17-fenetre-regulateur.md`](../../connaissances/17-fenetre-regulateur.md).
