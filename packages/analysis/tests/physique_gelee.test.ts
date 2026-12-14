import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFirstStageReturnSpec, parsePropulsionTableSpec, parseVehicleSpec } from '@projetfusee/specs';
import { EXPERIENCES, HYPOTHESES, buildBenchData, runHypothesisSensitivity, CHALLENGES, solutionSetting, classifyAscent, decodeBenchSetting, encodeBenchSetting, runExperience, runGainMap, runLandingMap, runReturnRobustness, computeFingerprints, defaultGains, defaultLanding, runAscentBench, runReturnBench } from '../src/index.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const rd = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf-8'));
const f9 = parseVehicleSpec(rd('data/vehicles/falcon9.json'));
const gen = parseVehicleSpec(rd('data/vehicles/generique.json'));
const pg = parsePropulsionTableSpec(rd('data/tables/propulsion_0d_generique.json'));
const dF = buildBenchData('falcon9', f9, pg, f9.firstStageReturn!);
const dM = buildBenchData('micro', gen, pg, parseFirstStageReturnSpec(rd('data/vehicles/generique_retour.json')['retour_premier_etage']));
const GEL = path.join(ROOT, 'data/gel/empreintes-physique-gelee-1.json');

describe('Physique gelée : empreintes des résultats de référence', () => {
  it('les résultats de vols, de retours et de marges sont ceux du gel (relatif 1e-9)', () => {
    const now = computeFingerprints(dF, dM);
    if (process.env['UPDATE_GEL'] === '1') {
      const prev = fs.existsSync(GEL) ? JSON.parse(fs.readFileSync(GEL, 'utf-8')) : { journal: [] };
      fs.writeFileSync(GEL, JSON.stringify({ schema: 'gel/1', nom: 'physique-gelee-1', journal: prev.journal, empreintes: now }, null, 2) + '\n');
    }
    const ref = JSON.parse(fs.readFileSync(GEL, 'utf-8')) as { journal: Array<{ date: string; justification: string }>; empreintes: Record<string, number> };
    expect(ref.journal.length).toBeGreaterThan(0);
    expect(Object.keys(ref.empreintes).sort()).toEqual(Object.keys(now).sort());
    const bad = Object.keys(now).filter((k) => Math.abs(now[k]! - ref.empreintes[k]!) > 1e-9 * Math.max(1, Math.abs(ref.empreintes[k]!)));
    expect(bad).toEqual([]);
  }, 300000);
});

describe('Banc de réglage', () => {
  it('les gains par défaut donnent un décollage et un retour conformes pour les deux appareils', () => {
    for (const d of [dF, dM]) {
      expect(runAscentBench(d, defaultGains(d.id)).ok).toBe(true);
      expect(runReturnBench(d, defaultLanding(d.id)).ok).toBe(true);
    }
  }, 300000);
  it('un mauvais réglage est détecté (kd trop faible : le micro-lanceur bascule)', () => {
    const r = runAscentBench(dM, { ...defaultGains('micro'), kd: 0.1 });
    expect(r.ok).toBe(false);
    expect(r.kpis.maxAlphaDeg).toBeGreaterThan(90);
  }, 300000);
  it('le micro-lanceur tient 12 m/s de vent avec le guidage sur la vitesse de l\'air', () => {
    const r = runAscentBench(dM, { ...defaultGains('micro'), windMS: 12 });
    expect(r.ok).toBe(true);
  }, 300000);
  it('le retour du micro-lanceur ne tient pas 5 m/s de vent (limite déclarée)', () => {
    const r = runReturnBench(dM, { ...defaultLanding('micro'), windHorizontalMS: 5 });
    expect(r.ok).toBe(false);
  }, 300000);
});

describe('Banc de réglage : options désactivées par défaut', () => {
  it('sans option le décollage est identique ; capteur 100 ms, panne moteur et servo de 6 Hz sont applicables', () => {
    const base = runAscentBench(dF, defaultGains('falcon9'));
    expect(runAscentBench(dF, defaultGains('falcon9'), 100, {}).kpis.altKm).toBe(base.kpis.altKm);
    const s = runAscentBench(dF, defaultGains('falcon9'), 100, { sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 100 } });
    expect(s.kpis.maxAlphaDeg).toBeLessThan(20);
    expect(s.ok).toBe(false); // le vol tient mais les marges corrigées du retard sortent des critères
    expect(s.kpis.maxBetaDeg).toBeGreaterThan(base.kpis.maxBetaDeg);
    const f = runAscentBench(dF, defaultGains('falcon9'), 100, { engineFailure: { tS: 60, thrustFraction: 8 / 9 } });
    expect(f.kpis.altKm).toBeLessThan(base.kpis.altKm - 0.5);
    const h = runAscentBench(dF, defaultGains('falcon9'), 100, { servoBandwidthHz: 6 });
    expect(h.ok).toBe(true);
  }, 300000);
});

