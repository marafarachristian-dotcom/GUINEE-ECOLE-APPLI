// views/m13-tableau-bord.view.js — Écran « Tableau de bord » : 8 indicateurs et courbe d'évolution (SVG intégré, sans bibliothèque).
import { el, afficherErreur, depuisException, notifier } from '../modules/m01-architecture.js';
import * as m17 from '../modules/m17-resultats.js';
import * as m13 from '../modules/m13-tableau-bord.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerAnnees, listerClasses } from '../modules/m03-annees-classes.js';
import { periodesAvecResultats } from '../modules/m09-classement.js';

const remplacer = (c, ...n) => c.replaceChildren(...n.filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
const champ = (l, ctrl, id) => el('div', { class: 'champ' }, el('label', { for: id }, l), ctrl);
const ouNull = (p, ...codes) => p.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nb = (v, suffixe = '') => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')}${suffixe}`);
const SVG = 'http://www.w3.org/2000/svg';

function courbe(serie) {
  const L = 320; const H = 160; const m = 28;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${L} ${H}`); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Évolution de la moyenne de la classe : ${serie.map((s) => `${s.libelle} ${nb(s.moyenneClasse)}`).join(', ')}`);
  const max = Math.max(20, ...serie.map((s) => s.moyenneClasse));
  const x = (i) => (serie.length === 1 ? L / 2 : m + (i * (L - 2 * m)) / (serie.length - 1));
  const y = (v) => H - m - (v / max) * (H - 2 * m);
  const ajouter = (nom, attrs, texte) => { const n = document.createElementNS(SVG, nom); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (texte !== undefined) n.textContent = texte; svg.append(n); };
  ajouter('line', { x1: m, y1: H - m, x2: L - m, y2: H - m, stroke: '#9aa5a0' });
  ajouter('polyline', { points: serie.map((s, i) => `${x(i)},${y(s.moyenneClasse)}`).join(' '), fill: 'none', stroke: '#0f5c3f', 'stroke-width': 2 });
  serie.forEach((s, i) => {
    ajouter('circle', { cx: x(i), cy: y(s.moyenneClasse), r: 4, fill: '#0f5c3f' });
    ajouter('text', { x: x(i), y: y(s.moyenneClasse) - 8, 'text-anchor': 'middle', 'font-size': 11 }, nb(s.moyenneClasse));
    ajouter('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#5b6560' }, s.libelle);
  });
  return svg;
}

