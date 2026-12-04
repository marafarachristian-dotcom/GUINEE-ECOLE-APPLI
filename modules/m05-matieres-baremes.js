// modules/m05-matieres-baremes.js — MODULE 5 : matières, barèmes et coefficients.
// Seul ce module écrit dans « baremes », « matieres », « matieres_classes » et « conversions_bareme ».
// Règles : ce fichier ne lit JAMAIS le registre des notes (propriétaire : Module 7). Pour savoir si une matière a des
// notes, ou pour convertir des notes, il passe par un « service » que le Module 7 enregistre (definirServiceNotes).
// Une note manquante n'est jamais un zéro : validerNote refuse une valeur vide, elle ne la transforme jamais en 0.

import {
  lire, lister, ecrire, ecrireDans, transaction, supprimerLogique, erreur, TITRES, evenements, maintenant,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { modifierClasse, definirFournisseurBareme, completerReglagesClasse } from './m03-annees-classes.js';
import { NIVEAUX, niveauDeClasse } from '../core/niveaux.js';
import { vueMatieres, vueBaremes } from '../views/m05-matieres-baremes.view.js';

const MODULE = 'M5';

export const TYPE_BAREME = Object.freeze({
  SUR_10: 'sur10',
  SUR_20: 'sur20',
  SUR_100: 'sur100',
  PERSONNALISE: 'personnalise',
});

/** Les trois barèmes proposés dans chaque établissement (cahier des charges, section 6). */
export const BAREMES_STANDARDS = Object.freeze([
  Object.freeze({ nom: 'Sur 10', maximum: 10, type: TYPE_BAREME.SUR_10 }),
  Object.freeze({ nom: 'Sur 20', maximum: 20, type: TYPE_BAREME.SUR_20 }),
  Object.freeze({ nom: 'Sur 100', maximum: 100, type: TYPE_BAREME.SUR_100 }),
]);

/** Barème par défaut selon le type d'école de l'établissement (Module 2) : primaire sur 10, collège et lycée sur 20. */
export const MAXIMUM_PAR_TYPE_ECOLE = Object.freeze({ primaire: 10, college: 20, lycee: 20 });

const MAXIMUM_PERSONNALISE = 1000;

// ------------------------------------------------------------------ outils internes

const nettoyer = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '');
/** Pour comparer des noms : sans accents ni majuscules. « Mathématiques » = « mathematiques ». */
const normaliser = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const trierParNom = (liste) => [...liste].sort((a, b) => String(a.nom).localeCompare(String(b.nom), 'fr', { numeric: true, sensitivity: 'base' }));
const arrondir2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

/** Affiche un nombre à la française : 12.5 → « 12,5 » ; 15 → « 15 ». */
export function formaterNombre(n) {
  return String(arrondir2(Number(n))).replace('.', ',');
}

/** « 8/10 » : une note avec son barème. */
export const formaterNote = (valeur, maximum) => `${formaterNombre(valeur)}/${formaterNombre(maximum)}`;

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

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

/** L'écriture n'est possible que dans l'établissement de travail (isolation) et avec le droit « gerer_matieres ». */
async function preparerEcriture(etablissementId) {
  const etab = await etablissementCourant();
  if (etablissementId && etablissementId !== etab.id) throw refuserAutreEtablissement();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.GERER_MATIERES });
  await assurerBaremesStandards({ etablissementId: etab.id });
  return { etab, acteurId: u ? u.id : null };
}

async function classeDeTravail(classeId, etab, { modifiable = true } = {}) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (modifiable && classe.archive) {
    throw erreur('ELEMENT_ARCHIVE', 'cette classe est archivée et ne peut plus être modifiée. Les archives sont protégées.', { titre: TITRES.PROTEGE, module: MODULE });
  }
  return classe;
}

async function matiereDeTravail(matiereId, etab) {
  const matiere = await lire({ store: 'matieres', id: matiereId });
  if (matiere.etablissementId !== etab.id) throw refuserAutreEtablissement();
  return matiere;
}

async function baremeDeTravail(baremeId, etab) {
  const bareme = await lire({ store: 'baremes', id: baremeId });
  if (bareme.etablissementId !== etab.id) throw refuserAutreEtablissement();
  return bareme;
}

/** Barème facultatif : null / vide = « aucun » (la matière suit alors le barème de la classe). */
async function baremeFacultatif(baremeId, etab) {
  if (baremeId === undefined || baremeId === null || baremeId === '') return null;
  return (await baremeDeTravail(baremeId, etab)).id;
}

// ------------------------------------------------------------------ service des notes (branché par le Module 7)

let serviceNotes = { compterNotes: null, listerNotes: null, appliquerConversion: null };

/**
 * Le Module 7 enregistre ici trois fonctions (toutes facultatives) :
 *  - compterNotes({ classeId, matiereId })  → nombre de notes saisies ;
 *  - listerNotes({ classeId, matiereId })   → [{ noteId, valeur, evaluationId?, eleveId? }] (notes chiffrées uniquement :
 *                                              jamais les notes manquantes, absentes ou dispensées) ;
 *  - appliquerConversion({ tx, conversionId, classeId, matiereId, ancienMaximum, nouveauMaximum, facteur, lignes })
 *      → remplace les notes dans la transaction `tx` fournie (ecrireDans(tx, { store: 'notes', module: 'M7', … })),
 *        garde la valeur d'origine, et refuse (erreur) si une note a changé depuis listerNotes.
 * Sans service, le Module 5 considère qu'aucune note n'existe (cas avant l'installation du Module 7).
 */
