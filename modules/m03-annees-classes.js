// modules/m03-annees-classes.js — MODULE 3 : années scolaires et classes.
// Seul ce module écrit dans « annees », « classes » et « classes_enseignants ».
// Règle du contrat : classes et élèves sont indépendants des notes. Ce fichier ne lit JAMAIS le registre des notes.
// Le transfert d'élèves modifie le registre des élèves, qui appartient au Module 4 : M3 contrôle, M4 écrit
// (voir definirExecuteurTransfert).

import {
  lire, lister, ecrire, ecrireDans, transaction, supprimerLogique, erreur, TITRES, evenements,
  lireParametre, ecrireParametre, ROLES, MODE_ETABLISSEMENT, purgerClasseDemonstration, purgerClasse, resumeClasse, purgerAnnee,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { vueAnnees, vueClasses } from '../views/m03-annees-classes.view.js';
import { NIVEAUX, estNiveau, niveauDeClasse, rangNiveau, composerNomClasse } from '../core/niveaux.js';

const MODULE = 'M3';

// ------------------------------------------------------------------ outils internes

const nettoyer = (v) => (typeof v === 'string' ? v.trim() : '');
/** Pour comparer des noms : sans accents, sans majuscules, espaces simplifiés. « 7e  Année A » = « 7E année a ». */
const normaliser = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const trierNaturel = (liste, champs) =>
  [...liste].sort((a, b) => {
    for (const c of champs) {
      const r = String(a[c] ?? '').localeCompare(String(b[c] ?? ''), 'fr', { numeric: true, sensitivity: 'base' });
      if (r) return r;
    }
    return 0;
  });

/** Classes triées : primaire, collège, lycée, puis nom (CE1 avant CE2, 7e année avant 10e année). */
const trierClasses = (liste) => [...liste].sort((a, b) => rangNiveau(niveauDeClasse(a)) - rangNiveau(niveauDeClasse(b))
  || String(a.nom ?? '').localeCompare(String(b.nom ?? ''), 'fr', { numeric: true, sensitivity: 'base' }));

/** Une opération à la fois : évite deux classes identiques si on appuie deux fois très vite sur « Créer ». */
let fileClasses = Promise.resolve();
const enFile = (fonction) => { const suite = fileClasses.catch(() => {}).then(fonction); fileClasses = suite; return suite; };

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

function exigerNom(valeur, libelle) {
  const n = nettoyer(valeur);
  if (!n) {
    throw erreur('NOM_OBLIGATOIRE', `le ${libelle} est obligatoire. Veuillez le renseigner.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle] },
    });
  }
  return n;
}

function validerDate(v, libelle) {
  let ok = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (ok) {
    const [a, m, j] = v.split('-').map(Number);
    const d = new Date(Date.UTC(a, m - 1, j));
    ok = d.getUTCFullYear() === a && d.getUTCMonth() === m - 1 && d.getUTCDate() === j;
  }
  if (!ok) {
    throw erreur('DATES_INVALIDES', `${libelle} n'est pas une date valide. Utilisez le format AAAA-MM-JJ (exemple : 2026-09-14).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle] },
    });
  }
  return v;
}

function validerSeuil(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw erreur('SEUIL_INVALIDE', 'le seuil de réussite doit être un nombre positif ou nul.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['seuil de réussite'] } });
  }
  return v;
}

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

const refuserArchive = (quoi) =>
  erreur('ELEMENT_ARCHIVE', `${quoi} est archivé(e) et ne peut plus être modifié(e). Les archives sont protégées.`, { titre: TITRES.PROTEGE, module: MODULE });

/** L'écriture n'est possible que dans l'établissement de travail (isolation) et avec le droit « gerer_classes ». */
async function preparerEcriture(etablissementId) {
  const etab = await etablissementCourant();
  if (etablissementId && etablissementId !== etab.id) throw refuserAutreEtablissement();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.GERER_CLASSES });
  return { etab, acteurId: u ? u.id : null };
}

const cleAnneeCourante = (etablissementId) => `anneeCourante:${etablissementId}`;

// ------------------------------------------------------------------ années scolaires