export async function vueTableauBord(conteneur) {
  let anneeId = null; let classeId = null; let periodeId = null;
  async function afficher() {
    let annees;
    try { annees = await listerAnnees({ etablissementId: (await etablissementCourant()).id }); } catch (e) {
      if (e.code === 'ETABLISSEMENT_NON_CHOISI') {
        remplacer(conteneur, el('h1', {}, 'Tableau de bord'), el('p', { class: 'avertissement' }, "Bienvenue. Commencez par créer votre établissement (menu « Établissements »), puis une année et une classe."),
          el('p', {}, 'Vous avez changé de téléphone et vous avez déjà un fichier de sauvegarde ? ', el('a', { href: '#/sauvegarde', class: 'bouton' }, 'Retrouver mes données (restaurer une sauvegarde)')));
        return;
      }
      afficherErreur(depuisException(e, 'M13')); return;
    }
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE', 'ETABLISSEMENT_NON_CHOISI');
    if (!anneeId || !annees.some((a) => a.id === anneeId)) anneeId = courante?.id ?? annees[0]?.id ?? null;
    const classes = anneeId ? await listerClasses({ anneeId }) : [];
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;
    let periodes = []; let ind = null; let serie = []; let erreur = null;
    if (classeId) {
      try {
        periodes = await periodesAvecResultats({ classeId });
        if (periodeId && !periodes.some((p) => p.periodeId === periodeId)) periodeId = null;
        if (!periodeId) periodeId = periodes[periodes.length - 1]?.periodeId ?? null;
        ind = await m13.indicateursClasse({ classeId, periodeId });
        serie = await m13.serieEvolution({ classeId });
      } catch (e) { erreur = depuisException(e, 'M13'); }
    }
    const sel = (id, options, valeur, onchange) => { const s = el('select', { id }, options.map(([v, l]) => el('option', { value: v, selected: v === valeur }, l))); s.addEventListener('change', () => onchange(s.value)); return s; };
    const carte = (titre, valeur, detail) => el('div', { class: 'carte' }, el('h2', {}, titre), el('p', { class: 'valeur-grande' }, valeur), detail ? el('p', { class: 'champ-aide' }, detail) : null);
    const p = ind?.progression;
    let annuelDispo = false;
    if (classeId) { try { annuelDispo = (await m17.etatMoyenneGenerale({ classeId })).disponible; } catch { annuelDispo = false; } }
    const bulletin = async (fonction, succes) => { try { await fonction(); notifier(succes, 'succes'); } catch (e) { afficherErreur(depuisException(e, 'M13')); } };
    remplacer(conteneur,
      el('h1', {}, 'Tableau de bord'),
      el('div', { class: 'formulaire-ligne' },
        champ('Année scolaire', sel('t-annee', annees.map((a) => [a.id, a.libelle]), anneeId, (v) => { anneeId = v; classeId = null; periodeId = null; afficher(); }), 't-annee'),
        champ('Classe', sel('t-classe', classes.map((c) => [c.id, c.nom]), classeId, (v) => { classeId = v; periodeId = null; afficher(); }), 't-classe'),
        periodes.length > 0 && champ('Période', sel('t-periode', periodes.map((x) => [x.periodeId, x.libelle]), periodeId, (v) => { periodeId = v; afficher(); }), 't-periode')),
      !classes.length && el('p', { class: 'avertissement' }, 'Aucune classe dans cette année scolaire.'),
      erreur && el('p', { class: 'avertissement' }, erreur.texteAffiche || erreur.message),
      ind && el('div', { class: 'cartes', id: 't-cartes' },
        carte('Élèves', String(ind.effectif)), carte('Matières', String(ind.nbMatieres)),
        carte('Moyenne de la classe', nb(ind.moyenneClasse), ind.moyenneClasse === null ? 'Période non classée' : null),
        carte('Meilleure moyenne', nb(ind.meilleure)), carte('Plus faible moyenne', nb(ind.plusFaible)),
        carte('Taux de réussite', nb(ind.tauxReussite, ' %'), ind.seuil !== null ? `Seuil : ${nb(ind.seuil)}` : null),
        carte('Compositions archivées', String(ind.nbArchives)),
        el('div', { class: 'carte' }, el('h2', {}, 'Saisie des notes'), el('p', { class: 'valeur-grande' }, nb(p.pourcentage, ' %')),
          p.pourcentage !== null && el('div', { class: 'barre', role: 'progressbar', 'aria-valuenow': p.pourcentage, 'aria-valuemin': 0, 'aria-valuemax': 100 }, el('span', { style: `width:${p.pourcentage}%` })),
          el('p', { class: 'champ-aide' }, p.attendues ? `${p.saisies} / ${p.attendues} notes` : 'Aucune évaluation prévue'))),
      classeId && el('div', { class: 'carte' }, el('h2', {}, 'Bulletins'),
        el('div', { class: 'actions' },
          periodeId && el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => bulletin(() => m17.genererBulletins({ classeId, periodeId }), 'Bulletins de la période générés (PDF).') }, 'Bulletins de la période (PDF)'),
          annuelDispo ? el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => bulletin(() => m17.genererBulletinsAnnuels({ classeId }), 'Bulletins annuels générés (PDF).') }, 'Bulletins de la moyenne générale (PDF)') : el('p', { class: 'champ-aide' }, 'Les bulletins annuels apparaîtront quand toutes les périodes seront terminées.'))),
      serie.length > 0 && el('div', { class: 'graphique', id: 't-graphique' }, el('h2', {}, 'Évolution de la moyenne de la classe'), courbe(serie)),
    );
  }
  await afficher();
}