export function definirServiceNotes(service) {
  const s = service || {};
  serviceNotes = {
    compterNotes: typeof s.compterNotes === 'function' ? s.compterNotes : null,
    listerNotes: typeof s.listerNotes === 'function' ? s.listerNotes : null,
    appliquerConversion: typeof s.appliquerConversion === 'function' ? s.appliquerConversion : null,
  };
}

async function nombreNotes({ classeId, matiereId }) {
  if (serviceNotes.compterNotes) return Number(await serviceNotes.compterNotes({ classeId, matiereId })) || 0;
  if (serviceNotes.listerNotes) return (await serviceNotes.listerNotes({ classeId, matiereId })).length;
  return 0;
}

// ------------------------------------------------------------------ barèmes

const verrousBaremes = new Map();

/**
 * Crée « Sur 10 », « Sur 20 » et « Sur 100 » dans l'établissement s'ils n'existent pas encore. Sans danger si on
 * l'appelle plusieurs fois (aucun doublon). Renvoie tous les barèmes de l'établissement.
 */
export function assurerBaremesStandards({ etablissementId }) {
  const precedent = verrousBaremes.get(etablissementId) || Promise.resolve();
  const suite = precedent.catch(() => {}).then(async () => {
    await lire({ store: 'etablissements', id: etablissementId });
    const existants = await lister({ store: 'baremes', index: 'etablissementId', valeur: etablissementId });
    for (const std of BAREMES_STANDARDS) {
      if (existants.some((b) => b.standard && b.maximum === std.maximum)) continue;
      await ecrire({ store: 'baremes', module: MODULE, objet: { etablissementId, nom: std.nom, maximum: std.maximum, type: std.type, standard: true } });
    }
    return trierBaremes(await lister({ store: 'baremes', index: 'etablissementId', valeur: etablissementId }));
  });
  verrousBaremes.set(etablissementId, suite);
  return suite;
}

const trierBaremes = (liste) => [...liste].sort((a, b) => a.maximum - b.maximum || String(a.nom).localeCompare(String(b.nom), 'fr'));

/** Barèmes de l'établissement (les trois standards sont créés au besoin), du plus petit au plus grand maximum. */
export function listerBaremes({ etablissementId }) {
  return assurerBaremesStandards({ etablissementId });
}

function validerMaximum(valeur) {
  const n = typeof valeur === 'string' ? Number(valeur.trim().replace(',', '.')) : valeur;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > MAXIMUM_PERSONNALISE) {
    throw erreur('BAREME_INVALIDE', `le maximum du barème doit être un nombre supérieur à 0 et au plus ${MAXIMUM_PERSONNALISE} (exemple : 10, 20 ou 15,5).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['maximum'] },
    });
  }
  return n;
}

async function verifierNomBareme({ etablissementId, nom, ignorerId }) {
  const cle = normaliser(nom);
  const existe = (await lister({ store: 'baremes', index: 'etablissementId', valeur: etablissementId }))
    .some((b) => b.id !== ignorerId && normaliser(b.nom) === cle);
  if (existe) {
    throw erreur('BAREME_DOUBLON', `un barème nommé « ${nom} » existe déjà. Choisissez un autre nom.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] },
    });
  }
}

/** Où ce barème est-il utilisé ? { matieres, associations, classes, total }. Un barème utilisé ne peut ni changer de maximum ni être supprimé. */
export async function usageBareme({ baremeId }) {
  const bareme = await lire({ store: 'baremes', id: baremeId });
  const [matieres, classes, associations] = await Promise.all([
    lister({ store: 'matieres', index: 'etablissementId', valeur: bareme.etablissementId }),
    lister({ store: 'classes', index: 'etablissementId', valeur: bareme.etablissementId }),
    lister({ store: 'matieres_classes' }),
  ]);
  const nbMatieres = matieres.filter((m) => m.baremeId === baremeId).length;
  const nbClasses = classes.filter((c) => c.baremeDefautId === baremeId).length;
  const nbAssociations = associations.filter((a) => a.baremeId === baremeId).length;
  return { matieres: nbMatieres, associations: nbAssociations, classes: nbClasses, total: nbMatieres + nbAssociations + nbClasses };
}

/** Crée un barème personnalisé. donnees : { nom, maximum }. */
export async function creerBareme(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture(donnees.etablissementId);
  const nom = exigerNom(donnees.nom, 'nom du barème');
  const maximum = validerMaximum(donnees.maximum);
  await verifierNomBareme({ etablissementId: etab.id, nom });
  const bareme = await ecrire({
    store: 'baremes', module: MODULE, utilisateurId: acteurId,
    objet: { etablissementId: etab.id, nom, maximum, type: TYPE_BAREME.PERSONNALISE, standard: false },
  });
  evenements.emettre('bareme:cree', { id: bareme.id });
  return bareme;
}

/**
 * Modifie le nom d'un barème personnalisé, ou son maximum tant qu'il n'est utilisé nulle part.
 * Les barèmes standard ne changent pas. Pour passer une matière d'un barème à un autre : convertirBareme.
 */
