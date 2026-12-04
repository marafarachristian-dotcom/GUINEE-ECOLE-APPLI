// modules/m02-etablissements.js — MODULE 2 : établissements et utilisateurs.
// Seul ce module écrit dans les registres « etablissements » et « utilisateurs ».
// Deux modes : « individuel » (un enseignant seul, aucun compte) et « etablissement » (comptes et rôles).
// Tous les autres modules filtrent leurs données par etablissementId : c'est ce qui isole les établissements.

import {
  lire, lister, ecrire, ecrireDans, transaction, erreur, TITRES, evenements,
  MODE_ETABLISSEMENT, ROLES, lireParametre, ecrireParametre, purgerEtablissement,
} from './m01-architecture.js';
import { vueEtablissements } from '../views/m02-etablissements.view.js';

const MODULE = 'M2';
const TAILLE_MAX_LOGO = 1024 * 1024; // 1 Mo

export const ACTIONS = Object.freeze({
  LIRE: 'lire',
  SAISIR_NOTES: 'saisir_notes',
  VALIDER_NOTES: 'valider_notes',
  CORRIGER_NOTE: 'corriger_note',
  GERER_ELEVES: 'gerer_eleves',
  GERER_CLASSES: 'gerer_classes',
  GERER_MATIERES: 'gerer_matieres',
  GERER_CONFIG: 'gerer_config',
  ARCHIVER: 'archiver',
  SAUVEGARDER: 'sauvegarder',
  GERER_UTILISATEURS: 'gerer_utilisateurs',
  GERER_ETABLISSEMENT: 'gerer_etablissement',
});

/** Droits par rôle (mode « etablissement »). En mode « individuel », tout est autorisé. */
export const PERMISSIONS = Object.freeze({
  [ROLES.ADMIN]: Object.freeze(Object.values(ACTIONS)),
  [ROLES.ENSEIGNANT]: Object.freeze([ACTIONS.LIRE, ACTIONS.SAISIR_NOTES, ACTIONS.VALIDER_NOTES, ACTIONS.CORRIGER_NOTE]),
  [ROLES.LECTEUR]: Object.freeze([ACTIONS.LIRE]),
});

// ------------------------------------------------------------------ outils internes

const nettoyer = (v) => (typeof v === 'string' ? v.trim() : '');
const roleAutorise = (role, action) => (PERMISSIONS[role] || []).includes(action);

function exigerNom(nom, libelle = 'nom') {
  const n = nettoyer(nom);
  if (!n) {
    throw erreur('NOM_OBLIGATOIRE', `le ${libelle} est obligatoire. Veuillez le renseigner.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle] },
    });
  }
  return n;
}

/** Types d'école : ils décident du barème par défaut des nouvelles classes (primaire : sur 10 ; collège et lycée : sur 20). */
export const TYPES_ECOLE = Object.freeze({ PRIMAIRE: 'primaire', COLLEGE: 'college', LYCEE: 'lycee' });

/** Type d'école facultatif : vide = « non précisé » (null). */
function validerTypeEcole(valeur) {
  if (valeur === undefined || valeur === null || valeur === '') return null;
  if (!Object.values(TYPES_ECOLE).includes(valeur)) {
    throw erreur('TYPE_ECOLE_INVALIDE', `le type d'école « ${valeur} » n'existe pas. Choisissez « primaire », « collège » ou « lycée ».`, {
      titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['type d\'école'] },
    });
  }
  return valeur;
}

function validerMode(mode) {
  if (!Object.values(MODE_ETABLISSEMENT).includes(mode)) {
    throw erreur('MODE_INVALIDE', `le mode « ${mode} » n'existe pas. Choisissez « enseignant individuel » ou « établissement ».`, {
      titre: TITRES.CONFIG, module: MODULE, details: { mode },
    });
  }
  return mode;
}

