/**
 * Tableau de vérification : toutes les pages `catalogue/verifications/*.json` au même endroit, avec
 *  - le recalcul dans le navigateur de TOUTES les épreuves (verdict réel : réussie / défaut connu / échec),
 *  - pour chaque physique, la liste des points que VOUS devez regarder (cases à cocher conservées dans ce navigateur, notes libres),
 *  - l'export de vos validations en JSON.
 * Une nouvelle page de vérification ajoutée au dépôt apparaît ici sans modifier ce fichier.
 */
import { VERIFICATION_RUNNERS, type VerifResult } from '@projetfusee/analysis';
import { hasVerification } from './verification_panel.js'; // effet de bord : enregistre les données de référence des épreuves

void hasVerification;

interface Doc {
  id: string;
  titre: string;
  verifie_le: string;
  statut_global: string;
  epreuves: { id: string; runner: string; titre: string; niveau: string; niveau_texte: string; objectif: string }[];
  non_verifie: string[];
  sources: string[];
}
interface SourcesFile {
  sources: { id: string; statut: string; titre: string }[];
}

const modules = import.meta.glob('../../catalogue/verifications/*.json', { eager: true }) as Record<string, { default: unknown }>;
const docs: Doc[] = [];
let sourcesFile: SourcesFile = { sources: [] };
for (const [path, mod] of Object.entries(modules)) {
  if (path.endsWith('/_sources.json')) sourcesFile = mod.default as SourcesFile;
  else docs.push(mod.default as Doc);
}
// ordre de lecture : celui des vérifications (fiches 43 à 58), puis les nouvelles pages par ordre alphabétique
const ORDER = ['integration', 'terre', 'atmosphere', 'mouvement-6dof', 'aero-basculement', 'jet-damping', 'moteur-chambre', 'tuyere-decollement', 'migration-cg-cp-transsonique', 'flexion', 'ballottement', 'tail-wags-dog'];
docs.sort((a, b) => {
  const ia = ORDER.indexOf(a.id);
  const ib = ORDER.indexOf(b.id);
  return (ia < 0 ? 1e3 : ia) - (ib < 0 ? 1e3 : ib) || a.id.localeCompare(b.id);
});

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const storeKey = (id: string, k: string) => `verif-fred:${id}:${k}`;
const getStore = (k: string): string | null => {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
};
const setStore = (k: string, v: string | null): void => {
  try {
    if (v === null) window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, v);
  } catch {
    /* stockage indisponible : les cases ne sont alors pas conservées */
  }
};

/** Points à regarder soi-même pour une physique (générés depuis la page de vérification). */
function checklist(d: Doc): { key: string; text: string }[] {
  const items: { key: string; text: string }[] = [{ key: 'statut', text: 'Lire le statut global : dit-il ce que vous attendiez (ce qui est exact, ce qui est un défaut, ce qui n’est pas vérifié) ?' }];
  d.epreuves.forEach((e, i) => items.push({ key: `ep${i}`, text: `Épreuve « ${e.titre} » (niveau ${e.niveau}) : ouvrir la page, cliquer « Recalculer ici », lire le tableau (valeur, tolérance, marge) et la courbe ; la tolérance est-elle justifiée ?` }));
  const nonOpen = d.sources.filter((id) => sourcesFile.sources.find((s) => s.id === id)?.statut === 'memoire-non-ouverte').length;
  items.push({ key: 'sources', text: `Sources : ${d.sources.length} citée(s), dont ${nonOpen} « mémoire non ouverte » (aucun document ouvert) : acceptable pour cette physique ?` });
  items.push({ key: 'nonverif', text: `« Ce qui n’est pas vérifié » (${d.non_verifie.length} point(s)) : la page est-elle assez honnête ? Manque-t-il quelque chose ?` });
  return items;
}

type Verdict = { label: string; cls: 'ok' | 'warn' | 'err'; res: VerifResult | null };
function verdictOf(r: VerifResult | null): Verdict {
  if (!r) return { label: 'non calculée', cls: 'warn', res: null };
  if (r.pass) return { label: 'réussie', cls: 'ok', res: r };
  if (r.echecDocumente) return { label: 'défaut connu (figé)', cls: 'warn', res: r };
  return { label: 'ÉCHEC', cls: 'err', res: r };
}