export async function modifierBareme({ id, donnees = {} }) {
  const existant = await lire({ store: 'baremes', id });
  const { acteurId } = await preparerEcriture(existant.etablissementId);
  if (existant.standard) {
    throw erreur('BAREME_STANDARD', `le barème « ${existant.nom} » est un barème standard : il ne peut pas être modifié. Créez un barème personnalisé si besoin.`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { id },
    });
  }
  const objet = { id };
  if ('nom' in donnees) {
    objet.nom = exigerNom(donnees.nom, 'nom du barème');
    await verifierNomBareme({ etablissementId: existant.etablissementId, nom: objet.nom, ignorerId: id });
  }
  if ('maximum' in donnees) {
    objet.maximum = validerMaximum(donnees.maximum);
    if (objet.maximum !== existant.maximum && (await usageBareme({ baremeId: id })).total > 0) {
      throw erreur('BAREME_UTILISE', `le barème « ${existant.nom} » est utilisé : changer son maximum fausserait les notes déjà saisies. Créez un nouveau barème puis convertissez la matière.`, {
        titre: TITRES.PROTEGE, module: MODULE, details: { id },
      });
    }
  }
  const resultat = await ecrire({ store: 'baremes', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('bareme:modifie', { id });
  return resultat;
}

/** Supprime (logiquement) un barème personnalisé qui n'est utilisé nulle part. L'écran demande confirmation avant. */
export async function supprimerBareme({ id }) {
  const existant = await lire({ store: 'baremes', id });
  const { acteurId } = await preparerEcriture(existant.etablissementId);
  if (existant.standard) {
    throw erreur('BAREME_STANDARD', `le barème « ${existant.nom} » est un barème standard : il ne peut pas être supprimé.`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { id },
    });
  }
  if ((await usageBareme({ baremeId: id })).total > 0) {
    throw erreur('BAREME_UTILISE', `le barème « ${existant.nom} » est encore utilisé par des matières ou des classes. Changez-les d'abord.`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { id },
    });
  }
  const resultat = await supprimerLogique({ store: 'baremes', id, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('bareme:supprime', { id });
  return resultat;
}

// ------------------------------------------------------------------ validation des notes (cahier des charges, section 6)

function lireNombre(valeur) {
  if (valeur === null || valeur === undefined || (typeof valeur === 'string' && valeur.trim() === '')) {
    throw erreur('NOTE_VIDE', "aucune note n'a été saisie. Une note manquante n'est jamais comptée comme zéro : saisissez la note, ou indiquez absent ou dispensé.", {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['note'] },
    });
  }
  let n = NaN;
  if (typeof valeur === 'number') n = valeur;
  else if (typeof valeur === 'string' && /^-?\d+([.,]\d+)?$/.test(valeur.trim())) n = Number(valeur.trim().replace(',', '.'));
  if (!Number.isFinite(n)) {
    throw erreur('NOTE_NON_NUMERIQUE', `la valeur « ${String(valeur)} » n'est pas un nombre. Saisissez une note en chiffres (exemple : 14 ou 12,5).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['note'], valeur },
    });
  }
  return n === 0 ? 0 : n; // « -0 » devient 0
}

/**
 * Contrôle une note par rapport à un maximum. Renvoie la note (nombre).
 * Acceptées : 0, les décimales (« 12,5 » ou « 12.5 ») et le maximum lui-même. Refusées : vide, texte, négative, supérieure au maximum.
 */
export function validerNote({ valeur, maximum }) {
  if (typeof maximum !== 'number' || !Number.isFinite(maximum) || maximum <= 0) {
    throw erreur('BAREME_INVALIDE', "le barème de cette note n'est pas valide : impossible de la contrôler.", { titre: TITRES.CONFIG, module: MODULE, details: { maximum } });
  }
  const n = lireNombre(valeur);
  if (n < 0) {
    throw erreur('NOTE_NEGATIVE', `la note ${formaterNombre(n)} est négative. Une note ne peut pas être inférieure à zéro. Veuillez vérifier cette note.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['note'], valeur: n, maximum },
    });
  }
  if (n > maximum) {
    throw erreur('NOTE_SUPERIEURE_MAX', `la note ${formaterNombre(n)} est supérieure au maximum autorisé de ${formaterNombre(maximum)}/${formaterNombre(maximum)}. Veuillez vérifier cette note.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['note'], valeur: n, maximum },
    });
  }
  return n;
}

/** Comme validerNote, avec le barème réellement applicable à la matière dans la classe. */
export async function validerNoteMatiere({ valeur, classeId, matiereId }) {
  const bareme = await baremeEffectif({ classeId, matiereId });
  return validerNote({ valeur, maximum: bareme.maximum });
}

// ------------------------------------------------------------------ matières (catalogue de l'établissement)

function validerCoefficient(valeur, { obligatoire = true } = {}) {
  if (valeur === undefined || valeur === null || valeur === '') {
    if (!obligatoire) return null;
    throw erreur('COEFFICIENT_INVALIDE', 'le coefficient est obligatoire. Saisissez un nombre strictement positif (exemple : 4 ou 1,5).', {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['coefficient'] },
    });
  }
  const n = typeof valeur === 'string' && /^\d+([.,]\d+)?$/.test(valeur.trim()) ? Number(valeur.trim().replace(',', '.')) : valeur;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
    throw erreur('COEFFICIENT_INVALIDE', `le coefficient « ${String(valeur)} » n'est pas valide. Le coefficient doit être un nombre strictement positif (exemple : 4 ou 1,5).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['coefficient'], valeur },
    });
  }
  return n;
}

/** Clé de comparaison : « Maths. », « maths » et « MATHS » sont la même matière. */
const cleMatiere = (s) => normaliser(s).replace(/[^a-z0-9]+/g, ' ').trim();

