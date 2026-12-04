// views/m11-export-excel.view.js — Écran « Export Excel » (Module 11).
// vueExportExcel(conteneur) est un panneau autonome : les écrans des Modules 9, 10 et 12 peuvent l'inclure tel quel.

import { el, notifier, afficherErreur, depuisException, enregistrerFichier } from '../modules/m01-architecture.js';
import * as m11 from '../modules/m11-export-excel.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';
import { listerEleves } from '../modules/m04-eleves.js';
import { listerPeriodes, listerEvaluations } from '../modules/m06-evaluations-periodes.js';
import { vueCalculs } from './m08-calcul.view.js';
import { vueClassements } from './m09-classement.view.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });

const TYPES = [
  ['classement', "Classement d'une période (toute la classe)"],
  ['annee', "Résultats de l'année complète"],
  ['eleve', "Fiche d'un élève (toutes les périodes)"],
  ['composition', "Notes d'une composition ou d'une évaluation"],
];

export async function vueExportExcel(conteneur) {
  const etat = { classeId: null, type: 'classement', periodeId: null, eleveId: null, evaluationId: null, avertissements: [] };

  async function exporter() {
    try {
      let fichier;
      if (etat.type === 'classement') fichier = await m11.exporterClassement({ classeId: etat.classeId, periodeId: etat.periodeId });
      else if (etat.type === 'annee') fichier = await m11.exporterAnnee({ classeId: etat.classeId });
      else if (etat.type === 'eleve') fichier = await m11.exporterEleve({ classeId: etat.classeId, eleveId: etat.eleveId });
      else fichier = await m11.exporterComposition({ classeId: etat.classeId, periodeId: etat.periodeId, evaluationId: etat.evaluationId });
      await enregistrerFichier({ nom: fichier.nom, contenu: fichier.contenu, type: fichier.type });
      etat.avertissements = fichier.avertissements;
      notifier(`Fichier Excel prêt : ${fichier.nom}`, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M11'));
    }
    await afficher();
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return remplacer(conteneur, el('h2', {}, 'Export Excel'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
    const annee = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    const classes = annee ? await listerClasses({ anneeId: annee.id, inclureArchivees: true }) : [];
    if (!classes.some((c) => c.id === etat.classeId)) etat.classeId = classes[0]?.id ?? null;
    if (!etat.classeId) return remplacer(conteneur, el('h2', {}, 'Export Excel'), el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe."));
    const classe = classes.find((c) => c.id === etat.classeId);
    const [periodes, eleves] = await Promise.all([listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id }), listerEleves({ classeId: etat.classeId, inclureArchives: true })]);
    if (!periodes.some((p) => p.id === etat.periodeId)) etat.periodeId = periodes[0]?.id ?? null;
    if (!eleves.some((e) => e.id === etat.eleveId)) etat.eleveId = eleves[0]?.id ?? null;
    const evaluations = etat.type === 'composition' && etat.periodeId ? await listerEvaluations({ classeId: etat.classeId, periodeId: etat.periodeId }) : [];
    if (!evaluations.some((e) => e.id === etat.evaluationId)) etat.evaluationId = evaluations[0]?.id ?? null;

    const selecteur = (id, options, valeur, onchange) => {
      const s = el('select', { id }, options.map(([v, t]) => el('option', { value: v, selected: v === valeur }, t)));
      s.addEventListener('change', () => { onchange(s.value); afficher(); });
      return s;
    };
    const besoinPeriode = etat.type === 'classement' || etat.type === 'composition';
    const pret = etat.type === 'annee' || (etat.type === 'classement' && etat.periodeId) || (etat.type === 'eleve' && etat.eleveId) || (etat.type === 'composition' && etat.evaluationId);
    remplacer(
      conteneur,
      el('h2', {}, 'Export Excel'),
      el('p', { class: 'vide' }, 'Le fichier contient les résultats validés : une note manquante reste une case vide (jamais zéro), « ABS » indique un absent et « DISP » un dispensé.'),
      el('div', { class: 'formulaire' },
        champ('Classe', selecteur('x-classe', classes.map((c) => [c.id, c.nom]), etat.classeId, (v) => { etat.classeId = v; }), 'x-classe'),
        champ("Que voulez-vous exporter ?", selecteur('x-type', TYPES, etat.type, (v) => { etat.type = v; etat.avertissements = []; }), 'x-type'),
        besoinPeriode && champ('Période', selecteur('x-periode', periodes.map((p) => [p.id, p.nom]), etat.periodeId, (v) => { etat.periodeId = v; }), 'x-periode'),
        etat.type === 'eleve' && champ('Élève', selecteur('x-eleve', eleves.map((e) => [e.id, `${e.nom} ${e.prenom}`]), etat.eleveId, (v) => { etat.eleveId = v; }), 'x-eleve'),
        etat.type === 'composition' && (evaluations.length
          ? champ('Évaluation', selecteur('x-eval', evaluations.map((e) => [e.id, `${e.nomMatiere} – ${e.libelle}`]), etat.evaluationId, (v) => { etat.evaluationId = v; }), 'x-eval')
          : el('p', { class: 'avertissement' }, 'Aucune évaluation configurée pour cette période.')),
        el('div', { class: 'actions' }, el('button', { class: 'bouton bouton-principal', type: 'button', disabled: !pret, onclick: exporter }, 'Exporter vers Excel')),
      ),
      etat.avertissements.length ? el('div', { class: 'avertissement', role: 'status' }, el('strong', {}, 'À savoir :'), el('ul', {}, etat.avertissements.map((a) => el('li', {}, a)))) : null,
    );
  }

  await afficher();
}

/** Écran de la route « classements » quand le Module 9 n'est pas installé : onglets « Moyennes » (Module 8) et « Export Excel » (Module 11). */
export async function vueClassementsAvecExport(conteneur) {
  const entete = el('div', { class: 'actions', role: 'tablist' });
  const panneau = el('div');
  const onglets = [['moyennes', 'Moyennes', vueCalculs], ['export', 'Export Excel', vueExportExcel]];
  async function choisir(id) {
    entete.replaceChildren(...onglets.map(([i, titre]) => el('button', { class: i === id ? 'bouton bouton-principal' : 'bouton', type: 'button', role: 'tab', 'aria-selected': i === id ? 'true' : 'false', onclick: () => choisir(i) }, titre)));
    panneau.replaceChildren();
    await onglets.find(([i]) => i === id)[2](panneau);
  }
  conteneur.replaceChildren(entete, panneau);
  await choisir('moyennes');
}

/** Écran de la route « classements » une fois les Modules 8, 9 et 11 installés : calculs (M8), classement (M9), puis export Excel (M11). */
export async function vueClassementsComplet(conteneur, ctx) {
  const blocs = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
  conteneur.replaceChildren(...blocs);
  await vueCalculs(blocs[0], ctx);
  await vueClassements(blocs[1], ctx);
  await vueExportExcel(blocs[2]);
}
