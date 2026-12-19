# Guide de prise en main — Projet Fusée

Projet Fusée est un simulateur de lanceur spatial **pédagogique** : on règle des contrôleurs pour le **décollage** et le **retour au sol** de deux appareils (un Falcon 9 Block 5 et un micro-lanceur de 19 m) et on vérifie que la simulation de système tient.

> **Ce que l'application est, et n'est pas.** Les calculs sont vérifiés les uns contre les autres (130 épreuves recalculables dans l'application — au dernier recalcul : 128 réussies, 2 défauts connus et assumés, 0 échec —, 290 tests automatisés, des mutants joués sur le code), mais **aucune télémétrie de vol réelle** n'a servi à les valider. Beaucoup de valeurs sont des hypothèses déclarées (Isp du Merlin 1D, conditions de retour du micro-lanceur…). Les résultats sont cohérents et démontrables, pas validés contre un vol réel.

## Lancer l'application
```bash
npm install
npm run dev          # serveur de développement ; ouvrir l'adresse affichée
```
Tests et vérifications :
```bash
npm run typecheck
npm test
npm run cli -- e2e-batch   # décollage et retour des deux appareils, de bout en bout
```

## Les pages (menu du haut)
| Page | À quoi elle sert |
|---|---|
| **1. Bibliothèque** | Cas d'étude sur fond 3D (Falcon 9, micro-lanceur). |
| **2. Cas d'étude (2a → 2d)** | Parcours guidé : véhicule, physiques actives, régulateur, simulation 6-DOF. |
| **Traçabilité (Graphe)** | Qui dérive de quoi : études, réglages, runs. |
| **Catalogue physiques** | Les 31 phénomènes physiques modélisés, leurs équations, leur code, leurs limites. |
| **Vérification** | Les épreuves recalculables dans le navigateur (« Tout recalculer »), avec leur niveau de preuve et ce qui n'est pas vérifié. |
| **Banc de réglage** | **Le cœur de la démonstration** (voir ci-dessous). |

## Le banc de réglage en cinq minutes
1. Choisir l'appareil (micro-lanceur ou Falcon 9).
2. Régler les gains du décollage (kp, kd, ki, coupe-bande, vent) ou la loi d'atterrissage (corridor, porte, inclinaison, anticipation, vent), puis **Lancer**.
3. Lire le **tableau des critères** : vol sans divergence, incidence < 20° (au-dessus de 5 kPa de pression dynamique), braquage sous la butée, déflexion de flexion < 50 mm, altitude minimale en fin de calcul (15 km à 100 s), marges (gains ≥ 6 dB, phase ≥ 30°, retard ≥ 100 ms, stable) ; pour le micro-lanceur, les marges sont affichées en six points de vol et quatre d'entre eux comptent dans la conformité (le décollage et la fin de combustion sont des points d'hypothèse) ; pour le Falcon 9, les six points de la trajectoire simulée comptent. Pour le retour : pose, vitesses au contact, écart à la cible, inclinaison, ergols.
4. Regarder les courbes et, pour le retour, **l'animation** de la chute et du freinage.
5. **💾 Garder ce réglage** pour le comparer à d'autres (le tableau reste d'une session à l'autre) ; **exporter / importer** la liste en JSON, ou télécharger le **CSV** du dernier calcul.
6. **🗺 Cartes** : la carte kp × kd rejoue le décollage pour 49 couples de gains (vert conforme, ambre « fragile » : vole mais un critère est hors limites, rouge : bascule) ; la carte du retour fait de même pour l'inclinaison maximale × l'anticipation latérale (cases posées 3 fois sur 3 : nominal et vent ±2 m/s). Cliquer une case applique ses valeurs. **🔗 Copier le lien de ce réglage** encode le réglage dans l'adresse pour le partager.
7. **🎯 Classer les hypothèses** (carte « Quelles hypothèses comptent le plus ? ») classe les hypothèses sans source par effet mesuré sur les verdicts : celles du haut sont à sourcer en priorité. **Défis** : six objectifs durs (trois ont une solution connue, trois sont ouverts) ; vos réussites sont conservées.
8. **🧪 Robustesse** : rejoue le réglage avec des écarts (gains, retard de capteur, servo lent, coupe-bande, vent ; pour le retour : vent, masse, poussée, traînée) et dit combien de cas restent conformes (13 cas au décollage, 9 au retour). Un réglage qui vole mais qui échoue ces tests est fragile.