async function verifierNomMatiere({ etablissementId, nom, ignorerId }) {
  const cle = cleMatiere(nom);
  const existe = (await lister({ store: 'matieres', index: 'etablissementId', valeur: etablissementId }))
    .some((m) => m.id !== ignorerId && cleMatiere(m.nom) === cle);
  if (existe) {
    throw erreur('MATIERE_DOUBLON', `une matière nommée « ${nom} » existe déjà dans cet établissement. Choisissez un autre nom.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] },
    });
  }
}

/** Associations (matière ↔ classe) d'une matière, dans toutes les classes. */
async function associationsDeMatiere(matiereId) {
  return (await lister({ store: 'matieres_classes' })).filter((a) => a.matiereId === matiereId);
}

/** Nombre de notes d'une matière, toutes classes confondues (0 tant que le Module 7 n'est pas installé). */
export async function usageMatiere({ matiereId }) {
  let total = 0;
  for (const a of await associationsDeMatiere(matiereId)) total += await nombreNotes({ classeId: a.classeId, matiereId });
  return total;
}

/** Crée une matière. donnees : { nom, coefficientDefaut?, baremeId? }. Le nom est unique dans l'établissement. */
let fileMatieres = Promise.resolve();
export function creerMatiere(donnees = {}) {
  // Une création à la fois : un double appui sur « Ajouter » ne crée jamais deux fois la même matière.
  const suite = fileMatieres.catch(() => {}).then(() => creerMatiereInterne(donnees));
  fileMatieres = suite;
  return suite;
}

async function creerMatiereInterne(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture(donnees.etablissementId);
  const nom = exigerNom(donnees.nom, 'nom de la matière');
  const coefficientDefaut = validerCoefficient(donnees.coefficientDefaut, { obligatoire: false });
  const baremeId = await baremeFacultatif(donnees.baremeId, etab);
  await verifierNomMatiere({ etablissementId: etab.id, nom });
  const matiere = await ecrire({
    store: 'matieres', module: MODULE, utilisateurId: acteurId,
    objet: { etablissementId: etab.id, nom, coefficientDefaut, baremeId },
  });
  evenements.emettre('matiere:creee', { id: matiere.id });
  return matiere;
}

/** Identifiant du barème applicable à une association : celui de l'association, sinon de la matière, sinon de la classe. */
const idBaremeEffectif = (assoc, matiere, classe) => assoc.baremeId ?? matiere.baremeId ?? classe.baremeDefautId ?? null;

/**
 * Refuse un changement de barème qui modifierait le maximum d'une matière ayant déjà des notes (les notes
 * deviendraient fausses). La seule voie sûre est alors convertirBareme.
 * changements : [{ classeId, matiereId, avant, apres }] (identifiants de barème, ou null).
 */
async function exigerSansNotesSiMaximumChange(changements) {
  const maxima = new Map();
  const maximumDe = async (id) => {
    if (!id) return null;
    if (!maxima.has(id)) maxima.set(id, (await lire({ store: 'baremes', id })).maximum);
    return maxima.get(id);
  };
  for (const c of changements) {
    if ((await maximumDe(c.avant)) === (await maximumDe(c.apres))) continue;
    const n = await nombreNotes({ classeId: c.classeId, matiereId: c.matiereId });
    if (n > 0) {
      throw erreur('BAREME_VERROUILLE', `cette matière possède déjà ${n} note${n > 1 ? 's' : ''} : changer son barème sans conversion les rendrait fausses. Utilisez la conversion proportionnelle (elle conserve les notes d'origine).`, {
        titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId: c.classeId, matiereId: c.matiereId, nombreNotes: n },
      });
    }
  }
}

