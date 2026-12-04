// modules/m07-saisie.js — MODULE 7 : saisie séquentielle et contrôle des notes (cahier des charges, section 10).
// Seul ce module écrit dans « notes » et « sessions_saisie ».
// Règles : il ne calcule aucune moyenne (Module 8) ; il lit la configuration des Modules 5 et 6 uniquement par leur API.
//
// Principe : une note = un enregistrement (évaluation × élève), identifiant « evaluationId_eleveId » → jamais de doublon.
//  - statut « saisie » : valeur chiffrée ; « absent », « absent_justifie », « dispense », « non_applicable » : valeur null
//    (aucune absence n'est jamais transformée en zéro) ; « non_saisie » : champ vidé (note manquante).
//  - « validee » : la note a été validée avec la fiche de l'élève ; toute modification ultérieure est une CORRECTION,
//    conservée avec ancienne valeur, nouvelle valeur, date et utilisateur (section 10.8).
// Un élève est « validé » quand toutes ses évaluations obligatoires sont renseignées ET validées : on ne peut ouvrir l'élève
// suivant que si tous les précédents sont validés (saisie strictement dans l'ordre de la liste des élèves).

import {
  lire, lister, ecrire, ecrireDans, lireDans, transaction, journaliser, erreur, TITRES, evenements, maintenant, STATUT_NOTE,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, peut, ACTIONS } from './m02-etablissements.js';
import { listerEleves, definirVerificateurNotes } from './m04-eleves.js';
import { validerNoteMatiere, baremeEffectif, definirServiceNotes, formaterNombre, listerMatieresClasse } from './m05-matieres-baremes.js';
import {
  listerEvaluations, etatConfiguration, definirVerificateurNotesEvaluation, preparerSaisie, lireTypesEvaluation, TYPES_EVALUATION,
} from './m06-evaluations-periodes.js';
import { vueSaisie } from '../views/m07-saisie.view.js';
import { vueSaisieSimple } from '../views/m07-saisie-simple.view.js';

const MODULE = 'M7';

/** Statuts qui comptent comme « renseigné » (une absence ou une dispense explicite n'est pas une note manquante). */
export const STATUTS_RENSEIGNES = Object.freeze([
  STATUT_NOTE.SAISIE, STATUT_NOTE.ABSENT, STATUT_NOTE.ABSENT_JUSTIFIE, STATUT_NOTE.DISPENSE, STATUT_NOTE.NON_APPLICABLE,
]);

export const LIBELLES_STATUT = Object.freeze({
  [STATUT_NOTE.SAISIE]: 'Note',
  [STATUT_NOTE.NON_SAISIE]: 'Non saisie',
  [STATUT_NOTE.ABSENT]: 'Absent',
  [STATUT_NOTE.ABSENT_JUSTIFIE]: 'Absence justifiée',
  [STATUT_NOTE.DISPENSE]: 'Dispensé',
  [STATUT_NOTE.NON_APPLICABLE]: 'Non applicable',
});

export const STATUT_SESSION = Object.freeze({ EN_COURS: 'en_cours', TERMINEE: 'terminee', ABANDONNEE: 'abandonnee' });

// ------------------------------------------------------------------ outils internes

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

const idNote = (evaluationId, eleveId) => `${evaluationId}_${eleveId}`;
const estRenseignee = (note) => !!note && STATUTS_RENSEIGNES.includes(note.statut) && (note.statut !== STATUT_NOTE.SAISIE || typeof note.valeur === 'number');
const arrondir1 = (n) => Math.round(n * 10) / 10;
const memesElements = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Une opération à la fois par clé (évite les doublons quand l'écran appelle deux fois en parallèle). */
const verrous = new Map();
function avecVerrou(cle, fonction) {
  const precedent = verrous.get(cle) || Promise.resolve();
  const suite = precedent.catch(() => {}).then(fonction);
  verrous.set(cle, suite);
  return suite;
}

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

/** Droit requis + établissement de travail (isolation). */
async function preparerAction(action) {
  const etab = await etablissementCourant();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action });
  return { etab, acteurId: u ? u.id : null };
}

async function classeDeTravail(classeId, etab, { modifiable = true } = {}) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (modifiable && classe.archive) {
    throw erreur('ELEMENT_ARCHIVE', 'cette classe est archivée : la saisie des notes est fermée. Les archives sont protégées.', { titre: TITRES.PROTEGE, module: MODULE });
  }
  return classe;
}

/** Résultats déjà archivés pour cette classe et cette période (lecture seule du registre « archives », propriétaire : Module 12). */
async function nombreArchives({ classeId, periodeId }) {
  const liste = await lister({
    store: 'archives', index: 'classeId_periodeId_version',
    plage: { min: [classeId, periodeId, -Infinity], max: [classeId, periodeId, Infinity] },
  });
  return liste.length;
}

async function exigerPeriodeOuverte({ classeId, periodeId }) {
  if ((await nombreArchives({ classeId, periodeId })) > 0) {
    throw erreur('PERIODE_ARCHIVEE', "les résultats de cette période sont déjà archivés pour cette classe : les notes ne peuvent plus être modifiées ici. Pour corriger un résultat archivé, créez une nouvelle version dans « Archives / Historique ».", {
      titre: TITRES.PROTEGE, module: MODULE, details: { classeId, periodeId },
    });
  }
}

async function lireNote(evaluationId, eleveId) {
  return lireOuNull('notes', idNote(evaluationId, eleveId));
}

async function notesDeEvaluation(evaluationId) {
  return lister({ store: 'notes', index: 'evaluationId', valeur: evaluationId });
}

// ================================================================== NOTES

/**
 * Contrôle une note avant enregistrement, sans rien écrire. Valide le barème (Module 5) et signale une note aberrante
 * (très éloignée de la moyenne des autres élèves pour la même évaluation). Une note aberrante n'est PAS refusée : l'écran
 * demande une confirmation. → { valeur, maximum, aberrante, moyenneClasse, effectif, message }
 */
