import { tr, validateArtifactGraph, type ArtifactNode } from '@projetfusee/specs';
import { localizeArtifact } from './artifacts_i18n.js';

const LS_KEY = 'projetfusee_artifacts_v1';

// Charge les artefacts de référence embarqués (repli automatique si ouvert en build statique sans serveur Vite)
const seedModules = import.meta.glob('@data/artifacts/*.json', { eager: true, import: 'default' }) as Record<
  string,
  ArtifactNode
>;

function getSeedArtifacts(): ArtifactNode[] {
  return Object.values(seedModules).filter((n) => n && typeof n.id === 'string');
}

const SEED_IDS = new Set<string>(getSeedArtifacts().map((n) => n.id));

/** Retourne vrai si l'artefact fait partie des références embarquées (non supprimables). */
export function isSeedArtifact(id: string): boolean {
  return SEED_IDS.has(id);
}

function readLocalStorage(): ArtifactNode[] {
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalStorage(nodes: readonly ArtifactNode[]): void {
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(nodes));
  } catch {
    // Quota ou mode privé
  }
}

function mergeById(lists: readonly (readonly ArtifactNode[])[]): ArtifactNode[] {
  const map = new Map<string, ArtifactNode>();
  for (const list of lists) {
    for (const item of list) {
      if (item && typeof item.id === 'string') {
        map.set(item.id, item);
      }
    }
  }
  // Un artefact importé à la main peut n'avoir ni provenance ni date : il ne doit pas faire planter le tri.
  const dateOf = (n: ArtifactNode): string => String(n.provenance?.createdAtIso ?? '');
  return Array.from(map.values()).sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
}

export interface LoadedArtifacts {
  readonly storage: 'disk' | 'localStorage';
  readonly artifacts: ArtifactNode[];
}

/** Textes affichables des références embarquées : anglais selon la langue, sans jamais être mémorisés (ni sur disque ni en localStorage). */
function displayed(list: ArtifactNode[]): ArtifactNode[] {
  return list.map((n) => (SEED_IDS.has(n.id) ? localizeArtifact(n) : n));
}

/** Remet les textes d'origine (français) sur les références embarquées avant toute écriture. */
function raw(nodes: readonly ArtifactNode[]): ArtifactNode[] {
  const seeds = new Map(getSeedArtifacts().map((n) => [n.id, n] as const));
  return nodes.map((n) => {
    const s = seeds.get(n.id);
    if (!s) return n;
    const out: any = { ...n, label: s.label, provenance: { ...n.provenance, originNote: s.provenance.originNote } };
    if ((s as any).study && (n as any).study) out.study = { ...(n as any).study, description: (s as any).study.description };
    return out as ArtifactNode;
  });
}

/**
 * Charge les artefacts en mode hybride :
 * 1) API disque `/api/artifacts` (`data/artifacts/*.json`) sous `npm run dev` (partagé avec la CLI Node)
 * 2) Repli automatique sur `localStorage` + artefacts de référence embarqués en build statique.
 */
export async function loadArtifacts(): Promise<LoadedArtifacts> {
  if (import.meta.env.DEV) {
    try {
      const resp = await fetch('/api/artifacts', { cache: 'no-store' });
      if (resp.ok) {
        const data = (await resp.json()) as { storage: string; artifacts: ArtifactNode[] };
        const merged = mergeById([getSeedArtifacts(), data.artifacts ?? []]);
        writeLocalStorage(merged);
        return { storage: 'disk', artifacts: displayed(merged) };
      }
    } catch {
      // Hors serveur Vite dev -> repli localStorage
    }
  }
  const merged = mergeById([getSeedArtifacts(), readLocalStorage()]);
  return { storage: 'localStorage', artifacts: displayed(merged) };
}

/** Sauvegarde un ou plusieurs artefacts (disque `data/artifacts/` si DEV + miroir `localStorage`). */
export async function saveArtifacts(nodes: readonly ArtifactNode[]): Promise<{ storage: 'disk' | 'localStorage' }> {
  const rawNodes = raw(nodes);
  const current = mergeById([getSeedArtifacts(), readLocalStorage(), rawNodes]);
  writeLocalStorage(current);

  if (import.meta.env.DEV) {
    try {
      const resp = await fetch('/api/artifacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rawNodes),
      });
      if (resp.ok) {
        return { storage: 'disk' };
      }
    } catch {
      // Repli localStorage uniquement
    }
  }
  return { storage: 'localStorage' };
}

/** Supprime un artefact utilisateur (hors références seed) du localStorage et du disque (en mode DEV). */
export async function deleteArtifactById(id: string): Promise<boolean> {
  if (isSeedArtifact(id)) return false;
  const remaining = readLocalStorage().filter((n) => n.id !== id);
  writeLocalStorage(remaining);
  if (import.meta.env.DEV) {
    try {
      await fetch(`/api/artifacts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  }
  return true;
}

/** Réinitialise le stockage local aux seuls artefacts de référence embarqués (supprime les cas utilisateur locaux). */
export async function resetArtifactsToSeed(): Promise<void> {
  const userNodes = readLocalStorage().filter((n) => !isSeedArtifact(n.id));
  try {
    window.localStorage.removeItem(LS_KEY);
  } catch {
    // ignore
  }
  if (import.meta.env.DEV) {
    for (const n of userNodes) {
      try {
        await fetch(`/api/artifacts/${encodeURIComponent(n.id)}`, { method: 'DELETE' });
      } catch {
        // ignore
      }
    }
  }
}

/** Exporte tous les artefacts en fichier JSON téléchargeable (textes d'origine, jamais la traduction d'affichage). */
export function downloadArtifactsJson(nodes: readonly ArtifactNode[], filename = 'projet-fusee-artefacts.json'): void {
  const artifacts = raw(nodes);
  const payload = {
    schemaVersion: '1.0',
    exportedAtIso: new Date().toISOString(),
    validation: validateArtifactGraph(artifacts),
    artifacts,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Révoquer tout de suite peut annuler le téléchargement (Firefox, Safari) : on attend un peu.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Parse un JSON importé (tableau d'artefacts ou enveloppe `{ artifacts: [...] }`) et le sauvegarde. */
export async function importArtifactsFromText(rawText: string): Promise<{ count: number; storage: 'disk' | 'localStorage' }> {
  const parsed = JSON.parse(rawText);
  const list: ArtifactNode[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.artifacts)
      ? parsed.artifacts
      : [parsed];
  // Champs indispensables à l'affichage et à la validation du graphe (un fichier tronqué ne doit pas casser les pages).
  const valid = list.filter(
    (n) =>
      n &&
      typeof n.id === 'string' &&
      typeof n.kind === 'string' &&
      typeof n.label === 'string' &&
      typeof n.status === 'string' &&
      Array.isArray(n.parentIds) &&
      !!n.provenance &&
      typeof n.provenance === 'object' &&
      (n.metrics === undefined || (typeof n.metrics === 'object' && n.metrics !== null)),
  );
  if (valid.length === 0) {
    throw new Error(tr('Aucun artefact valide trouvé dans le JSON.', 'No valid artifact found in the JSON.'));
  }
  const res = await saveArtifacts(valid);
  return { count: valid.length, storage: res.storage };
}