/** Modifie le nom, le coefficient par défaut (pour les prochaines classes) ou le barème de la matière. */
export async function modifierMatiere({ id, donnees = {} }) {
  const existante = await lire({ store: 'matieres', id });
  const { etab, acteurId } = await preparerEcriture(existante.etablissementId);
  const objet = { id };
  if ('nom' in donnees) {
    objet.nom = exigerNom(donnees.nom, 'nom de la matière');
    await verifierNomMatiere({ etablissementId: etab.id, nom: objet.nom, ignorerId: id });
  }
  if ('coefficientDefaut' in donnees) objet.coefficientDefaut = validerCoefficient(donnees.coefficientDefaut, { obligatoire: false });
  if ('baremeId' in donnees) {
    objet.baremeId = await baremeFacultatif(donnees.baremeId, etab);
    const dependantes = (await associationsDeMatiere(id)).filter((a) => !a.baremeId);
    const changements = [];
    for (const a of dependantes) {
      const classe = await lire({ store: 'classes', id: a.classeId });
      changements.push({ classeId: a.classeId, matiereId: id, avant: idBaremeEffectif(a, existante, classe), apres: objet.baremeId ?? classe.baremeDefautId ?? null });
    }
    await exigerSansNotesSiMaximumChange(changements);
  }
  const resultat = await ecrire({ store: 'matieres', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('matiere:modifiee', { id });
  return resultat;
}

/**
 * Supprime (logiquement) une matière et ses associations aux classes, en une seule opération.
 * Si elle a des notes : avertissement MATIERE_AVEC_NOTES ; l'écran demande confirmation puis rappelle avec confirme: true.
 * Les notes et les archives de résultats ne sont jamais touchées.
 */
export async function supprimerMatiere({ id, confirme = false }) {
  const existante = await lire({ store: 'matieres', id });
  const { acteurId } = await preparerEcriture(existante.etablissementId);
  const nb = await usageMatiere({ matiereId: id });
  if (nb > 0 && !confirme) {
    throw erreur('MATIERE_AVEC_NOTES', `la matière « ${existante.nom} » possède déjà ${nb} note${nb > 1 ? 's' : ''}. La supprimer la retire des classes mais conserve les notes et les archives de résultats. Confirmez pour continuer.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { matiereId: id, nombreNotes: nb },
    });
  }
  const associations = await associationsDeMatiere(id);
  await transaction(['matieres', 'matieres_classes', 'journal'], async (tx) => {
    const date = maintenant();
    for (const a of associations) await ecrireDans(tx, { store: 'matieres_classes', module: MODULE, utilisateurId: acteurId, objet: { id: a.id, supprimeLe: date } });
    await ecrireDans(tx, { store: 'matieres', module: MODULE, utilisateurId: acteurId, objet: { id, supprimeLe: date } });
  });
  evenements.emettre('matiere:supprimee', { id, classeIds: associations.map((a) => a.classeId) });
  return { ...existante, supprimeLe: true };
}

/** Matières de l'établissement, triées par nom. */
export async function listerMatieres({ etablissementId }) {
  return trierParNom(await lister({ store: 'matieres', index: 'etablissementId', valeur: etablissementId }));
}

// ------------------------------------------------------------------ matières d'une classe (coefficient et barème)

async function trouverAssociation(classeId, matiereId) {
  const liste = await lister({ store: 'matieres_classes', index: 'classeId_matiereId', valeur: [classeId, matiereId] });
  return liste[0] || null;
}

async function exigerAssociation(classeId, matiereId) {
  const a = await trouverAssociation(classeId, matiereId);
  if (!a) {
    throw erreur('MATIERE_NON_ASSOCIEE', "cette matière n'est pas enseignée dans cette classe. Associez-la d'abord à la classe.", {
      titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereId },
    });
  }
  return a;
}

/**
 * Associe une matière à une classe avec son coefficient. donnees : { classeId, matiereId, coefficient?, baremeId? }.
 * Sans coefficient, celui par défaut de la matière est utilisé ; sans aucun des deux : 1.
 * Sans baremeId, la matière suit son barème propre, sinon celui de la classe.
 */
export async function associerMatiere(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(donnees.classeId, etab);
  const matiere = await matiereDeTravail(donnees.matiereId, etab);
  if (await trouverAssociation(classe.id, matiere.id)) {
    throw erreur('MATIERE_DEJA_ASSOCIEE', `la matière « ${matiere.nom} » est déjà associée à cette classe.`, { titre: TITRES.SAISIE, module: MODULE, details: { classeId: classe.id, matiereId: matiere.id } });
  }
  const vide = (v) => v === undefined || v === null || v === '';
  const coefficient = validerCoefficient(!vide(donnees.coefficient) ? donnees.coefficient : (!vide(matiere.coefficientDefaut) ? matiere.coefficientDefaut : 1)); // sans coefficient : 1
  const baremeId = await baremeFacultatif(donnees.baremeId, etab);
  const assoc = await ecrire({
    store: 'matieres_classes', module: MODULE, utilisateurId: acteurId,
    objet: { etablissementId: etab.id, classeId: classe.id, matiereId: matiere.id, coefficient, baremeId },
  });
  evenements.emettre('matiere:associee', { classeId: classe.id, matiereId: matiere.id });
  return assoc;
}

/**
 * Change le coefficient d'une matière dans une classe. Si la matière a déjà des notes : avertissement
 * COEFFICIENT_AVEC_RESULTATS ; l'écran confirme puis rappelle avec confirme: true. Les archives restent intactes.
 */
export async function modifierCoefficient({ classeId, matiereId, coefficient, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  await classeDeTravail(classeId, etab);
  await matiereDeTravail(matiereId, etab);
  const assoc = await exigerAssociation(classeId, matiereId);
  const nouveau = validerCoefficient(coefficient);
  if (nouveau === assoc.coefficient) return assoc;
  const nb = await nombreNotes({ classeId, matiereId });
  if (nb > 0 && !confirme) {
    throw erreur('COEFFICIENT_AVEC_RESULTATS', `cette matière possède déjà ${nb} note${nb > 1 ? 's' : ''} dans cette classe. Changer le coefficient modifiera les calculs à venir ; les résultats déjà archivés restent intacts. Confirmez pour continuer.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId, matiereId, nombreNotes: nb, ancien: assoc.coefficient, nouveau },
    });
  }
  const resultat = await ecrire({ store: 'matieres_classes', objet: { id: assoc.id, coefficient: nouveau }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('coefficient:modifie', { classeId, matiereId, ancien: assoc.coefficient, nouveau });
  return resultat;
}

/**
 * Choisit le barème propre d'une matière dans une classe (baremeId = null : retour au barème de la matière ou de la classe).
 * Refusé (BAREME_VERROUILLE) si la matière a des notes et que le maximum changerait : utiliser convertirBareme.
 */
export async function changerBaremeMatiere({ classeId, matiereId, baremeId }) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(classeId, etab);
  const matiere = await matiereDeTravail(matiereId, etab);
  const assoc = await exigerAssociation(classeId, matiereId);
  const nouveau = await baremeFacultatif(baremeId, etab);
  const apres = nouveau ?? matiere.baremeId ?? classe.baremeDefautId ?? null;
  await exigerSansNotesSiMaximumChange([{ classeId, matiereId, avant: idBaremeEffectif(assoc, matiere, classe), apres }]);
  const resultat = await ecrire({ store: 'matieres_classes', objet: { id: assoc.id, baremeId: nouveau }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('matiere:modifiee', { id: matiereId, classeId });
  return resultat;
}

/**
 * Choisit le barème par défaut d'une classe (pour les matières sans barème propre). baremeId = null : aucun.
 * Même garde-fou que changerBaremeMatiere pour les matières qui ont déjà des notes.
 */
export async function definirBaremeClasse({ classeId, baremeId }) {
  const { etab } = await preparerEcriture();
  const classe = await classeDeTravail(classeId, etab);
  const nouveau = await baremeFacultatif(baremeId, etab);
  const changements = [];
  for (const a of (await lister({ store: 'matieres_classes', index: 'classeId', valeur: classeId }))) {
    const matiere = await lire({ store: 'matieres', id: a.matiereId });
    if (a.baremeId || matiere.baremeId) continue; // cette matière a son propre barème : elle ne dépend pas de la classe
    changements.push({ classeId, matiereId: a.matiereId, avant: classe.baremeDefautId ?? null, apres: nouveau });
  }
  await exigerSansNotesSiMaximumChange(changements);
  return modifierClasse({ id: classeId, donnees: { baremeDefautId: nouveau } });
}

/** Retire une matière d'une classe. Avertissement MATIERE_AVEC_NOTES si elle a des notes ; notes et archives conservées. */
export async function retirerMatiereDeClasse({ classeId, matiereId, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  await classeDeTravail(classeId, etab);
  const matiere = await matiereDeTravail(matiereId, etab);
  const assoc = await trouverAssociation(classeId, matiereId);
  if (!assoc) return null; // déjà retirée : ce n'est pas une erreur
  const nb = await nombreNotes({ classeId, matiereId });
  if (nb > 0 && !confirme) {
    throw erreur('MATIERE_AVEC_NOTES', `la matière « ${matiere.nom} » possède déjà ${nb} note${nb > 1 ? 's' : ''} dans cette classe. La retirer de la classe conserve les notes et les archives de résultats. Confirmez pour continuer.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId, matiereId, nombreNotes: nb },
    });
  }
  await supprimerLogique({ store: 'matieres_classes', id: assoc.id, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('matiere:retiree', { classeId, matiereId });
  return assoc;
}

/**
 * Copie les matières (coefficients et barèmes propres compris) d'une classe vers une autre, en une seule opération.
 * Les matières déjà présentes dans la classe cible ne sont pas touchées. Renvoie { copiees, ignorees }.
 */
export async function copierMatieres({ classeSourceId, classeCibleId }) {
  const { etab, acteurId } = await preparerEcriture();
  await classeDeTravail(classeSourceId, etab, { modifiable: false });
  const cible = await classeDeTravail(classeCibleId, etab);
  if (classeSourceId === classeCibleId) {
    throw erreur('CLASSE_IDENTIQUE', 'la classe source et la classe cible sont identiques. Choisissez deux classes différentes.', { titre: TITRES.SAISIE, module: MODULE });
  }
  const source = await lister({ store: 'matieres_classes', index: 'classeId', valeur: classeSourceId });
  const presentes = new Set((await lister({ store: 'matieres_classes', index: 'classeId', valeur: classeCibleId })).map((a) => a.matiereId));
  const aCopier = source.filter((a) => !presentes.has(a.matiereId));
  await transaction(['matieres_classes', 'journal'], async (tx) => {
    for (const a of aCopier) {
      await ecrireDans(tx, {
        store: 'matieres_classes', module: MODULE, utilisateurId: acteurId,
        objet: { etablissementId: etab.id, classeId: cible.id, matiereId: a.matiereId, coefficient: a.coefficient, baremeId: a.baremeId ?? null },
      });
    }
  });
  for (const a of aCopier) evenements.emettre('matiere:associee', { classeId: cible.id, matiereId: a.matiereId });
  return { copiees: aCopier.length, ignorees: source.length - aCopier.length };
}

/**
 * Barème de classe AUTOMATIQUE : si la classe n'a aucun barème par défaut (ancienne classe, créée avant le choix du niveau),
 * on le déduit de son niveau (primaire → sur 10, collège et lycée → sur 20) ; à défaut de niveau connu : sur 20.
 * Ne change jamais un barème déjà choisi. Renvoie la classe à jour. Ne bloque jamais (en cas d'impossibilité, renvoie la classe telle quelle).
 */
async function assurerBaremeClasse(classe) {
  if (classe.baremeDefautId || classe.archive) return classe;
  try {
    const etab = await lireOuNull('etablissements', classe.etablissementId);
    const niveau = niveauDeClasse(classe, etab);
    const maximum = NIVEAUX[niveau]?.maximum ?? 20;
    const baremes = await assurerBaremesStandards({ etablissementId: classe.etablissementId });
    const cible = baremes.find((b) => b.standard && b.maximum === maximum);
    if (!cible) return classe;
    return await completerReglagesClasse({ classeId: classe.id, niveau, baremeDefautId: cible.id });
  } catch {
    return classe;
  }
}

/**
 * Barème réellement applicable à une matière dans une classe : { …barème, source }.
 * source : « matiere_classe » (barème propre), « matiere » ou « classe ». Lève BAREME_ABSENT si aucun n'est défini.
 */
export async function baremeEffectif({ classeId, matiereId }) {
  const assoc = await exigerAssociation(classeId, matiereId);
  const [matiere, classeLue] = await Promise.all([lire({ store: 'matieres', id: matiereId }), lire({ store: 'classes', id: classeId })]);
  const classe = (assoc.baremeId || matiere.baremeId) ? classeLue : await assurerBaremeClasse(classeLue);
  let id = null;
  let source = null;
  if (assoc.baremeId) { id = assoc.baremeId; source = 'matiere_classe'; }
  else if (matiere.baremeId) { id = matiere.baremeId; source = 'matiere'; }
  else if (classe.baremeDefautId) { id = classe.baremeDefautId; source = 'classe'; }
  if (!id) {
    throw erreur('BAREME_ABSENT', `aucun barème n'est défini pour la matière « ${matiere.nom} » dans cette classe. Choisissez un barème pour la matière ou un barème par défaut pour la classe.`, {
      titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereId },
    });
  }
  const bareme = await lire({ store: 'baremes', id });
  return { ...bareme, source };
}

/**
 * Associe à la classe TOUTES les matières de l'établissement qui n'y sont pas encore (coefficient : celui de la matière, sinon 1).
 * Ainsi, toute matière créée apparaît dans la saisie des notes sans étape supplémentaire. Renvoie le nombre de matières ajoutées.
 */
export async function associerToutesLesMatieres({ classeId }) {
  const etab = await etablissementCourant();
  let ajoutees = 0;
  for (const m of await listerMatieres({ etablissementId: etab.id })) {
    if (await trouverAssociation(classeId, m.id)) continue;
    try { await associerMatiere({ classeId, matiereId: m.id }); ajoutees += 1; } catch (e) { if (e.code !== 'MATIERE_DEJA_ASSOCIEE') throw e; }
  }
  return ajoutees;
}

/**
 * Matières d'une classe, triées par nom : [{ id, classeId, matiereId, nom, coefficient, bareme, baremeSource, baremePropreId }].
 * bareme vaut null tant qu'aucun barème n'est défini (la liste ne lève pas d'erreur).
 */
export async function listerMatieresClasse({ classeId }) {
  const classe = await assurerBaremeClasse(await lire({ store: 'classes', id: classeId }));
  const associations = await lister({ store: 'matieres_classes', index: 'classeId', valeur: classeId });
  const lignes = [];
  for (const a of associations) {
    const matiere = await lireOuNull('matieres', a.matiereId);
    if (!matiere) continue;
    const id = idBaremeEffectif(a, matiere, classe);
    const bareme = id ? await lireOuNull('baremes', id) : null;
    const baremeSource = a.baremeId ? 'matiere_classe' : matiere.baremeId ? 'matiere' : classe.baremeDefautId ? 'classe' : null;
    lignes.push({ id: a.id, classeId, matiereId: a.matiereId, nom: matiere.nom, coefficient: a.coefficient, bareme, baremeSource, baremePropreId: a.baremeId ?? null });
  }
  return trierParNom(lignes);
}

// ------------------------------------------------------------------ conversion de barème (cahier des charges, section 6)

/** Conversion proportionnelle, arrondie à 2 décimales : 8/10 → 16/20 ; 15/20 → 75/100. */
export function convertirValeur({ valeur, ancienMaximum, nouveauMaximum }) {
  return arrondir2((valeur * nouveauMaximum) / ancienMaximum);
}

async function preparerConversion({ classeId, matiereId, nouveauBaremeId, etab }) {
  await classeDeTravail(classeId, etab);
  const matiere = await matiereDeTravail(matiereId, etab);
  const assoc = await exigerAssociation(classeId, matiereId);
  const ancien = await baremeEffectif({ classeId, matiereId });
  const nouveau = await baremeDeTravail(nouveauBaremeId, etab);
  if (ancien.id === nouveau.id) {
    throw erreur('CONVERSION_INUTILE', `la matière « ${matiere.nom} » utilise déjà le barème « ${nouveau.nom} ». Il n'y a rien à convertir.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { classeId, matiereId },
    });
  }
  const facteur = nouveau.maximum / ancien.maximum;
  const notes = serviceNotes.listerNotes ? await serviceNotes.listerNotes({ classeId, matiereId }) : [];
  const lignes = notes.map((n) => ({
    noteId: n.noteId, evaluationId: n.evaluationId ?? null, eleveId: n.eleveId ?? null,
    valeurOriginale: n.valeur,
    valeurConvertie: convertirValeur({ valeur: n.valeur, ancienMaximum: ancien.maximum, nouveauMaximum: nouveau.maximum }),
  }));
  const nombre = lignes.length || (await nombreNotes({ classeId, matiereId }));
  // Exemples toujours dans le même ordre (notes les plus élevées d'abord), pour ne pas changer d'un affichage à l'autre.
  const exemples = (lignes.length ? [...lignes].sort((x, y) => y.valeurOriginale - x.valeurOriginale).slice(0, 3).map((l) => ({ originale: l.valeurOriginale, convertie: l.valeurConvertie })) : [0.8, 0.5].map((p) => {
    const originale = arrondir2(ancien.maximum * p);
    return { originale, convertie: convertirValeur({ valeur: originale, ancienMaximum: ancien.maximum, nouveauMaximum: nouveau.maximum }) };
  }));
  return { assoc, matiere, ancien, nouveau, facteur, lignes, nombreNotes: nombre, exemples };
}

const resumerConversion = (p) => ({
  classeId: p.assoc.classeId, matiereId: p.matiere.id, nomMatiere: p.matiere.nom,
  ancienBareme: { id: p.ancien.id, nom: p.ancien.nom, maximum: p.ancien.maximum },
  nouveauBareme: { id: p.nouveau.id, nom: p.nouveau.nom, maximum: p.nouveau.maximum },
  facteur: p.facteur, nombreNotes: p.nombreNotes, exemples: p.exemples,
});

/** Aperçu d'une conversion (n'écrit rien) : barèmes, facteur, nombre de notes concernées, exemples. */
export async function apercuConversion({ classeId, matiereId, nouveauBaremeId }) {
  const etab = await etablissementCourant();
  return resumerConversion(await preparerConversion({ classeId, matiereId, nouveauBaremeId, etab }));
}

/**
 * Passe une matière d'un barème à un autre par conversion proportionnelle des notes. Jamais silencieux :
 *  - sans confirme: true, lève CONVERSION_A_CONFIRMER (avertissement, avec l'aperçu) et ne change rien ;
 *  - avec confirme: true, en UNE transaction : enregistre la conversion (note d'origine, note convertie, ancien et
 *    nouveau barème, date), convertit les notes via le Module 7, puis change le barème. Tout ou rien.
 */
export async function convertirBareme({ classeId, matiereId, nouveauBaremeId, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  const p = await preparerConversion({ classeId, matiereId, nouveauBaremeId, etab });
  const apercu = resumerConversion(p);
  if (!confirme) {
    const ex = p.exemples[0];
    throw erreur('CONVERSION_A_CONFIRMER', `conversion proportionnelle de « ${p.matiere.nom} » : de ${p.ancien.nom} à ${p.nouveau.nom}${ex ? ` (${formaterNote(ex.originale, p.ancien.maximum)} deviendra ${formaterNote(ex.convertie, p.nouveau.maximum)})` : ''}. ${p.nombreNotes} note${p.nombreNotes > 1 ? 's sont' : ' est'} concernée${p.nombreNotes > 1 ? 's' : ''} ; les notes d'origine sont conservées. Confirmez pour continuer.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { apercu },
    });
  }
  if (p.lignes.length > 0 && !serviceNotes.appliquerConversion) {
    throw erreur('CONVERSION_INDISPONIBLE', "les notes de cette matière ne peuvent pas être converties pour le moment (module de saisie non installé). Aucune modification n'a été faite.", {
      titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereId },
    });
  }
  const conversion = await transaction(['matieres_classes', 'conversions_bareme', 'notes', 'journal'], async (tx) => {
    const enr = await ecrireDans(tx, {
      store: 'conversions_bareme', module: MODULE, utilisateurId: acteurId,
      objet: {
        etablissementId: etab.id, classeId, matiereId,
        ancienBaremeId: p.ancien.id, ancienMaximum: p.ancien.maximum,
        nouveauBaremeId: p.nouveau.id, nouveauMaximum: p.nouveau.maximum,
        facteur: p.facteur, dateConversion: maintenant(), nombreNotes: p.lignes.length, lignes: p.lignes,
      },
    });
    if (p.lignes.length > 0) {
      await serviceNotes.appliquerConversion({
        tx, conversionId: enr.id, classeId, matiereId,
        ancienMaximum: p.ancien.maximum, nouveauMaximum: p.nouveau.maximum, facteur: p.facteur, lignes: p.lignes,
      });
    }
    await ecrireDans(tx, { store: 'matieres_classes', module: MODULE, utilisateurId: acteurId, objet: { id: p.assoc.id, baremeId: p.nouveau.id } });
    return enr;
  });
  evenements.emettre('bareme:converti', { conversionId: conversion.id, classeId, matiereId });
  return conversion;
}

