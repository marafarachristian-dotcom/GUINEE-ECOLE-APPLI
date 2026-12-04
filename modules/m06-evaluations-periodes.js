// modules/m06-evaluations-periodes.js — MODULE 6 : évaluations et périodes scolaires.
// Seul ce module écrit dans « periodes », « categories_eval », « config_calcul » et « evaluations ».
// Règles : ce fichier ne lit JAMAIS le registre des notes (propriétaire : Module 7). Pour savoir si une évaluation
// a des notes, il passe par un « vérificateur » que le Module 7 enregistre (definirVerificateurNotesEvaluation).
// Il ne calcule aucune moyenne (Module 8) : il décrit COMMENT la moyenne d'une matière doit être calculée
// (méthode, catégories, pondérations) et fournit la liste des évaluations attendues (Module 7).

import {
  lire, lister, ecrire, ecrireDans, transaction, supprimerLogique, erreur, TITRES, evenements, maintenant,
  METHODE_CALCUL, lireParametre, ecrireParametre,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { listerMatieresClasse, baremeEffectif, formaterNombre, appliquerBaremeDuNiveau, associerToutesLesMatieres } from './m05-matieres-baremes.js';
import { completerReglagesClasse } from './m03-annees-classes.js';
import { NIVEAUX, niveauDeClasse } from '../core/niveaux.js';
import { vueEvaluations } from '../views/m06-evaluations-periodes.view.js';

const MODULE = 'M6';

export const NATURE_CATEGORIE = Object.freeze({ COURS: 'cours', COMPOSITION: 'composition' });

/** Que faire d'une absence au moment du calcul ? « zero » n'est jamais appliqué sans que l'établissement l'ait choisi. */
export const REGLE_ABSENCE = Object.freeze({ EXCLURE: 'exclure', ZERO: 'zero' });

export const MODELES_PERIODES = Object.freeze({
  trimestres: Object.freeze(['Premier trimestre', 'Deuxième trimestre', 'Troisième trimestre']),
  semestres: Object.freeze(['Premier semestre', 'Deuxième semestre']),
});

/** Catégories proposées à la première utilisation (cahier des charges, section 7). Toutes peuvent être modifiées ou supprimées. */
export const CATEGORIES_STANDARDS = Object.freeze([
  Object.freeze({ nom: 'Interrogation', nature: NATURE_CATEGORIE.COURS }),
  Object.freeze({ nom: 'Devoir', nature: NATURE_CATEGORIE.COURS }),
  Object.freeze({ nom: 'Composition', nature: NATURE_CATEGORIE.COMPOSITION }),
  Object.freeze({ nom: 'Travaux pratiques', nature: NATURE_CATEGORIE.COURS }),
  Object.freeze({ nom: 'Travaux dirigés', nature: NATURE_CATEGORIE.COURS }),
]);

const NOMBRE_MAX_EVALUATIONS = 20;

// ------------------------------------------------------------------ outils internes

const nettoyer = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '');
const normaliser = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const arrondir2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const trierNaturel = (liste, champs) =>
  [...liste].sort((a, b) => {
    for (const c of champs) {
      const x = a[c] ?? '';
      const y = b[c] ?? '';
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr', { numeric: true, sensitivity: 'base' });
      if (r) return r;
    }
    return 0;
  });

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
    throw erreur('DATES_INVALIDES', `${libelle} n'est pas une date valide. Utilisez le format AAAA-MM-JJ (exemple : 2026-12-15).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle] },
    });
  }
  return v;
}

const dateFacultative = (v, libelle) => (v === undefined || v === null || v === '' ? null : validerDate(v, libelle));

/** Lit un nombre saisi (point ou virgule). Renvoie NaN si ce n'est pas un nombre. */
function lireNombre(valeur) {
  if (typeof valeur === 'number') return Number.isFinite(valeur) ? valeur : NaN;
  if (typeof valeur === 'string' && /^\s*\d+([.,]\d+)?\s*$/.test(valeur)) return Number(valeur.trim().replace(',', '.'));
  return NaN;
}

function lirePourcentage(valeur, libelle) {
  const n = lireNombre(valeur);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw erreur('PONDERATION_VALEUR', `la pondération « ${String(valeur ?? '')} » (${libelle}) n'est pas valide. Saisissez un pourcentage entre 0 et 100 (exemple : 40 ou 33,5).`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle], valeur },
    });
  }
  return n;
}

/** Somme de pourcentages, arrondie à 2 décimales (évite 33,33 + 33,33 + 33,34 = 99,99999…). */
export const sommePonderations = (valeurs) => arrondir2(valeurs.reduce((s, v) => s + Number(v || 0), 0));

/** Refuse toute somme différente de 100 % (cahier des charges, section 7 : « contrôle des pondérations »). */
export function exigerPonderations100(valeurs, quoi = 'des pondérations') {
  const total = sommePonderations(valeurs);
  if (total !== 100) {
    throw erreur('PONDERATION_INVALIDE', `la somme ${quoi} doit être égale à 100 %. Elle est actuellement de ${formaterNombre(total)} %. Corrigez les pondérations avant de valider.`, {
      titre: TITRES.CONFIG, module: MODULE, details: { total, champsConcernes: ['pondérations'] },
    });
  }
  return total;
}

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

const refuserArchive = (quoi) =>
  erreur('ELEMENT_ARCHIVE', `${quoi} est archivé(e) et ne peut plus être modifié(e). Les archives sont protégées.`, { titre: TITRES.PROTEGE, module: MODULE });

/** L'écriture n'est possible que dans l'établissement de travail (isolation) et avec le droit « gerer_config ». */
let automatique = 0; // > 0 pendant une préparation AUTOMATIQUE (périodes, évaluations) : elle ne demande aucun droit d'administrateur
async function enModeAutomatique(fonction) {
  automatique += 1;
  try { return await fonction(); } finally { automatique -= 1; }
}

async function preparerEcriture() {
  const etab = await etablissementCourant();
  const u = await utilisateurCourant();
  if (automatique > 0) return { etab, acteurId: u ? u.id : null };
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.GERER_CONFIG });
  return { etab, acteurId: u ? u.id : null };
}

/** Une opération à la fois par clé : évite les doublons quand l'écran ou un test appelle deux fois en parallèle. */
const verrous = new Map();
function avecVerrou(cle, fonction) {
  const precedent = verrous.get(cle) || Promise.resolve();
  const suite = precedent.catch(() => {}).then(fonction);
  verrous.set(cle, suite);
  return suite;
}

async function anneeDeTravail(anneeId, etab, { modifiable = true } = {}) {
  const annee = await lire({ store: 'annees', id: anneeId });
  if (annee.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (modifiable && annee.archive) throw refuserArchive('cette année scolaire');
  return annee;
}

async function classeDeTravail(classeId, etab, { modifiable = true } = {}) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (modifiable && classe.archive) throw refuserArchive('cette classe');
  return classe;
}

