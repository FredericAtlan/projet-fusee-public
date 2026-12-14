/** Données des deux appareils du banc de réglage (partagées par l'interface et le Web Worker). */
import { buildBenchData } from '@projetfusee/analysis';
import { parseFirstStageReturnSpec, parsePropulsionTableSpec, parseVehicleSpec } from '@projetfusee/specs';
import falcon9Json from '../../data/vehicles/falcon9.json';
import generiqueJson from '../../data/vehicles/generique.json';
import generiqueRetourJson from '../../data/vehicles/generique_retour.json';
import enginePropJson from '../../data/tables/propulsion_0d_generique.json';

const f9 = parseVehicleSpec(falcon9Json);
const gen = parseVehicleSpec(generiqueJson);
const propGen = parsePropulsionTableSpec(enginePropJson);
export const BENCH_DATA = {
  falcon9: buildBenchData('falcon9', f9, propGen, f9.firstStageReturn!),
  micro: buildBenchData('micro', gen, propGen, parseFirstStageReturnSpec((generiqueRetourJson as unknown as Record<string, unknown>)['retour_premier_etage'] as Record<string, unknown>)),
};