async function verifierChevauchement({ etablissementId, dateDebut, dateFin, ignorerId }) {
  const autres = (await lister({ store: 'annees', index: 'etablissementId', valeur: etablissementId }))
    .filter((a) => !a.archive && a.id !== ignorerId);
  const conflit = autres.find((a) => dateDebut <= a.dateFin && a.dateDebut <= dateFin);
  if (conflit) {
    throw erreur('ANNEE_CHEVAUCHEE', `ces dates se chevauchent avec l'année « ${conflit.libelle} » (du ${conflit.dateDebut} au ${conflit.dateFin}). Corrigez les dates.`, {
      titre: TITRES.CONFIG, module: MODULE, details: { anneeId: conflit.id },
    });
  }
}

function verifierOrdreDates(dateDebut, dateFin) {
  if (dateFin <= dateDebut) {
    throw erreur('DATES_INVALIDES', 'la date de fin doit être après la date de début.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['date de fin'] } });
  }
}

/** Date facultative : vide → null (jamais bloquant). */
const dateFacultative = (v, libelle) => (v === undefined || v === null || v === '' ? null : validerDate(v, libelle));

async function verifierLibelleUnique({ etablissementId, libelle, ignorerId }) {
  const cle = normaliser(libelle);
  const doublon = (await lister({ store: 'annees', index: 'etablissementId', valeur: etablissementId }))
    .find((a) => a.id !== ignorerId && normaliser(a.libelle) === cle);
  if (doublon) {
    throw erreur('ANNEE_EXISTE', `l'année « ${doublon.libelle} » existe déjà. Choisissez-la dans la liste au lieu de la recréer.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['libellé de l\'année scolaire'] },
    });
  }
}

/** Crée une année. donnees : { libelle, dateDebut?, dateFin? } — seul le libellé (ex. 2026-2027) est obligatoire. La première année devient l'année courante. */
export async function creerAnnee(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture(donnees.etablissementId);
  const libelle = exigerNom(donnees.libelle, 'libellé de l\'année scolaire');
  const dateDebut = dateFacultative(donnees.dateDebut, 'la date de début');
  const dateFin = dateFacultative(donnees.dateFin, 'la date de fin');
  if (dateDebut && dateFin) {
    verifierOrdreDates(dateDebut, dateFin);
    await verifierChevauchement({ etablissementId: etab.id, dateDebut, dateFin });
  }
  await verifierLibelleUnique({ etablissementId: etab.id, libelle });
  const annee = await ecrire({
    store: 'annees', module: MODULE, utilisateurId: acteurId,
    objet: { etablissementId: etab.id, libelle, dateDebut, dateFin, archive: false },
  });
  const id = await lireParametre(cleAnneeCourante(etab.id), null);
  const courante = id ? await lireOuNull('annees', id) : null;
  if (!courante || courante.archive) await ecrireParametre(cleAnneeCourante(etab.id), annee.id);
  evenements.emettre('annee:creee', { id: annee.id, etablissementId: etab.id });
  return annee;
}

export async function modifierAnnee({ id, donnees = {} }) {
  const existante = await lire({ store: 'annees', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  if (existante.archive) throw refuserArchive('cette année scolaire');
  const objet = { id };
  if ('libelle' in donnees) objet.libelle = exigerNom(donnees.libelle, 'libellé de l\'année scolaire');
  if ('dateDebut' in donnees) objet.dateDebut = dateFacultative(donnees.dateDebut, 'la date de début');
  if ('dateFin' in donnees) objet.dateFin = dateFacultative(donnees.dateFin, 'la date de fin');
  if (objet.libelle) await verifierLibelleUnique({ etablissementId: existante.etablissementId, libelle: objet.libelle, ignorerId: id });
  const debut = 'dateDebut' in objet ? objet.dateDebut : existante.dateDebut;
  const fin = 'dateFin' in objet ? objet.dateFin : existante.dateFin;
  if (debut && fin) {
    verifierOrdreDates(debut, fin);
    await verifierChevauchement({ etablissementId: existante.etablissementId, dateDebut: debut, dateFin: fin, ignorerId: id });
  }
  const resultat = await ecrire({ store: 'annees', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('annee:modifiee', { id });
  return resultat;
}

/**
 * Archive l'année ET ses classes, en une seule opération (tout ou rien).
 * Ne touche ni aux élèves, ni aux résultats, ni aux archives de résultats (registres d'autres modules).
 */
export async function archiverAnnee({ id }) {
  const existante = await lire({ store: 'annees', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  if (existante.archive) return existante;
  const classes = (await lister({ store: 'classes', index: 'anneeId', valeur: id })).filter((c) => !c.archive);
  const resultat = await transaction(['annees', 'classes', 'journal'], async (tx) => {
    const a = await ecrireDans(tx, { store: 'annees', module: MODULE, utilisateurId: acteurId, objet: { id, archive: true } });
    for (const c of classes) await ecrireDans(tx, { store: 'classes', module: MODULE, utilisateurId: acteurId, objet: { id: c.id, archive: true } });
    return a;
  });
  if ((await lireParametre(cleAnneeCourante(existante.etablissementId), null)) === id) {
    await ecrireParametre(cleAnneeCourante(existante.etablissementId), null);
  }
  evenements.emettre('annee:archivee', { id });
  for (const c of classes) evenements.emettre('classe:archivee', { id: c.id, anneeId: id });
  return resultat;
}

/** Années d'UN établissement, la plus récente d'abord (les archivées seulement si inclureArchivees). */
export async function listerAnnees({ etablissementId, inclureArchivees = false }) {
  const liste = await lister({ store: 'annees', index: 'etablissementId', valeur: etablissementId });
  return trierNaturel(inclureArchivees ? liste : liste.filter((a) => !a.archive), ['dateDebut', 'libelle']).reverse();
}

/** Choisit l'année de travail de l'établissement courant. */
export async function choisirAnnee({ id }) {
  const etab = await etablissementCourant();
  const annee = await lire({ store: 'annees', id });
  if (annee.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (annee.archive) throw refuserArchive('cette année scolaire');
  await ecrireParametre(cleAnneeCourante(etab.id), id);
  evenements.emettre('annee:choisie', { id });
  return annee;
}

/** Année de travail. Lève ANNEE_NON_CHOISIE s'il n'y en a pas (ou si elle est archivée). */
export async function anneeCourante() {
  const etab = await etablissementCourant();
  const id = await lireParametre(cleAnneeCourante(etab.id), null);
  const annee = id ? await lireOuNull('annees', id) : null;
  if (!annee || annee.archive || annee.etablissementId !== etab.id) {
    throw erreur('ANNEE_NON_CHOISIE', "aucune année scolaire n'est sélectionnée. Choisissez ou créez une année scolaire.", { titre: TITRES.CONFIG, module: MODULE });
  }
  return annee;
}

// ------------------------------------------------------------------ classes

async function verifierDoublon({ anneeId, nom, ignorerId }) {
  const cle = normaliser(nom);
  const existe = (await lister({ store: 'classes', index: 'anneeId', valeur: anneeId }))
    .some((c) => !c.archive && c.id !== ignorerId && normaliser(c.nom) === cle);
  if (existe) {
    throw erreur('CLASSE_DOUBLON', `une classe nommée « ${nom} » existe déjà dans cette année scolaire. Choisissez un autre nom.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] },
    });
  }
}