Le **parcours pédagogique** (en haut à droite) propose neuf expériences clés en main : un décollage réglé, un réglage cassé, un réglage fragile, le vent, l'ancien guidage sur la vitesse sol, un capteur retardé, une panne moteur, le retour, le retour au vent.

Les **options** (désactivées par défaut) ajoutent un capteur réaliste (bruit, retard), une panne d'un moteur sur neuf, un servo de type hydraulique, ou l'**ancien guidage sur la vitesse sol** (pour voir pourquoi le vent faisait basculer le micro-lanceur).

Dans le tableau des marges, la colonne **Nichols** est une alerte informative (la courbe pénètre le gabarit ±6 dB / ±30°) : elle n'entre pas dans la conformité. Les cartes et les tests de robustesse se calculent en arrière-plan (barre de progression) ; le banc **garde votre réglage** d'une visite à l'autre et peut **superposer** des réglages gardés sur les courbes.

## Comment lire un résultat
- Un décollage peut **voler et pourtant être hors critères** : les marges disent si le réglage tiendrait un retard ou une flexion légèrement différents.
- En bas du banc, le **tableau des hypothèses** liste les valeurs sans source utilisées par l'appareil, la plage où le résultat tient et l'effet mesuré (renvoi vers la fiche de la base de connaissance).
- **Falcon 9** : ses marges sont calculées en six points de la trajectoire simulée ; ses gains par défaut sont kp 3,0 / kd 2,5.
- **Limites mesurées à connaître** : le retour du micro-lanceur tolère ±2 m/s de vent, ±5 % de masse, ±5 % de traînée ; la montée du micro-lanceur ne bascule pas jusqu'à environ 19,5 m/s de vent, mais dès 18 m/s le braquage atteint sa butée et le décollage sort des critères (défi ouvert) ; le retour est un concept quasi vertical (coupure à 12 km, 500 m/s, 89°).

## Physique gelée et changements
`data/gel/` contient 198 empreintes de résultats de référence (décollages, retours, marges), recalculées par `packages/analysis/tests/physique_gelee.test.ts`. Un test échoue si la physique change sans le dire. Pour changer volontairement : voir `data/gel/LISEZMOI.md`.

## Langue et téléphone
- Les boutons **FR / EN** de l'en-tête passent toute l'interface en français ou en anglais ; le choix est conservé par le navigateur, et `?lang=en` dans l'adresse ouvre directement la version anglaise. En ligne de commande : `FUSEE_LANG=en npm run cli -- e2e-batch`.
- Sur un écran étroit (600 px ou moins), l'application ouvre une **version téléphone** : les vraies simulations 3D en lecture seule (Falcon 9 : montée, vol complet, atterrissage ; micro-lanceur : montée), le mixeur des actionneurs et la liste des 31 physiques. Le réglage se fait sur ordinateur ; la version téléphone propose un lien vers le site complet.

## Autres documents
- Architecture du code : [architecture-ts.md](architecture-ts.md) ; article technique : [article-projet-fusee.md](article-projet-fusee.md).
- Notes de version : [0.2.0](notes-de-version-0.2.0.md), [0.2.1](notes-de-version-0.2.1.md), [0.2.2](notes-de-version-0.2.2.md), [0.2.3](notes-de-version-0.2.3.md), [0.2.4](notes-de-version-0.2.4.md), [0.3.0](notes-de-version-0.3.0.md), [0.3.1](notes-de-version-0.3.1.md), [0.3.2](notes-de-version-0.3.2.md).

## Aller plus loin
- Les limites connues de chaque version sont rappelées à la fin de ses notes de version.

## Questions fréquentes
- **Pourquoi « fragile » alors que la fusée vole ?** Parce que les marges (gain, phase, retard) sont hors limites : en simulation parfaite le vol tient, mais un petit retard ou une flexion légèrement différente le ferait diverger.
- **Pourquoi le retour du micro-lanceur ne tolère que 2 m/s de vent ?** 80 s de chute avec du vent décalent le point d'arrivée de centaines de mètres, que le freinage final (7 s) ne rattrape pas (fiche 90). Aller plus loin demande un autre concept de retour.
- **Les résultats sont-ils réels ?** Non validés : aucune télémétrie. Le tableau d'hypothèses en bas du banc dit ce qui n'a pas de source.
- **Comment retrouver un réglage ?** « Garder ce réglage », ou le lien partageable.