async function periodeDeTravail(periodeId, etab, { modifiable = true } = {}) {
  const periode = await lire({ store: 'periodes', id: periodeId });
  if (periode.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (modifiable) await anneeDeTravail(periode.anneeId, etab);
  return periode;
}

// ------------------------------------------------------------------ service des notes (branché par le Module 7)

let verificateurNotes = null;

/**
 * Le Module 7 enregistre ici UNE fonction : ({ evaluationId }) → nombre de notes saisies pour cette évaluation
 * (notes chiffrées, absences et dispenses comprises : tout ce qui a été renseigné).
 * Sans vérificateur (avant le Module 7), le Module 6 considère qu'aucune note n'existe.
 */
export function definirVerificateurNotesEvaluation(fonction) {
  verificateurNotes = typeof fonction === 'function' ? fonction : null;
}

async function nombreNotesEvaluations(evaluationIds) {
  if (!verificateurNotes) return 0;
  let total = 0;
  for (const evaluationId of evaluationIds) total += Number(await verificateurNotes({ evaluationId })) || 0;
  return total;
}

/** Nombre d'archives de résultats d'une classe pour une période (lecture seule du registre « archives », propriétaire : Module 12). */
async function nombreArchives({ classeId, periodeId }) {
  const liste = await lister({
    store: 'archives', index: 'classeId_periodeId_version',
    plage: { min: [classeId, periodeId, -Infinity], max: [classeId, periodeId, Infinity] },
  });
  return liste.length;
}

// ================================================================== PÉRIODES SCOLAIRES

/** Découpage d'une période : « trimestres », « semestres » ou « personnalise » (période ajoutée à la main : visible par toutes les classes). */
export function modeleDePeriode(p) {
  if (p?.modele) return p.modele;
  const nom = String(p?.nom ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (nom.includes('trimestre')) return 'trimestres';
  if (nom.includes('semestre')) return 'semestres';
  return 'personnalise';
}

async function periodesDeAnnee(anneeId) {
  return trierNaturel(await lister({ store: 'periodes', index: 'anneeId', valeur: anneeId }), ['ordre']);
}

function validerDatesPeriode({ dateDebut, dateFin, annee }) {
  const debut = dateFacultative(dateDebut, 'la date de début');
  const fin = dateFacultative(dateFin, 'la date de fin');
  if (debut && fin && fin <= debut) {
    throw erreur('DATES_INVALIDES', 'la date de fin de la période doit être après la date de début.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['date de fin'] } });
  }
  for (const d of [debut, fin]) {
    if (d && (d < annee.dateDebut || d > annee.dateFin)) {
      throw erreur('PERIODE_HORS_ANNEE', `la date ${d} est en dehors de l'année scolaire « ${annee.libelle} » (du ${annee.dateDebut} au ${annee.dateFin}).`, {
        titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['dates'] },
      });
    }
  }
  return { dateDebut: debut, dateFin: fin };
}

function verifierNomPeriode(periodes, nom, ignorerId) {
  if (periodes.some((p) => p.id !== ignorerId && normaliser(p.nom) === normaliser(nom))) {
    throw erreur('PERIODE_DOUBLON', `une période nommée « ${nom} » existe déjà dans cette année scolaire. Choisissez un autre nom.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] },
    });
  }
}

/** Répartit 100 % en parts égales (somme exacte, au centième : 3 périodes → 33,34 + 33,33 + 33,33). */
function partsEgales(n) {
  const base = Math.floor((10000 / n)) / 100;
  const parts = Array(n).fill(base);
  parts[0] = arrondir2(parts[0] + (100 - sommePonderations(parts)));
  return parts;
}

/**
 * Crée les périodes habituelles d'une année : modele « trimestres » (3) ou « semestres » (2), pondérations égales.
 * Refusé (PERIODES_EXISTANTES) si l'année a déjà des périodes : rien n'est jamais écrasé.
 */
export async function creerPeriodesParDefaut({ anneeId, modele = 'trimestres' }) {
  const noms = MODELES_PERIODES[modele];
  if (!noms) {
    throw erreur('MODELE_INVALIDE', `le modèle « ${modele} » n'existe pas. Choisissez « trimestres » ou « semestres ».`, { titre: TITRES.CONFIG, module: MODULE, details: { modele } });
  }
  const { etab, acteurId } = await preparerEcriture();
  const annee = await anneeDeTravail(anneeId, etab);
  return avecVerrou(`periodes:${anneeId}`, async () => {
    const existantes = await periodesDeAnnee(anneeId);
    if (existantes.some((p) => modeleDePeriode(p) === modele)) {
      throw erreur('PERIODES_EXISTANTES', `l'année « ${annee.libelle} » a déjà ses ${modele === 'semestres' ? 'semestres' : 'trimestres'}. Modifiez-les ou supprimez-les avant d'en créer d'autres.`, {
        titre: TITRES.CONFIG, module: MODULE, details: { anneeId },
      });
    }
    const parts = partsEgales(noms.length);
    const premierOrdre = existantes.reduce((m, p) => Math.max(m, p.ordre ?? 0), 0);
    const creees = await transaction(['periodes', 'journal'], async (tx) => {
      const liste = [];
      for (let i = 0; i < noms.length; i++) {
        liste.push(await ecrireDans(tx, {
          store: 'periodes', module: MODULE, utilisateurId: acteurId,
          objet: { etablissementId: etab.id, anneeId, nom: noms[i], ordre: premierOrdre + i + 1, modele, ponderation: parts[i], dateDebut: null, dateFin: null },
        }));
      }
      return liste;
    });
    for (const p of creees) evenements.emettre('periode:creee', { id: p.id, anneeId });
    return creees;
  });
}

/** Ajoute une période personnalisée à la fin. Sa pondération est 0 % par défaut : les pondérations existantes restent cohérentes. */
export async function creerPeriode({ anneeId, nom, dateDebut, dateFin, ponderation = 0 }) {
  const { etab, acteurId } = await preparerEcriture();
  const annee = await anneeDeTravail(anneeId, etab);
  const nomPropre = exigerNom(nom, 'nom de la période');
  const dates = validerDatesPeriode({ dateDebut, dateFin, annee });
  const poids = lirePourcentage(ponderation, 'pondération de la période');
  return avecVerrou(`periodes:${anneeId}`, async () => {
    const existantes = await periodesDeAnnee(anneeId);
    verifierNomPeriode(existantes, nomPropre);
    const ordre = existantes.reduce((m, p) => Math.max(m, p.ordre), 0) + 1;
    const p = await ecrire({
      store: 'periodes', module: MODULE, utilisateurId: acteurId,
      objet: { etablissementId: etab.id, anneeId, nom: nomPropre, ordre, modele: 'personnalise', ponderation: poids, ...dates },
    });
    evenements.emettre('periode:creee', { id: p.id, anneeId });
    return p;
  });
}

/** Modifie le nom ou les dates d'une période. Les pondérations se règlent ensemble (definirPonderationsPeriodes). */
export async function modifierPeriode({ id, donnees = {} }) {
  const { etab, acteurId } = await preparerEcriture();
  const existante = await periodeDeTravail(id, etab);
  const annee = await anneeDeTravail(existante.anneeId, etab);
  const objet = { id };
  if ('nom' in donnees) {
    objet.nom = exigerNom(donnees.nom, 'nom de la période');
    verifierNomPeriode(await periodesDeAnnee(existante.anneeId), objet.nom, id);
  }
  if ('dateDebut' in donnees || 'dateFin' in donnees) {
    Object.assign(objet, validerDatesPeriode({
      dateDebut: 'dateDebut' in donnees ? donnees.dateDebut : existante.dateDebut,
      dateFin: 'dateFin' in donnees ? donnees.dateFin : existante.dateFin,
      annee,
    }));
  }
  const resultat = await ecrire({ store: 'periodes', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('periode:modifiee', { id });
  return resultat;
}

/** Découpage automatique selon le type d'école : primaire → 3 trimestres ; collège, lycée → 2 semestres (sinon : trimestres). */
export const modelePourTypeEcole = (typeEcole) => (typeEcole === 'college' || typeEcole === 'lycee' ? 'semestres' : 'trimestres');

/** Découpage de l'année d'une classe : primaire → trimestres ; collège et lycée → semestres. */
export function modelePourClasse(classe, etablissement = null) {
  const niveau = niveauDeClasse(classe, etablissement);
  return NIVEAUX[niveau]?.modelePeriodes ?? null;
}

/**
 * Crée UNE SEULE FOIS les périodes d'un découpage (« trimestres » ou « semestres ») pour une année.
 * Sans `modele`, on suit le type d'école de l'établissement (ancien comportement). Aucune configuration manuelle.
 * Si l'utilisateur les supprime ensuite, elles ne reviennent pas. Silencieux en cas d'impossibilité (droits, année archivée).
 */
export function assurerPeriodes({ anneeId, modele = null }) {
  return enModeAutomatique(() => assurerPeriodesInterne({ anneeId, modele }));
}

async function assurerPeriodesInterne({ anneeId, modele }) {
  try {
    const etab = await etablissementCourant();
    const voulu = modele ?? (etab.typeEcole ? modelePourTypeEcole(etab.typeEcole) : null);
    if (!voulu) return;
    const cle = `periodesAuto:${anneeId}:${voulu}`;
    const ancienne = `periodesAuto:${anneeId}`; // ancien indicateur (un seul découpage par année)
    if (await lireParametre(cle, false)) return;
    if (!modele || voulu === modelePourTypeEcole(etab.typeEcole)) { if (await lireParametre(ancienne, false)) return; }
    const annee = await lire({ store: 'annees', id: anneeId });
    if (annee.archive) return;
    if (etab.id !== annee.etablissementId) return;
    const existantes = await periodesDeAnnee(anneeId);
    const personnalisees = existantes.some((p) => modeleDePeriode(p) === 'personnalise');
    if (!existantes.some((p) => modeleDePeriode(p) === voulu) && !(personnalisees && existantes.length > 0 && !modele)) {
      await creerPeriodesParDefaut({ anneeId, modele: voulu });
    }
    await ecrireParametre(cle, true);
  } catch { /* pas bloquant : l'utilisateur peut toujours créer les périodes à la main */ }
}

/**
 * Périodes d'UNE année, dans l'ordre (créées automatiquement à la première lecture).
 *  - avec classeId : seulement les périodes qui conviennent au niveau de la classe (3 trimestres au primaire, 2 semestres au collège et au lycée) ;
 *  - sans classeId : toutes les périodes de l'année.
 */
export async function listerPeriodes({ anneeId, classeId = null }) {
  await lire({ store: 'annees', id: anneeId });
  let modele = null;
  if (classeId) {
    const classe = await lire({ store: 'classes', id: classeId });
    modele = modelePourClasse(classe, await etablissementCourant().catch(() => null));
  }
  await assurerPeriodes({ anneeId, modele });
  const toutes = await periodesDeAnnee(anneeId);
  if (!modele) return toutes;
  return toutes.filter((p) => modeleDePeriode(p) === modele || modeleDePeriode(p) === 'personnalise');
}

/** Change l'ordre d'affichage. periodeIds doit contenir toutes les périodes de l'année, dans le nouvel ordre. */
export async function reordonnerPeriodes({ anneeId, periodeIds }) {
  const { etab, acteurId } = await preparerEcriture();
  await anneeDeTravail(anneeId, etab);
  const toutes = await periodesDeAnnee(anneeId);
  const premiere = toutes.find((p) => Array.isArray(periodeIds) && periodeIds.includes(p.id));
  const actuelles = premiere ? toutes.filter((p) => modeleDePeriode(p) === modeleDePeriode(premiere)) : toutes;
  const memes = Array.isArray(periodeIds) && periodeIds.length === actuelles.length && actuelles.every((p) => periodeIds.includes(p.id)) && new Set(periodeIds).size === periodeIds.length;
  if (!memes) {
    throw erreur('ORDRE_INVALIDE', "la nouvelle liste doit contenir toutes les périodes du même découpage, chacune une seule fois.", { titre: TITRES.CONFIG, module: MODULE });
  }
  const ordres = actuelles.map((p) => p.ordre).sort((x, y) => x - y);
  await transaction(['periodes', 'journal'], async (tx) => {
    for (let i = 0; i < periodeIds.length; i++) {
      await ecrireDans(tx, { store: 'periodes', module: MODULE, utilisateurId: acteurId, objet: { id: periodeIds[i], ordre: ordres[i] } });
    }
  });
  evenements.emettre('periode:modifiee', { anneeId });
  return periodesDeAnnee(anneeId);
}

/**
 * Règle la pondération (en %) de chaque période pour la moyenne annuelle.
 * ponderations : [{ periodeId, ponderation }] pour TOUTES les périodes de l'année ; la somme doit faire 100 %.
 */
export async function definirPonderationsPeriodes({ anneeId, ponderations }) {
  const { etab, acteurId } = await preparerEcriture();
  await anneeDeTravail(anneeId, etab);
  const toutes = await periodesDeAnnee(anneeId);
  const liste = Array.isArray(ponderations) ? ponderations : [];
  // Les pondérations se règlent par découpage : 100 % pour les trimestres, 100 % pour les semestres.
  const concernee = toutes.find((p) => liste.some((l) => l.periodeId === p.id));
  const periodes = concernee ? toutes.filter((p) => modeleDePeriode(p) === modeleDePeriode(concernee)) : toutes;
  const complet = liste.length === periodes.length && periodes.every((p) => liste.some((l) => l.periodeId === p.id));
  if (!complet) {
    throw erreur('PONDERATION_INVALIDE', "il faut une pondération pour chaque période de l'année (et une seule).", { titre: TITRES.CONFIG, module: MODULE, details: { anneeId } });
  }
  const valeurs = liste.map((l) => ({ periodeId: l.periodeId, ponderation: lirePourcentage(l.ponderation, 'pondération de la période') }));
  exigerPonderations100(valeurs.map((v) => v.ponderation), 'des pondérations des périodes');
  await transaction(['periodes', 'journal'], async (tx) => {
    for (const v of valeurs) await ecrireDans(tx, { store: 'periodes', module: MODULE, utilisateurId: acteurId, objet: { id: v.periodeId, ponderation: v.ponderation } });
  });
  evenements.emettre('periode:modifiee', { anneeId });
  return periodesDeAnnee(anneeId);
}

/** Les pondérations des périodes d'une année font-elles 100 % ? { total, coherent, periodes }. Le Module 8 l'exige pour la moyenne annuelle. */
export async function etatPonderationsPeriodes({ anneeId, classeId = null }) {
  const periodes = await listerPeriodes({ anneeId, classeId });
  const total = sommePonderations(periodes.map((p) => p.ponderation));
  return { total, coherent: periodes.length > 0 && total === 100, periodes };
}

/**
 * Supprime une période (suppression logique) avec ses configurations et ses évaluations.
 *  - Refusée (PERIODE_ARCHIVEE) si des résultats de cette période sont archivés : on la renomme plutôt.
 *  - Avertissement PERIODE_AVEC_EVALUATIONS s'il y a des évaluations (nombre de notes indiqué) ; confirme: true pour continuer.
 * Les notes déjà saisies ne sont pas effacées : elles restent en base.
 */
export async function supprimerPeriode({ id, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  const periode = await periodeDeTravail(id, etab);
  const classes = await lister({ store: 'classes', index: 'anneeId', valeur: periode.anneeId });
  let archives = 0;
  for (const c of classes) archives += await nombreArchives({ classeId: c.id, periodeId: id });
  if (archives > 0) {
    throw erreur('PERIODE_ARCHIVEE', `des résultats de la période « ${periode.nom} » sont déjà archivés (${archives} archive${archives > 1 ? 's' : ''}). Une période archivée ne peut pas être supprimée ; vous pouvez la renommer.`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { periodeId: id, archives },
    });
  }
  const evaluations = (await toutesEvaluations(etab.id)).filter((e) => e.periodeId === id);
  const configs = (await toutesConfigurations(etab.id)).filter((c) => c.periodeId === id);
  const notes = await nombreNotesEvaluations(evaluations.map((e) => e.id));
  if ((evaluations.length > 0 || notes > 0) && !confirme) {
    throw erreur('PERIODE_AVEC_EVALUATIONS', `la période « ${periode.nom} » contient ${evaluations.length} évaluation${evaluations.length > 1 ? 's' : ''} et ${notes} note${notes > 1 ? 's' : ''} saisie${notes > 1 ? 's' : ''}. La supprimer retire ses évaluations des écrans de saisie et de calcul ; les notes restent conservées. Confirmez pour continuer.`, {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { periodeId: id, evaluations: evaluations.length, notes },
    });
  }
  await transaction(['periodes', 'config_calcul', 'evaluations', 'journal'], async (tx) => {
    const date = maintenant();
    for (const e of evaluations) await ecrireDans(tx, { store: 'evaluations', module: MODULE, utilisateurId: acteurId, objet: { id: e.id, supprimeLe: date } });
    for (const c of configs) await ecrireDans(tx, { store: 'config_calcul', module: MODULE, utilisateurId: acteurId, objet: { id: c.id, supprimeLe: date } });
    await ecrireDans(tx, { store: 'periodes', module: MODULE, utilisateurId: acteurId, objet: { id, supprimeLe: date } });
  });
  evenements.emettre('periode:supprimee', { id, anneeId: periode.anneeId, evaluations: evaluations.length });
  return { ...periode, supprimeLe: true };
}

// ================================================================== CATÉGORIES D'ÉVALUATION

async function categoriesDeEtablissement(etablissementId, { inclureSupprimes = false } = {}) {
  return trierNaturel(await lister({ store: 'categories_eval', index: 'etablissementId', valeur: etablissementId, inclureSupprimes }), ['ordre']);
}

function validerNature(nature) {
  if (!Object.values(NATURE_CATEGORIE).includes(nature)) {
    throw erreur('NATURE_INVALIDE', `la nature « ${nature ?? ''} » n'existe pas. Choisissez « cours » (interrogation, devoir…) ou « composition ».`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nature'], nature },
    });
  }
  return nature;
}

/**
 * Crée les catégories standard (Interrogation, Devoir, Composition, Travaux pratiques, Travaux dirigés) la PREMIÈRE fois seulement.
 * Si l'utilisateur en supprime, elles ne reviennent pas. Sans danger si on l'appelle plusieurs fois en parallèle.
 */
export function assurerCategoriesStandards({ etablissementId }) {
  return avecVerrou(`categories:${etablissementId}`, async () => {
    await lire({ store: 'etablissements', id: etablissementId });
    const deja = await categoriesDeEtablissement(etablissementId, { inclureSupprimes: true });
    if (deja.length === 0) {
      await transaction(['categories_eval', 'journal'], async (tx) => {
        for (let i = 0; i < CATEGORIES_STANDARDS.length; i++) {
          await ecrireDans(tx, {
            store: 'categories_eval', module: MODULE,
            objet: { etablissementId, nom: CATEGORIES_STANDARDS[i].nom, nature: CATEGORIES_STANDARDS[i].nature, ordre: i + 1, standard: true },
          });
        }
      });
    }
    return categoriesDeEtablissement(etablissementId);
  });
}

/** Catégories de l'établissement (les standards sont créées au besoin), dans l'ordre. */
export function listerCategories({ etablissementId }) {
  return assurerCategoriesStandards({ etablissementId });
}

async function verifierNomCategorie({ etablissementId, nom, ignorerId }) {
  const existe = (await categoriesDeEtablissement(etablissementId)).some((c) => c.id !== ignorerId && normaliser(c.nom) === normaliser(nom));
  if (existe) {
    throw erreur('CATEGORIE_DOUBLON', `une catégorie nommée « ${nom} » existe déjà. Choisissez un autre nom.`, { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] } });
  }
}

async function toutesConfigurations(etablissementId) {
  return (await lister({ store: 'config_calcul' })).filter((c) => c.etablissementId === etablissementId);
}

async function toutesEvaluations(etablissementId) {
  return (await lister({ store: 'evaluations' })).filter((e) => e.etablissementId === etablissementId);
}

/** Où cette catégorie est-elle utilisée ? { configurations, evaluations, total }. Une catégorie utilisée ne change plus de nature et ne se supprime pas. */
export async function usageCategorie({ categorieId }) {
  const cat = await lire({ store: 'categories_eval', id: categorieId });
  const configs = (await toutesConfigurations(cat.etablissementId)).filter((c) => (c.categories || []).some((x) => x.categorieId === categorieId));
  const evaluations = (await toutesEvaluations(cat.etablissementId)).filter((e) => e.categorieId === categorieId);
  return { configurations: configs.length, evaluations: evaluations.length, total: configs.length + evaluations.length };
}

/** Crée une catégorie. donnees : { nom, nature } (« cours » ou « composition »). */
export async function creerCategorie(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture();
  await assurerCategoriesStandards({ etablissementId: etab.id });
  const nom = exigerNom(donnees.nom, 'nom de la catégorie');
  const nature = validerNature(donnees.nature ?? NATURE_CATEGORIE.COURS);
  return avecVerrou(`categories:${etab.id}`, async () => {
    await verifierNomCategorie({ etablissementId: etab.id, nom });
    const ordre = (await categoriesDeEtablissement(etab.id, { inclureSupprimes: true })).reduce((m, c) => Math.max(m, c.ordre), 0) + 1;
    const c = await ecrire({ store: 'categories_eval', module: MODULE, utilisateurId: acteurId, objet: { etablissementId: etab.id, nom, nature, ordre, standard: false } });
    evenements.emettre('categorie:creee', { id: c.id });
    return c;
  });
}

/** Renomme une catégorie ou change sa nature (cours / composition). La nature d'une catégorie utilisée ne peut plus changer. */
export async function modifierCategorie({ id, donnees = {} }) {
  const { etab, acteurId } = await preparerEcriture();
  const existante = await lire({ store: 'categories_eval', id });
  if (existante.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const objet = { id };
  if ('nom' in donnees) {
    objet.nom = exigerNom(donnees.nom, 'nom de la catégorie');
    await verifierNomCategorie({ etablissementId: etab.id, nom: objet.nom, ignorerId: id });
  }
  if ('nature' in donnees && donnees.nature !== existante.nature) {
    objet.nature = validerNature(donnees.nature);
    const usage = await usageCategorie({ categorieId: id });
    if (usage.total > 0) {
      throw erreur('CATEGORIE_UTILISEE', `la catégorie « ${existante.nom} » est déjà utilisée (${usage.configurations} configuration${usage.configurations > 1 ? 's' : ''}, ${usage.evaluations} évaluation${usage.evaluations > 1 ? 's' : ''}) : sa nature ne peut plus changer sans fausser les calculs. Créez une nouvelle catégorie à la place.`, {
        titre: TITRES.PROTEGE, module: MODULE, details: { categorieId: id, ...usage },
      });
    }
  }
  const resultat = await ecrire({ store: 'categories_eval', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('categorie:modifiee', { id });
  return resultat;
}

/** Supprime une catégorie (suppression logique) si elle n'est utilisée nulle part (CATEGORIE_UTILISEE sinon). */
export async function supprimerCategorie({ id }) {
  const { etab, acteurId } = await preparerEcriture();
  const existante = await lire({ store: 'categories_eval', id });
  if (existante.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const usage = await usageCategorie({ categorieId: id });
  if (usage.total > 0) {
    throw erreur('CATEGORIE_UTILISEE', `la catégorie « ${existante.nom} » est utilisée (${usage.configurations} configuration${usage.configurations > 1 ? 's' : ''}, ${usage.evaluations} évaluation${usage.evaluations > 1 ? 's' : ''}) : elle ne peut pas être supprimée. Retirez-la d'abord des méthodes de calcul.`, {
      titre: TITRES.PROTEGE, module: MODULE, details: { categorieId: id, ...usage },
    });
  }
  await supprimerLogique({ store: 'categories_eval', id, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('categorie:supprimee', { id });
  return { ...existante, supprimeLe: true };
}

// ================================================================== MÉTHODES DE CALCUL (configuration par classe, matière, période)

const METHODES = Object.values(METHODE_CALCUL);

const nomsMethodes = Object.freeze({
  [METHODE_CALCUL.COMPOSITION]: 'Composition uniquement',
  [METHODE_CALCUL.COURS_COMPOSITION]: 'Moyenne des cours et composition',
  [METHODE_CALCUL.PERSONNALISEE]: 'Calcul personnalisé',
});
export const nomMethode = (methode) => nomsMethodes[methode] ?? String(methode);

function validerNombreEvaluations(valeur, libelle) {
  const n = typeof valeur === 'string' ? Number(valeur.trim()) : valeur;
  if (!Number.isInteger(n) || n < 0 || n > NOMBRE_MAX_EVALUATIONS) {
    throw erreur('NOMBRE_EVALUATIONS_INVALIDE', `le nombre d'évaluations (${libelle}) doit être un nombre entier entre 0 et ${NOMBRE_MAX_EVALUATIONS}.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: [libelle], valeur },
    });
  }
  return n;
}

function validerRegleAbsence(regle = {}) {
  const sortie = {};
  for (const cle of ['absent', 'absentJustifie']) {
    const v = regle[cle] ?? REGLE_ABSENCE.EXCLURE;
    if (!Object.values(REGLE_ABSENCE).includes(v)) {
      throw erreur('REGLE_ABSENCE_INVALIDE', `la règle d'absence « ${String(v)} » n'existe pas. Choisissez « exclure » (l'évaluation n'entre pas dans le calcul) ou « zero » (comptée comme zéro).`, {
        titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['règle d\'absence'] },
      });
    }
    sortie[cle] = v;
  }
  return sortie;
}

/**
 * Vérifie et normalise une configuration. Renvoie { methode, ponderationCours, ponderationComposition, categories, composants, regleAbsence }.
 * `categories` ne garde que celles dont le nombre d'évaluations est > 0.
 * `composants` décrit le calcul à appliquer (voir formuleCalcul).
 */
function normaliserConfiguration(entree, categoriesEtab) {
  const methode = entree.methode;
  if (!METHODES.includes(methode)) {
    throw erreur('METHODE_INVALIDE', `la méthode « ${methode ?? ''} » n'existe pas. Choisissez « composition », « cours_composition » ou « personnalisee ».`, {
      titre: TITRES.CONFIG, module: MODULE, details: { methode },
    });
  }
  const parId = new Map(categoriesEtab.map((c) => [c.id, c]));
  const vues = new Set();
  const categories = [];
  for (const brut of Array.isArray(entree.categories) ? entree.categories : []) {
    const cat = parId.get(brut.categorieId);
    if (!cat) {
      throw erreur('CATEGORIE_INCONNUE', "une catégorie choisie n'existe pas (ou a été supprimée). Rechargez l'écran puis recommencez.", { titre: TITRES.CONFIG, module: MODULE, details: { categorieId: brut.categorieId } });
    }
    if (vues.has(cat.id)) {
      throw erreur('CONFIG_INVALIDE', `la catégorie « ${cat.nom} » est indiquée deux fois.`, { titre: TITRES.CONFIG, module: MODULE });
    }
    vues.add(cat.id);
    const nombre = validerNombreEvaluations(brut.nombre ?? 0, cat.nom);
    if (nombre > 0) categories.push({ categorieId: cat.id, nombre, poids: brut.poids === undefined || brut.poids === null || brut.poids === '' ? null : lirePourcentage(brut.poids, `poids de ${cat.nom}`) });
  }
  const natureDe = (id) => parId.get(id).nature;
  const cours = categories.filter((c) => natureDe(c.categorieId) === NATURE_CATEGORIE.COURS);
  const compos = categories.filter((c) => natureDe(c.categorieId) === NATURE_CATEGORIE.COMPOSITION);
  const config = { methode, ponderationCours: null, ponderationComposition: null, regleAbsence: validerRegleAbsence(entree.regleAbsence) };

  if (methode === METHODE_CALCUL.COMPOSITION) {
    if (compos.length === 0) {
      throw erreur('CONFIG_INVALIDE', 'la méthode « Composition uniquement » demande au moins une évaluation de nature « composition ». Indiquez le nombre de compositions.', { titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['composition'] } });
    }
    if (cours.length > 0) {
      throw erreur('CONFIG_INVALIDE', 'la méthode « Composition uniquement » ne prend en compte aucune évaluation de cours. Mettez leur nombre à 0 ou choisissez une autre méthode.', { titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['catégories'] } });
    }
    config.categories = compos.map((c) => ({ categorieId: c.categorieId, nombre: c.nombre, poids: null }));
    config.composants = [{ cle: 'composition', categorieIds: compos.map((c) => c.categorieId), poids: 100 }];
  } else if (methode === METHODE_CALCUL.COURS_COMPOSITION) {
    if (cours.length === 0 || compos.length === 0) {
      throw erreur('CONFIG_INVALIDE', 'la méthode « Moyenne des cours et composition » demande au moins une évaluation de cours ET au moins une composition.', { titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['catégories'] } });
    }
    const pc = lirePourcentage(entree.ponderationCours, 'pondération des cours');
    const pk = lirePourcentage(entree.ponderationComposition, 'pondération de la composition');
    exigerPonderations100([pc, pk], 'des cours et de la composition');
    config.ponderationCours = pc;
    config.ponderationComposition = pk;
    config.categories = [...cours, ...compos].map((c) => ({ categorieId: c.categorieId, nombre: c.nombre, poids: null }));
    config.composants = [
      { cle: 'cours', categorieIds: cours.map((c) => c.categorieId), poids: pc },
      { cle: 'composition', categorieIds: compos.map((c) => c.categorieId), poids: pk },
    ];
  } else {
    if (categories.length === 0) {
      throw erreur('CONFIG_INVALIDE', 'indiquez au moins une catégorie avec un nombre d\'évaluations supérieur à 0.', { titre: TITRES.CONFIG, module: MODULE, details: { champsConcernes: ['catégories'] } });
    }
    for (const c of categories) {
      if (c.poids === null) {
        throw erreur('PONDERATION_VALEUR', `indiquez le poids (en %) de la catégorie « ${parId.get(c.categorieId).nom} ».`, { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['poids'] } });
      }
      if (c.poids === 0) {
        throw erreur('PONDERATION_VALEUR', `le poids de la catégorie « ${parId.get(c.categorieId).nom} » est 0 % alors que des évaluations y sont prévues. Mettez son nombre d'évaluations à 0 ou donnez-lui un poids.`, { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['poids'] } });
      }
    }
    exigerPonderations100(categories.map((c) => c.poids), 'des poids des catégories');
    config.categories = categories;
    config.composants = categories.map((c) => ({ cle: c.categorieId, categorieIds: [c.categorieId], poids: c.poids }));
  }
  return config;
}

/** Ce qui compte vraiment dans une configuration (pour savoir si l'utilisateur a changé quelque chose). */
const empreinte = (c) => JSON.stringify({ m: c.methode, pc: c.ponderationCours, pk: c.ponderationComposition, r: c.regleAbsence, k: [...c.categories].map((x) => [x.categorieId, x.nombre, x.poids]).sort() });

async function configurationExistante({ classeId, matiereId, periodeId }) {
  const liste = await lister({ store: 'config_calcul', index: 'classeId_matiereId_periodeId', valeur: [classeId, matiereId, periodeId] });
  return liste[0] || null;
}

async function evaluationsDe({ classeId, periodeId }) {
  return lister({ store: 'evaluations', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
}

async function exigerMatiereDeClasse(classeId, matiereId) {
  const ligne = (await listerMatieresClasse({ classeId })).find((l) => l.matiereId === matiereId);
  if (!ligne) {
    throw erreur('MATIERE_NON_ASSOCIEE', "cette matière n'est pas enseignée dans cette classe. Associez-la d'abord à la classe (menu « Matières »).", {
      titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereId },
    });
  }
  return ligne;
}

/** Prépare (sans rien écrire) l'enregistrement d'UNE configuration : ce qui sera créé, supprimé, et les avertissements. */
async function preparerConfiguration({ etab, classe, periode, matiereId, entree, categoriesEtab }) {
  if (periode.anneeId !== classe.anneeId) {
    throw erreur('PERIODE_AUTRE_ANNEE', "cette période n'appartient pas à l'année scolaire de la classe.", { titre: TITRES.CONFIG, module: MODULE, details: { classeId: classe.id, periodeId: periode.id } });
  }
  await exigerMatiereDeClasse(classe.id, matiereId);
  const nouvelle = normaliserConfiguration(entree, categoriesEtab);
  const existante = await configurationExistante({ classeId: classe.id, matiereId, periodeId: periode.id });
  const modifiee = !existante || empreinte(existante) !== empreinte(nouvelle);
  const evals = (await evaluationsDe({ classeId: classe.id, periodeId: periode.id })).filter((e) => e.matiereId === matiereId);
  const voulues = new Map(); // « categorieId#numero » → true
  for (const c of nouvelle.categories) for (let n = 1; n <= c.nombre; n++) voulues.set(`${c.categorieId}#${n}`, true);
  const presentes = new Set(evals.map((e) => `${e.categorieId}#${e.numero}`));
  const aCreer = [...voulues.keys()].filter((k) => !presentes.has(k)).map((k) => { const [categorieId, numero] = k.split('#'); return { categorieId, numero: Number(numero) }; });
  const aSupprimer = evals.filter((e) => !voulues.has(`${e.categorieId}#${e.numero}`));
  const notesConcernees = modifiee && existante ? await nombreNotesEvaluations(evals.map((e) => e.id)) : await nombreNotesEvaluations(aSupprimer.map((e) => e.id));
  const archives = modifiee && existante ? await nombreArchives({ classeId: classe.id, periodeId: periode.id }) : 0;
  return { nouvelle, existante, modifiee, aCreer, aSupprimer, notesConcernees, archives, matiereId };
}

function avertissementConfiguration(plans, { classe, periode }) {
  const notes = plans.reduce((s, p) => s + p.notesConcernees, 0);
  const archives = plans.reduce((s, p) => s + p.archives, 0);
  const supprimees = plans.reduce((s, p) => s + p.aSupprimer.length, 0);
  if (notes === 0 && archives === 0) return null;
  const morceaux = [];
  if (notes > 0) morceaux.push(`${notes} note${notes > 1 ? 's sont' : ' est'} déjà saisie${notes > 1 ? 's' : ''}`);
  if (archives > 0) morceaux.push(`des résultats de cette période sont déjà archivés`);
  return erreur('CONFIG_AVEC_NOTES', `pour la classe « ${classe.nom} », période « ${periode.nom} » : ${morceaux.join(' et ')}. Changer la méthode de calcul modifiera les calculs à venir${supprimees ? ` et retirera ${supprimees} évaluation${supprimees > 1 ? 's' : ''} de la saisie` : ''} ; les notes et les résultats déjà archivés restent intacts. Confirmez pour continuer.`, {
    titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { classeId: classe.id, periodeId: periode.id, notes, archives, evaluationsRetirees: supprimees },
  });
}

/**
 * Enregistre la méthode de calcul d'une matière dans une classe pour une période, et crée les évaluations correspondantes
 * (« Interrogation 1 », « Interrogation 2 », « Composition »…). Rappeler avec les mêmes données ne change rien et ne crée aucun doublon.
 *
 * entree : { classeId, matiereId, periodeId, methode, ponderationCours?, ponderationComposition?, categories: [{ categorieId, nombre, poids? }],
 *            regleAbsence?: { absent, absentJustifie }, confirme? }
 *  - « composition » : uniquement des catégories de nature composition.
 *  - « cours_composition » : cours + composition ; ponderationCours + ponderationComposition = 100 %.
 *  - « personnalisee » : poids de chaque catégorie, somme = 100 %.
 * Si des notes existent déjà (ou des résultats archivés), avertissement CONFIG_AVEC_NOTES ; rappeler avec confirme: true.
 */
export async function enregistrerConfiguration(entree = {}) {
  return configurerPlusieurs({ ...entree, matiereIds: [entree.matiereId], periodeIds: [entree.periodeId] }).then((r) => r.resultats[0]);
}

/**
 * Applique UNE même configuration à plusieurs matières et/ou plusieurs périodes d'une classe, en une seule opération (tout ou rien).
 * Mêmes données que enregistrerConfiguration, avec matiereIds et periodeIds. Renvoie { resultats: [{ matiereId, periodeId, configuration, evaluationsCreees, evaluationsRetirees }] }.
 */
export async function configurerPlusieurs({ classeId, matiereIds, periodeIds, confirme = false, ...configuration }) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(classeId, etab);
  const matieres = [...new Set(matiereIds || [])];
  const periodesIds = [...new Set(periodeIds || [])];
  if (!matieres.length || !periodesIds.length) {
    throw erreur('CONFIG_INVALIDE', 'choisissez au moins une matière et une période.', { titre: TITRES.CONFIG, module: MODULE });
  }
  const categoriesEtab = await assurerCategoriesStandards({ etablissementId: etab.id });
  return avecVerrou(`config:${classeId}`, async () => {
    const plans = [];
    for (const periodeId of periodesIds) {
      const periode = await periodeDeTravail(periodeId, etab);
      for (const matiereId of matieres) {
        plans.push({ periode, ...(await preparerConfiguration({ etab, classe, periode, matiereId, entree: configuration, categoriesEtab })) });
      }
    }
    if (!confirme) {
      const parPeriode = new Map();
      for (const p of plans) parPeriode.set(p.periode.id, [...(parPeriode.get(p.periode.id) || []), p]);
      for (const liste of parPeriode.values()) {
        const avert = avertissementConfiguration(liste, { classe, periode: liste[0].periode });
        if (avert) throw avert;
      }
    }
    const resultats = await transaction(['config_calcul', 'evaluations', 'journal'], async (tx) => {
      const sortie = [];
      const date = maintenant();
      for (const p of plans) {
        let cfg = p.existante;
        if (p.modifiee) {
          cfg = await ecrireDans(tx, {
            store: 'config_calcul', module: MODULE, utilisateurId: acteurId,
            objet: {
              ...(p.existante ? { id: p.existante.id } : {}),
              etablissementId: etab.id, classeId, matiereId: p.matiereId, periodeId: p.periode.id, ...p.nouvelle,
            },
          });
        }
        for (const e of p.aSupprimer) await ecrireDans(tx, { store: 'evaluations', module: MODULE, utilisateurId: acteurId, objet: { id: e.id, supprimeLe: date } });
        for (const c of p.aCreer) {
          await ecrireDans(tx, {
            store: 'evaluations', module: MODULE, utilisateurId: acteurId,
            objet: { etablissementId: etab.id, classeId, matiereId: p.matiereId, periodeId: p.periode.id, categorieId: c.categorieId, numero: c.numero, libellePerso: null, date: null, obligatoire: true },
          });
        }
        sortie.push({ matiereId: p.matiereId, periodeId: p.periode.id, configuration: cfg, evaluationsCreees: p.aCreer.length, evaluationsRetirees: p.aSupprimer.length });
      }
      return sortie;
    });
    for (const r of resultats) evenements.emettre('config:modifiee', { classeId, matiereId: r.matiereId, periodeId: r.periodeId });
    return { resultats };
  });
}

/** Copie les configurations d'une période vers une autre (même classe). Celles qui existent déjà dans la période cible ne sont pas touchées. Renvoie { copiees, ignorees }. */
export async function copierConfiguration({ classeId, depuisPeriodeId, versPeriodeId }) {
  const { etab } = await preparerEcriture();
  await classeDeTravail(classeId, etab);
  if (depuisPeriodeId === versPeriodeId) {
    throw erreur('PERIODE_IDENTIQUE', 'la période source et la période cible sont identiques. Choisissez deux périodes différentes.', { titre: TITRES.SAISIE, module: MODULE });
  }
  await periodeDeTravail(depuisPeriodeId, etab, { modifiable: false });
  await periodeDeTravail(versPeriodeId, etab);
  const sources = (await toutesConfigurations(etab.id)).filter((c) => c.classeId === classeId && c.periodeId === depuisPeriodeId);
  const matieres = new Set((await listerMatieresClasse({ classeId })).map((l) => l.matiereId));
  let copiees = 0;
  let ignorees = 0;
  for (const s of sources) {
    const deja = await configurationExistante({ classeId, matiereId: s.matiereId, periodeId: versPeriodeId });
    if (deja || !matieres.has(s.matiereId)) { ignorees += 1; continue; }
    await configurerPlusieurs({
      classeId, matiereIds: [s.matiereId], periodeIds: [versPeriodeId], methode: s.methode,
      ponderationCours: s.ponderationCours, ponderationComposition: s.ponderationComposition,
      categories: s.categories, regleAbsence: s.regleAbsence,
    });
    copiees += 1;
  }
  return { copiees, ignorees };
}

/** Configuration d'une matière dans une classe pour une période, ou null si elle n'est pas encore configurée. */
export async function lireConfiguration({ classeId, matiereId, periodeId }) {
  await lire({ store: 'classes', id: classeId });
  return configurationExistante({ classeId, matiereId, periodeId });
}

/** Comme lireConfiguration, mais lève CONFIG_ABSENTE (utilisé par la saisie et le calcul avant de commencer). */
export async function exigerConfiguration({ classeId, matiereId, periodeId }) {
  const cfg = await lireConfiguration({ classeId, matiereId, periodeId });
  if (!cfg) {
    const matiere = await lireOuNull('matieres', matiereId);
    throw erreur('CONFIG_ABSENTE', `la méthode de calcul de la matière « ${matiere?.nom ?? '?'} » n'est pas encore définie pour cette période. Configurez-la dans « Évaluations et barèmes ».`, {
      titre: TITRES.CONFIG, module: MODULE, details: { classeId, matiereId, periodeId },
    });
  }
  return cfg;
}

/**
 * Supprime la configuration d'une matière pour une période, et ses évaluations (suppression logique).
 * Même avertissement que enregistrerConfiguration s'il y a des notes ou des archives (confirme: true).
 */
export async function supprimerConfiguration({ classeId, matiereId, periodeId, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(classeId, etab);
  const periode = await periodeDeTravail(periodeId, etab);
  const cfg = await configurationExistante({ classeId, matiereId, periodeId });
  if (!cfg) return null;
  const evals = (await evaluationsDe({ classeId, periodeId })).filter((e) => e.matiereId === matiereId);
  const notes = await nombreNotesEvaluations(evals.map((e) => e.id));
  const archives = await nombreArchives({ classeId, periodeId });
  if ((notes > 0 || archives > 0) && !confirme) {
    throw avertissementConfiguration([{ notesConcernees: notes, archives, aSupprimer: evals }], { classe, periode });
  }
  await transaction(['config_calcul', 'evaluations', 'journal'], async (tx) => {
    const date = maintenant();
    for (const e of evals) await ecrireDans(tx, { store: 'evaluations', module: MODULE, utilisateurId: acteurId, objet: { id: e.id, supprimeLe: date } });
    await ecrireDans(tx, { store: 'config_calcul', module: MODULE, utilisateurId: acteurId, objet: { id: cfg.id, supprimeLe: date } });
  });
  evenements.emettre('config:supprimee', { classeId, matiereId, periodeId });
  return cfg;
}

/**
 * État de la configuration d'une classe pour une période : une ligne par matière de la classe.
 * [{ matiereId, nom, coefficient, bareme, configuree, methode, nombreEvaluations, configuration }]
 * La saisie (Module 7) et le calcul (Module 8) s'en servent pour refuser de commencer tant qu'une matière n'est pas configurée.
 */
export async function etatConfiguration({ classeId, periodeId }) {
  const lignes = await listerMatieresClasse({ classeId });
  const evals = await evaluationsDe({ classeId, periodeId });
  const sortie = [];
  for (const l of lignes) {
    const cfg = await configurationExistante({ classeId, matiereId: l.matiereId, periodeId });
    sortie.push({
      matiereId: l.matiereId, nom: l.nom, coefficient: l.coefficient, bareme: l.bareme,
      configuree: !!cfg, methode: cfg ? cfg.methode : null, configuration: cfg,
      nombreEvaluations: evals.filter((e) => e.matiereId === l.matiereId).length,
    });
  }
  return sortie;
}

// ================================================================== TYPES D'ÉVALUATION (cases à cocher) ET CONFIGURATION AUTOMATIQUE

/** Les 4 rubriques proposées à l'utilisateur (nom de catégorie + nature). */
export const TYPES_EVALUATION = Object.freeze([
  Object.freeze({ cle: 'cours', nom: 'Cours', nature: NATURE_CATEGORIE.COURS, aide: 'interrogations et devoirs regroupés' }),
  Object.freeze({ cle: 'interrogation', nom: 'Interrogation', nature: NATURE_CATEGORIE.COURS, aide: '' }),
  Object.freeze({ cle: 'devoir', nom: 'Devoir', nature: NATURE_CATEGORIE.COURS, aide: '' }),
  Object.freeze({ cle: 'composition', nom: 'Composition', nature: NATURE_CATEGORIE.COMPOSITION, aide: '' }),
]);

const TYPES_PAR_DEFAUT = Object.freeze({ cours: false, interrogation: false, devoir: false, composition: true });
/** Primaire : AUCUNE note de cours, la moyenne repose uniquement sur la note de composition. */
const TYPES_PRIMAIRE = Object.freeze({ cours: false, interrogation: false, devoir: false, composition: true });
/** Collège et lycée : par défaut, note de cours ET note de composition (tant que l'école n'a pas fait un autre choix). */
const TYPES_SECONDAIRE_PAR_DEFAUT = Object.freeze({ cours: true, interrogation: false, devoir: false, composition: true });

/** Niveau d'une classe (« primaire », « college », « lycee ») ou null. */
async function niveauDe(classeId, etab) {
  if (!classeId) return null;
  try { return niveauDeClasse(await lire({ store: 'classes', id: classeId }), etab); } catch { return null; }
}

/**
 * Types cochés : { cours, interrogation, devoir, composition }.
 *  - classe du PRIMAIRE : toujours « Composition » seule (pas de note de cours) ;
 *  - classe du collège ou du lycée : le choix de l'école, à défaut « Cours » + « Composition » ;
 *  - sans classe : le choix de l'école, à défaut « Composition » seule.
 */
export async function lireTypesEvaluation({ classeId = null } = {}) {
  const etab = await etablissementCourant();
  const niveau = await niveauDe(classeId, etab);
  if (niveau === 'primaire') return { ...TYPES_PRIMAIRE };
  const v = await lireParametre(`typesEvaluation:${etab.id}`, null);
  const defaut = niveau === 'college' || niveau === 'lycee' ? TYPES_SECONDAIRE_PAR_DEFAUT : TYPES_PAR_DEFAUT;
  return { ...defaut, ...(v || {}) };
}

/** Vrai si les types d'évaluation de cette classe sont imposés (primaire : composition seule), donc non modifiables. */
export async function typesImposes({ classeId }) {
  return (await niveauDe(classeId, await etablissementCourant())) === 'primaire';
}

/** Catégorie d'un type (créée si elle n'existe pas encore). */
async function categorieDuType(type, etab) {
  const liste = await assurerCategoriesStandards({ etablissementId: etab.id });
  const trouvee = liste.find((c) => normaliser(c.nom) === normaliser(type.nom));
  return trouvee ?? creerCategorie({ nom: type.nom, nature: type.nature });
}

/** Configuration de calcul qui correspond EXACTEMENT aux types cochés (une note par rubrique, toutes de même poids). */
async function configurationDesTypes(types, etab) {
  const choisis = TYPES_EVALUATION.filter((t) => types[t.cle]);
  if (choisis.length === 0) {
    throw erreur('AUCUN_TYPE_COCHE', 'cochez au moins un type d\'évaluation (par exemple « Composition »).', { titre: TITRES.CONFIG, module: MODULE });
  }
  const cats = [];
  for (const t of choisis) cats.push({ type: t, categorie: await categorieDuType(t, etab) });
  const categories = cats.map((c) => ({ categorieId: c.categorie.id, nombre: 1 }));
  // Un seul type coché : la moyenne de la période est cette note (composition seule : méthode « composition »).
  if (cats.length === 1 && cats[0].type.nature === NATURE_CATEGORIE.COMPOSITION) return { methode: METHODE_CALCUL.COMPOSITION, categories };
  // Sinon : CHAQUE type coché compte pour la même part. Deux types → (A + B) ÷ 2 ; trois types → (A + B + C) ÷ 3 ; etc.
  const part = Math.floor(10000 / cats.length) / 100;
  const poids = cats.map(() => part);
  poids[poids.length - 1] = arrondir2(100 - part * (cats.length - 1));
  return { methode: METHODE_CALCUL.PERSONNALISEE, categories: cats.map((c, i) => ({ categorieId: c.categorie.id, nombre: 1, poids: poids[i] })) };
}

/**
 * Enregistre les types cochés. Si classeId est donné, applique aussitôt ces choix à toutes les matières et périodes de la classe
 * (avertissement CONFIG_AVEC_NOTES si des notes existent déjà : rappeler avec confirme: true).
 */
export async function definirTypesEvaluation({ types, classeId = null, confirme = false }) {
  const { etab } = await preparerEcriture();
  if (classeId && await typesImposes({ classeId })) {
    throw erreur('PRIMAIRE_COMPOSITION_SEULE', "Au primaire, il n'y a pas de note de cours : la moyenne est calculée uniquement avec la note de composition.", { titre: TITRES.CONFIG, module: MODULE });
  }
  const propres = {};
  for (const t of TYPES_EVALUATION) propres[t.cle] = !!types?.[t.cle];
  await configurationDesTypes(propres, etab); // refuse « rien de coché »
  if (classeId) {
    const classe = await lire({ store: 'classes', id: classeId });
    const matiereIds = (await listerMatieresClasse({ classeId })).map((l) => l.matiereId);
    const periodeIds = (await listerPeriodes({ anneeId: classe.anneeId, classeId })).map((p) => p.id);
    if (matiereIds.length && periodeIds.length) {
      await configurerPlusieurs({ classeId, matiereIds, periodeIds, confirme, ...(await configurationDesTypes(propres, etab)) });
    }
  }
  await ecrireParametre(`typesEvaluation:${etab.id}`, propres);
  return propres;
}

/**
 * Prépare tout ce qu'il faut pour saisir : crée (si absentes) les configurations des matières et leurs évaluations
 * d'après les types cochés. Ne modifie JAMAIS une configuration existante. Aucune action manuelle requise.
 */
export function preparerSaisie(parametres) {
  return enModeAutomatique(() => preparerSaisieInterne(parametres));
}

async function preparerSaisieInterne({ classeId, periodeId, matiereIds = [] }) {
  const { etab } = await preparerEcriture();
  const classe = await lire({ store: 'classes', id: classeId });
  const etat = await etatConfiguration({ classeId, periodeId });
  const manquantes = etat.filter((l) => !l.configuree && (!matiereIds.length || matiereIds.includes(l.matiereId))).map((l) => l.matiereId);
  if (!manquantes.length) return { configurees: 0 };
  const config = await configurationDesTypes(await lireTypesEvaluation({ classeId }), etab);
  await configurerPlusieurs({ classeId, matiereIds: manquantes, periodeIds: [periodeId], ...config });
  return { configurees: manquantes.length, classe: classe.id };
}

// ================================================================== ÉVALUATIONS

/** Texte affiché : « Interrogation 2 » si la catégorie a plusieurs évaluations dans cette matière, « Composition » sinon. */
export function libelleEvaluation({ evaluation, categorie, total }) {
  if (evaluation.libellePerso) return evaluation.libellePerso;
  return total > 1 ? `${categorie?.nom ?? '?'} ${evaluation.numero}` : (categorie?.nom ?? '?');
}

/**
 * Évaluations attendues d'une classe pour une période, dans l'ordre (matière, catégorie, numéro) :
 * [{ id, matiereId, nomMatiere, categorieId, nomCategorie, nature, numero, libelle, date, obligatoire }].
 * Seules les matières actuellement enseignées dans la classe sont listées. matiereId : limite à une matière.
 */
export async function listerEvaluations({ classeId, periodeId, matiereId }) {
  await lire({ store: 'classes', id: classeId });
  const lignes = await listerMatieresClasse({ classeId });
  const classe = await lire({ store: 'classes', id: classeId });
  const categories = new Map((await categoriesDeEtablissement(classe.etablissementId, { inclureSupprimes: true })).map((c) => [c.id, c]));
  const evals = (await evaluationsDe({ classeId, periodeId })).filter((e) => !matiereId || e.matiereId === matiereId);
  const sortie = [];
  for (const l of lignes) {
    if (matiereId && l.matiereId !== matiereId) continue;
    const deLaMatiere = evals.filter((e) => e.matiereId === l.matiereId);
    const ordonnees = [...deLaMatiere].sort((a, b) => (categories.get(a.categorieId)?.ordre ?? 0) - (categories.get(b.categorieId)?.ordre ?? 0) || a.numero - b.numero);
    for (const e of ordonnees) {
      const cat = categories.get(e.categorieId);
      const total = deLaMatiere.filter((x) => x.categorieId === e.categorieId).length;
      sortie.push({
        id: e.id, classeId, periodeId, matiereId: l.matiereId, nomMatiere: l.nom, categorieId: e.categorieId,
        nomCategorie: cat?.nom ?? '?', nature: cat?.nature ?? null, numero: e.numero,
        libelle: libelleEvaluation({ evaluation: e, categorie: cat, total }), date: e.date ?? null, obligatoire: e.obligatoire !== false,
      });
    }
  }
  return sortie;
}

/** Modifie le libellé affiché, la date ou le caractère obligatoire d'une évaluation. donnees : { libelle?, date?, obligatoire? }. */
export async function modifierEvaluation({ id, donnees = {} }) {
  const { etab, acteurId } = await preparerEcriture();
  const existante = await lire({ store: 'evaluations', id });
  if (existante.etablissementId !== etab.id) throw refuserAutreEtablissement();
  await classeDeTravail(existante.classeId, etab);
  const objet = { id };
  if ('libelle' in donnees) objet.libellePerso = nettoyer(donnees.libelle) || null;
  if ('date' in donnees) objet.date = dateFacultative(donnees.date, 'la date de l\'évaluation');
  if ('obligatoire' in donnees) objet.obligatoire = !!donnees.obligatoire;
  const resultat = await ecrire({ store: 'evaluations', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('evaluation:modifiee', { id, classeId: existante.classeId, periodeId: existante.periodeId });
  return resultat;
}

/**
 * Formule de calcul d'une matière, prête pour le Module 8 :
 * { methode, maximum, coefficient, regleAbsence, composants: [{ cle, libelle, poids, categorieIds, evaluationIds }] }.
 * La moyenne de la matière = somme(poids × moyenne du composant) / somme(poids). La moyenne d'un composant est la moyenne de ses
 * évaluations (chaque évaluation compte pour une). Lève CONFIG_ABSENTE ou BAREME_ABSENT si le calcul n'est pas possible.
 */
export async function formuleCalcul({ classeId, matiereId, periodeId }) {
  const cfg = await exigerConfiguration({ classeId, matiereId, periodeId });
  const ligne = await exigerMatiereDeClasse(classeId, matiereId);
  const bareme = await baremeEffectif({ classeId, matiereId });
  const classe = await lire({ store: 'classes', id: classeId });
  const categories = new Map((await categoriesDeEtablissement(classe.etablissementId, { inclureSupprimes: true })).map((c) => [c.id, c]));
  const evals = (await evaluationsDe({ classeId, periodeId })).filter((e) => e.matiereId === matiereId);
  const libelleDe = { cours: 'Moyenne des cours', composition: 'Composition' };
  return {
    methode: cfg.methode, maximum: bareme.maximum, coefficient: ligne.coefficient, regleAbsence: cfg.regleAbsence,
    composants: cfg.composants.map((c) => ({
      cle: c.cle,
      libelle: cfg.methode === METHODE_CALCUL.PERSONNALISEE ? (categories.get(c.categorieIds[0])?.nom ?? '?') : libelleDe[c.cle],
      poids: c.poids, categorieIds: c.categorieIds,
      evaluationIds: evals.filter((e) => c.categorieIds.includes(e.categorieId)).sort((a, b) => a.numero - b.numero).map((e) => e.id),
    })),
  };
}

// ================================================================== RÉGLAGES AUTOMATIQUES PAR NIVEAU

/** Résumé lisible des réglages d'une classe (pour l'écran « Évaluations et barèmes »). */
export async function reglagesAutomatiquesClasse({ classeId }) {
  const classe = await lire({ store: 'classes', id: classeId });
  const etab = await lireOuNull('etablissements', classe.etablissementId);
  const niveau = niveauDeClasse(classe, etab);
  const regles = NIVEAUX[niveau] ?? null;
  const types = await lireTypesEvaluation({ classeId });
  const nomsTypes = TYPES_EVALUATION.filter((t) => types[t.cle]).map((t) => t.nom);
  const periodes = await listerPeriodes({ anneeId: classe.anneeId, classeId });
  let maximum = regles?.maximum ?? null;
  try { if (classe.baremeDefautId) maximum = (await lire({ store: 'baremes', id: classe.baremeDefautId })).maximum; } catch { /* on garde le maximum du niveau */ }
  const seuil = classe.seuilReussite ?? (maximum ? maximum / 2 : null);
  return {
    classeId, nomClasse: classe.nom, niveau, libelleNiveau: regles?.libelle ?? 'Non reconnu',
    maximum, moyenneAdmission: seuil, modelePeriodes: regles?.modelePeriodes ?? null,
    periodes: periodes.map((p) => p.nom), methode: nomsTypes.length ? nomsTypes.join(' + ') : 'Composition',
    coherent: !regles || (maximum === regles.maximum),
  };
}

/**
 * Règle AUTOMATIQUEMENT tout ce qui dépend du niveau d'une classe, sans aucune action de l'utilisateur :
 *  1. barème (primaire sur 10, collège et lycée sur 20) et moyenne d'admission (la moitié : 5/10 ou 10/20) ;
 *  2. périodes (3 trimestres au primaire, 2 semestres au collège et au lycée) ;
 *  3. matières de l'école rattachées à la classe ;
 *  4. méthode de calcul et évaluations de chaque matière pour chaque période (d'après les types d'évaluation de l'école).
 * Ne modifie jamais une méthode déjà réglée, et ne fait jamais échouer l'appelant : renvoie { reglee, ... }.
 */
export function appliquerReglagesNiveau({ classeId }) {
  return enModeAutomatique(() => appliquerReglagesNiveauInterne({ classeId }));
}

async function appliquerReglagesNiveauInterne({ classeId }) {
  try {
    let classe = await lire({ store: 'classes', id: classeId });
    if (classe.archive) return { reglee: false, raison: 'classe archivée' };
    const etab = await etablissementCourant();
    if (classe.etablissementId !== etab.id) return { reglee: false, raison: 'autre établissement' };
    const niveau = niveauDeClasse(classe, etab);
    if (niveau && classe.niveau !== niveau) classe = await completerReglagesClasse({ classeId, niveau });
    try { await appliquerBaremeDuNiveau({ classeId }); } catch { /* sans droit « matières » : le barème est réparé à la première saisie */ }
    const periodes = await listerPeriodes({ anneeId: classe.anneeId, classeId });
    try { await associerToutesLesMatieres({ classeId }); } catch { /* sans droit : on garde les matières déjà associées */ }
    let configurees = 0;
    for (const p of periodes) {
      try { configurees += (await preparerSaisieInterne({ classeId, periodeId: p.id })).configurees; } catch { /* corrigé à la saisie */ }
      // Primaire : une matière encore réglée avec des notes de cours est ramenée à « composition seule » (sauf si des notes existent déjà : rien n'est touché).
      if (niveau === 'primaire') {
        try {
          const aCorriger = (await etatConfiguration({ classeId, periodeId: p.id })).filter((l) => l.configuree && l.methode !== METHODE_CALCUL.COMPOSITION).map((l) => l.matiereId);
          if (aCorriger.length) await configurerPlusieurs({ classeId, matiereIds: aCorriger, periodeIds: [p.id], ...(await configurationDesTypes({ ...TYPES_PRIMAIRE }, etab)) });
        } catch { /* des notes existent déjà (CONFIG_AVEC_NOTES) ou droit manquant : on ne touche à rien */ }
      }
    }
    return { reglee: true, niveau, periodes: periodes.length, configurees };
  } catch (e) {
    return { reglee: false, raison: e?.message ?? String(e) };
  }
}

// ------------------------------------------------------------------ installation

/** Appelé par le noyau au démarrage : remplace l'écran « Évaluations et barèmes » (il inclut les barèmes du Module 5). */
export async function installer({ enregistrerVue }) {
  enregistrerVue('evaluations', vueEvaluations);
  // Dès qu'une classe est créée ou que son niveau change, tout l'onglet « Évaluations et barèmes » se règle tout seul.
  const regler = ({ id }) => { if (id) appliquerReglagesNiveau({ classeId: id }); };
  evenements.ecouter('classe:creee', regler);
  evenements.ecouter('classe:modifiee', regler);
}
