// Tailles des deux réseaux de neurones, lues dans le code de @projetfusee/gnc (jamais recopiées à la main) :
// un libellé « 13 → 16 → 10 → 2 » ou « 416 poids » ne peut plus devenir périmé si l'architecture change.
import {
  ASCENT_MLP_HIDDEN,
  ASCENT_MLP_INPUT_SIZE,
  LANDING_MLP_HIDDEN,
  LANDING_MLP_INPUT_SIZE,
  LANDING_MLP_OUTPUT_SIZE,
  buildSeededAscentMlpSpec,
  countMlpWeights,
} from '@projetfusee/gnc';

/** Nombre de sorties du réseau de montée (β tuyère, poussée) : lu dans la spécification construite par gnc. */
export const ASCENT_MLP_OUTPUT_SIZE = buildSeededAscentMlpSpec({ kp: 1, kd: 1 }).outputSize;
/** Architecture du réseau de montée, ex. « 13 → 16 → 10 → 2 ». */
export const ASCENT_MLP_ARCH = [ASCENT_MLP_INPUT_SIZE, ...ASCENT_MLP_HIDDEN, ASCENT_MLP_OUTPUT_SIZE].join(' → ');
/** Nombre de paramètres (poids + biais) du réseau de montée. */
export const ASCENT_MLP_WEIGHTS = countMlpWeights(ASCENT_MLP_INPUT_SIZE, ASCENT_MLP_HIDDEN, ASCENT_MLP_OUTPUT_SIZE);
/** Architecture du réseau de pose, ex. « 10 → 20 → 14 → 3 ». */
export const LANDING_MLP_ARCH = [LANDING_MLP_INPUT_SIZE, ...LANDING_MLP_HIDDEN, LANDING_MLP_OUTPUT_SIZE].join(' → ');
/** Nombre de paramètres (poids + biais) du réseau de pose. */
export const LANDING_MLP_WEIGHTS = countMlpWeights(LANDING_MLP_INPUT_SIZE, LANDING_MLP_HIDDEN, LANDING_MLP_OUTPUT_SIZE);
/** Taille de la première couche cachée du réseau de montée (moniteur d'activations de l'étape 2d). */
export const ASCENT_MLP_FIRST_HIDDEN = ASCENT_MLP_HIDDEN[0] ?? 0;
