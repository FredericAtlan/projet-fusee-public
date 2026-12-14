/**
 * Fiche 56 : l'ensemble orientable (tuyères qui pivotent) est lu dans le véhicule, avec une source unique pour le noyau 6-DOF et le modèle de marges.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { PRESET_PHYSICS_N3, buildVehicleFlexParams } from '../src/index.js';
import { F9_GIMBAL } from '../src/verification_runs_tail_wags_dog.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (n: string) => parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `data/vehicles/${n}.json`), 'utf-8')));

describe('Ensemble orientable du véhicule (propulsion.cardan) et tail-wags-dog', () => {
  const f9 = read('falcon9');
  it('le Falcon 9 porte l\'ensemble orientable, copié dans le runner de vérification ; le micro-lanceur n\'en porte pas', () => {
    expect(f9.propulsion.gimbal).toBeDefined();
    expect(f9.propulsion.gimbal!.massKg).toBe(F9_GIMBAL.massKg);
    expect(f9.propulsion.gimbal!.cgFromPivotM).toBe(F9_GIMBAL.cgFromPivotM);
    expect(f9.propulsion.gimbal!.inertiaPivotKgM2).toBe(F9_GIMBAL.inertiaPivotKgM2);
    expect(f9.propulsion.gimbal!.inertiaPivotKgM2).toBeGreaterThanOrEqual(F9_GIMBAL.massKg * F9_GIMBAL.cgFromPivotM ** 2);
    expect(read('generique').propulsion.gimbal).toBeUndefined();
  });
  it('le modèle de marges lit le véhicule ; drapeau désactivé : ni masse ni inertie de pivot', () => {
    const prop = buildFalcon9AscentPropulsionTable(f9);
    const on = buildVehicleFlexParams(f9, prop, PRESET_PHYSICS_N3);
    expect([on.mEngine, on.lEngine, on.iEnginePivot]).toEqual([4230, 1.0, 7190]);
    const off = buildVehicleFlexParams(f9, prop, { ...PRESET_PHYSICS_N3, tailWagsDog: false });
    expect(off.mEngine).toBe(0);
    expect(off.iEnginePivot).toBe(0);
  });
});
