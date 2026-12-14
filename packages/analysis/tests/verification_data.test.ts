import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VERIFICATION_RUNNERS } from '../src/verification_runs.js';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../catalogue/verifications');
const sources = JSON.parse(fs.readFileSync(path.join(DIR, '_sources.json'), 'utf-8'));
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
const docs = files.map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf-8')));

describe('Pages de vérification : cohérence des données', () => {
  it('chaque source a un statut connu et une réserve si elle n\'est pas ouverte', () => {
    for (const s of sources.sources) {
      expect(Object.keys(sources.statuts), `statut de ${s.id}`).toContain(s.statut);
      if (s.statut !== 'depot') expect(s.reserve, `réserve de ${s.id}`).toBeTruthy();
    }
    expect(new Set(sources.sources.map((s: { id: string }) => s.id)).size).toBe(sources.sources.length);
  });

  it('chaque page référence des sources existantes, des épreuves existantes et a un historique', () => {
    const ids = new Set(sources.sources.map((s: { id: string }) => s.id));
    for (const d of docs) {
      expect(d.historique.length, d.id).toBeGreaterThan(0);
      expect(d.non_verifie.length, d.id).toBeGreaterThan(0);
      for (const s of d.sources) expect(ids.has(s), `${d.id} → ${s}`).toBe(true);
      for (const e of d.equations) for (const s of e.sources) expect(ids.has(s), `${d.id} équation → ${s}`).toBe(true);
      expect(VERIFICATION_RUNNERS[d.calcul_main], `${d.id} calcul à la main`).toBeDefined();
      for (const e of d.epreuves) {
        expect(VERIFICATION_RUNNERS[e.runner], `${d.id} → ${e.runner}`).toBeDefined();
        expect(['A', 'B', 'C', 'A + B', 'A + C', 'B + C']).toContain(e.niveau);
      }
      for (const i of d.interrupteurs) expect(d.epreuves.some((e: { id: string }) => e.id === i.epreuve), `${d.id} interrupteur ${i.flag}`).toBe(true);
    }
  });

  it('aucune épreuve exécutable n\'est orpheline (sans page qui l\'affiche)', () => {
    const used = new Set<string>();
    for (const d of docs) {
      used.add(d.calcul_main);
      for (const e of d.epreuves) used.add(e.runner);
    }
    expect(Object.keys(VERIFICATION_RUNNERS).filter((r) => !used.has(r))).toEqual([]);
  });

  it('les preuves conservées existent, ont la bonne taille et la bonne empreinte sha256 (intégrité)', () => {
    const repo = path.resolve(DIR, '../..');
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps/public/preuves/MANIFEST.json'), 'utf-8'));
    expect(manifest.copies.length).toBeGreaterThan(20);
    for (const c of manifest.copies) {
      const f = path.join(repo, 'apps/public/preuves', c.fichier);
      expect(fs.existsSync(f), c.fichier).toBe(true);
      const buf = fs.readFileSync(f);
      expect(buf.length, `taille de ${c.fichier}`).toBe(c.octets);
      expect(createHash('sha256').update(buf).digest('hex'), `sha256 de ${c.fichier}`).toBe(c.sha256);
      expect(c.url_origine.startsWith('http')).toBe(true);
      expect(c.droits.length).toBeGreaterThan(5);
    }
    // chaque source citée par une page qui annonce une copie la retrouve dans le manifeste
    const inManifest = new Set(manifest.copies.map((c: { fichier: string }) => c.fichier));
    for (const s of sources.sources) for (const p of s.preuves ?? []) if (!p.locale) expect(inManifest.has(p.fichier), `${s.id} → ${p.fichier}`).toBe(true);
  });

  it('les enveloppes NASA du dépôt se reconstruisent depuis les archives conservées (empreinte de l\'archive source)', () => {
    const repo = path.resolve(DIR, '../..');
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps/public/preuves/MANIFEST.json'), 'utf-8'));
    for (const c of ['01', '09', '10']) {
      const env = JSON.parse(fs.readFileSync(path.join(repo, `data/reference/nasa/atmos_${c}_envelope.json`), 'utf-8'));
      const zip = manifest.copies.find((m: { fichier: string }) => m.fichier.includes(`Atmos_${c}_`));
      expect(zip, `archive du cas ${c}`).toBeDefined();
      expect(env.source.archive_sha256, `empreinte de l'archive du cas ${c}`).toBe(zip.sha256);
    }
  });

  it('les séries d\'atmosphère NASA se rattachent aux archives conservées (empreinte de l\'archive source)', () => {
    const repo = path.resolve(DIR, '../..');
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps/public/preuves/MANIFEST.json'), 'utf-8'));
    for (const c of ['06', '09', '10', '17']) {
      const f = JSON.parse(fs.readFileSync(path.join(repo, `data/reference/nasa/atmos_${c}_atmosphere.json`), 'utf-8'));
      const zip = manifest.copies.find((m: { fichier: string }) => m.fichier.includes(`Atmos_${c}_`));
      expect(zip, `archive du cas ${c}`).toBeDefined();
      expect(f.source.archive_sha256, `empreinte de l'archive du cas ${c}`).toBe(zip.sha256);
    }
  });

  it('l\'audit du moteur 0D est à jour : empreintes du modèle Python et de la table d\'entrée identiques à celles de la mesure', () => {
    const repo = path.resolve(DIR, '../..');
    const audit = JSON.parse(fs.readFileSync(path.join(repo, 'data/reference/engine0d_audit.json'), 'utf-8'));
    const h = (f: string) => createHash('sha256').update(fs.readFileSync(path.join(repo, f))).digest('hex');
    expect(h('prototypes/launchsim-vv-n2/src/launchsim/physics/propulsion_0d.py'), 'modèle modifié depuis la mesure : relancer audit_moteur_0d.py').toBe(audit.provenance.sha256_modele);
    expect(h('prototypes/launchsim-vv-n2/data/manual/engine_tables.json'), 'table d\'entrée modifiée depuis la mesure').toBe(audit.provenance.sha256_table_entree);
    expect(audit.provenance.commande).toContain('audit_moteur_0d.py');
  });
});

