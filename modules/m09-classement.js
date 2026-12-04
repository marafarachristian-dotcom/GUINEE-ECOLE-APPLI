// modules/m09-classement.js — MODULE 9 : classement et statistiques de classe.
// Seul ce module écrit dans « classements » et seul il calcule des rangs (contrat, règle « qui calcule quoi »).
// Il LIT les moyennes générales déjà calculées par le Module 8 dans « resultats » ; il ne recalcule jamais une moyenne
// et ne lit jamais les notes. Classement de compétition : 17,50 → 1er ; 16,00 → 2e ; 16,00 → 2e ; 14,50 → 4e.
//
// Intégration avec le Module 8 (à venir) : à la fin de calculerClasse, M8 émet l'événement
//   evenements.emettre('resultats:calcules', { classeId, periodeId })
// et M9 reclasse automatiquement. M8 peut aussi appeler classer({ classeId, periodeId }) directement.

import {
  lire, lister, ecrireDans, transaction, supprimerLogique, erreur, TITRES, evenements, lireParametre,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { vueClassements } from '../views/m09-classement.view.js';
import { vueCalculs } from '../views/m08-calcul.view.js';

const MODULE = 'M9';
const MAXIMUM_PAR_DEFAUT = 20; // barème des moyennes si M8 n'indique pas « maximum » dans parametresCalcul

// ------------------------------------------------------------------ outils

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

/** Arrondi décimal fiable (évite 15,995 → 15,99 dû à la représentation binaire). */
function arrondir(x, decimales) {
  return Number(`${Math.round(Number(`${x}e${decimales}`))}e-${decimales}`);
}

/** « 1er », « 2e », « 42e ». */
export function libelleRang(rang) {
  if (rang === null || rang === undefined) return '—';
  return rang === 1 ? '1er' : `${rang}e`;
}

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

/** Vérifie la classe (même établissement) et le droit demandé. */
async function preparer(classeId, action) {
  if (!classeId) {
    throw erreur('CLASSE_OBLIGATOIRE', 'choisissez une classe.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] } });
  }
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action });
  return { etab, classe, acteurId: u ? u.id : null };
}