export async function controlerNote({ evaluationId, eleveId, valeur }) {
  const etab = await etablissementCourant();
  const ev = await lire({ store: 'evaluations', id: evaluationId });
  if (ev.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const nombre = await validerNoteMatiere({ valeur, classeId: ev.classeId, matiereId: ev.matiereId });
  const { maximum } = await baremeEffectif({ classeId: ev.classeId, matiereId: ev.matiereId });
  const autres = (await notesDeEvaluation(evaluationId))
    .filter((n) => n.eleveId !== eleveId && n.statut === STATUT_NOTE.SAISIE && typeof n.valeur === 'number')
    .map((n) => n.valeur);
  const sortie = { valeur: nombre, maximum, aberrante: false, moyenneClasse: null, effectif: autres.length, message: null };
  if (autres.length >= 5) {
    const moyenne = autres.reduce((s, v) => s + v, 0) / autres.length;
    const ecartType = Math.sqrt(autres.reduce((s, v) => s + (v - moyenne) ** 2, 0) / autres.length);
    sortie.moyenneClasse = Math.round(moyenne * 100) / 100;
    if (Math.abs(nombre - moyenne) > Math.max(2.5 * ecartType, 0.35 * maximum)) {
      sortie.aberrante = true;
      sortie.message = `la note ${formaterNombre(nombre)}/${formaterNombre(maximum)} est très éloignée de la moyenne des autres élèves pour cette évaluation (${formaterNombre(sortie.moyenneClasse)}/${formaterNombre(maximum)}). Vérifiez qu'il ne s'agit pas d'une erreur de saisie.`;
    }
  }
  return sortie;
}

/**
 * Enregistre (ou corrige) la note d'un élève pour une évaluation. Sauvegarde immédiate : à appeler dès que le champ est rempli.
 *  statut : « saisie » (avec valeur), « absent », « absent_justifie », « dispense », « non_applicable », ou « non_saisie » (vider le champ).
 * Une note déjà validée ne peut être modifiée que par un compte qui a le droit « corriger_note » ; la correction est conservée.
 * → { note, correction, inchangee }
 */
export async function enregistrerNote({ evaluationId, eleveId, statut = STATUT_NOTE.SAISIE, valeur }) {
  const { etab, acteurId } = await preparerAction(ACTIONS.SAISIR_NOTES);
  const ev = await lire({ store: 'evaluations', id: evaluationId });
  if (ev.etablissementId !== etab.id) throw refuserAutreEtablissement();
  await classeDeTravail(ev.classeId, etab);
  const eleve = await lire({ store: 'eleves', id: eleveId });
  if (eleve.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (eleve.classeId !== ev.classeId || eleve.statut === 'archive') {
    throw erreur('ELEVE_HORS_CLASSE', "cet élève ne fait pas (ou plus) partie de la classe de cette évaluation.", { titre: TITRES.SAISIE, module: MODULE, details: { eleveId, evaluationId } });
  }
  const attendues = await listerEvaluations({ classeId: ev.classeId, periodeId: ev.periodeId, matiereId: ev.matiereId });
  if (!attendues.some((e) => e.id === evaluationId)) {
    throw erreur('EVALUATION_NON_ATTENDUE', "cette évaluation n'est plus attendue dans cette classe (matière retirée ou configuration modifiée).", { titre: TITRES.CONFIG, module: MODULE, details: { evaluationId } });
  }
  await exigerPeriodeOuverte({ classeId: ev.classeId, periodeId: ev.periodeId });

  if (![...STATUTS_RENSEIGNES, STATUT_NOTE.NON_SAISIE].includes(statut)) {
    throw erreur('STATUT_INVALIDE', `le statut « ${String(statut)} » n'existe pas.`, { titre: TITRES.SAISIE, module: MODULE, details: { statut } });
  }
  let nombre = null;
  let maximum = null;
  if (statut === STATUT_NOTE.SAISIE) {
    nombre = await validerNoteMatiere({ valeur, classeId: ev.classeId, matiereId: ev.matiereId }); // NOTE_VIDE, texte, négatif, > maximum refusés
    maximum = (await baremeEffectif({ classeId: ev.classeId, matiereId: ev.matiereId })).maximum;
  }

  const avant = await lireNote(evaluationId, eleveId);
  if (avant && avant.validee) await exigerPermission({ utilisateurId: acteurId ?? undefined, action: ACTIONS.CORRIGER_NOTE });

  const resultat = await transaction(['notes'], async (tx) => {
    let existant = null;
    try {
      existant = await lireDans(tx, { store: 'notes', id: idNote(evaluationId, eleveId) });
    } catch (e) {
      if (e.code !== 'ENREGISTREMENT_ABSENT') throw e;
    }
    if (!!existant?.validee !== !!avant?.validee) {
      throw erreur('NOTE_MODIFIEE_ENTRE_TEMPS', "cette note vient d'être validée ou modifiée ailleurs. Rechargez l'écran puis recommencez.", { titre: TITRES.PROTEGE, module: MODULE, details: { evaluationId, eleveId } });
    }
    const memeValeur = existant && existant.statut === statut && (existant.valeur ?? null) === (nombre ?? null);
    if (memeValeur || (!existant && statut === STATUT_NOTE.NON_SAISIE)) return { note: existant, correction: false, inchangee: true };
    if (existant?.validee && statut === STATUT_NOTE.NON_SAISIE) {
      throw erreur('CORRECTION_VIDE', "cette note est déjà validée : on peut la corriger, mais pas la vider. Saisissez la bonne valeur, ou indiquez « absent », « dispensé » ou « non applicable ».", {
        titre: TITRES.PROTEGE, module: MODULE, details: { evaluationId, eleveId },
      });
    }
    const objet = {
      id: idNote(evaluationId, eleveId), etablissementId: etab.id, classeId: ev.classeId, periodeId: ev.periodeId, matiereId: ev.matiereId,
      evaluationId, eleveId, statut, valeur: nombre, maximum, saisiePar: acteurId,
    };
    const correction = !!existant?.validee;
    if (correction) {
      objet.corrections = [...(existant.corrections || []), {
        date: maintenant(), utilisateurId: acteurId,
        ancienStatut: existant.statut, ancienneValeur: existant.valeur ?? null, nouveauStatut: statut, nouvelleValeur: nombre,
      }];
    }
    const note = await ecrireDans(tx, { store: 'notes', module: MODULE, utilisateurId: acteurId, objet });
    return { note, correction, inchangee: false, ancien: existant };
  });

  if (resultat.inchangee) return resultat;
  if (resultat.correction) {
    // La trace complète est déjà dans la note (« corrections ») ; le journal général en garde une copie.
    try {
      await journaliser({
        entite: 'notes', entiteId: resultat.note.id, action: 'correction', utilisateurId: acteurId,
        ancien: { statut: resultat.ancien.statut, valeur: resultat.ancien.valeur ?? null }, nouveau: { statut, valeur: nombre },
      });
    } catch (_) { /* la correction est enregistrée ; seule la copie du journal général manque */ }
    evenements.emettre('note:corrigee', { id: resultat.note.id, evaluationId, eleveId, classeId: ev.classeId, periodeId: ev.periodeId });
  }
  evenements.emettre('note:enregistree', { id: resultat.note.id, evaluationId, eleveId, classeId: ev.classeId, periodeId: ev.periodeId, statut });
  return { note: resultat.note, correction: resultat.correction, inchangee: false };
}

/** Corrections successives d'une note (de la plus ancienne à la plus récente). */
export async function historiqueNote({ evaluationId, eleveId }) {
  const note = await lireNote(evaluationId, eleveId);
  return note?.corrections ? [...note.corrections] : [];
}

/** Note d'un élève pour une évaluation (null si jamais saisie). */
export async function lireNoteEleve({ evaluationId, eleveId }) {
  const etab = await etablissementCourant();
  const note = await lireNote(evaluationId, eleveId);
  if (note && note.etablissementId !== etab.id) throw refuserAutreEtablissement();
  return note;
}

// ================================================================== ÉTAT D'UNE SESSION DE SAISIE

const minuscule = (texte) => String(texte ?? '').toLocaleLowerCase('fr');

/** Erreur « SAISIE INCOMPLÈTE » avec le nombre exact de notes manquantes et les champs concernés (section 10.3). */
function erreurSaisieIncomplete(ligneEleve) {
  const champs = ligneEleve.manquantes.map((l) => ({ libelle: `${l.evaluation.nomMatiere} : ${minuscule(l.evaluation.libelle)}`, matiereId: l.evaluation.matiereId, evaluationId: l.evaluation.id }));
  const n = champs.length;
  const message = `il reste ${n} note${n > 1 ? 's' : ''} à renseigner pour cet élève :\n${champs.map((c) => `- ${c.libelle}.`).join('\n')}\nVeuillez compléter les notes manquantes avant de passer à l'élève suivant.`;
  return erreur('SAISIE_INCOMPLETE', message, {
    titre: TITRES.INCOMPLET, module: MODULE, details: { eleveId: ligneEleve.eleve.id, nombre: n, champsConcernes: champs },
  });
}

async function sessionDeTravail(sessionId, etab) {
  const session = await lire({ store: 'sessions_saisie', id: sessionId });
  if (session.etablissementId !== etab.id) throw refuserAutreEtablissement();
  return session;
}

async function evaluationsDeSession(session) {
  const toutes = await listerEvaluations({ classeId: session.classeId, periodeId: session.periodeId });
  return toutes.filter((e) => session.matiereIds.includes(e.matiereId) && (!session.categorieIds.length || session.categorieIds.includes(e.categorieId)));
}

/** Calcule l'état complet d'une session : élèves, notes manquantes, élève accessible, progression, curseur. */
async function calculerEtat(session) {
  const [eleves, evaluations] = await Promise.all([listerEleves({ classeId: session.classeId }), evaluationsDeSession(session)]);
  const parEvaluation = new Map();
  for (const ev of evaluations) parEvaluation.set(ev.id, new Map((await notesDeEvaluation(ev.id)).map((n) => [n.eleveId, n])));

  const lignesEleves = eleves.map((eleve, index) => {
    const lignes = evaluations.map((evaluation) => ({ evaluation, note: parEvaluation.get(evaluation.id).get(eleve.id) ?? null }));
    const obligatoires = lignes.filter((l) => l.evaluation.obligatoire);
    const manquantes = obligatoires.filter((l) => !estRenseignee(l.note));
    const valide = manquantes.length === 0 && obligatoires.every((l) => l.note.validee === true);
    return {
      eleve, index, rang: index + 1, lignes, manquantes, attendues: obligatoires.length,
      renseignees: obligatoires.length - manquantes.length, valide,
    };
  });
  const premierNonValide = lignesEleves.findIndex((l) => !l.valide);
  const complet = premierNonValide === -1 && lignesEleves.length > 0;
  for (const l of lignesEleves) l.accessible = complet || l.index <= premierNonValide;

  // Curseur : élève et champ où l'enseignant s'était arrêté, ramenés à une position permise.
  const souhaite = session.curseur || {};
  let cible = lignesEleves.find((l) => l.eleve.id === souhaite.eleveId && l.accessible)
    ?? (complet ? lignesEleves[lignesEleves.length - 1] : lignesEleves[premierNonValide]) ?? null;
  let evaluationId = null;
  if (cible) {
    evaluationId = evaluations.some((e) => e.id === souhaite.evaluationId) && cible.eleve.id === souhaite.eleveId
      ? souhaite.evaluationId
      : (cible.manquantes[0]?.evaluation.id ?? evaluations[0]?.id ?? null);
  }
  const notesAttendues = lignesEleves.reduce((s, l) => s + l.attendues, 0);
  const notesSaisies = lignesEleves.reduce((s, l) => s + l.renseignees, 0);
  return {
    session, evaluations, eleves: lignesEleves, premierNonValide, complet,
    curseur: cible ? { eleveId: cible.eleve.id, evaluationId } : null,
    progression: {
      eleveRang: cible ? cible.rang : 0, totalEleves: lignesEleves.length, notesSaisies, notesAttendues,
      pourcentage: notesAttendues === 0 ? 0 : arrondir1((notesSaisies / notesAttendues) * 100),
    },
  };
}

/** État d'une session de saisie (voir calculerEtat). Lecture seule. */
export async function etatSession({ sessionId }) {
  const etab = await etablissementCourant();
  return calculerEtat(await sessionDeTravail(sessionId, etab));
}

/** Indicateur de progression : { eleveRang, totalEleves, notesSaisies, notesAttendues, pourcentage } (ex. 135 sur 160 = 84,4 %). */
export async function progression({ sessionId }) {
  return (await etatSession({ sessionId })).progression;
}

// ================================================================== SESSIONS DE SAISIE

const memeEnsemble = (a, b) => memesElements([...a].sort(), [...b].sort());

/**
 * Démarre une session de saisie : classe, période, matière(s) (toutes si matiereIds est vide) et, facultativement, types
 * d'évaluation (categorieIds). Refuse de démarrer si une matière n'est pas configurée (CONFIG_ABSENTE) ou n'a pas de barème.
 * Si une session identique est déjà en cours, elle est reprise (reprise: true) : jamais de doublon.
 * → { session, reprise }
 */
export async function demarrerSession({ classeId, periodeId, matiereIds = [], categorieIds = [] }) {
  const { etab, acteurId } = await preparerAction(ACTIONS.SAISIR_NOTES);
  return avecVerrou(`session:${classeId}:${periodeId}`, async () => {
    const classe = await classeDeTravail(classeId, etab);
    const periode = await lire({ store: 'periodes', id: periodeId });
    if (periode.etablissementId !== etab.id) throw refuserAutreEtablissement();
    if (periode.anneeId !== classe.anneeId) {
      throw erreur('PERIODE_HORS_CLASSE', "cette période n'appartient pas à l'année scolaire de la classe.", { titre: TITRES.SAISIE, module: MODULE, details: { classeId, periodeId } });
    }
    await exigerPeriodeOuverte({ classeId, periodeId });

    const matieres = await listerMatieresClasse({ classeId });
    const choisies = matiereIds.length ? matiereIds : matieres.map((m) => m.matiereId);
    for (const id of choisies) {
      if (!matieres.some((m) => m.matiereId === id)) {
        throw erreur('MATIERE_HORS_CLASSE', "une des matières choisies n'est pas enseignée dans cette classe.", { titre: TITRES.SAISIE, module: MODULE, details: { matiereId: id } });
      }
    }
    if (choisies.length === 0) {
      throw erreur('AUCUNE_MATIERE', "cette classe n'a aucune matière. Ajoutez des matières à la classe avant de saisir des notes.", { titre: TITRES.CONFIG, module: MODULE });
    }
    try { await preparerSaisie({ classeId, periodeId, matiereIds: choisies }); } catch { /* l'erreur CONFIG_ABSENTE ci-dessous expliquera */ }
    const etat = await etatConfiguration({ classeId, periodeId });
    const nonConfigurees = etat.filter((l) => choisies.includes(l.matiereId) && !l.configuree);
    if (nonConfigurees.length) {
      throw erreur('CONFIG_ABSENTE', `la méthode de calcul n'est pas encore définie pour : ${nonConfigurees.map((l) => l.nom).join(', ')}. Configurez-la dans « Évaluations et barèmes » avant de saisir des notes.`, {
        titre: TITRES.CONFIG, module: MODULE, details: { classeId, periodeId, matiereIds: nonConfigurees.map((l) => l.matiereId) },
      });
    }
    const sansBareme = etat.filter((l) => choisies.includes(l.matiereId) && !l.bareme);
    if (sansBareme.length) {
      throw erreur('BAREME_ABSENT', `aucun barème n'est défini pour : ${sansBareme.map((l) => l.nom).join(', ')}. Choisissez un barème pour la matière ou pour la classe.`, {
        titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereIds: sansBareme.map((l) => l.matiereId) },
      });
    }

    const brouillon = { classeId, periodeId, matiereIds: [...choisies].sort(), categorieIds: [...categorieIds].sort() };
    const evaluations = await evaluationsDeSession(brouillon);
    if (!evaluations.some((e) => e.obligatoire)) {
      throw erreur('AUCUNE_EVALUATION', "aucune évaluation obligatoire n'est attendue pour ce choix. Vérifiez les évaluations dans « Évaluations et barèmes ».", { titre: TITRES.CONFIG, module: MODULE, details: { classeId, periodeId } });
    }
    if ((await listerEleves({ classeId })).length === 0) {
      throw erreur('AUCUN_ELEVE', "cette classe n'a aucun élève. Enregistrez d'abord la liste des élèves.", { titre: TITRES.CONFIG, module: MODULE, details: { classeId } });
    }

    const enCours = (await lister({ store: 'sessions_saisie', index: 'classeId', valeur: classeId }))
      .find((s) => s.statut === STATUT_SESSION.EN_COURS && s.periodeId === periodeId && memeEnsemble(s.matiereIds, brouillon.matiereIds) && memeEnsemble(s.categorieIds, brouillon.categorieIds));
    if (enCours) return { session: enCours, reprise: true };

    let session = await ecrire({
      store: 'sessions_saisie', module: MODULE, utilisateurId: acteurId,
      objet: { etablissementId: etab.id, ...brouillon, statut: STATUT_SESSION.EN_COURS, demarreLe: maintenant(), curseur: null, creePar: acteurId },
    });
    const etatSession0 = await calculerEtat(session);
    if (etatSession0.curseur) session = await ecrire({ store: 'sessions_saisie', module: MODULE, objet: { id: session.id, curseur: etatSession0.curseur } });
    evenements.emettre('saisie:session-demarree', { sessionId: session.id, classeId, periodeId });
    return { session, reprise: false };
  });
}

/** Sessions de l'établissement (ou d'une classe), enrichies des noms. statut : filtre facultatif. Les plus récentes d'abord. */
export async function listerSessions({ classeId, statut } = {}) {
  const etab = await etablissementCourant();
  const brutes = classeId
    ? await lister({ store: 'sessions_saisie', index: 'classeId', valeur: classeId })
    : await lister({ store: 'sessions_saisie' });
  const sessions = brutes.filter((s) => s.etablissementId === etab.id && (!statut || s.statut === statut));
  const sortie = [];
  for (const s of sessions) {
    const [classe, periode] = await Promise.all([lireOuNull('classes', s.classeId), lireOuNull('periodes', s.periodeId)]);
    const matieres = await listerMatieresClasse({ classeId: s.classeId }).catch(() => []);
    sortie.push({
      ...s, nomClasse: classe?.nom ?? '?', nomPeriode: periode?.nom ?? '?',
      nomsMatieres: s.matiereIds.map((id) => matieres.find((m) => m.matiereId === id)?.nom).filter(Boolean),
    });
  }
  return sortie.sort((a, b) => String(b.demarreLe).localeCompare(String(a.demarreLe)));
}

/** Reprend une session après interruption : renvoie son état, au bon élève et au bon champ. Rouvre une session terminée si de nouvelles notes sont attendues. */
export async function reprendreSession({ sessionId }) {
  const { etab } = await preparerAction(ACTIONS.SAISIR_NOTES);
  const session = await sessionDeTravail(sessionId, etab);
  await classeDeTravail(session.classeId, etab);
  let etat = await calculerEtat(session);
  const statut = etat.complet ? STATUT_SESSION.TERMINEE : STATUT_SESSION.EN_COURS;
  if (session.statut !== statut) {
    const objet = { id: session.id, statut };
    // Session terminée qui se rouvre (nouvel élève, nouvelle évaluation) : on repart là où il reste du travail.
    if (session.statut === STATUT_SESSION.TERMINEE && etat.premierNonValide >= 0) {
      const prochain = etat.eleves[etat.premierNonValide];
      objet.curseur = { eleveId: prochain.eleve.id, evaluationId: prochain.manquantes[0]?.evaluation.id ?? etat.evaluations[0]?.id ?? null };
    }
    const maj = await ecrire({ store: 'sessions_saisie', module: MODULE, objet });
    etat = await calculerEtat(maj);
  }
  return etat;
}

/** Ferme une session sans rien perdre : les notes enregistrées sont conservées, la session peut être reprise plus tard. */
export async function abandonnerSession({ sessionId }) {
  const { etab, acteurId } = await preparerAction(ACTIONS.SAISIR_NOTES);
  const session = await sessionDeTravail(sessionId, etab);
  return ecrire({ store: 'sessions_saisie', module: MODULE, utilisateurId: acteurId, objet: { id: session.id, statut: STATUT_SESSION.ABANDONNEE } });
}

/**
 * Place le curseur sur un élève (et un champ). Respecte l'ordre de la liste : on peut revenir en arrière, mais pas aller
 * au-delà du premier élève dont les notes obligatoires ne sont pas validées (SAISIE_INCOMPLETE).
 */
export async function allerA({ sessionId, eleveId, evaluationId }) {
  const { etab } = await preparerAction(ACTIONS.SAISIR_NOTES);
  const session = await sessionDeTravail(sessionId, etab);
  const etat = await calculerEtat(session);
  const cible = etat.eleves.find((l) => l.eleve.id === eleveId);
  if (!cible) throw erreur('ELEVE_HORS_CLASSE', "cet élève ne fait pas partie de la liste de cette session.", { titre: TITRES.SAISIE, module: MODULE, details: { eleveId } });
  if (!cible.accessible) throw erreurSaisieIncomplete(etat.eleves[etat.premierNonValide]);
  const champ = evaluationId && etat.evaluations.some((e) => e.id === evaluationId) ? evaluationId : (cible.manquantes[0]?.evaluation.id ?? etat.evaluations[0]?.id ?? null);
  const curseur = { eleveId, evaluationId: champ };
  if (session.curseur?.eleveId !== curseur.eleveId || session.curseur?.evaluationId !== curseur.evaluationId) {
    await ecrire({ store: 'sessions_saisie', module: MODULE, objet: { id: sessionId, curseur } });
  }
  return { curseur };
}

/**
 * Valide un élève puis passe au suivant. Refuse (SAISIE_INCOMPLETE) tant qu'il manque une note obligatoire : le message donne
 * le nombre exact de notes manquantes et les champs concernés. Une absence ou une dispense explicite compte comme renseignée.
 * Après le dernier élève, la session est terminée et « saisie:terminee » est émis (le Module 8 s'en sert).
 * → { termine, curseur, nombreValidees }
 */
export async function validerEleve({ sessionId, eleveId }) {
  const { etab, acteurId } = await preparerAction(ACTIONS.VALIDER_NOTES);
  return avecVerrou(`session-valider:${sessionId}`, async () => {
    const session = await sessionDeTravail(sessionId, etab);
    await classeDeTravail(session.classeId, etab);
    await exigerPeriodeOuverte({ classeId: session.classeId, periodeId: session.periodeId });
    const etat = await calculerEtat(session);
    const ligne = etat.eleves.find((l) => l.eleve.id === eleveId);
    if (!ligne) throw erreur('ELEVE_HORS_CLASSE', "cet élève ne fait pas partie de la liste de cette session.", { titre: TITRES.SAISIE, module: MODULE, details: { eleveId } });
    if (!ligne.accessible) throw erreurSaisieIncomplete(etat.eleves[etat.premierNonValide]);
    if (ligne.manquantes.length) throw erreurSaisieIncomplete(ligne);

    const aValider = ligne.lignes.filter((l) => l.note && estRenseignee(l.note) && !l.note.validee);
    const date = maintenant();
    if (aValider.length) {
      await transaction(['notes'], async (tx) => {
        for (const l of aValider) {
          const courante = await lireDans(tx, { store: 'notes', id: l.note.id });
          if (courante.statut !== l.note.statut || (courante.valeur ?? null) !== (l.note.valeur ?? null)) {
            throw erreur('NOTE_MODIFIEE_ENTRE_TEMPS', "une note a changé pendant la validation. Rechargez l'écran puis recommencez.", { titre: TITRES.PROTEGE, module: MODULE, details: { noteId: l.note.id } });
          }
          await ecrireDans(tx, { store: 'notes', module: MODULE, utilisateurId: acteurId, objet: { id: l.note.id, validee: true, valideLe: date, validePar: acteurId } });
        }
      });
    }
    evenements.emettre('saisie:eleve-valide', { sessionId, eleveId, classeId: session.classeId, periodeId: session.periodeId });

    const apres = await calculerEtat(session);
    const termine = apres.complet;
    const prochain = apres.eleves[apres.premierNonValide] ?? null;
    const curseur = termine
      ? { eleveId: apres.eleves[apres.eleves.length - 1].eleve.id, evaluationId: apres.curseur?.evaluationId ?? null }
      : { eleveId: prochain.eleve.id, evaluationId: prochain.manquantes[0]?.evaluation.id ?? apres.evaluations[0]?.id ?? null };
    await ecrire({
      store: 'sessions_saisie', module: MODULE, utilisateurId: acteurId,
      objet: { id: session.id, curseur, statut: termine ? STATUT_SESSION.TERMINEE : STATUT_SESSION.EN_COURS, ...(termine ? { termineLe: date } : {}) },
    });
    if (termine) {
      evenements.emettre('saisie:terminee', { sessionId, classeId: session.classeId, periodeId: session.periodeId, matiereIds: session.matiereIds });
    }
    return { termine, curseur, nombreValidees: apres.eleves.filter((l) => l.valide).length };
  });
}

// ================================================================== SAISIE SIMPLE PAR RUBRIQUE (classe → période → matière → rubrique)

const sansAccent = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * Prépare et lit une rubrique pour toute une classe : { rubriques, rubrique, evaluation, maximum, eleves: [{ eleve, note }] }.
 * `rubriques` = les types cochés (Cours, Interrogation, Devoir, Composition). Les évaluations sont créées automatiquement.
 */
export async function lireRubrique({ classeId, periodeId, matiereId, typeCle }) {
  const { etab } = await preparerAction(ACTIONS.SAISIR_NOTES);
  await classeDeTravail(classeId, etab);
  await preparerSaisie({ classeId, periodeId, matiereIds: [matiereId] });
  const types = await lireTypesEvaluation({ classeId });
  const rubriques = TYPES_EVALUATION.filter((t) => types[t.cle]).map((t) => ({ cle: t.cle, nom: t.nom }));
  const cle = rubriques.some((r) => r.cle === typeCle) ? typeCle : rubriques[0]?.cle;
  const type = TYPES_EVALUATION.find((t) => t.cle === cle);
  const evaluation = type ? (await listerEvaluations({ classeId, periodeId, matiereId })).find((e) => sansAccent(e.nomCategorie) === sansAccent(type.nom)) : null;
  const eleves = await listerEleves({ classeId });
  let maximum = null;
  try { maximum = (await baremeEffectif({ classeId, matiereId })).maximum; } catch { /* barème absent : affiché sans maximum */ }
  const lignes = [];
  for (const eleve of eleves) lignes.push({ eleve, note: evaluation ? await lireNote(evaluation.id, eleve.id) : null });
  const complete = lignes.length > 0 && lignes.every((l) => l.note && l.note.statut !== STATUT_NOTE.NON_SAISIE && (l.note.statut !== STATUT_NOTE.SAISIE || typeof l.note.valeur === 'number'));
  return { rubriques, rubrique: cle, evaluation, maximum, eleves: lignes, complete };
}

/**
 * État de saisie de chaque matière de la classe pour une période : [{ matiereId, nom, complete, rubriques: [{ cle, nom, complete }] }].
 * Une rubrique est complète quand TOUS les élèves ont une note, une absence ou une dispense ; une matière est complète quand TOUTES
 * les rubriques cochées le sont. Sert à choisir la prochaine matière à saisir et à bloquer la saisie quand tout est fait. Aucune écriture.
 */
export async function etatMatieres({ classeId, periodeId }) {
  const { etab } = await preparerAction(ACTIONS.SAISIR_NOTES);
  await classeDeTravail(classeId, etab);
  const lignes = await listerMatieresClasse({ classeId });
  if (!lignes.length) return [];
  await preparerSaisie({ classeId, periodeId, matiereIds: lignes.map((l) => l.matiereId) });
  const types = await lireTypesEvaluation({ classeId });
  const rubriques = TYPES_EVALUATION.filter((t) => types[t.cle]);
  const eleves = await listerEleves({ classeId });
  const evaluations = await listerEvaluations({ classeId, periodeId });
  const renseignee = (n) => !!n && n.statut !== STATUT_NOTE.NON_SAISIE && (n.statut !== STATUT_NOTE.SAISIE || typeof n.valeur === 'number');
  const sortie = [];
  for (const l of lignes) {
    const detail = [];
    for (const t of rubriques) {
      const ev = evaluations.find((e) => e.matiereId === l.matiereId && sansAccent(e.nomCategorie) === sansAccent(t.nom));
      let complete = false;
      if (ev && eleves.length > 0) {
        const parEleve = new Map((await notesDeEvaluation(ev.id)).map((n) => [n.eleveId, n]));
        complete = eleves.every((e) => renseignee(parEleve.get(e.id)));
      }
      detail.push({ cle: t.cle, nom: t.nom, complete });
    }
    sortie.push({ matiereId: l.matiereId, nom: l.nom, complete: detail.length > 0 && detail.every((r) => r.complete), rubriques: detail });
  }
  return sortie;
}

/**
 * Note la plus haute et note la plus basse d'une matière pour une période, rubrique par rubrique (Composition, Devoir…).
 * Seules les notes chiffrées comptent (ABS, ABSJ et DISP sont ignorés : jamais transformés en zéro). En cas d'égalité, tous les élèves
 * concernés sont renvoyés. → { matiereId, nom, maximum, rubriques: [{ cle, nom, effectif, maxValeur, maxEleves, minValeur, minEleves }] }. Aucune écriture.
 */
export async function extremesMatiere({ classeId, periodeId, matiereId }) {
  const { etab } = await preparerAction(ACTIONS.SAISIR_NOTES);
  await classeDeTravail(classeId, etab);
  const lignes = await listerMatieresClasse({ classeId });
  const matiere = lignes.find((l) => l.matiereId === matiereId);
  const types = await lireTypesEvaluation({ classeId });
  const eleves = await listerEleves({ classeId });
  const parId = new Map(eleves.map((e) => [e.id, e]));
  const evaluations = await listerEvaluations({ classeId, periodeId, matiereId });
  let maximum = null;
  try { maximum = (await baremeEffectif({ classeId, matiereId })).maximum; } catch { /* barème absent : affiché sans maximum */ }
  const rubriques = [];
  for (const t of TYPES_EVALUATION.filter((x) => types[x.cle])) {
    const ev = evaluations.find((e) => sansAccent(e.nomCategorie) === sansAccent(t.nom));
    const notes = ev ? (await notesDeEvaluation(ev.id)).filter((n) => n.statut === STATUT_NOTE.SAISIE && typeof n.valeur === 'number' && parId.has(n.eleveId)) : [];
    const ligne = { cle: t.cle, nom: t.nom, effectif: notes.length, maxValeur: null, maxEleves: [], minValeur: null, minEleves: [] };
    if (notes.length) {
      const valeurs = notes.map((n) => n.valeur);
      ligne.maxValeur = Math.max(...valeurs);
      ligne.minValeur = Math.min(...valeurs);
      const ordre = (a, b) => eleves.indexOf(a) - eleves.indexOf(b);
      ligne.maxEleves = notes.filter((n) => n.valeur === ligne.maxValeur).map((n) => parId.get(n.eleveId)).sort(ordre);
      ligne.minEleves = notes.filter((n) => n.valeur === ligne.minValeur).map((n) => parId.get(n.eleveId)).sort(ordre);
    }
    rubriques.push(ligne);
  }
  return { matiereId, nom: matiere?.nom ?? '', maximum, rubriques };
}

/**
 * Enregistre ET valide les notes d'une rubrique pour toute la classe. notes : [{ eleveId, valeur }] ; une valeur vide est ignorée
 * (jamais de note inventée). Renvoie { enregistrees, erreurs: [{ eleveId, message }] }.
 */
export async function enregistrerRubrique({ evaluationId, notes = [] }) {
  const { etab, acteurId } = await preparerAction(ACTIONS.SAISIR_NOTES);
  const ev = await lire({ store: 'evaluations', id: evaluationId });
  if (ev.etablissementId !== etab.id) throw refuserAutreEtablissement();
  // TOUTES les notes sont obligatoires : on n'enregistre rien tant qu'il en manque une (écrire ABS si l'élève était absent, DISP s'il est dispensé).
  const vides = notes.filter(({ valeur }) => String(valeur ?? '').trim() === '');
  if (vides.length > 0) {
    const noms = [];
    for (const { eleveId } of vides.slice(0, 3)) { const e = await lireOuNull('eleves', eleveId); if (e) noms.push(`${e.nom} ${e.prenom ?? ''}`.trim()); }
    throw erreur('NOTES_MANQUANTES', `vous n'avez pas saisi toutes les notes : il manque la note de ${noms.join(', ')}${vides.length > 3 ? ` et de ${vides.length - 3} autre(s) élève(s)` : ''}. Saisissez une note pour chaque élève (ABS si absent, DISP si dispensé), puis enregistrez.`, { titre: TITRES.SAISIE, module: MODULE, details: { manquants: vides.map((v) => v.eleveId) } });
  }
  const STATUTS_TEXTE = { ABS: STATUT_NOTE.ABSENT, ABSJ: STATUT_NOTE.ABSENT_JUSTIFIE, DISP: STATUT_NOTE.DISPENSE };
  const statutDuTexte = (v) => STATUTS_TEXTE[String(v ?? '').toUpperCase().replace(/[^A-Z]/g, '')] ?? null;
  const aSaisir = notes;
  // Une matière ne se saisit qu'UNE SEULE FOIS : on refuse tout si la saisie veut CHANGER une note déjà enregistrée.
  // (Renvoyer la même valeur, par exemple en complétant une saisie commencée, reste permis.)
  const dejaSaisis = [];
  for (const { eleveId, valeur } of aSaisir) {
    const avant = await lireNote(evaluationId, eleveId);
    if (!avant || avant.statut !== STATUT_NOTE.SAISIE || typeof avant.valeur !== 'number') continue;
    const nouveau = Number(String(valeur).trim().replace(',', '.'));
    if (statutDuTexte(valeur) || !Number.isFinite(nouveau) || nouveau !== avant.valeur) dejaSaisis.push(eleveId);
  }
  if (dejaSaisis.length > 0) {
    const matiere = await lireOuNull('matieres', ev.matiereId);
    throw erreur('MATIERE_DEJA_SAISIE', `les notes de « ${matiere?.nom ?? 'cette matière'} » ont déjà été saisies pour cette période (${dejaSaisis.length} élève${dejaSaisis.length > 1 ? 's' : ''}). Une matière ne peut pas être saisie deux fois. En cas d'erreur de note, l'administrateur peut la corriger dans « Saisie élève par élève ».`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { evaluationId, eleves: dejaSaisis },
    });
  }
  let enregistrees = 0;
  const erreurs = [];
  for (const { eleveId, valeur } of notes) {
    const texte = String(valeur ?? '').trim();
    if (texte === '') continue;
    try {
      const statutTexte = statutDuTexte(texte);
      await enregistrerNote({ evaluationId, eleveId, statut: statutTexte ?? STATUT_NOTE.SAISIE, valeur: statutTexte ? undefined : texte });
      const note = await lireNote(evaluationId, eleveId);
      if (note && !note.validee) {
        await ecrire({ store: 'notes', module: MODULE, utilisateurId: acteurId, objet: { id: note.id, validee: true, valideLe: maintenant(), validePar: acteurId } });
      }
      enregistrees += 1;
    } catch (e) {
      erreurs.push({ eleveId, message: e.message || String(e) });
    }
  }
  evenements.emettre('saisie:rubrique-enregistree', { evaluationId, classeId: ev.classeId, periodeId: ev.periodeId });
  return { enregistrees, erreurs };
}