export function mountVerificationDashboard(root: HTMLElement, badge: HTMLElement): void {
  const results = new Map<string, Verdict>(); // clé docId/runner
  const draw = (): void => {
    let total = 0;
    let boxesDone = 0;
    let boxesAll = 0;
    let fails = 0;
    let known = 0;
    let ok = 0;
    for (const d of docs) {
      for (const e of d.epreuves) {
        total += 1;
        const v = results.get(`${d.id}/${e.runner}`);
        if (v?.cls === 'ok') ok += 1;
        else if (v?.cls === 'warn' && v.res) known += 1;
        else if (v?.cls === 'err') fails += 1;
      }
      for (const it of checklist(d)) {
        boxesAll += 1;
        if (getStore(storeKey(d.id, it.key)) === '1') boxesDone += 1;
      }
    }
    badge.className = `badge ${fails > 0 ? 'err' : results.size ? 'ok' : 'warn'}`;
    badge.textContent = results.size ? `${ok} réussies · ${known} défauts connus · ${fails} échecs / ${total}` : `${docs.length} physiques · ${total} épreuves · à recalculer`;
    root.innerHTML = `
      <style>
        .vd-card{margin:0.8rem 0;padding:0.7rem 0.9rem;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);}
        .vd-pill{display:inline-block;margin:0.1rem 0.25rem 0.1rem 0;}
        .vd-card ul{list-style:none;margin:0.3rem 0;padding:0;font-size:0.85rem;}
        .vd-card li{margin:0.25rem 0;}
        .vd-card textarea{width:100%;min-height:2.4rem;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:0.3rem;font-size:0.82rem;}
      </style>
      <div class="vd-card" style="border-color:rgba(56,189,248,0.4);">
        <h2 style="margin:0 0 0.3rem;">Vérification physique par physique</h2>
        <p style="font-size:0.88rem;margin:0.2rem 0;">Chaque carte reprend une physique vérifiée : son statut honnête, ses épreuves recalculables <strong>ici</strong> (rien n’est précalculé) et les points que <strong>vous</strong> devez regarder. Vos cases et notes sont conservées dans ce navigateur ; « Exporter mes validations » en fait un fichier JSON à me transmettre.</p>
        <p style="font-size:0.85rem;margin:0.4rem 0;">Avancement de vos vérifications : <strong>${boxesDone} / ${boxesAll}</strong> points · ${docs.length} physiques.</p>
        <button id="vd-run-all" class="primary">Tout recalculer (${total} épreuves)</button>
        <button id="vd-export">Exporter mes validations (JSON)</button>
        <span id="vd-status" class="muted" style="font-size:0.8rem;margin-left:0.6rem;"></span>
      </div>
      ${docs
        .map((d) => {
          const items = checklist(d);
          const done = items.filter((it) => getStore(storeKey(d.id, it.key)) === '1').length;
          const pills = d.epreuves
            .map((e) => {
              const v = results.get(`${d.id}/${e.runner}`) ?? verdictOf(null);
              return `<span class="badge ${v.cls} vd-pill" title="${esc(e.titre)}">${esc(e.id)} : ${v.label}${v.res ? ` (${v.res.ms} ms)` : ''}</span>`;
            })
            .join('');
          return `<div class="vd-card" data-doc="${d.id}">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;align-items:baseline;">
              <h3 style="margin:0;">${esc(d.titre)} <span class="muted" style="font-size:0.75rem;">(${esc(d.id)} · vérifiée le ${esc(d.verifie_le)})</span></h3>
              <span><span class="badge ${done === items.length ? 'ok' : 'warn'}">vos points ${done}/${items.length}</span> <a href="../physiques/index.html?ph=${encodeURIComponent(d.id)}"><button class="primary" style="font-size:0.8rem;">Ouvrir la page détaillée ↗</button></a></span>
            </div>
            <details><summary style="cursor:pointer;font-size:0.84rem;">Statut global</summary><p style="font-size:0.84rem;margin:0.3rem 0;">${esc(d.statut_global)}</p></details>
            <div style="margin:0.3rem 0;">${pills}</div>
            <ul>${items
              .map(
                (it) =>
                  `<li><label><input type="checkbox" class="vd-box" data-doc="${d.id}" data-key="${it.key}" ${getStore(storeKey(d.id, it.key)) === '1' ? 'checked' : ''}/> ${esc(it.text)}</label></li>`,
              )
              .join('')}</ul>
            <textarea class="vd-note" data-doc="${d.id}" placeholder="Vos remarques sur cette physique (conservées dans ce navigateur)">${esc(getStore(storeKey(d.id, 'note')) ?? '')}</textarea>
          </div>`;
        })
        .join('')}`;
    root.querySelectorAll<HTMLInputElement>('.vd-box').forEach((b) =>
      b.addEventListener('change', () => {
        setStore(storeKey(b.dataset.doc!, b.dataset.key!), b.checked ? '1' : null);
        draw();
      }),
    );
    root.querySelectorAll<HTMLTextAreaElement>('.vd-note').forEach((t) => t.addEventListener('change', () => setStore(storeKey(t.dataset.doc!, 'note'), t.value || null)));
    root.querySelector('#vd-run-all')?.addEventListener('click', () => {
      const status = root.querySelector<HTMLElement>('#vd-status')!;
      const queue = docs.flatMap((d) => d.epreuves.map((e) => ({ d, e })));
      let i = 0;
      const step = (): void => {
        if (i >= queue.length) {
          draw();
          return;
        }
        const { d, e } = queue[i]!;
        status.textContent = `calcul ${i + 1}/${queue.length} : ${e.id}…`;
        setTimeout(() => {
          const run = VERIFICATION_RUNNERS[e.runner];
          try {
            results.set(`${d.id}/${e.runner}`, run ? verdictOf(run()) : { label: 'épreuve introuvable', cls: 'err', res: null });
          } catch (err) {
            results.set(`${d.id}/${e.runner}`, { label: `erreur : ${String(err).slice(0, 60)}`, cls: 'err', res: null });
          }
          i += 1;
          step();
        }, 20);
      };
      step();
    });
    root.querySelector('#vd-export')?.addEventListener('click', () => {
      const out = docs.map((d) => ({
        physique: d.id,
        verifie_le: d.verifie_le,
        points: Object.fromEntries(checklist(d).map((it) => [it.key, getStore(storeKey(d.id, it.key)) === '1'])),
        note: getStore(storeKey(d.id, 'note')) ?? '',
        derniers_verdicts: Object.fromEntries(d.epreuves.map((e) => [e.id, results.get(`${d.id}/${e.runner}`)?.label ?? 'non recalculée'])),
      }));
      const blob = new Blob([JSON.stringify({ exporte_le: new Date().toISOString(), validations: out }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'mes-validations-fusee.json';
      a.click();
    });
  };
  draw();
}
