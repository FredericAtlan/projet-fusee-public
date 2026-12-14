/**
 * Servo « de type hydraulique » (fiche 85) : même structure que l'actionneur d'ordre 5, dont on règle la bande passante en graduant le gain de position.
 * Ce N'EST PAS un modèle hydraulique (ni saturation de débit, ni raideur d'huile) : c'est un actionneur plus lent ou plus rapide, à bande passante donnée.
 * Aucune bande de servo Merlin n'est sourcée : la valeur est une HYPOTHÈSE.
 */
import { DEFAULT_EMA_PARAMS, type EmaParams } from '@projetfusee/kernel';
import { frequencyResponse, type ActParams } from './references_actionneur.js';

/** Bande passante à −3 dB de la boucle de braquage [Hz] pour des paramètres donnés (référence indépendante, réponse en fréquence exacte). */
export function emaBandwidthHz(p: EmaParams): number {
  const a = { ...p, tauCoulomb: 0 } as unknown as ActParams;
  const g0 = frequencyResponse(a, 2 * Math.PI * 0.05).gain;
  let lo = 0.1;
  let hi = 200.0;
  for (let k = 0; k < 50; k += 1) {
    const mid = Math.sqrt(lo * hi);
    if (frequencyResponse(a, 2 * Math.PI * mid).gain / g0 > Math.SQRT1_2) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Paramètres d'actionneur dont la bande à −3 dB vaut `targetHz` (bissection sur le gain de position). */
export function emaParamsForBandwidth(targetHz: number, base: EmaParams = DEFAULT_EMA_PARAMS): EmaParams {
  let lo = 0.02;
  let hi = 8.0;
  for (let k = 0; k < 50; k += 1) {
    const mid = Math.sqrt(lo * hi);
    if (emaBandwidthHz({ ...base, kpPos: base.kpPos * mid }) < targetHz) lo = mid;
    else hi = mid;
  }
  return { ...base, kpPos: base.kpPos * Math.sqrt(lo * hi) };
}

/** Servo hydraulique hypothétique de 6 Hz (milieu de la plage de 2,9 à 10,1 Hz où le réglage est conforme : fiche 78). */
export const HYDRAULIC_SERVO_BANDWIDTH_HZ = 6.0;
