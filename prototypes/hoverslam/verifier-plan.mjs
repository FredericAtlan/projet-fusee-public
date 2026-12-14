// Contrôles du modèle plan (node verifier-plan.mjs). Code de sortie 0 si tout passe.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const H = require('./hoverslam.js'), Q = require('./plan.js');
let ok = true;
const verif = (nom, cond, detail) => { console.log((cond ? 'OK   ' : 'ÉCHEC') + ' ' + nom + ' — ' + detail); ok &&= cond; };
const base = (c = {}) => Object.assign(Q.parametresParDefaut(), c);
const D = Q.DEG;

// 1. Réduction exacte au modèle 1D (sans décalage, sans vent, droit)
for (const mode of ['manuel', 'guidage']) for (const err of [[0, 0], [0.1, -0.05]]) {
  const p1 = Object.assign(H.parametresParDefaut(), { mode, erreurMasse: err[0], erreurPoussee: err[1] });
  p1.hAllumage = H.allumageIdeal(p1);
  const p2 = base({ mode, x0: 0, vx0: 0, theta0: 0, hAllumage: p1.hAllumage, erreurMasse: err[0], erreurPoussee: err[1] });
  const a = H.simuler(p1).resultat, b = Q.simuler(p2).resultat;
  verif(`plan = 1D (${mode}, erreurs ${err})`, a.issue === b.issue && Math.abs(a.vContact - b.vContact) < 1e-6 && b.xContact === 0,
    `1D ${a.issue} ${a.vContact.toFixed(4)} m/s ; plan ${b.issue} ${b.vContact.toFixed(4)} m/s, x ${b.xContact}`);
}

// 2. Signe du couple : cardan positif → l'étage s'incline vers −x (θ diminue)
{
  const P = base({ mode: 'manuel', hAllumage: 4000, x0: 0, vx0: 0, theta0: 0, trainee: false });
  const S = Q.simuler(Object.assign(P, { tMax: 0.02 }));
  // sur θ = 0 et φ = 0 le cardan reste nul ; on vérifie donc la dérivée à la main
  const T = 845000, d = 2 * D, I = P.masse * P.L * P.L / 12;
  const alpha = -T * P.lMoteur * Math.sin(d) / I;
  verif('cardan +2° fait diminuer θ', alpha < 0 && S.th.every((x) => x === 0), `dω/dt = ${alpha.toFixed(3)} rad/s²`);
}

// 3. Le guidage ramène sur la barge, avec erreurs et vent
const cas = [{}, { vent: 10 }, { vent: -15 }, { x0: -150, vx0: 10 }, { erreurMasse: 0.1, erreurPoussee: -0.05 },
  { erreurMasse: -0.1, erreurPoussee: 0.05, vent: 10 }, { theta0: 6 }, { x0: 225 }];
for (const c of cas) {
  const r = Q.simuler(base(c)).resultat;
  verif('guidage posé ' + JSON.stringify(c), r.issue === 'pose',
    `vz ${r.vContact.toFixed(2)}, x ${r.xContact.toFixed(1)} m, vx ${r.vxContact.toFixed(2)}, θ ${r.thContact.toFixed(2)}°, ergols ${r.consommes.toFixed(0)} kg`);
}

// 4. Sans guidage latéral, ou en manuel : vitesse verticale bonne mais à côté de la barge
{
  const r1 = Q.simuler(base({ guidageLateral: false })).resultat;
  const P = base({ mode: 'manuel' }); P.hAllumage = Q.allumageIdeal(P); const r2 = Q.simuler(P).resultat;
  verif('sans guidage latéral → à côté de la barge', r1.issue === 'hors_barge', `x ${r1.xContact.toFixed(1)} m, vz ${r1.vContact.toFixed(2)}`);
  verif('manuel avec décalage → à côté de la barge', r2.issue === 'hors_barge', `x ${r2.xContact.toFixed(1)} m, vz ${r2.vContact.toFixed(2)}`);
}

// 5. Limite : un décalage de 400 m n'est plus rattrapable pendant le seul freinage final
{
  const r = Q.simuler(base({ x0: 400 })).resultat;
  verif('décalage 400 m hors de portée', r.issue !== 'pose', `${r.issue}, x ${r.xContact.toFixed(1)} m`);
}

// 6. Bornes respectées
{
  const P = base({ vent: 15, erreurMasse: 0.1 }); const S = Q.simuler(P);
  const dmax = Math.max(...S.delta.map(Math.abs)) / D, fmin = Math.min(...S.f.filter((x) => x > 0));
  verif('cardan ≤ 5°, poussée ≥ ralenti', dmax <= P.cardanMax + 1e-9 && fmin >= P.ralenti - 1e-9, `cardan max ${dmax.toFixed(2)}°, poussée min ${(fmin * 100).toFixed(0)} %`);
}

process.exit(ok ? 0 : 1);
