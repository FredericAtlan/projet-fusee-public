# Projet Fusée 0.3.1 — notes de version (19/12/2026)

Version de correction, issue d'une relecture complète par agents IA (pas une relecture indépendante). Aucun résultat de calcul ne change.

## Corrigé
- **Tailles des réseaux de neurones** affichées : montée 13→16→10→2 (416 poids), pose 10→20→14→3 (559 poids), lues depuis le code.
- **Cockpit 3D** : vitesses de rejeu, trace de trajectoire qui cessait de s'allonger, issues affichées sans accents.
- **Banc de réglage** : carte « Robustesse » affichée en double, animation du retour, erreurs de calcul non signalées.
- **Téléphone** : sortie du mode plein affichage, ruban des phases masqué, boutons trop petits, débordements à l'étape 2c.
- **Anglais** : textes restés en français, typographie.
- **Accessibilité** : navigation au clavier de la bibliothèque et de la traçabilité, libellés pour lecteurs d'écran.
- **Crédit musique** : Stellardrone, *Echoes*, CC BY 4.0 (page Bandcamp de l'artiste).
- **Ligne de commande** : le pas de tir à 9 états est signalé « stable, marges sous critères » au lieu de « PASS ».

## Limites connues
Les marges du pas de tir à 9 états sont sous les critères (HFGM 1,21 dB, marge de phase 4,8°). L'interface n'a pas de test automatique.