function validerRole(role) {
  if (!Object.values(ROLES).includes(role)) {
    throw erreur('ROLE_INVALIDE', `le rôle « ${role ?? ''} » n'existe pas. Rôles possibles : ${Object.values(ROLES).join(', ')}.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { role },
    });
  }
  return role;
}

function validerLogo(logo) {
  if (logo == null) return logo;
  const ok = typeof Blob !== 'undefined' && logo instanceof Blob && logo.type.startsWith('image/');
  if (!ok) {
    throw erreur('LOGO_INVALIDE', 'le logo doit être un fichier image (PNG, JPG…).', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['logo'] } });
  }
  if (logo.size > TAILLE_MAX_LOGO) {
    throw erreur('LOGO_INVALIDE', 'le logo est trop volumineux (1 Mo maximum). Choisissez une image plus légère.', {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['logo'], taille: logo.size },
    });
  }
  return logo;
}

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

const utilisateursActifs = async (etablissementId) =>
  (await lister({ store: 'utilisateurs', index: 'etablissementId', valeur: etablissementId })).filter((u) => u.actif !== false);

/** Utilisateur choisi sur cet appareil, s'il appartient à l'établissement et est actif. */
async function acteur(etablissementId) {
  const id = await lireParametre('utilisateurCourantId', null);
  if (!id) return null;
  const u = await lireOuNull('utilisateurs', id);
  return u && u.etablissementId === etablissementId && u.actif !== false ? u : null;
}

/**
 * Vérifie que l'action est permise. Renvoie l'identifiant de l'utilisateur (pour le journal) ou null.
 * Mode individuel, ou établissement sans aucun compte encore (amorçage) : autorisé.
 */
async function exiger({ etablissement, action }) {
  if (etablissement.mode !== MODE_ETABLISSEMENT.ETABLISSEMENT) return null;
  if ((await utilisateursActifs(etablissement.id)).length === 0) return null;
  const u = await acteur(etablissement.id);
  if (!u || !roleAutorise(u.role, action)) {
    throw erreur('ACCES_REFUSE', "vous n'avez pas le droit d'effectuer cette action. Choisissez un compte autorisé ou demandez à l'administrateur.", {
      titre: TITRES.ACCES, module: MODULE, details: { action },
    });
  }
  return u.id;
}

const trier = (liste, champ) => [...liste].sort((a, b) => String(a[champ]).localeCompare(String(b[champ]), 'fr', { sensitivity: 'base' }));

// ------------------------------------------------------------------ établissements

/**
 * Crée un établissement. donnees : { nom, adresse?, directeur?, logo?, mode?, typeEcole?, administrateur? }.
 * En mode « etablissement », `administrateur` (nom) crée le premier compte administrateur dans la même opération.
 * Le premier établissement créé devient l'établissement courant.
 */
export async function creerEtablissement(donnees = {}) {
  const nom = exigerNom(donnees.nom, 'nom de l\'établissement');
  const mode = validerMode(donnees.mode ?? MODE_ETABLISSEMENT.INDIVIDUEL);
  const logo = validerLogo(donnees.logo);
  const typeEcole = validerTypeEcole(donnees.typeEcole);
  const nomAdmin = nettoyer(donnees.administrateur);
  if (mode === MODE_ETABLISSEMENT.ETABLISSEMENT && !nomAdmin && donnees.administrateur !== undefined) exigerNom('', 'nom de l\'administrateur');

  const { etablissement, admin } = await transaction(['etablissements', 'utilisateurs', 'journal'], async (tx) => {
    const etab = await ecrireDans(tx, {
      store: 'etablissements', module: MODULE,
      objet: { nom, adresse: nettoyer(donnees.adresse), directeur: nettoyer(donnees.directeur), logo: logo ?? null, mode, typeEcole, archive: false },
    });
    let compte = null;
    if (mode === MODE_ETABLISSEMENT.ETABLISSEMENT && nomAdmin) {
      compte = await ecrireDans(tx, {
        store: 'utilisateurs', module: MODULE,
        objet: { etablissementId: etab.id, nom: nomAdmin, role: ROLES.ADMIN, actif: true },
      });
    }
    return { etablissement: etab, admin: compte };
  });

  evenements.emettre('etablissement:cree', { id: etablissement.id });
  if (admin) evenements.emettre('utilisateur:cree', { id: admin.id, etablissementId: etablissement.id });

  const courantId = await lireParametre('etablissementCourantId', null);
  const courant = courantId ? await lireOuNull('etablissements', courantId) : null;
  if (!courant || courant.archive) {
    await choisirEtablissement({ id: etablissement.id });
    if (admin) await choisirUtilisateur({ id: admin.id });
  }
  return etablissement;
}

/** Modifie nom, adresse, directeur, logo ou mode. `donnees` ne contient que les champs à changer. */
export async function modifierEtablissement({ id, donnees = {} }) {
  const existant = await lire({ store: 'etablissements', id });
  const acteurId = await exiger({ etablissement: existant, action: ACTIONS.GERER_ETABLISSEMENT });
  const objet = { id };
  if ('nom' in donnees) objet.nom = exigerNom(donnees.nom, 'nom de l\'établissement');
  if ('adresse' in donnees) objet.adresse = nettoyer(donnees.adresse);
  if ('directeur' in donnees) objet.directeur = nettoyer(donnees.directeur);
  if ('logo' in donnees) objet.logo = validerLogo(donnees.logo) ?? null;
  if ('typeEcole' in donnees) objet.typeEcole = validerTypeEcole(donnees.typeEcole);
  if ('mode' in donnees && donnees.mode !== existant.mode) {
    objet.mode = validerMode(donnees.mode);
    if (objet.mode === MODE_ETABLISSEMENT.INDIVIDUEL && (await utilisateursActifs(id)).length > 0) {
      throw erreur('MODE_INCOMPATIBLE', "cet établissement a des comptes utilisateurs actifs. Désactivez-les avant de passer en mode enseignant individuel.", {
        titre: TITRES.CONFIG, module: MODULE, details: { id },
      });
    }
  }
  const resultat = await ecrire({ store: 'etablissements', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('etablissement:modifie', { id });
  return resultat;
}

/** Archive un établissement (jamais supprimé). S'il était courant, plus aucun établissement n'est sélectionné. */
export async function archiverEtablissement({ id }) {
  const existant = await lire({ store: 'etablissements', id });
  const acteurId = await exiger({ etablissement: existant, action: ACTIONS.GERER_ETABLISSEMENT });
  const resultat = await ecrire({ store: 'etablissements', objet: { id, archive: true }, utilisateurId: acteurId, module: MODULE });
  if ((await lireParametre('etablissementCourantId', null)) === id) {
    await ecrireParametre('etablissementCourantId', null);
    await ecrireParametre('utilisateurCourantId', null);
  }
  evenements.emettre('etablissement:archive', { id });
  return resultat;
}

/**
 * SUPPRESSION DÉFINITIVE d'un établissement avec ses années, classes, élèves et notes.
 * Sans confirme: true, lève ETABLISSEMENT_A_CONFIRMER avec le détail. Refusée si des bulletins archivés existent.
 */
export async function supprimerEtablissement({ id, confirme = false }) {
  const existant = await lire({ store: 'etablissements', id });
  await exiger({ etablissement: existant, action: ACTIONS.GERER_ETABLISSEMENT });
  if (!confirme) {
    const annees = await lister({ store: 'annees', index: 'etablissementId', valeur: id });
    const classes = await lister({ store: 'classes', index: 'etablissementId', valeur: id });
    let eleves = 0;
    for (const c of classes) eleves += (await lister({ store: 'eleves', index: 'classeId', valeur: c.id })).length;
    throw erreur('ETABLISSEMENT_A_CONFIRMER', `l'établissement « ${existant.nom} » (${annees.length} année${annees.length > 1 ? 's' : ''}, ${classes.length} classe${classes.length > 1 ? 's' : ''}, ${eleves} élève${eleves > 1 ? 's' : ''}) sera effacé définitivement avec toutes ses données. Cette action est irréversible.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { id, annees: annees.length, classes: classes.length, eleves },
    });
  }
  const resume = await purgerEtablissement({ etablissementId: id });
  if ((await lireParametre('etablissementCourantId', null)) === id) {
    await ecrireParametre('etablissementCourantId', null);
    await ecrireParametre('utilisateurCourantId', null);
  }
  evenements.emettre('etablissement:supprime', { id });
  return resume;
}

