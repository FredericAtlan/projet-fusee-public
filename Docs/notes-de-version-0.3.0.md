# Projet Fusée 0.3.0 — notes de version (19/12/2026)

## Nouveautés
- **Anglais** : toute l'interface, le catalogue des physiques, les épreuves de vérification et la documentation (boutons FR / EN).
- **Version téléphone** : les vraies simulations 3D en lecture seule (Falcon 9 : montée, vol complet, atterrissage ; micro-lanceur : montée), mixeur des actionneurs, liste des 31 physiques. Le réglage se fait sur ordinateur.
- **Étapes ④ et ⑥ du parcours de régulation** : méthodes de réglage, et choix PID ou réseau de neurones avec comparaison sur les mêmes scénarios.
- **Intégration continue** en jobs parallèles.
- Son coupé par défaut.

## Corrigé
- Modes Retour 180° et Hoverslam du cockpit, en échec après la traduction.
- Étapes ④ et ⑥, qui appelaient des fonctions absentes.

## Constat à retenir
À la pose, le réseau de neurones passe de 1 réussite sur 4 (amorcé) à 4 sur 4 (entraîné), **sur les scénarios qui l'ont entraîné** : cela ne dit rien des cas jamais vus. À la montée, il gagne de la marge de phase et perd de la marge de retard.

## Limites
Aucune télémétrie réelle n'a validé les résultats. L'interface n'a pas de test automatique. La version téléphone a été essayée en émulation.
