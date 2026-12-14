import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { registerNasaEnvelope } from '../src/verification_runs_nasa.js';
import { registerAtmosphereSeries } from '../src/verification_runs_atmosphere.js';
import { registerEngineData } from '../src/verification_runs_moteur.js';
import { VERIFICATION_RUNNERS } from '../src/verification_runs.js';
import { setVentFlightData } from '../src/verification_runs_vent.js';
import { setMicroReturnSpec, setReturnSpec } from '../src/verification_runs_retour.js';
import { setMonteCarloFalcon9 } from '../src/verification_runs_montecarlo.js';
import { parseFirstStageReturnSpec, parsePropulsionTableSpec, parseVehicleSpec } from '@projetfusee/specs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const NASA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../data/reference/nasa');
beforeAll(() => {
  const root = path.resolve(NASA_DIR, '../../..');
  registerEngineData({
    tables: JSON.parse(fs.readFileSync(path.join(root, 'prototypes/launchsim-vv-n2/data/manual/engine_tables.json'), 'utf-8')),
    audit: JSON.parse(fs.readFileSync(path.join(root, 'data/reference/engine0d_audit.json'), 'utf-8')),
    propTable: JSON.parse(fs.readFileSync(path.join(root, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
  });
  setVentFlightData(parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(root, 'data/vehicles/generique.json'), 'utf-8'))), parsePropulsionTableSpec(JSON.parse(fs.readFileSync(path.join(root, 'data/tables/propulsion_0d_generique.json'), 'utf-8'))));
  setReturnSpec(parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(root, 'data/vehicles/falcon9.json'), 'utf-8'))).firstStageReturn!);
  setMicroReturnSpec(parseFirstStageReturnSpec(JSON.parse(fs.readFileSync(path.join(root, 'data/vehicles/generique_retour.json'), 'utf-8'))['retour_premier_etage']));
  setMonteCarloFalcon9(parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(root, 'data/vehicles/falcon9.json'), 'utf-8'))));
  for (const c of ['06', '09', '10', '17']) registerAtmosphereSeries(`atmos_${c}`, JSON.parse(fs.readFileSync(path.join(NASA_DIR, `atmos_${c}_atmosphere.json`), 'utf-8')));
  for (const c of ['01', '09', '10']) registerNasaEnvelope(`atmos_${c}`, JSON.parse(fs.readFileSync(path.join(NASA_DIR, `atmos_${c}_envelope.json`), 'utf-8')));
});

describe('Pages de vérification (physiques 18 et 2) : épreuves en direct', () => {
  for (const file of ['references_physique.ts', 'references_atmosphere.ts']) {
    it(`le module de références ${file} n'importe ni le noyau, ni les specs, ni le GNC (indépendance)`, () => {
      const code = fs.readFileSync(path.join(SRC, file), 'utf-8');
      const imports = [...code.matchAll(/^\s*import\s[^;]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
      expect(imports.filter((i) => /@projetfusee\/(kernel|specs|gnc)/.test(i!))).toEqual([]);
      expect(code).not.toMatch(/require\(\s*['"]@projetfusee/);
    });
  }

  // Défauts CONNUS : une épreuve peut échouer volontairement (champ echecDocumente) ; son ampleur doit alors être figée ici.
  // Deux à ce jour : la forme de la montée du démarrage moteur contre mesures publiées (fiche 48 § 11) et la loi d'échelle des fréquences de flexion contre le Saturn SA-1 (fiche 50). L'atmosphère haute (fiche 45) et l'aérodynamique de Jorgensen au-delà de 90° (fiche 47) ont été corrigées le 12/12/2026.
  const KNOWN_FAILURES: Record<string, (res: ReturnType<(typeof VERIFICATION_RUNNERS)[string]>) => void> = {
    // Flexion : la loi d'échelle des fréquences du noyau surestime la première fréquence du Saturn SA-1 (NASA TN D-1956) de plus de moitié (fiche 50).
    'flex-saturn': (res) => {
      expect(res.pass).toBe(false);
      expect(res.echecDocumente).toBeTruthy();
      const row = res.rows.find((r) => r.label.startsWith('Première fréquence de flexion'))!;
      expect(row.verdict).toBe('fail');
      const pct = Number(/\((\d+) %\)/.exec(row.value)![1]);
      expect(pct).toBeGreaterThan(45);
      expect(pct).toBeLessThan(60);
      expect(res.rows.filter((r) => r.verdict === 'fail')).toHaveLength(1);
    },
    // Moteur 0D contre mesures publiées (fiche 48 § 11) : la durée totale est plausible mais la montée est trop lente et trop lisse.
    'mot-mesures': (res) => {
      expect(res.pass).toBe(false);
      expect(res.echecDocumente).toBeTruthy();
      const rise = res.rows.find((r) => r.label.startsWith('Durée de la montée de 10 %'))!;
      expect(rise.verdict).toBe('fail');
      const ratio = Number(/×([\d.]+)/.exec(rise.margin ?? '')![1]);
      expect(ratio).toBeGreaterThan(1.6);
      expect(ratio).toBeLessThan(2.0);
      const t80 = res.rows.find((r) => r.label.startsWith('Temps depuis l\'ordre de démarrage jusqu\'à 80 %'))!;
      expect(t80.verdict).toBe('pass'); // la durée totale reste dans l'enveloppe des deux moteurs mesurés
      expect(res.rows.filter((r) => r.verdict === 'fail')).toHaveLength(1);
    },
  };

  for (const [id, run] of Object.entries(VERIFICATION_RUNNERS)) {
    if (KNOWN_FAILURES[id]) {
      it(`épreuve ${id} : défaut connu, ampleur figée`, () => KNOWN_FAILURES[id]!(run()));
      continue;
    }
    it(`épreuve ${id} : tous les critères avec tolérance sont satisfaits`, () => {
      const res = run();
      const failed = res.rows.filter((r) => r.verdict === 'fail');
      expect(failed, JSON.stringify(failed, null, 1)).toEqual([]);
      for (const r of res.rows) {
        // Règle : aucun verdict sans tolérance affichée.
        if (r.verdict === 'pass') expect(r.tolerance, `ligne « ${r.label} » sans tolérance`).toBeTruthy();
      }
      expect(res.csv.length).toBeGreaterThan(20);
    });
  }

  it('atmosphère haute : le noyau ne retombe pas dans l\'ancien prolongement exponentiel (ρ à 100 km et 150 km contre le tableau I imprimé)', () => {
    const res = VERIFICATION_RUNNERS['atm-haute-altitude']!();
    expect(res.pass).toBe(true);
    expect(res.echecDocumente).toBeUndefined();
  });
});