/** Historique des conversions d'une matière (de la plus ancienne à la plus récente), éventuellement pour une seule classe. */
export async function listerConversions({ matiereId, classeId }) {
  const liste = await lister({ store: 'conversions_bareme', index: 'matiereId', valeur: matiereId });
  return liste.filter((c) => !classeId || c.classeId === classeId).sort((a, b) => String(a.dateConversion).localeCompare(String(b.dateConversion)));
}

// ------------------------------------------------------------------ installation

/** Appelé par le noyau au démarrage : branche les écrans « Matières » et « Barèmes » (menu « Évaluations et barèmes »). */
/** Identifiant du barème standard qui correspond au type d'école (null si le type n'est pas précisé). */
export async function baremeParDefautEtablissement({ etablissement, niveau }) {
  const maximum = NIVEAUX[niveau]?.maximum ?? MAXIMUM_PAR_TYPE_ECOLE[etablissement?.typeEcole];
  if (!maximum) return null;
  const baremes = await listerBaremes({ etablissementId: etablissement.id });
  return baremes.find((b) => b.standard && b.maximum === maximum)?.id ?? null;
}

export async function installer({ enregistrerVue }) {
  definirFournisseurBareme(baremeParDefautEtablissement);
  enregistrerVue('matieres', vueMatieres);
  // Le menu « Évaluations et barèmes » est partagé avec le Module 6, qui devra afficher vueBaremes dans son propre écran.
  enregistrerVue('evaluations', vueBaremes);
}