/** Établissements actifs, triés par nom (les archivés seulement si inclureArchives). */
export async function listerEtablissements({ inclureArchives = false } = {}) {
  const tous = await lister({ store: 'etablissements' });
  return trier(inclureArchives ? tous : tous.filter((e) => !e.archive), 'nom');
}

/** Sélectionne l'établissement de travail. Toutes les données affichées par les autres modules en dépendent. */
export async function choisirEtablissement({ id }) {
  const etab = await lire({ store: 'etablissements', id });
  if (etab.archive) {
    throw erreur('ETABLISSEMENT_ARCHIVE', 'cet établissement est archivé. Choisissez un autre établissement.', { titre: TITRES.CONFIG, module: MODULE, details: { id } });
  }
  const precedent = await lireParametre('etablissementCourantId', null);
  await ecrireParametre('etablissementCourantId', id);
  if (precedent !== id) await ecrireParametre('utilisateurCourantId', null);
  evenements.emettre('etablissement:choisi', { id });
  return etab;
}

/** Établissement de travail. Lève ETABLISSEMENT_NON_CHOISI s'il n'y en a pas (ou s'il est archivé). */
export async function etablissementCourant() {
  const id = await lireParametre('etablissementCourantId', null);
  const etab = id ? await lireOuNull('etablissements', id) : null;
  if (!etab || etab.archive) {
    throw erreur('ETABLISSEMENT_NON_CHOISI', "aucun établissement n'est sélectionné. Choisissez ou créez un établissement.", { titre: TITRES.CONFIG, module: MODULE });
  }
  return etab;
}