async function validerBareme(baremeDefautId, etablissementId) {
  if (baremeDefautId === undefined || baremeDefautId === null || baremeDefautId === '') return null;
  const bareme = await lire({ store: 'baremes', id: baremeDefautId }); // ENREGISTREMENT_ABSENT s'il n'existe pas
  if (bareme.etablissementId !== etablissementId) throw refuserAutreEtablissement();
  return baremeDefautId;
}

let fournisseurBareme = null;

/**
 * Le Module 5 (propriétaire des barèmes) enregistre ici une fonction ({ etablissement }) → identifiant de barème ou null.
 * Elle donne le barème par défaut d'une NOUVELLE classe quand aucun barème n'est précisé (selon le NIVEAU de la classe :
 * primaire → sur 10, collège et lycée → sur 20 ; à défaut, selon le type d'école). Appelée avec { etablissement, niveau }.
 */
export function definirFournisseurBareme(fonction) {
  fournisseurBareme = typeof fonction === 'function' ? fonction : null;
}

/**
 * Crée une classe. donnees : { anneeId?, niveau, degre?, section?, nom?, seuilReussite?, baremeDefautId? }.
 *  - niveau : « primaire », « college » ou « lycee » (liste déroulante) ;
 *  - degre : la classe choisie dans la liste du niveau (CP1…CM2, 7e année…10e année, 11e année…Terminale) ;
 *  - section : lettre ou précision facultative (A, B, SM…) → nom final « CE1 A ».
 * Compatibilité : sans degre, `nom` est utilisé tel quel (le niveau est alors deviné d'après le nom).
 * Le barème (sur 10 ou sur 20) découle automatiquement du niveau. Le nom doit être unique dans l'année (CLASSE_DOUBLON).
 */
