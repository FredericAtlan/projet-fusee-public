# Démo hoverslam

Freinage final d'un premier étage. Ouvrir `index.html` dans un navigateur (aucun serveur).

- `index.html` : **version 3D** — physique plane (position horizontale, altitude, tangage), cardan, guidage vers la
  barge, vue three.js r128 chargée depuis cdnjs (sans réseau, seule la vue 3D manque).
- `plan.js` : modèle plan (RK4, pas de 0,01 s), navigateur et Node.
- `verifier-plan.mjs` : 17 contrôles du modèle plan, dont la réduction exacte au modèle 1D.
- `1d.html`, `hoverslam.js`, `verifier.mjs` : version verticale seule et ses 13 contrôles (sans dépendance réseau).

Lancer les contrôles : `node verifier.mjs && node verifier-plan.mjs` (code de sortie 0 si tout passe).

Explications et résultats : `connaissances/28-demo-hoverslam.md`. Valeurs par défaut = ordres de grandeur publics
ou hypothèses, pas des données d'un vrai lanceur.