// ================================================================== SERVICES POUR LES MODULES 4, 5 ET 6

const nombreRenseignees = (notes) => notes.filter(estRenseignee).length;

async function notesMatiereClasse({ classeId, matiereId }) {
  const evaluations = (await lister({ store: 'evaluations', index: 'matiereId', valeur: matiereId })).filter((e) => e.classeId === classeId);
  const notes = [];
  for (const e of evaluations) notes.push(...(await notesDeEvaluation(e.id)));
  return notes;
}

/** Pour le Module 4 : nombre de notes (absences et dispenses comprises) d'un élève. */
async function compterNotesEleve({ eleveId }) {
  return nombreRenseignees(await lister({ store: 'notes', index: 'eleveId', valeur: eleveId }));
}

/** Pour le Module 6 : nombre de notes (absences et dispenses comprises) d'une évaluation. */
async function compterNotesEvaluation({ evaluationId }) {
  return nombreRenseignees(await notesDeEvaluation(evaluationId));
}

/** Pour le Module 5 : conversion de barème. Remplace les notes chiffrées dans la transaction `tx`, en gardant la valeur d'origine. */
async function appliquerConversion({ tx, conversionId, matiereId, ancienMaximum, nouveauMaximum, lignes }) {
  const date = maintenant();
  for (const l of lignes) {
    const courante = await lireDans(tx, { store: 'notes', id: l.noteId });
    if (courante.statut !== STATUT_NOTE.SAISIE || courante.valeur !== l.valeurOriginale) {
      throw erreur('NOTE_MODIFIEE_ENTRE_TEMPS', "une note de cette matière a changé pendant la conversion. Aucune modification n'a été faite : recommencez.", {
        titre: TITRES.PROTEGE, module: MODULE, details: { noteId: l.noteId, matiereId },
      });
    }
    await ecrireDans(tx, {
      store: 'notes', module: MODULE,
      objet: {
        id: courante.id, valeur: l.valeurConvertie, maximum: nouveauMaximum,
        valeurAvantConversion: courante.valeurAvantConversion ?? l.valeurOriginale,
        conversions: [...(courante.conversions || []), { conversionId, date, ancienMaximum, nouveauMaximum, ancienneValeur: l.valeurOriginale, nouvelleValeur: l.valeurConvertie }],
      },
    });
  }
}