describe("Parcours pédagogique : chaque expérience montre ce qu'elle annonce", () => {
  for (const e of EXPERIENCES) {
    it(e.titre, () => {
      const base = runAscentBench(e.veh === 'falcon9' ? dF : dM, defaultGains(e.veh));
      const r = runExperience(e, { falcon9: dF, micro: dM });
      expect(e.attendu(r, base)).toBe(true);
    }, 300000);
  }
});

describe('Banc de réglage : chaque critère est exigé', () => {
  it('le braquage en butée seul rend le décollage hors critères (micro-lanceur, vent de 18 m/s)', () => {
    const r = runAscentBench(dM, { ...defaultGains('micro'), windMS: 18 });
    expect(r.ok).toBe(false);
    expect(r.criteria.filter((c) => !c.ok).map((c) => c.label)).toEqual(['Braquage maximal']);
  }, 300000);
  it('le test de robustesse du retour applique bien les écarts (traînée −5 % : le Falcon 9 bascule)', () => {
    const rr = runReturnRobustness(dF, defaultLanding('falcon9'));
    expect(rr.cases.find((c) => c.label.startsWith('Traînée -5'))!.ok).toBe(false);
    expect(rr.cases[0]!.ok).toBe(true);
  }, 300000);
});

describe('Cartes du banc et lien de partage', () => {
  it('carte des gains : le réglage par défaut du micro-lanceur est conforme, kd × 0,4 ne l\'est pas ; les trois états existent', () => {
    const m = runGainMap(dM, defaultGains('micro'), [1], [1, 0.4], 80);
    expect(m.cells[0]![0]!.state).toBe('conforme');
    expect(m.cells[1]![0]!.state).not.toBe('conforme');
    expect(m.nConforme + m.nFragile + m.nBascule).toBe(2);
    const bad = runAscentBench(dM, { ...defaultGains('micro'), kd: 0.1 });
    expect(classifyAscent(bad)).toBe('bascule');
    const frag = runAscentBench(dM, { ...defaultGains('micro'), kp: 3, kd: 2 });
    expect(classifyAscent(frag)).toBe('fragile');
  }, 600000);
  it('carte du retour : le réglage par défaut du micro-lanceur est posé dans les 3 cas (nominal, vent ±2 m/s)', () => {
    const m = runLandingMap(dM, defaultLanding('micro'), [1], [1]);
    expect(m.cells[0]![0]!.nPose).toBe(3);
    expect(m.nAll).toBe(1);
    const strong = runLandingMap(dM, { ...defaultLanding('micro'), windHorizontalMS: 4 }, [1], [1]);
    expect(strong.cells[0]![0]!.nPose).toBeLessThan(3);
  }, 300000);
  it('les axes des cartes sont dans le bon sens (kp en colonnes, kd en lignes ; inclinaison en colonnes, anticipation en lignes)', () => {
    const g = defaultGains('micro');
    const m = runGainMap(dM, g, [1, 1.25], [0.8], 30);
    expect(m.cells.length).toBe(1);
    expect(m.cells[0]!.map((c) => c.kp)).toEqual([g.kp, g.kp * 1.25]);
    expect(m.cells[0]!.map((c) => c.kd)).toEqual([g.kd * 0.8, g.kd * 0.8]);
    for (const c of m.cells[0]!) expect(c.altKm).toBe(runAscentBench(dM, { ...g, kp: c.kp, kd: c.kd }, 30).kpis.altKm);
    const l = defaultLanding('micro');
    const lm = runLandingMap(dM, l, [1, 2], [0.5]);
    expect(lm.cells.length).toBe(1);
    expect(lm.cells[0]!.map((c) => c.maxTiltDeg)).toEqual([l.maxTiltDeg, l.maxTiltDeg * 2]);
    expect(lm.cells[0]!.map((c) => c.lateralLeadS)).toEqual([l.lateralLeadS * 0.5, l.lateralLeadS * 0.5]);
  }, 300000);
  it('lien de partage : aller-retour exact, valeurs hors plage et texte illisible refusés', () => {
    const s = { veh: 'micro' as const, gains: { ...defaultGains('micro'), kp: 1.5, windMS: 7 }, land: { ...defaultLanding('micro'), maxTiltDeg: 10 }, options: { sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 40 }, engineFailure: null, servoBandwidthHz: 6, groundGuidance: true } };
    const back = decodeBenchSetting(encodeBenchSetting(s));
    expect(back).toEqual(s);
    expect(decodeBenchSetting(encodeBenchSetting({ ...s, gains: { ...s.gains, kp: 99 } }))).toBeNull();
    expect(decodeBenchSetting(encodeBenchSetting({ ...s, land: { ...s.land, windHorizontalMS: 100 } }))).toBeNull();
    expect(decodeBenchSetting('pas-du-json')).toBeNull();
    expect(decodeBenchSetting(encodeURIComponent(JSON.stringify({ v: 2, veh: 'micro' })))).toBeNull();
    const bogus = decodeBenchSetting(encodeBenchSetting({ ...s, options: { sensor: { gyroNoiseRadS: 0, attNoiseRad: 0, delayMs: 9999 }, engineFailure: { tS: 1, thrustFraction: 5 }, servoBandwidthHz: -3 } }));
    expect(bogus!.options).toEqual({ sensor: null, engineFailure: null, servoBandwidthHz: null, groundGuidance: false });
  });
});

