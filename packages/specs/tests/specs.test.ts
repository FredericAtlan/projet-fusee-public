import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  auditInterfaceGraph,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type SubsystemManifest,
} from '@projetfusee/specs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('@projetfusee/specs — contrats et auditeur de couplage', () => {
  it('valide data/vehicles/generique.json et data/tables/propulsion_0d_generique.json', () => {
    const vehRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8'),
    );
    const veh = parseVehicleSpec(vehRaw);
    expect(veh.mass.m0Kg).toBe(18_500);
    expect(veh.mass.mDryKg).toBe(2_400);
    expect(veh.aero.model).toBe('jorgensen');
    expect(veh.geometry.sRefM2).toBeCloseTo(Math.PI * 0.8 * 0.8, 10);

    const propRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8'),
    );
    const prop = parsePropulsionTableSpec(propRaw);
    expect(prop.steadyState.thrustSlSsN).toBeGreaterThan(290_000);
    expect(prop.startupTable.tS.length).toBeGreaterThan(100);
  });

  it('rejette un véhicule incohérent (masse sèche > masse initiale)', () => {
    const vehRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8'),
    );
    vehRaw.masse.m_seche_kg = 25_000;
    expect(() => parseVehicleSpec(vehRaw)).toThrow(/masse sèche/);
  });

  it('détecte chaque défaut de couplage (double source, entrée manquante, orpheline, unité, repère)', () => {
    const broken: SubsystemManifest[] = [
      {
        id: 'mod_a',
        description: 'A',
        inputs: [{ signal: 'missing_sig', unit: 'N', frame: 'BODY' }],
        outputs: [
          { signal: 'dup_sig', unit: 'N', frame: 'BODY' },
          { signal: 'orphan_sig', unit: 'm', frame: 'ECI' },
          { signal: 'unit_sig', unit: 'kN', frame: 'BODY' },
          { signal: 'frame_sig', unit: 'N', frame: 'NED' },
        ],
      },
      {
        id: 'mod_b',
        description: 'B',
        inputs: [
          { signal: 'dup_sig', unit: 'N', frame: 'BODY' },
          { signal: 'unit_sig', unit: 'N', frame: 'BODY' },
          { signal: 'frame_sig', unit: 'N', frame: 'BODY' },
        ],
        outputs: [{ signal: 'dup_sig', unit: 'N', frame: 'BODY' }],
      },
    ];

    const report = auditInterfaceGraph(broken, [], []);
    expect(report.ok).toBe(false);
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes.has('DUPLICATE_PRODUCER')).toBe(true);
    expect(codes.has('MISSING_PRODUCER')).toBe(true);
    expect(codes.has('ORPHAN_OUTPUT')).toBe(true);
    expect(codes.has('UNIT_MISMATCH')).toBe(true);
    expect(codes.has('FRAME_MISMATCH')).toBe(true);
  });
});