export function creerClasse(donnees = {}) {
  return enFile(() => creerClasseInterne(donnees));
}

async function creerClasseInterne(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture(donnees.etablissementId);
  const anneeId = donnees.anneeId ?? (await anneeCourante()).id;
  const annee = await lire({ store: 'annees', id: anneeId });
  if (annee.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (annee.archive) throw refuserArchive('cette année scolaire');
  const degre = nettoyer(donnees.degre);
  if (degre && !estNiveau(donnees.niveau)) {
    throw erreur('NIVEAU_OBLIGATOIRE', 'choisissez d\'abord le niveau (primaire, collège ou lycée), puis la classe.', {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['niveau'] },
    });
  }
  if (degre && !NIVEAUX[donnees.niveau].classes.includes(degre)) {
    throw erreur('CLASSE_HORS_NIVEAU', `« ${degre} » n'est pas une classe du niveau « ${NIVEAUX[donnees.niveau].libelle} ». Choisissez la classe dans la liste.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] },
    });
  }
  const nom = exigerNom(degre ? composerNomClasse(degre, donnees.section) : donnees.nom, 'nom de la classe');
  const niveau = estNiveau(donnees.niveau) ? donnees.niveau : (niveauDeClasse({ niveau: donnees.niveau, nom }, etab) ?? nettoyer(donnees.niveau));
  const seuilReussite = validerSeuil(donnees.seuilReussite);
  const baremeVoulu = donnees.baremeDefautId ?? (fournisseurBareme ? await fournisseurBareme({ etablissement: etab, niveau }) : null);
  const baremeDefautId = await validerBareme(baremeVoulu, etab.id);
  await verifierDoublon({ anneeId, nom });
  const classe = await ecrire({
    store: 'classes', module: MODULE, utilisateurId: acteurId,
    objet: { etablissementId: etab.id, anneeId, niveau, nom, seuilReussite, baremeDefautId, archive: false, demonstration: donnees.demonstration === true },
  });
  evenements.emettre('classe:creee', { id: classe.id, anneeId });
  return classe;
}

/**
 * Réglage AUTOMATIQUE (aucun droit demandé) : fixe le niveau et/ou le barème par défaut d'une classe qui n'en a pas.
 * Utilisé par les modules 5 et 6 pour réparer d'anciennes classes. Refuse les classes archivées. Ne change jamais un barème déjà choisi.
 */
export async function completerReglagesClasse({ classeId, niveau, baremeDefautId }) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.archive) return classe;
  const objet = { id: classeId };
  if (niveau && estNiveau(niveau) && classe.niveau !== niveau && !estNiveau(classe.niveau)) objet.niveau = niveau;
  if (baremeDefautId && !classe.baremeDefautId) objet.baremeDefautId = await validerBareme(baremeDefautId, classe.etablissementId);
  if (Object.keys(objet).length === 1) return classe;
  return ecrire({ store: 'classes', objet, module: MODULE });
}

/** « Enregistrer » : la classe de démonstration devient une vraie classe, conservée avec tout son contenu. */
export async function conserverClasse({ id }) {
  const existante = await lire({ store: 'classes', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  if (existante.demonstration !== true) return existante;
  const resultat = await ecrire({ store: 'classes', objet: { id, demonstration: false }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('classe:modifiee', { id });
  return resultat;
}

/**
 * « Ne pas enregistrer » : supprime DÉFINITIVEMENT une classe de démonstration avec ses élèves, notes, résultats, classements et archives.
 * Sans confirme: true, lève CLASSE_DEMO_A_CONFIRMER avec le détail de ce qui sera effacé. Refuse toute classe qui n'est pas une démonstration.
 */
export async function supprimerClasseDemonstration({ id, confirme = false }) {
  const existante = await lire({ store: 'classes', id });
  await preparerEcriture(existante.etablissementId);
  if (existante.demonstration !== true) {
    throw erreur('CLASSE_NON_DEMONSTRATION', "cette classe n'est pas une classe de démonstration : elle ne peut pas être supprimée définitivement. Utilisez « Archiver ».", { titre: TITRES.PROTEGE, module: MODULE });
  }
  if (!confirme) {
    const effectif = await effectifClasse({ classeId: id });
    throw erreur('CLASSE_DEMO_A_CONFIRMER', `la classe « ${existante.nom} » (${effectif} élève${effectif > 1 ? 's' : ''}) sera effacée définitivement avec ses notes, ses résultats, ses classements et ses archives. Cette action est irréversible.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId: id, effectif },
    });
  }
  const resume = await purgerClasseDemonstration({ classeId: id });
  evenements.emettre('classe:supprimee', { id, anneeId: existante.anneeId });
  return resume;
}