function exigerPeriode(periodeId) {
  if (typeof periodeId !== 'string' || !periodeId.trim()) {
    throw erreur('PERIODE_OBLIGATOIRE', 'choisissez une période.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['période'] } });
  }
}

/** Résultats du Module 8 pour (classe, période). Lève RESULTATS_ABSENTS s'il n'y en a aucun. */
async function lireResultats(classeId, periodeId) {
  const resultats = await lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
  if (!resultats.length) {
    throw erreur('RESULTATS_ABSENTS', "aucun résultat n'est calculé pour cette classe et cette période. Calculez d'abord les moyennes (Module 8).", {
      titre: TITRES.INCOMPLET, module: MODULE, details: { classeId, periodeId },
    });
  }
  return resultats;
}

const moyenneValide = (r) => typeof r.moyenneGenerale === 'number' && Number.isFinite(r.moyenneGenerale);

// ------------------------------------------------------------------ classement

/**
 * Classe les élèves d'une classe pour une période et enregistre le résultat (remplace le précédent classement).
 * - Tri par moyenne générale décroissante ; égalité = même moyenne AU NOMBRE DE DÉCIMALES AFFICHÉ (paramètre « arrondi »).
 * - Classement de compétition : après n ex æquo, le rang saute n places.
 * - Un élève dont la moyenne n'est pas calculée (données incomplètes : moyenneGenerale absente) n'est PAS classé :
 *   il figure à la fin avec rang null. Une note manquante n'est jamais comptée comme zéro.
 * Renvoie la liste { eleveId, moyenne, rang, exAequo, effectif }.
 */
export async function classer({ classeId, periodeId } = {}) {
  const { acteurId } = await preparer(classeId, ACTIONS.VALIDER_NOTES);
  exigerPeriode(periodeId);
  const resultats = await lireResultats(classeId, periodeId);
  const decimales = Number(await lireParametre('arrondi')) || 2;

  const classes = resultats.filter(moyenneValide)
    .map((r) => ({ eleveId: r.eleveId, moyenne: arrondir(r.moyenneGenerale, decimales) }))
    .sort((a, b) => b.moyenne - a.moyenne);
  const effectif = classes.length;

  let rang = 0;
  classes.forEach((l, i) => {
    if (i === 0 || l.moyenne !== classes[i - 1].moyenne) rang = i + 1; // compétition : le rang = position du premier du groupe
    l.rang = rang;
  });
  const parRang = new Map();
  for (const l of classes) parRang.set(l.rang, (parRang.get(l.rang) || 0) + 1);
  for (const l of classes) { l.exAequo = parRang.get(l.rang) > 1; l.effectif = effectif; }

  const nonClasses = resultats.filter((r) => !moyenneValide(r)).map((r) => ({ eleveId: r.eleveId, moyenne: null, rang: null, exAequo: false, effectif }));
  const tous = [...classes, ...nonClasses];

  const existants = await lister({ store: 'classements', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
  const parEleve = new Map(existants.map((e) => [e.eleveId, e]));
  await transaction(['classements'], async (tx) => {
    for (const l of tous) {
      const objet = { classeId, periodeId, eleveId: l.eleveId, moyenne: l.moyenne, rang: l.rang, effectif: l.effectif, exAequo: l.exAequo };
      const avant = parEleve.get(l.eleveId);
      if (avant) objet.id = avant.id;
      await ecrireDans(tx, { store: 'classements', module: MODULE, utilisateurId: acteurId, objet });
    }
  });
  // Élèves qui ne figurent plus dans les résultats : leur ligne de classement est retirée (suppression logique).
  const gardes = new Set(tous.map((l) => l.eleveId));
  for (const e of existants) if (!gardes.has(e.eleveId)) await supprimerLogique({ store: 'classements', id: e.id, utilisateurId: acteurId, module: MODULE });

  evenements.emettre('classement:calcule', { classeId, periodeId, effectif });
  return tous;
}

/**
 * Lit le dernier classement enregistré, avec le nom des élèves, du 1er au dernier (non classés à la fin, par nom).
 * Renvoie [] si la période n'a pas encore été classée.
 */
export async function lireClassement({ classeId, periodeId } = {}) {
  await preparer(classeId, ACTIONS.LIRE);
  exigerPeriode(periodeId);
  const lignes = await lister({ store: 'classements', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
  const enrichies = [];
  for (const l of lignes) {
    const e = await lireOuNull('eleves', l.eleveId);
    enrichies.push({
      eleveId: l.eleveId, nom: e ? e.nom : '(élève supprimé)', prenom: e ? e.prenom : '', matricule: e ? e.matricule : '',
      moyenne: l.moyenne, rang: l.rang, exAequo: l.exAequo, effectif: l.effectif, libelleRang: libelleRang(l.rang),
    });
  }
  return enrichies.sort((a, b) => {
    if (a.rang === null && b.rang === null) return `${a.nom} ${a.prenom}`.localeCompare(`${b.nom} ${b.prenom}`, 'fr', { sensitivity: 'base' });
    if (a.rang === null) return 1;
    if (b.rang === null) return -1;
    return a.rang - b.rang || `${a.nom} ${a.prenom}`.localeCompare(`${b.nom} ${b.prenom}`, 'fr', { sensitivity: 'base' });
  });
}

/** Rang d'un élève pour une période : { rang, libelleRang, effectif, exAequo, moyenne } ou null s'il n'est pas classé. */
export async function rangEleve({ classeId, periodeId, eleveId }) {
  await preparer(classeId, ACTIONS.LIRE);
  exigerPeriode(periodeId);
  const l = (await lister({ store: 'classements', index: 'classeId_periodeId', valeur: [classeId, periodeId] })).find((x) => x.eleveId === eleveId);
  if (!l || l.rang === null) return null;
  return { rang: l.rang, libelleRang: libelleRang(l.rang), effectif: l.effectif, exAequo: l.exAequo, moyenne: l.moyenne };
}

// ------------------------------------------------------------------ statistiques

/**
 * Statistiques de la classe, calculées sur les élèves classés :
 * meilleure, plusFaible, moyenneClasse, reussis, echoues, seuil, premiers, derniers (listes : plusieurs si ex æquo), effectif, nonClasses.
 * Seuil de réussite = celui de la classe (Module 3) ; à défaut, la moitié du barème des moyennes (10 sur 20).
 * Réussi = moyenne ≥ seuil. Lève RESULTATS_ABSENTS si la période n'est pas classée.
 */
export async function statsClassement({ classeId, periodeId } = {}) {
  const { classe } = await preparer(classeId, ACTIONS.LIRE);
  exigerPeriode(periodeId);
  const lignes = await lireClassement({ classeId, periodeId });
  if (!lignes.length) {
    throw erreur('RESULTATS_ABSENTS', "cette période n'a pas encore été classée. Lancez le classement d'abord.", {
      titre: TITRES.INCOMPLET, module: MODULE, details: { classeId, periodeId },
    });
  }
  const resultats = await lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
  const maximum = Number(resultats.find((r) => r.parametresCalcul && r.parametresCalcul.maximum)?.parametresCalcul.maximum) || MAXIMUM_PAR_DEFAUT;
  const seuil = typeof classe.seuilReussite === 'number' ? classe.seuilReussite : maximum / 2;
  const decimales = Number(await lireParametre('arrondi')) || 2;

  const classes = lignes.filter((l) => l.rang !== null);
  const nonClasses = lignes.length - classes.length;
  if (!classes.length) {
    return { effectif: 0, nonClasses, seuil, meilleure: null, plusFaible: null, moyenneClasse: null, reussis: 0, echoues: 0, premiers: [], derniers: [] };
  }
  const moyennes = classes.map((l) => l.moyenne);
  const meilleure = Math.max(...moyennes);
  const plusFaible = Math.min(...moyennes);
  const somme = moyennes.reduce((s, m) => s + m, 0);
  const identite = (l) => ({ eleveId: l.eleveId, nom: l.nom, prenom: l.prenom });
  return {
    effectif: classes.length,
    nonClasses,
    seuil,
    meilleure,
    plusFaible,
    moyenneClasse: arrondir(somme / classes.length, decimales),
    reussis: classes.filter((l) => l.moyenne >= seuil).length,
    echoues: classes.filter((l) => l.moyenne < seuil).length,
    premiers: classes.filter((l) => l.moyenne === meilleure).map(identite),
    derniers: classes.filter((l) => l.moyenne === plusFaible).map(identite),
  };
}

/** Périodes pour lesquelles une classe a des résultats (pour l'écran) : [{ periodeId, libelle }]. */
export async function periodesAvecResultats({ classeId }) {
  await preparer(classeId, ACTIONS.LIRE);
  const resultats = await lister({ store: 'resultats', index: 'classeId_periodeId', plage: { min: [classeId, ''], max: [classeId, '￿'] } });
  const ids = [...new Set(resultats.map((r) => r.periodeId))];
  const sortie = [];
  for (const id of ids) {
    const p = await lireOuNull('periodes', id);
    sortie.push({ periodeId: id, libelle: p ? p.libelle : id, ordre: p ? p.ordre : 0 });
  }
  return sortie.sort((a, b) => a.ordre - b.ordre || a.libelle.localeCompare(b.libelle, 'fr', { numeric: true }));
}

// ------------------------------------------------------------------ installation

/** Appelé par le noyau au démarrage : écran « Calculs et classements » (provisoire, le Module 8 y ajoutera le calcul) et reclassement automatique. */
export async function installer({ enregistrerVue }) {
  if (typeof document !== 'undefined' && !document.getElementById('css-m09')) {
    const lien = document.createElement('link');
    lien.id = 'css-m09';
    lien.rel = 'stylesheet';
    lien.href = new URL('../css/m09-classement.css', import.meta.url).href;
    document.head.append(lien);
  }
  // Fusion M8 + M9 : les deux modules partagent la route « classements ». On affiche donc les deux écrans l'un sous l'autre
  // (calculs de M8, puis classement de M9) au lieu que le dernier installé écrase l'autre.
  enregistrerVue('classements', async (conteneur, ctx) => {
    const haut = document.createElement('div');
    const bas = document.createElement('div');
    conteneur.replaceChildren(haut, bas);
    await vueCalculs(haut, ctx);
    await vueClassements(bas, ctx);
  });
  evenements.ecouter('resultats:calcules', ({ classeId, periodeId } = {}) => {
    if (!classeId || !periodeId) return;
    classer({ classeId, periodeId }).catch((e) => console.error('Reclassement automatique impossible', e));
  });
}
