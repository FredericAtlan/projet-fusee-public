// Vérifications du modèle : node prototypes/hoverslam/verifier.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const H = require('./hoverslam.js');
let ok = true;
const verif = (nom, cond, detail) => { console.log((cond ? 'OK   ' : 'ÉCHEC') + ' ' + nom + ' — ' + detail); ok &&= cond; };
const base = () => Object.assign(H.parametresParDefaut(), {});

// 1. Cas de cours : masse constante (Isp énorme), sans traînée, allumage dès le départ à la distance d = v²/2a
{
  const P = Object.assign(base(), { trainee: false, isp: 1e12, ergols: 1e9 });
  const f = H.formuleSimple(P);
  Object.assign(P, { h0: f.distance, hAllumage: f.distance + 1, dt: 0.001 });
  const r = H.simuler(P).resultat;
  verif('formule de cours retrouvée', Math.abs(r.vContact) < 0.05 && Math.abs(r.dureeCombustion - f.duree) < 0.01,
    `d = ${f.distance.toFixed(1)} m, durée prévue ${f.duree.toFixed(2)} s, simulée ${r.dureeCombustion.toFixed(2)} s, contact ${r.vContact.toFixed(3)} m/s`);
}
// 2. Allumage idéal calculé → contact quasi nul, modèle complet (masse variable, traînée)
{
  const P = base(); const hI = H.allumageIdeal(P);
  P.hAllumage = hI; const r = H.simuler(P).resultat;
  verif('allumage idéal, modèle complet', Math.abs(r.vContact) < 0.5, `allumage ${hI.toFixed(1)} m, contact ${r.vContact.toFixed(2)} m/s, issue ${r.issue}`);
  P.hAllumage = hI + 60; const r2 = H.simuler(P).resultat;
  verif('allumé 60 m trop tôt → s’arrête en l’air et retombe', r2.issue === 'retombe', `arrêt à ${r2.hArret?.toFixed(1)} m, contact ${r2.vContact.toFixed(1)} m/s`);
  P.hAllumage = hI - 60; const r3 = H.simuler(P).resultat;
  verif('allumé 60 m trop tard → écrasé', r3.issue === 'ecrase', `contact ${r3.vContact.toFixed(1)} m/s`);
}
// 3. Erreurs de masse et de poussée : l'allumage fixe échoue, le guidage en boucle fermée se pose
for (const [em, et] of [[0.10, 0], [-0.10, 0], [0, -0.05], [0.10, -0.05], [-0.10, 0.05]]) {
  const P = Object.assign(base(), { erreurMasse: em, erreurPoussee: et }); P.hAllumage = H.allumageIdeal(P);
  const rm = H.simuler(P).resultat;
  const rg = H.simuler(Object.assign({}, P, { mode: 'guidage' })).resultat;
  verif(`masse ${em * 100 > 0 ? '+' : ''}${em * 100} %, poussée ${et * 100 > 0 ? '+' : ''}${et * 100} % : manuel échoue, guidage se pose`,
    rm.issue !== 'pose' && rg.issue === 'pose',
    `manuel ${rm.issue} (${rm.vContact.toFixed(1)} m/s) ; guidage ${rg.issue} (${rg.vContact.toFixed(2)} m/s), ergols ${rg.consommes.toFixed(0)} kg`);
}
// 4. Guidage nominal et rapport poussée/poids au ralenti
{
  const P = Object.assign(base(), { mode: 'guidage' }); const r = H.simuler(P).resultat;
  verif('guidage nominal posé', r.issue === 'pose', `contact ${r.vContact.toFixed(2)} m/s, allumage ${r.hAllumage.toFixed(0)} m, ${r.dureeCombustion.toFixed(1)} s, ${r.consommes.toFixed(0)} kg`);
  const tw = H.rapportPousseePoids(P, P.ralenti);
  verif('vol stationnaire impossible au ralenti', tw > 1, `poussée/poids au ralenti = ${tw.toFixed(2)}`);
}
// 5. Traînée : vitesse limite autour de 250 m/s près du sol (cohérence de l'hypothèse Cd)
{
  const P = base(); const vl = Math.sqrt(2 * P.masse * H.G0 / (H.densite(2000) * P.Cd * P.A));
  verif('vitesse limite à 2 km cohérente avec ~250 m/s', vl > 200 && vl < 320, `${vl.toFixed(0)} m/s`);
}
// 6. L'apport de l'accéléromètre : même cas, estimation coupée → le guidage échoue
{
  const P = Object.assign(base(), { mode: 'guidage', erreurMasse: 0.10, erreurPoussee: -0.05 });
  const avec = H.simuler(P).resultat, sans = H.simuler(Object.assign({}, P, { estimation: false })).resultat;
  verif('masse +10 %, poussée −5 % : sans estimation échec, avec estimation posé', sans.issue !== 'pose' && avec.issue === 'pose',
    `sans ${sans.issue} (${sans.vContact.toFixed(1)} m/s) ; avec ${avec.issue} (${avec.vContact.toFixed(2)} m/s)`);
}

process.exit(ok ? 0 : 1);

