import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEG_TO_RAD, parseVehicleSpec } from '@projetfusee/specs';
import {
  boosterRetroCd,
  computeNominalReturnReference,
  gridFinEffectiveness,
  simulateFullReturn,
  simulateLandingBurn,
} from '@projetfusee/kernel';
import {
  ConvexFreeTfGuidance,
  SpringClosedFormGuidance,
  VerticalHoverslamGuidance,
  evaluateConvexProfileForTf,
  solveFreeTfConvexGuidance,
} from '@projetfusee/gnc';
import {
  runFalcon9AscentToMeco,
  runFullReturnChampionship,
  runLandingChampionship,
} from '../src/falcon9_championship.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function loadFalcon9() {
  const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8'));
  return { raw, vehicle: parseVehicleSpec(raw) };
}

describe('Étape 3 — Falcon 9 Block 5 : Ascension 6-DOF, Retour 1er étage et Championnat Guidage', () => {
  it('valide data/vehicles/falcon9.json (provenance tracée et section retour_premier_etage)', () => {
    const { raw, vehicle } = loadFalcon9();
    expect(raw.provenance_champs.masse_decollage_kg.statut).toBe('officiel');
    expect(raw.provenance_champs.longueur_totale_m.statut).toBe('officiel');
    expect(raw.provenance_champs.grid_fins_retropropulsion_jambes.statut).toBe('hypothese');

    expect(vehicle.mass.m0Kg).toBe(549_054);
    expect(vehicle.geometry.lengthM).toBe(70.0);
    expect(vehicle.geometry.diameterM).toBe(3.7);
    expect(vehicle.firstStageReturn).toBeDefined();
    expect(vehicle.firstStageReturn!.minThrottle).toBeCloseTo(0.57, 6);
    expect(vehicle.firstStageReturn!.thrustSlOneEngineN).toBe(845_000);
  });

  it('exécute l’ascension 6-DOF Falcon 9 jusqu’à MECO dans RocketKernel (TWR, Max-Q, quaternion)', () => {
    const { vehicle } = loadFalcon9();
    const res = runFalcon9AscentToMeco(vehicle, 162.0);
    expect(res.liftoffTwr).toBeGreaterThan(1.35);
    expect(res.liftoffTwr).toBeLessThan(1.5);
    expect(res.maxQPa).toBeGreaterThan(20_000);
    expect(res.maxQPa).toBeLessThan(45_000);
    expect(res.tMaxQS).toBeGreaterThan(45);
    expect(res.tMaxQS).toBeLessThan(90);
    expect(res.altitudeM).toBeGreaterThan(60_000);
    expect(res.altitudeM).toBeLessThan(105_000);
    expect(res.speedAirMS).toBeGreaterThan(2_000);
    expect(res.quatNormError).toBeLessThan(1e-12);
    expect(res.massAtMecoKg).toBeCloseTo(vehicle.mass.mDryKg, -2);
  });

  it('modélise la perte transsonique des grid fins et la bosse de traînée rétrograde', () => {
    const { vehicle } = loadFalcon9();
    const spec = vehicle.firstStageReturn!;
    const effSub = gridFinEffectiveness(0.3, spec);
    const effTrans = gridFinEffectiveness(1.0, spec);
    const effSuper = gridFinEffectiveness(2.5, spec);

    expect(effTrans).toBeLessThan(effSub * 0.7);
    expect(effTrans).toBeLessThan(effSuper * 0.7);
    expect(effTrans).toBeCloseTo(1.0 - spec.gridFins.transonicLossFactor, 4);

    expect(boosterRetroCd(1.2)).toBeGreaterThan(boosterRetroCd(0.5));
  });

  it('résout le guidage convexe à temps final libre t_f* en respectant strictement [a_min, a_max] (zéro tranche nulle)', () => {
    // Cas réel d'allumage Falcon 9 (T_min/W > 1 : a_min ~ 16,5 m/s², a_max ~ 29,0 m/s²)
    const aMin = 16.5;
    const aMax = 29.0;
    const maxTiltRad = 25.0 * DEG_TO_RAD;
    const t0 = performance.now();
    const plan = solveFreeTfConvexGuidance(150.0, 1_500.0, -5.0, -180.0, aMin, aMax, maxTiltRad, 0.0, 1.8, 12);
    const elapsedMs = performance.now() - t0;

    expect(plan).not.toBeNull();
    expect(plan!.feasible).toBe(true);
    expect(plan!.minNormMargin).toBeGreaterThanOrEqual(0.0);
    expect(plan!.maxNormMargin).toBeGreaterThanOrEqual(0.0);
    expect(elapsedMs).toBeLessThan(10.0);

    // Un temps final fixé beaucoup trop long (problème du 07/12 à t_f fixe) viole a_min et est rejeté
    const tooLong = evaluateConvexProfileForTf(150.0, 1_500.0, -5.0, -180.0, aMin, aMax, maxTiltRad, 0.0, 1.8, 45.0, 12);
    expect(tooLong.feasible).toBe(false);
    expect(tooLong.minNormMargin).toBeLessThan(0.0);
  });

  it('démontre l’interchangeabilité des 3 lois sur le hoverslam terminal (10 cas dispersés)', () => {
    const { vehicle } = loadFalcon9();
    const spec = vehicle.firstStageReturn!;
    const laws = [
      new VerticalHoverslamGuidance(),
      new SpringClosedFormGuidance(),
      new ConvexFreeTfGuidance(),
    ];

    const results = runLandingChampionship(spec, laws);
    const vert = results[0]!;
    const spring = results[1]!;
    const convex = results[2]!;

    // La loi 1D verticale pose sur le nominal sans vent mais échoue sur les décalages et vents
    expect(vert.cases.find((c) => c.id === 'nominal')!.result.outcome).toBe('pose');
    expect(vert.cases.find((c) => c.id === 'offset_p150')!.result.outcome).toBe('hors_barge');
    expect(vert.successCount).toBeLessThan(6);

    // Les deux lois latérales (forme fermée et convexe t_f libre) posent >= 9/10 cas
    expect(spring.successCount).toBeGreaterThanOrEqual(9);
    expect(convex.successCount).toBeGreaterThanOrEqual(9);

    // Le guidage convexe à t_f libre pose le fort décalage latéral +225 m dans les tolérances strictes
    const convex225 = convex.cases.find((c) => c.id === 'offset_p225')!.result;
    expect(convex225.outcome).toBe('pose');
    expect(Math.abs(convex225.xContactM)).toBeLessThan(10.0);
    expect(Math.abs(convex225.vContactMS)).toBeLessThan(2.0);
    expect(Math.abs(convex225.vxContactMS)).toBeLessThan(1.5);
  });

  it('enchaîne toutes les phases du retour complet MECO -> Barge et pose 5/5 pour les deux lois latérales', () => {
    const { vehicle } = loadFalcon9();
    const spec = vehicle.firstStageReturn!;
    const nomRef = computeNominalReturnReference(spec);
    expect(nomRef.sBargeM).toBeGreaterThan(300_000);
    expect(nomRef.sBargeM).toBeLessThan(800_000);
    expect(nomRef.ref.length).toBeGreaterThan(20);

    // Vérification de la séquence complète de phases sur le vol nominal
    const fullNom = simulateFullReturn(spec, new ConvexFreeTfGuidance(), {}, nomRef);
    expect(fullNom.outcome).toBe('pose');
    expect(fullNom.phasesVisited).toEqual([
      'MECO_SEP',
      'FLIP',
      'COAST',
      'ENTRY_BURN',
      'AERO_DESCENT',
      'LANDING_BURN',
    ]);
    expect(fullNom.apogeeM).toBeGreaterThan(100_000);
    expect(fullNom.propellantRemainingKg).toBeGreaterThan(1_000);

    // Preuve cause -> effet : l'écrantage rétropropulsif (facteur < 1) change réellement Max-Q/apogée/ergols
    const specNoScreen = {
      ...spec,
      retropropulsion: { supersonicDragScreeningFactor: 1.0 },
    };
    const fullNoScreen = simulateFullReturn(specNoScreen, new SpringClosedFormGuidance(), {}, nomRef);
    expect(Math.abs(fullNoScreen.propellantUsedKg - fullNom.propellantUsedKg)).toBeGreaterThan(50);

    // Championnat complet sur les 5 cas dispersés
    const champ = runFullReturnChampionship(spec, [
      new VerticalHoverslamGuidance(),
      new SpringClosedFormGuidance(),
      new ConvexFreeTfGuidance(),
    ]);
    const vert = champ.entries[0]!;
    const spring = champ.entries[1]!;
    const convex = champ.entries[2]!;

    expect(vert.successCount).toBe(0);
    expect(spring.successCount).toBe(5);
    expect(convex.successCount).toBe(5);
  }, 15_000);

  it('vérifie la sensibilité physique directe : sans estimateur de masse, une erreur +10 % dégrade la pose', () => {
    const { vehicle } = loadFalcon9();
    const spec = vehicle.firstStageReturn!;
    const withEst = simulateLandingBurn(spec, new SpringClosedFormGuidance(), {
      massErrorFrac: 0.1,
      enableMassEstimator: true,
    });
    const withoutEst = simulateLandingBurn(spec, new SpringClosedFormGuidance(), {
      massErrorFrac: 0.1,
      enableMassEstimator: false,
    });
    expect(withEst.outcome).toBe('pose');
    expect(Math.abs(withoutEst.vContactMS)).toBeGreaterThan(Math.abs(withEst.vContactMS));
  });
});