export const serviceNotes = Object.freeze({
  compterNotes: async ({ classeId, matiereId }) => nombreRenseignees(await notesMatiereClasse({ classeId, matiereId })),
  listerNotes: async ({ classeId, matiereId }) => (await notesMatiereClasse({ classeId, matiereId }))
    .filter((n) => n.statut === STATUT_NOTE.SAISIE && typeof n.valeur === 'number')
    .map((n) => ({ noteId: n.id, valeur: n.valeur, evaluationId: n.evaluationId, eleveId: n.eleveId })),
  appliquerConversion,
});

/** Branche (ou débranche, avec false) les services attendus par les Modules 4, 5 et 6. Appelé par installer ; exporté pour les tests. */
export function brancherServices(actif = true) {
  definirVerificateurNotes(actif ? compterNotesEleve : null);
  definirVerificateurNotesEvaluation(actif ? compterNotesEvaluation : null);
  definirServiceNotes(actif ? serviceNotes : null);
}

// ------------------------------------------------------------------ installation

/** Appelé par le noyau au démarrage : branche les services des Modules 4, 5 et 6, puis l'écran « Saisie des notes ». */
export async function installer({ enregistrerVue }) {
  brancherServices(true);
  enregistrerVue('saisie', vueSaisie);
  enregistrerVue('notes', vueSaisieSimple);
}

// Utilisé par l'écran pour savoir quoi proposer à l'utilisateur courant.
export async function droitsSaisie() {
  const u = await utilisateurCourant();
  const utilisateurId = u ? u.id : undefined;
  return {
    saisir: await peut({ utilisateurId, action: ACTIONS.SAISIR_NOTES }),
    valider: await peut({ utilisateurId, action: ACTIONS.VALIDER_NOTES }),
    corriger: await peut({ utilisateurId, action: ACTIONS.CORRIGER_NOTE }),
  };
}