/** « 3 élèves », « 24 notes »… : ce qui disparaît avec la classe (pour l'avertissement). */
function listeContenu(r) {
  const pl = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
  const lignes = [pl(r.eleves, 'élève')];
  if (r.notes) lignes.push(pl(r.notes, 'note'));
  if (r.resultats || r.classements) lignes.push('les moyennes et les classements calculés');
  if (r.archives) lignes.push(`${pl(r.archives, 'archive')} de bulletins`);
  return lignes;
}

/**
 * SUPPRESSION DÉFINITIVE d'une classe (démonstration ou non) avec ses élèves, notes, moyennes, classements, archives de bulletins
 * et leurs traces (journal, synchronisation) : l'application revient comme si cette classe n'avait jamais été enregistrée.
 * Sans confirme: true, lève CLASSE_A_CONFIRMER avec le détail (details.contenu = liste de ce qui sera effacé) : l'écran conseille
 * alors de sauvegarder ou d'archiver d'abord, mais laisse supprimer quand même.
 */
export async function supprimerClasse({ id, confirme = false }) {
  const existante = await lire({ store: 'classes', id });
  await preparerEcriture(existante.etablissementId);
  if (!confirme) {
    const resume = await resumeClasse({ classeId: id });
    const contenu = listeContenu(resume);
    throw erreur('CLASSE_A_CONFIRMER', `la classe « ${existante.nom} » sera effacée définitivement (${contenu.join(', ')}). Cette action est irréversible.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId: id, nom: existante.nom, effectif: resume.eleves, contenu, resume },
    });
  }
  const resume = await purgerClasse({ classeId: id, forcer: true });
  evenements.emettre('classe:supprimee', { id, anneeId: existante.anneeId });
  return resume;
}

/** SUPPRESSION DÉFINITIVE d'une année et de toutes ses classes (archives comprises). Confirmation obligatoire (ANNEE_A_CONFIRMER). */
export async function supprimerAnnee({ id, confirme = false }) {
  const existante = await lire({ store: 'annees', id });
  await preparerEcriture(existante.etablissementId);
  if (!confirme) {
    const classes = await lister({ store: 'classes', index: 'anneeId', valeur: id });
    let eleves = 0;
    for (const c of classes) eleves += (await lister({ store: 'eleves', index: 'classeId', valeur: c.id })).length;
    throw erreur('ANNEE_A_CONFIRMER', `l'année « ${existante.libelle} » (${classes.length} classe${classes.length > 1 ? 's' : ''}, ${eleves} élève${eleves > 1 ? 's' : ''}) sera effacée définitivement avec toutes ses notes et ses archives. Cette action est irréversible.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { anneeId: id, nom: existante.libelle, classes: classes.length, eleves, contenu: [`${classes.length} classe${classes.length > 1 ? 's' : ''}`, `${eleves} élève${eleves > 1 ? 's' : ''}`, 'toutes les notes, moyennes, classements et archives de cette année'] },
    });
  }
  const resume = await purgerAnnee({ anneeId: id, forcer: true });
  if ((await lireParametre(cleAnneeCourante(existante.etablissementId), null)) === id) await ecrireParametre(cleAnneeCourante(existante.etablissementId), null);
  evenements.emettre('annee:supprimee', { id });
  return resume;
}