/**
 * Applique à une classe le barème de son niveau (primaire → sur 10, collège et lycée → sur 20).
 * Si des notes existent déjà avec un autre maximum, le changement est refusé (BAREME_VERROUILLE) : la fonction renvoie alors
 * { applique: false, raison } au lieu de lever l'erreur, car ce réglage est automatique.
 */
export async function appliquerBaremeDuNiveau({ classeId }) {
  const classe = await lire({ store: 'classes', id: classeId });
  const etab = await lireOuNull('etablissements', classe.etablissementId);
  const niveau = niveauDeClasse(classe, etab);
  const maximum = NIVEAUX[niveau]?.maximum;
  if (!maximum || classe.archive) return { applique: false, raison: 'niveau inconnu ou classe archivée' };
  const baremes = await assurerBaremesStandards({ etablissementId: classe.etablissementId });
  const cible = baremes.find((b) => b.standard && b.maximum === maximum);
  if (!cible) return { applique: false, raison: 'barème introuvable' };
  if (classe.baremeDefautId === cible.id) return { applique: true, change: false, baremeId: cible.id };
  try {
    await definirBaremeClasse({ classeId, baremeId: cible.id });
    return { applique: true, change: true, baremeId: cible.id };
  } catch (e) {
    if (e.code === 'BAREME_VERROUILLE') return { applique: false, raison: e.message };
    throw e;
  }
}