// ------------------------------------------------------------------ utilisateurs

/**
 * Crée un compte. donnees : { etablissementId?, nom, role }. Impossible en mode individuel.
 * Le tout premier compte d'un établissement doit être administrateur.
 */
export async function creerUtilisateur(donnees = {}) {
  const etablissementId = donnees.etablissementId ?? (await etablissementCourant()).id;
  const etab = await lire({ store: 'etablissements', id: etablissementId });
  if (etab.mode !== MODE_ETABLISSEMENT.ETABLISSEMENT) {
    throw erreur('ACCES_REFUSE', "le mode enseignant individuel n'utilise pas de comptes. Passez l'établissement en mode « établissement » pour gérer des utilisateurs.", {
      titre: TITRES.ACCES, module: MODULE, details: { etablissementId },
    });
  }
  const nom = exigerNom(donnees.nom);
  const role = validerRole(donnees.role);
  const acteurId = await exiger({ etablissement: etab, action: ACTIONS.GERER_UTILISATEURS });
  const premier = (await utilisateursActifs(etablissementId)).length === 0;
  if (premier && role !== ROLES.ADMIN) {
    throw erreur('ROLE_INVALIDE', 'le premier compte d\'un établissement doit être administrateur.', { titre: TITRES.SAISIE, module: MODULE, details: { role } });
  }
  const u = await ecrire({ store: 'utilisateurs', objet: { etablissementId, nom, role, actif: true }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('utilisateur:cree', { id: u.id, etablissementId });
  // Le premier administrateur de l'établissement de travail devient le compte courant (sinon plus rien ne serait permis).
  if (premier && (await lireParametre('etablissementCourantId', null)) === etablissementId) await choisirUtilisateur({ id: u.id });
  return u;
}

/** Modifie nom, rôle ou état (actif) d'un compte. Un établissement garde toujours au moins un administrateur actif. */
export async function modifierUtilisateur({ id, donnees = {} }) {
  const existant = await lire({ store: 'utilisateurs', id });
  const etab = await lire({ store: 'etablissements', id: existant.etablissementId });
  const acteurId = await exiger({ etablissement: etab, action: ACTIONS.GERER_UTILISATEURS });
  const objet = { id };
  if ('nom' in donnees) objet.nom = exigerNom(donnees.nom);
  if ('role' in donnees) objet.role = validerRole(donnees.role);
  if ('actif' in donnees) objet.actif = !!donnees.actif;
  const futur = { ...existant, ...objet };
  if (existant.role === ROLES.ADMIN && existant.actif !== false && !(futur.role === ROLES.ADMIN && futur.actif !== false)) {
    const autres = (await utilisateursActifs(existant.etablissementId)).filter((u) => u.id !== id && u.role === ROLES.ADMIN);
    if (autres.length === 0) {
      throw erreur('DERNIER_ADMIN', 'cet établissement doit garder au moins un administrateur actif. Désignez un autre administrateur d\'abord.', {
        titre: TITRES.CONFIG, module: MODULE, details: { id },
      });
    }
  }
  const resultat = await ecrire({ store: 'utilisateurs', objet, utilisateurId: acteurId, module: MODULE });
  if (objet.actif === false && (await lireParametre('utilisateurCourantId', null)) === id) await ecrireParametre('utilisateurCourantId', null);
  evenements.emettre('utilisateur:modifie', { id, etablissementId: existant.etablissementId });
  return resultat;
}

/** Comptes d'UN établissement (isolation). Les comptes désactivés seulement si inclureInactifs. */
export async function listerUtilisateurs({ etablissementId, inclureInactifs = false }) {
  const liste = await lister({ store: 'utilisateurs', index: 'etablissementId', valeur: etablissementId });
  return trier(inclureInactifs ? liste : liste.filter((u) => u.actif !== false), 'nom');
}

/** Choisit « qui travaille » sur cet appareil (mode établissement). Le compte doit appartenir à l'établissement courant. */
export async function choisirUtilisateur({ id }) {
  const u = await lire({ store: 'utilisateurs', id });
  const etab = await etablissementCourant();
  if (u.etablissementId !== etab.id || u.actif === false) {
    throw erreur('ACCES_REFUSE', "ce compte n'appartient pas à l'établissement courant ou est désactivé.", { titre: TITRES.ACCES, module: MODULE, details: { id } });
  }
  await ecrireParametre('utilisateurCourantId', id);
  evenements.emettre('utilisateur:choisi', { id });
  return u;
}

/** Compte courant, ou null en mode individuel / tant qu'aucun compte n'est choisi (ce n'est pas une erreur). */
export async function utilisateurCourant() {
  const etab = await etablissementCourant();
  return etab.mode === MODE_ETABLISSEMENT.ETABLISSEMENT ? acteur(etab.id) : null;
}

/**
 * L'utilisateur a-t-il le droit d'effectuer cette action ? Renvoie true/false.
 * Sans utilisateurId : vrai seulement en mode individuel (l'enseignant seul a tous les droits).
 */
export async function peut({ utilisateurId, action }) {
  if (!Object.values(ACTIONS).includes(action)) {
    throw erreur('ACTION_INCONNUE', `l'action « ${action} » n'existe pas.`, { titre: TITRES.SYSTEME, module: MODULE, details: { action } });
  }
  if (!utilisateurId) {
    try {
      return (await etablissementCourant()).mode === MODE_ETABLISSEMENT.INDIVIDUEL;
    } catch (e) {
      if (e.code === 'ETABLISSEMENT_NON_CHOISI') return false;
      throw e;
    }
  }
  const u = await lireOuNull('utilisateurs', utilisateurId);
  return !!u && u.actif !== false && roleAutorise(u.role, action);
}

/** Comme peut(), mais lève ACCES_REFUSE. Utilisé par les autres modules avant une action sensible. */
export async function exigerPermission({ utilisateurId, action }) {
  if (!(await peut({ utilisateurId, action }))) {
    throw erreur('ACCES_REFUSE', "vous n'avez pas le droit d'effectuer cette action. Choisissez un compte autorisé ou demandez à l'administrateur.", {
      titre: TITRES.ACCES, module: MODULE, details: { action },
    });
  }
}

/** Appelé par le noyau au démarrage : branche l'écran « Établissements ». */
export async function installer({ enregistrerVue }) {
  enregistrerVue('etablissements', vueEtablissements);
}
