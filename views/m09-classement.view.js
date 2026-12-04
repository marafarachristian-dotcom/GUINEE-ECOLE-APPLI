// views/m09-classement.view.js — Écran « Calculs et classements » (partie classement).
// N'appelle que l'API du module (m09), l'API des modules 2 et 3 (lecture) et la façade du Module 1.
// Provisoire : le bouton « Calculer les moyennes » sera ajouté par le Module 8 ; ici on classe les moyennes déjà calculées.

import { el, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m09 from '../modules/m09-classement.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerAnnees, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nombre = (v) => (v === null || v === undefined ? '—' : String(v).replace('.', ','));

export async function vueClassements(conteneur) {
  let anneeId = null;
  let classeId = null;
  let periodeId = null;

  async function afficher() {
    let annees;
    try {
      annees = await listerAnnees({ etablissementId: (await etablissementCourant()).id });
    } catch (e) {
      if (e.code === 'ETABLISSEMENT_NON_CHOISI') {
        remplacer(conteneur, el('h1', {}, 'Calculs et classements'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
        return;
      }
      afficherErreur(depuisException(e, 'M9'));
      return;
    }
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE', 'ETABLISSEMENT_NON_CHOISI');
    if (!anneeId || !annees.some((a) => a.id === anneeId)) anneeId = courante?.id ?? annees[0]?.id ?? null;
    const classes = anneeId ? await listerClasses({ anneeId }) : [];
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;

    let periodes = [];
    let classement = [];
    let stats = null;
    let erreurPeriode = null;
    let totaux = new Map();
    if (classeId) {
      try {
        periodes = await m09.periodesAvecResultats({ classeId });
        if (!periodes.some((p) => p.periodeId === periodeId)) periodeId = periodes[0]?.periodeId ?? null;
        if (periodeId) {
          classement = await m09.lireClassement({ classeId, periodeId });
          stats = classement.length ? await m09.statsClassement({ classeId, periodeId }) : null;
          // Total des points de chaque élève (matière × coefficient, additionnés) : affiché avant la moyenne. Si indisponible, la colonne est simplement omise.
          try {
            const { tableauComposition } = await import('../modules/m17-resultats.js');
            const t = await tableauComposition({ classeId, periodeId });
            t.lignes.forEach((l) => totaux.set(l.eleveId, l.totalPoints));
          } catch { totaux = new Map(); }
        }
      } catch (e) {
        erreurPeriode = depuisException(e, 'M9');
      }
    }

    const selAnnee = el('select', { id: 'k-annee' }, annees.map((a) => el('option', { value: a.id, selected: a.id === anneeId }, a.libelle)));
    selAnnee.addEventListener('change', () => { anneeId = selAnnee.value; classeId = null; periodeId = null; afficher(); });
    const selClasse = el('select', { id: 'k-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    selClasse.addEventListener('change', () => { classeId = selClasse.value; periodeId = null; afficher(); });
    const selPeriode = el('select', { id: 'k-periode' }, periodes.map((p) => el('option', { value: p.periodeId, selected: p.periodeId === periodeId }, p.libelle)));
    selPeriode.addEventListener('change', () => { periodeId = selPeriode.value; afficher(); });

    const bouton = el('button', { class: 'bouton bouton-principal', type: 'button', id: 'k-classer', disabled: !periodeId }, 'Calculer le classement');
    bouton.addEventListener('click', async () => {
      try {
        await m09.classer({ classeId, periodeId });
        notifier('Classement mis à jour.', 'succes');
      } catch (e) {
        afficherErreur(depuisException(e, 'M9'));
      }
      afficher();
    });

    remplacer(
      conteneur,
      el('h1', {}, 'Calculs et classements'),
      el('div', { class: 'formulaire-ligne' },
        champ('Année scolaire', selAnnee, 'k-annee'), champ('Classe', selClasse, 'k-classe'), champ('Période', selPeriode, 'k-periode'), bouton),
      !classes.length && el('p', { class: 'avertissement' }, 'Aucune classe dans cette année scolaire.'),
      classeId && !periodes.length && el('p', { class: 'avertissement' }, "Aucune moyenne n'est encore calculée pour cette classe. Le calcul des moyennes (Module 8) viendra avant le classement."),
      erreurPeriode && el('p', { class: 'avertissement' }, erreurPeriode.texteAffiche || erreurPeriode.message),
      periodeId && !classement.length && !erreurPeriode && el('p', {}, 'Cette période n\'est pas encore classée. Cliquez sur « Calculer le classement ».'),
      stats && el('div', { class: 'cartes', id: 'k-stats' },
        carte('Meilleure moyenne', nombre(stats.meilleure), stats.premiers.map((p) => `${p.nom} ${p.prenom}`.trim()).join(', ')),
        carte('Plus faible moyenne', nombre(stats.plusFaible), stats.derniers.map((p) => `${p.nom} ${p.prenom}`.trim()).join(', ')),
        carte('Moyenne de la classe', nombre(stats.moyenneClasse), `${stats.effectif} élève${stats.effectif > 1 ? 's' : ''} classé${stats.effectif > 1 ? 's' : ''}`),
        carte('Réussite', `${stats.reussis} / ${stats.effectif}`, `Seuil : ${nombre(stats.seuil)} · en dessous : ${stats.echoues}`)),
      stats && stats.nonClasses > 0 && el('p', { class: 'avertissement' }, `${stats.nonClasses} élève${stats.nonClasses > 1 ? 's' : ''} non classé${stats.nonClasses > 1 ? 's' : ''} : moyenne non calculée (notes manquantes).`),
      classement.length > 0 && el('div', { class: 'tableau-defilant' }, el('table', { class: 'tableau', id: 'k-tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Rang'), el('th', {}, 'Élève'), totaux.size > 0 && el('th', {}, 'Total des points'), el('th', {}, 'Moyenne'))),
        el('tbody', {}, classement.map((l) => el('tr', {},
          el('td', {}, l.rang === null ? 'Non classé' : `${l.libelleRang}${l.exAequo ? ' ex æquo' : ''}`),
          el('td', {}, `${l.nom} ${l.prenom}`.trim()),
          totaux.size > 0 && el('td', { class: 'num' }, nombre(totaux.get(l.eleveId))),
          el('td', { class: 'num' }, nombre(l.moyenne))))))),
    );
  }

  const carte = (titre, valeur, detail) => el('div', { class: 'carte' }, el('h2', {}, titre), el('p', { class: 'valeur-grande' }, valeur), el('p', { class: 'champ-aide' }, detail));
  await afficher();
}