describe('Guidage sol/air et alerte de Nichols du banc', () => {
  it('le guidage sur la vitesse sol fait basculer le micro-lanceur à 8 m/s, le guidage sur l\'air le fait voler', () => {
    const g = { ...defaultGains('micro'), windMS: 8 };
    expect(runAscentBench(dM, g, 100, { groundGuidance: true }).kpis.maxAlphaDeg).toBeGreaterThan(90);
    const air = runAscentBench(dM, g, 100, {});
    expect(air.kpis.maxAlphaDeg).toBeLessThan(20);
    expect(air.ok).toBe(true);
  }, 300000);
  it('le critère d\'altitude suit la durée simulée (un décollage de 60 s est conforme avec moins de 15 km)', () => {
    const r = runAscentBench(dM, defaultGains('micro'), 60);
    expect(r.kpis.altKm).toBeLessThan(15);
    expect(r.ok).toBe(true);
    expect(r.criteria.find((c) => c.label.startsWith('Altitude'))!.limit).toBe('> 5.4 km');
  }, 300000);
  it('alerte de Nichols : informative (ne change pas la conformité) et plus fréquente quand kd baisse', () => {
    const base = runAscentBench(dM, defaultGains('micro'));
    const low = runAscentBench(dM, { ...defaultGains('micro'), kd: defaultGains('micro').kd * 0.7 });
    expect(low.margins!.filter((m) => m.nichols.hit).length).toBeGreaterThan(base.margins!.filter((m) => m.nichols.hit).length);
    expect(low.margins!.every((m) => m.nichols.hit && m.nichols.depth > 0.1)).toBe(true);
    // l'alerte n'entre pas dans la conformité : au défaut le décollage est conforme avec une alerte de profondeur nulle au décollage
    expect(base.ok).toBe(true);
    const f9 = runAscentBench(dF, defaultGains('falcon9'));
    expect(f9.ok).toBe(true);
    expect(f9.margins!.some((m) => m.nichols.hit && m.nichols.depth > 0.2)).toBe(true);
  }, 300000);
});

describe('Sensibilité aux hypothèses', () => {
  it('micro-lanceur : le retard du capteur, la bande du servo et f₁ dominent et font changer le verdict ; ψ_imu et l\'Isp comptent peu', () => {
    const rows = runHypothesisSensitivity(dM);
    expect(rows.length).toBe(9);
    expect(rows.slice(0, 3).map((r) => r.id).sort()).toEqual(['capteur', 'f1', 'servo']);
    const capteur = rows.find((r) => r.id === 'capteur')!;
    expect(capteur.lowOk).toBe(true); expect(capteur.highOk).toBe(false); expect(capteur.flips).toBe(1);
    const servo = rows.find((r) => r.id === 'servo')!;
    expect(servo.lowOk).toBe(false); expect(servo.highOk).toBe(true);
    expect(rows.find((r) => r.id === 'isp')!.impact).toBeLessThan(0.05);
    expect(rows.find((r) => r.id === 'psi-imu')!.flips).toBe(0);
  }, 600000);
  it('Falcon 9 : f₁ ± 20 % est l\'hypothèse la plus sensible (les deux verdicts changent)', () => {
    const rows = runHypothesisSensitivity(dF, ['f1', 'capteur', 'servo']);
    expect(rows[0]!.id).toBe('f1');
    expect(rows[0]!.flips).toBe(2);
    expect(rows.find((r) => r.id === 'capteur')!.highOk).toBe(false);
  }, 600000);
});

describe('Défis pédagogiques', () => {
  const data = { falcon9: dF, micro: dM };
  for (const c of CHALLENGES) {
    it(`${c.titre} : ${c.ouvert ? 'défi ouvert, le réglage par défaut ne le réussit pas' : 'le réglage par défaut échoue, la solution connue réussit'}`, () => {
      const d = data[c.veh];
      const def = { gains: defaultGains(c.veh), land: defaultLanding(c.veh) };
      expect(c.check(d, def.gains, def.land).ok).toBe(false);
      if (!c.ouvert) {
        const sol = solutionSetting(c)!;
        expect(c.check(d, sol.gains, sol.land).ok).toBe(true);
      }
    }, 600000);
  }
});

describe('Registre des hypothèses', () => {
  it('identifiants uniques et fiches de connaissances existantes', () => {
    const ids = HYPOTHESES.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Les fiches ne sont présentes que dans le dépôt de développement (absentes de l'export public).
    if (!fs.existsSync(path.join(ROOT, 'connaissances'))) return;
    const files = fs.readdirSync(path.join(ROOT, 'connaissances'));
    for (const h of HYPOTHESES) expect(files.some((f) => f.startsWith(`${h.fiche}-`)), `fiche ${h.fiche} de ${h.id}`).toBe(true);
  });
});
