import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type ArtifactNode,
} from '@projetfusee/specs';
import { buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { runFullLoopVerificationBatch } from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Batch complet bout-en-bout (1. Bibliothèque → 2a → 2b → 2c → 2d → DAG)', () => {
  it('valide 100 % de la boucle applicative sur Falcon 9 Block 5 et Micro-lanceur N2', () => {
    const falcon9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    const propF9 = buildFalcon9AscentPropulsionTable(falcon9);
    const generique = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
    );
    const propGen = parsePropulsionTableSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
    );
    const artDir = path.join(REPO_ROOT, 'data/artifacts');
    const seedArtifacts: ArtifactNode[] = fs
      .readdirSync(artDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(artDir, f), 'utf-8')));

    const report = runFullLoopVerificationBatch({
      falcon9,
      propF9,
      generique,
      propGen,
      seedArtifacts,
    });

    for (const c of report.checks) {
      expect(c.passed, `[${c.id}] ${c.title} -> ${c.summary}`).toBe(true);
    }
    expect(report.passed).toBe(true);
    expect(report.passedCount).toBe(5);
  });
});