/** Modifie nom, niveau, seuil de réussite ou barème par défaut. L'année et l'établissement d'une classe ne changent jamais. */
export async function modifierClasse({ id, donnees = {} }) {
  const existante = await lire({ store: 'classes', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  if (existante.archive) throw refuserArchive('cette classe');
  const objet = { id };
  if ('degre' in donnees || 'section' in donnees) {
    const niveauVoulu = estNiveau(donnees.niveau) ? donnees.niveau : niveauDeClasse(existante);
    const degre = nettoyer(donnees.degre);
    if (degre && (!estNiveau(niveauVoulu) || !NIVEAUX[niveauVoulu].classes.includes(degre))) {
      throw erreur('CLASSE_HORS_NIVEAU', `« ${degre} » n'est pas une classe du niveau choisi. Choisissez la classe dans la liste.`, { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] } });
    }
    if (degre) donnees = { ...donnees, nom: composerNomClasse(degre, donnees.section) };
  }
  if ('nom' in donnees) {
    objet.nom = exigerNom(donnees.nom, 'nom de la classe');
    await verifierDoublon({ anneeId: existante.anneeId, nom: objet.nom, ignorerId: id });
  }
  if ('niveau' in donnees) objet.niveau = estNiveau(donnees.niveau) ? donnees.niveau : nettoyer(donnees.niveau);
  if ('seuilReussite' in donnees) objet.seuilReussite = validerSeuil(donnees.seuilReussite);
  if ('baremeDefautId' in donnees) objet.baremeDefautId = await validerBareme(donnees.baremeDefautId, existante.etablissementId);
  const resultat = await ecrire({ store: 'classes', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('classe:modifiee', { id });
  return resultat;
}

/**
 * Archive une classe. Si elle contient encore des élèves : avertissement CLASSE_NON_VIDE ;
 * l'écran demande confirmation puis rappelle avec confirme: true. Aucun élève n'est supprimé.
 */
export async function archiverClasse({ id, confirme = false }) {
  const existante = await lire({ store: 'classes', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  if (existante.archive) return existante;
  const effectif = await effectifClasse({ classeId: id });
  if (effectif > 0 && !confirme) {
    throw erreur(
      'CLASSE_NON_VIDE',
      `cette classe contient encore ${effectif} élève${effectif > 1 ? 's' : ''}. L'archiver ne supprime aucun élève. Confirmez pour continuer.`,
      { titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { effectif, classeId: id } },
    );
  }
  const resultat = await ecrire({ store: 'classes', objet: { id, archive: true }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('classe:archivee', { id, anneeId: existante.anneeId });
  return resultat;
}

/** Classes d'UNE année, triées par niveau puis nom (les archivées seulement si inclureArchivees). */
export async function listerClasses({ anneeId, inclureArchivees = false }) {
  const liste = await lister({ store: 'classes', index: 'anneeId', valeur: anneeId });
  return trierClasses(inclureArchivees ? liste : liste.filter((c) => !c.archive));
}

/** Nombre d'élèves actifs de la classe (hors supprimés et archivés). Lecture seule du registre des élèves. */
export async function effectifClasse({ classeId }) {
  await lire({ store: 'classes', id: classeId });
  const eleves = await lister({ store: 'eleves', index: 'classeId', valeur: classeId });
  return eleves.filter((e) => e.statut !== 'archive').length;
}

// ------------------------------------------------------------------ enseignants

async function enseignantValide({ classeId, utilisateurId, etab }) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (classe.archive) throw refuserArchive('cette classe');
  if (etab.mode !== MODE_ETABLISSEMENT.ETABLISSEMENT) {
    throw erreur('ACCES_REFUSE', "le mode enseignant individuel n'utilise pas de comptes : il n'y a personne à affecter.", { titre: TITRES.ACCES, module: MODULE });
  }
  const u = await lire({ store: 'utilisateurs', id: utilisateurId });
  if (u.etablissementId !== etab.id || u.actif === false) throw refuserAutreEtablissement();
  if (u.role !== ROLES.ENSEIGNANT && u.role !== ROLES.ADMIN) {
    throw erreur('ROLE_INVALIDE', `« ${u.nom} » a le rôle « ${u.role} » : seuls un enseignant ou un administrateur peuvent être affectés à une classe.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { role: u.role },
    });
  }
  return classe;
}

/** Affecte un enseignant à une classe (sans effet si c'est déjà fait). */
export async function affecterEnseignant({ classeId, utilisateurId }) {
  const { etab, acteurId } = await preparerEcriture();
  await enseignantValide({ classeId, utilisateurId, etab });
  const deja = (await lister({ store: 'classes_enseignants', index: 'classeId', valeur: classeId })).find((l) => l.utilisateurId === utilisateurId);
  if (deja) return deja;
  const lien = await ecrire({ store: 'classes_enseignants', objet: { classeId, utilisateurId }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('enseignant:affecte', { classeId, utilisateurId });
  return lien;
}

export async function retirerEnseignant({ classeId, utilisateurId }) {
  const { acteurId } = await preparerEcriture();
  const lien = (await lister({ store: 'classes_enseignants', index: 'classeId', valeur: classeId })).find((l) => l.utilisateurId === utilisateurId);
  if (!lien) return null; // déjà retiré : ce n'est pas une erreur
  await supprimerLogique({ store: 'classes_enseignants', id: lien.id, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('enseignant:retire', { classeId, utilisateurId });
  return lien;
}

/** Comptes actifs affectés à la classe. */
export async function listerEnseignants({ classeId }) {
  const liens = await lister({ store: 'classes_enseignants', index: 'classeId', valeur: classeId });
  const comptes = await Promise.all(liens.map((l) => lireOuNull('utilisateurs', l.utilisateurId)));
  return comptes.filter((u) => u && u.actif !== false);
}

/** Classes (non archivées) d'un enseignant, éventuellement pour une seule année. */
export async function listerClassesEnseignant({ utilisateurId, anneeId }) {
  const liens = await lister({ store: 'classes_enseignants', index: 'utilisateurId', valeur: utilisateurId });
  const classes = await Promise.all(liens.map((l) => lireOuNull('classes', l.classeId)));
  return trierClasses(classes.filter((c) => c && !c.archive && (!anneeId || c.anneeId === anneeId)));
}

// ------------------------------------------------------------------ transfert d'élèves

let executeurTransfert = null;

/**
 * Le Module 4 (propriétaire des élèves) appelle cette fonction dans son installer pour fournir le code qui
 * déplace réellement les élèves : fonction({ eleveIds, classeCibleId, anneeId, utilisateurId }) qui met à jour
 * classeId, anneeId et ordre, EN UNE SEULE TRANSACTION (tout ou rien).
 */
export function definirExecuteurTransfert(fonction) {
  executeurTransfert = typeof fonction === 'function' ? fonction : null;
}

/**
 * Transfère des élèves vers une autre classe. M3 contrôle tout (classes, établissement, archives) ;
 * l'écriture est faite par le Module 4. Renvoie { transferes, ignores, classeCibleId }.
 */
export async function transfererEleves({ eleveIds, classeCibleId }) {
  const cible = await lire({ store: 'classes', id: classeCibleId });
  const { etab, acteurId } = await preparerEcriture(cible.etablissementId);
  if (cible.archive) throw refuserArchive('la classe de destination');
  const ids = [...new Set(Array.isArray(eleveIds) ? eleveIds : [])];
  if (ids.length === 0) {
    throw erreur('AUCUN_ELEVE', 'aucun élève n\'est sélectionné. Choisissez au moins un élève à transférer.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['élèves'] } });
  }
  const eleves = await Promise.all(ids.map((id) => lire({ store: 'eleves', id })));
  if (eleves.some((e) => e.etablissementId !== etab.id)) throw refuserAutreEtablissement();
  const aTransferer = eleves.filter((e) => e.classeId !== classeCibleId);
  const ignores = eleves.length - aTransferer.length;
  if (aTransferer.length === 0) return { transferes: 0, ignores, classeCibleId };
  if (!executeurTransfert) {
    throw erreur('TRANSFERT_INDISPONIBLE', 'le transfert d\'élèves sera disponible avec le module « Élèves », qui n\'est pas encore installé.', { titre: TITRES.SYSTEME, module: MODULE });
  }
  const depuis = [...new Set(aTransferer.map((e) => e.classeId))];
  await executeurTransfert({ eleveIds: aTransferer.map((e) => e.id), classeCibleId, anneeId: cible.anneeId, utilisateurId: acteurId });
  evenements.emettre('eleves:transferes', { classeCibleId, eleveIds: aTransferer.map((e) => e.id), depuis });
  return { transferes: aTransferer.length, ignores, classeCibleId };
}

/** Appelé par le noyau au démarrage : branche les écrans « Années scolaires » et « Classes ». */
export async function installer({ enregistrerVue }) {
  enregistrerVue('annees', vueAnnees);
  enregistrerVue('classes', vueClasses);
}
