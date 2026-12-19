/** Scène « La physique embarquée » : 31 phénomènes groupés par famille, filtres, accordéon. Aucune animation continue. */
import { getLang, tr } from '@projetfusee/specs';
import type { MountScene } from './scene_types.js';
import data from './vitrine_data.json';
import './scene_physics.css';

interface Item { id: string; categorie: string; niveau: string; verifie: boolean; fr: { titre: string; enBref: string }; en: { titre: string; enBref: string } }
interface Data { physics: Item[]; families: Record<string, Record<string, string>>; levels: Record<string, Record<string, string>> }
const D = data as unknown as Data;

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const mountPhysicsScene: MountScene = (host, ctx) => {
  const lang = getLang() === 'en' ? 'en' : 'fr';
  const fam = D.families[lang] ?? {};
  const lvl = D.levels[lang] ?? {};
  const famIds = Object.keys(fam).filter((f) => D.physics.some((p) => p.categorie === f));
  const count = (f: string): number => D.physics.filter((p) => p.categorie === f).length;

  const root = document.createElement('section');
  root.className = 'sp-root';
  root.setAttribute('aria-label', tr('La physique embarquée', 'The physics on board'));
  const chips = [`<button type="button" class="sp-chip" data-f="" aria-pressed="true">${tr('Tout', 'All')}<small>${D.physics.length}</small></button>`]
    .concat(famIds.map((f) => `<button type="button" class="sp-chip" data-f="${f}" aria-pressed="false">${esc(fam[f]!)}<small>${count(f)}</small></button>`)).join('');
  let html = '';
  let n = 0;
  for (const f of famIds) {
    html += `<li class="sp-famli" data-fam="${f}" role="presentation"><h3 class="sp-fam">${esc(fam[f]!)}</h3></li>`;
    for (const p of D.physics.filter((x) => x.categorie === f)) {
      const t = p[lang];
      const id = `sp-r${n++}`;
      html += `<li class="sp-row" data-fam="${f}" data-open="false">
        <button type="button" class="sp-btn" aria-expanded="false" aria-controls="${id}">
          <span class="sp-top"><span class="sp-title">${esc(t.titre)}</span>${p.verifie ? `<span class="sp-ok" title="${tr('Fiche de vérification disponible (relue par une IA, pas par un tiers indépendant)', 'Verification sheet available (reviewed by an AI, not by an independent third party)')}">✓ ${tr('vérifié', 'verified')}</span>` : ''}
            <svg class="sp-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <span class="sp-brief">${esc(t.enBref)}</span>
          <span class="sp-meta"><span class="sp-lvl">${esc(lvl[p.niveau] ?? p.niveau)}</span></span>
        </button>
        <div class="sp-more" id="${id}" role="region" aria-label="${esc(t.titre)}"><div><button type="button" class="sp-desk" tabindex="-1">${tr('Voir le détail en mode ordinateur', 'See the detail in desktop mode')}</button></div></div>
      </li>`;
    }
  }
  root.innerHTML = `
    <div class="sp-head"><p class="sp-eyebrow">${tr('Le simulateur', 'The simulator')}</p><h2>${tr('La physique embarquée', 'The physics on board')}</h2>
      <p class="sp-sub">${D.physics.length} ${tr('phénomènes modélisés', 'modelled phenomena')}</p></div>
    <div class="sp-chips" role="group" aria-label="${tr('Filtrer par famille', 'Filter by family')}">${chips}</div>
    <ul class="sp-list" aria-label="${tr('Phénomènes physiques', 'Physical phenomena')}">${html}</ul>`;
  host.appendChild(root);

  const list = root.querySelector('.sp-list') as HTMLElement;
  const chipsEl = root.querySelector('.sp-chips') as HTMLElement;
  const rows = Array.from(list.querySelectorAll<HTMLElement>('.sp-row'));

  const setOpen = (row: HTMLElement, open: boolean): void => {
    row.dataset.open = String(open);
    const b = row.querySelector('.sp-btn') as HTMLButtonElement;
    b.setAttribute('aria-expanded', String(open));
    (row.querySelector('.sp-desk') as HTMLButtonElement).tabIndex = open ? 0 : -1;
  };

  list.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.sp-desk')) { ctx.onDesktop(); return; }
    const btn = t.closest('.sp-btn');
    if (!btn) return;
    const row = btn.closest('.sp-row') as HTMLElement;
    const open = row.dataset.open !== 'true';
    setOpen(row, open);
    if (open) requestAnimationFrame(() => {
      const lr = list.getBoundingClientRect(), rr = row.getBoundingClientRect();
      if (rr.bottom > lr.bottom - 8) list.scrollBy({ top: rr.bottom - lr.bottom + 16, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  });

  chipsEl.addEventListener('click', (e) => {
    const c = (e.target as HTMLElement).closest('.sp-chip') as HTMLElement | null;
    if (!c) return;
    const f = c.dataset.f ?? '';
    chipsEl.querySelectorAll('.sp-chip').forEach((x) => x.setAttribute('aria-pressed', String(x === c)));
    for (const li of Array.from(list.children) as HTMLElement[]) li.hidden = f !== '' && li.dataset.fam !== f;
    for (const r of rows) if (r.hidden) setOpen(r, false);
    list.scrollTop = 0;
    c.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  });

  return {
    setActive(active: boolean): void { if (!active) rows.forEach((r) => setOpen(r, false)); },
    destroy(): void { root.remove(); },
  };
};
