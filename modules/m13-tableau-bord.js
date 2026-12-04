// modules/m13-tableau-bord.js — MODULE 13 : tableau de bord d'une classe.
// LECTURE SEULE : ce module n'écrit jamais dans la base. Les moyennes, taux et rangs viennent du Module 9 (qui lit le Module 8) :
// aucun calcul de moyenne ici, donc aucun écart possible avec les classements et les bulletins.

import { lire, lister, erreur, TITRES } from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { statsClassement, periodesAvecResultats } from './m09-classement.js';
import { vueTableauBord } from '../views/m13-tableau-bord.view.js';

const MODULE = 'M13';
const arrondi1 = (x) => Math.round(x * 10) / 10;

async function verifierClasse(classeId) {
  if (!classeId) throw erreur('CLASSE_OBLIGATOIRE', 'choisissez une classe.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] } });
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) {
    throw erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", { titre: TITRES.ACCES, module: MODULE });
  }
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.LIRE });
  return classe;
}

/** Statistiques M9 d'une période, ou null si elle n'est pas (encore) classée. */
async function statsOuNull(classeId, periodeId) {
  try {
    return await statsClassement({ classeId, periodeId });
  } catch (e) {
    if (e.code === 'RESULTATS_ABSENTS') return null;
    throw e;
  }
}

async function elevesActifs(classeId) {
  return (await lister({ store: 'eleves', index: 'classeId', valeur: classeId })).filter((e) => e.statut === 'actif');
}

/** Progression de la saisie : notes enregistrées (hors « non saisie ») sur notes attendues (évaluations × élèves actifs). */
async function progressionSaisie(classeId, periodeId, eleves) {
  if (!periodeId) return { saisies: 0, attendues: 0, pourcentage: null };
  const evaluations = await lister({ store: 'evaluations', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
  const ids = new Set(eleves.map((e) => e.id));
  let saisies = 0;
  for (const ev of evaluations) {
    const notes = await lister({ store: 'notes', index: 'evaluationId', valeur: ev.id });
    const vues = new Set();
    for (const n of notes) if (ids.has(n.eleveId) && n.statut !== 'non_saisie' && !vues.has(n.eleveId)) { vues.add(n.eleveId); saisies++; }
  }
  const attendues = evaluations.length * eleves.length;
  return { saisies, attendues, pourcentage: attendues ? arrondi1((saisies / attendues) * 100) : null };
}

async function nombreMatieres(classeId) {
  const liens = await lister({ store: 'matieres_classes', index: 'classeId', valeur: classeId });
  let n = 0;
  for (const l of liens) {
    const m = await lire({ store: 'matieres', id: l.matiereId }).catch(() => null);
    if (m && !m.archive) n++;
  }
  return n;
}

/** Nombre de compositions archivées (une composition = une période + une composition, toutes versions confondues). */
async function nombreArchives(classeId) {
  const lignes = await lister({ store: 'archives', index: 'classeId_periodeId_version', plage: { min: [classeId, '', 0], max: [classeId, '￿', Number.MAX_SAFE_INTEGER] } });
  return new Set(lignes.map((a) => `${a.periodeId}|${a.composition ?? ''}`)).size;
}

/**
 * Les 8 indicateurs d'une classe pour une période :
 * effectif, nbMatieres, moyenneClasse, meilleure, plusFaible, tauxReussite (%), nbArchives, progression { saisies, attendues, pourcentage }.
 * Moyennes et taux valent null tant que la période n'est pas classée (jamais 0 par défaut).
 */
export async function indicateursClasse({ classeId, periodeId } = {}) {
  await verifierClasse(classeId);
  const eleves = await elevesActifs(classeId);
  const stats = periodeId ? await statsOuNull(classeId, periodeId) : null;
  const classes = stats ? stats.effectif : 0;
  return {
    effectif: eleves.length,
    nbMatieres: await nombreMatieres(classeId),
    moyenneClasse: stats ? stats.moyenneClasse : null,
    meilleure: stats ? stats.meilleure : null,
    plusFaible: stats ? stats.plusFaible : null,
    tauxReussite: stats && classes ? arrondi1((stats.reussis / classes) * 100) : null,
    seuil: stats ? stats.seuil : null,
    nonClasses: stats ? stats.nonClasses : 0,
    nbArchives: await nombreArchives(classeId),
    progression: await progressionSaisie(classeId, periodeId, eleves),
  };
}

/** Évolution des résultats de la classe, période après période : [{ periodeId, libelle, ordre, moyenneClasse, tauxReussite, effectif }]. */
export async function serieEvolution({ classeId } = {}) {
  await verifierClasse(classeId);
  const serie = [];
  for (const p of await periodesAvecResultats({ classeId })) {
    const s = await statsOuNull(classeId, p.periodeId);
    if (!s || !s.effectif) continue;
    serie.push({ periodeId: p.periodeId, libelle: p.libelle, ordre: p.ordre, moyenneClasse: s.moyenneClasse, tauxReussite: arrondi1((s.reussis / s.effectif) * 100), effectif: s.effectif });
  }
  return serie;
}

export async function installer({ enregistrerVue }) {
  if (typeof document !== 'undefined' && !document.getElementById('css-m13')) {
    const lien = document.createElement('link');
    lien.id = 'css-m13';
    lien.rel = 'stylesheet';
    lien.href = new URL('../css/m13-tableau-bord.css', import.meta.url).href;
    document.head.append(lien);
  }
  enregistrerVue('tableau-de-bord', vueTableauBord);
}
