import { mountPhysicsExplorer } from '../../shared/physics_explorer.js';
import type { StudyWorkbenchState } from './state.js';

let savedSelectedId: string | null = null;
let savedActivePart: string | null = null;
let savedVehicleId: string | null = null;
let savedOpenCategories: Set<string> | null = null;

/**
 * Étape 2b — Réutilise exactement le même explorateur 3 colonnes que le Catalogue des physiques
 * (silhouette dédiée au véhicule du cas + calques physiques illustrés + KaTeX + audit couplage),
 * enrichi des presets N1/N2/N3 et des cases à cocher réellement branchées sur le noyau.
 */
export function renderStepPhysics(
  root: HTMLElement,
  st: StudyWorkbenchState,
  onChange: () => void,
): void {
  if (savedVehicleId !== st.vehicleId) {
    savedVehicleId = st.vehicleId;
    savedActivePart = null;
    savedSelectedId = st.vehicleId === 'veh-falcon9-b5' ? 'retour-retropropulsion' : 'flexion';
    savedOpenCategories = new Set<string>(
      st.vehicleId === 'veh-falcon9-b5' ? ['retour', 'structure', 'pilotage'] : ['structure', 'pilotage'],
    );
  }

  mountPhysicsExplorer(root, {
    mode: 'configure',
    vehicleId: st.vehicleId,
    allowVehicleSwitch: false,
    initialPhenomenonId: savedSelectedId ?? 'flexion',
    initialActivePart: savedActivePart,
    openCategories: savedOpenCategories ?? undefined,
    onSelectionChange: (sel) => {
      savedSelectedId = sel.selectedId;
      savedActivePart = sel.activePart;
    },
    configure: {
      physicsFlags: st.physicsFlags,
      returnPhysicsFlags: st.returnPhysicsFlags,
      useNotch: st.ascentParams.useNotch,
      onUpdate: (next) => {
        st.physicsFlags = { ...next.physicsFlags };
        st.returnPhysicsFlags = { ...next.returnPhysicsFlags };
        st.ascentParams = {
          ...st.ascentParams,
          useNotch: next.useNotch,
          distributedAeroFlex: next.physicsFlags.distributedAeroFlex,
        };
        onChange();
      },
    },
  });
}
