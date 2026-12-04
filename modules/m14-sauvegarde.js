// modules/m14-sauvegarde.js — MODULE 14 : sauvegarde, exportation complète, restauration, transfert entre appareils.
// Seul ce module écrit dans « sauvegardes ». C'est aussi le seul module autorisé à lire et à remplacer l'ensemble de la base
// (restauration) : cet accès global se fait ici, en une seule transaction, et nulle part ailleurs.
//
// Règles garanties ici :
//  - une sauvegarde contient TOUT : établissements, années, classes, élèves, matières, barèmes, évaluations, notes, résultats,
//    archives (toutes les versions), journal des modifications, paramètres, et les enregistrements « supprimés »
//    (suppression logique) ; les logos (images) sont conservés ;
//  - le fichier porte une empreinte SHA-256 : un fichier modifié ou abîmé est refusé (FICHIER_ALTERE) ;
//  - mot de passe facultatif : chiffrement AES-256-GCM (clé dérivée par PBKDF2) ; sans le mot de passe, le fichier est illisible ;
//  - la restauration REMPLACE toutes les données de l'appareil, en une seule opération « tout ou rien » ; elle exige une
//    confirmation explicite et crée d'abord une copie de sécurité interne (« avant_restauration ») ;
//  - on ne restaure jamais un fichier incohérent (élèves sans classe, notes sans élève…) ;
//  - les réglages propres à l'appareil (date de dernière exportation) ne sont pas écrasés par la restauration.
// Les archives restaurées restent immuables : elles sont recopiées telles quelles (mêmes identifiants, versions et empreintes).

import {
  ouvrirBase, lire, lister, ecrire, ecrireDans, transaction, supprimerLogique, infosBase, STORES,
  erreur, TITRES, evenements, maintenant, nouvelId, lireParametre, ecrireParametre,
  enregistrerFichier, estimationStockage, demanderStockagePersistant,
} from './m01-architecture.js';
import { utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { vueSauvegarde } from '../views/m14-sauvegarde.view.js';

const MODULE = 'M14';

export const FORMAT_FICHIER = 'guinee-ecole-sauvegarde';
export const VERSION_FORMAT = 1;
/** Registres sauvegardés : tous, sauf les copies internes elles-mêmes et la file de synchronisation (recréée par le Module 15). */
export const REGISTRES_SAUVEGARDES = Object.freeze(Object.keys(STORES).filter((n) => n !== 'sauvegardes' && n !== 'sync_queue'));
/** Réglages propres à l'appareil, jamais écrasés par une restauration. */
const PREFIXE_APPAREIL = 'm14:';
export const CLE_DERNIERE_EXPORTATION = `${PREFIXE_APPAREIL}derniere_exportation`;
export const CLE_DERNIERE_AUTO = `${PREFIXE_APPAREIL}derniere_auto`;
export const INTERVALLE_AUTO_MS = 60 * 60 * 1000; // une copie interne automatique par heure au maximum
export const RAPPEL_JOURS = 7;
export const CONSERVER = Object.freeze({ automatique: 3, manuelle: 5, avant_restauration: 2 });
const ITERATIONS_PBKDF2 = 150000;

// ------------------------------------------------------------------ outils internes

async function acteur(action) {
  let u;
  try {
    u = await utilisateurCourant();
  } catch (e) {
    // Appareil neuf ou vide (changement de téléphone) : aucun établissement n'existe encore, donc aucun droit à contrôler.
    // Dès qu'un établissement existe, l'absence de choix reste une erreur.
    if (e.code === 'ETABLISSEMENT_NON_CHOISI' && (await lister({ store: 'etablissements' })).length === 0) return null;
    throw e;
  }
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action });
  return u ? u.id : null;
}

function texteStable(valeur) {
  if (Array.isArray(valeur)) return `[${valeur.map(texteStable).join(',')}]`;
  if (valeur && typeof valeur === 'object') return `{${Object.keys(valeur).sort().map((k) => `${JSON.stringify(k)}:${texteStable(valeur[k])}`).join(',')}}`;
  return JSON.stringify(valeur ?? null);
}

async function empreinte(donnees) {
  const texte = texteStable(donnees);
  const sub = globalThis.crypto && globalThis.crypto.subtle;
  if (!sub) {
    let h = 0x811c9dc5;
    for (let i = 0; i < texte.length; i++) { h ^= texte.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `fnv:${h.toString(16)}`;
  }
  const octets = await sub.digest('SHA-256', new TextEncoder().encode(texte));
  return `sha256:${[...new Uint8Array(octets)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function versBase64(octets) {
  let s = '';
  for (let i = 0; i < octets.length; i += 0x8000) s += String.fromCharCode(...octets.subarray(i, i + 0x8000));
  return btoa(s);
}
const depuisBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Rend une valeur de la base « sûre pour un fichier texte » : images (Blob) et dates sont encodées, rien n'est perdu. */
async function encoder(valeur) {
  if (typeof Blob !== 'undefined' && valeur instanceof Blob) {
    return { $blob: { type: valeur.type, donnees: versBase64(new Uint8Array(await valeur.arrayBuffer())) } };
  }
  if (valeur instanceof ArrayBuffer) return { $octets: versBase64(new Uint8Array(valeur)) };
  if (valeur instanceof Date) return { $date: valeur.toISOString() };
  if (Array.isArray(valeur)) return Promise.all(valeur.map(encoder));
  if (valeur && typeof valeur === 'object') {
    const sortie = {};
    for (const [k, v] of Object.entries(valeur)) if (v !== undefined) sortie[k] = await encoder(v);
    return sortie;
  }
  return valeur;
}

function decoder(valeur) {
  if (Array.isArray(valeur)) return valeur.map(decoder);
  if (valeur && typeof valeur === 'object') {
    if ('$blob' in valeur && Object.keys(valeur).length === 1) return new Blob([depuisBase64(valeur.$blob.donnees)], { type: valeur.$blob.type });
    if ('$octets' in valeur && Object.keys(valeur).length === 1) return depuisBase64(valeur.$octets).buffer;
    if ('$date' in valeur && Object.keys(valeur).length === 1) return new Date(valeur.$date);
    return Object.fromEntries(Object.entries(valeur).map(([k, v]) => [k, decoder(v)]));
  }
  return valeur;
}

/** Lit les registres demandés en UNE transaction (image cohérente de la base à un instant précis). */
async function lireTout(noms) {
  const db = await ouvrirBase();
  return new Promise((resolve, reject) => {
    const sortie = {};
    let tx;
    try { tx = db.transaction(noms, 'readonly'); } catch (e) { reject(erreur('SAUVEGARDE_ECHEC', `lecture de la base impossible (${e.message}).`, { titre: TITRES.PROTEGE, module: MODULE })); return; }
    for (const nom of noms) {
      const r = tx.objectStore(nom).getAll();
      r.onsuccess = () => { sortie[nom] = r.result; };
    }
    tx.oncomplete = () => resolve(sortie);
    tx.onerror = tx.onabort = () => reject(erreur('SAUVEGARDE_ECHEC', 'lecture de la base interrompue.', { titre: TITRES.PROTEGE, module: MODULE }));
  });
}

/** Remplace le contenu des registres donnés, en UNE transaction : tout est remplacé, ou rien (la base reste telle quelle). */
async function remplacerTout(noms, donnees) {
  const db = await ouvrirBase();
  return new Promise((resolve, reject) => {
    const echec = (cause) => reject(erreur('RESTAURATION_ECHEC', `la restauration a échoué et a été annulée : vos données actuelles n'ont pas été modifiées (${cause}).`, {
      titre: TITRES.PROTEGE, module: MODULE,
    }));
    let tx;
    try { tx = db.transaction(noms, 'readwrite'); } catch (e) { echec(e.message); return; }
    tx.oncomplete = () => resolve();
    tx.onabort = () => echec((tx.error && tx.error.message) || 'opération annulée');
    try {
      for (const nom of noms) {
        const magasin = tx.objectStore(nom);
        magasin.clear();
        for (const objet of donnees[nom] ?? []) magasin.put(objet);
      }
    } catch (e) {
      try { tx.abort(); } catch (_) { /* déjà annulée */ }
      echec(e.message);
    }
  });
}

/** Empreinte SHA-256 d'un jeu de données (exportée pour les tests et pour vérifier un fichier à la main). */
export const empreinteDonnees = empreinte;

const comptagesDe = (donnees) => Object.fromEntries(Object.keys(donnees).map((n) => [n, donnees[n].length]));
const totalDe = (comptages) => Object.values(comptages).reduce((s, n) => s + n, 0);

async function cleChiffrement(motDePasse, sel, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(motDePasse), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: sel, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// ------------------------------------------------------------------ cohérence (aucun orphelin)

const LIENS = [
  ['annees', 'etablissementId', 'etablissements'], ['utilisateurs', 'etablissementId', 'etablissements'],
  ['classes', 'etablissementId', 'etablissements'], ['classes', 'anneeId', 'annees'],
  ['periodes', 'anneeId', 'annees'], ['classes_enseignants', 'classeId', 'classes'], ['classes_enseignants', 'utilisateurId', 'utilisateurs'],
  ['eleves', 'classeId', 'classes'], ['matieres_classes', 'classeId', 'classes'], ['matieres_classes', 'matiereId', 'matieres'],
  ['evaluations', 'classeId', 'classes'], ['evaluations', 'periodeId', 'periodes'], ['evaluations', 'matiereId', 'matieres'],
  ['notes', 'eleveId', 'eleves'], ['notes', 'evaluationId', 'evaluations'],
  ['archives', 'classeId', 'classes'], ['archives', 'periodeId', 'periodes'], ['archives_eleves', 'archiveId', 'archives'],
];

/** Liste des liens cassés : [{ registre, id, champ, manque }]. Un fichier avec des liens cassés n'est jamais restauré. */
export function verifierCoherence(donnees) {
  const ids = {};
  for (const [nom, lignes] of Object.entries(donnees)) ids[nom] = new Set((lignes || []).map((o) => o.id));
  const anomalies = [];
  for (const [registre, champ, cible] of LIENS) {
    for (const o of donnees[registre] || []) {
      if (o[champ] != null && !(ids[cible] && ids[cible].has(o[champ]))) anomalies.push({ registre, id: o.id, champ, manque: cible });
    }
  }
  return anomalies;
}

// ------------------------------------------------------------------ construction et lecture d'un fichier

async function instantane() {
  const brut = await lireTout(REGISTRES_SAUVEGARDES);
  const donnees = {};
  for (const nom of REGISTRES_SAUVEGARDES) donnees[nom] = await encoder(brut[nom]);
  // Les réglages propres à l'appareil ne voyagent pas.
  donnees.parametres = donnees.parametres.filter((p) => !String(p.cle).startsWith(PREFIXE_APPAREIL));
  return donnees;
}

async function assemblerFichier(donnees, motDePasse) {
  const entete = {
    format: FORMAT_FICHIER, versionFormat: VERSION_FORMAT, application: 'GUINÉE ÉCOLE',
    versionBase: infosBase().version, creeLe: maintenant(), empreinte: await empreinte(donnees),
  };
  if (!motDePasse) {
    return JSON.stringify({
      ...entete, chiffre: false, comptages: comptagesDe(donnees),
      etablissements: donnees.etablissements.filter((e) => !e.supprimeLe).map((e) => ({ id: e.id, nom: e.nom })), donnees,
    });
  }
  const sel = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cle = await cleChiffrement(motDePasse, sel, ITERATIONS_PBKDF2);
  const chiffre = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cle, new TextEncoder().encode(JSON.stringify(donnees)));
  return JSON.stringify({
    ...entete, chiffre: true, kdf: { nom: 'PBKDF2-SHA256', iterations: ITERATIONS_PBKDF2, sel: versBase64(sel) },
    iv: versBase64(iv), donneesChiffrees: versBase64(new Uint8Array(chiffre)),
  });
}

const refus = (code, message, details) => erreur(code, message, { titre: TITRES.PROTEGE, module: MODULE, details });

/**
 * Lit et contrôle un fichier de sauvegarde (texte). Renvoie { entete, donnees } ou refuse :
 * FICHIER_INVALIDE, FORMAT_NON_SUPPORTE, VERSION_TROP_RECENTE, MOT_DE_PASSE_REQUIS, MOT_DE_PASSE_INCORRECT, FICHIER_ALTERE.
 */
export async function lireFichier(texte, { motDePasse } = {}) {
  let f;
  try { f = JSON.parse(texte); } catch (_) { f = null; }
  if (!f || typeof f !== 'object' || f.format !== FORMAT_FICHIER) {
    throw refus('FICHIER_INVALIDE', "ce fichier n'est pas une sauvegarde GUINÉE ÉCOLE. Choisissez un fichier créé par le bouton « Télécharger la sauvegarde ».");
  }
  if (f.versionFormat > VERSION_FORMAT) throw refus('FORMAT_NON_SUPPORTE', "ce fichier a été créé par une version plus récente du format de sauvegarde. Mettez l'application à jour.");
  if (f.versionBase > infosBase().version) throw refus('VERSION_TROP_RECENTE', "cette sauvegarde vient d'une version plus récente de l'application. Mettez l'application à jour avant de la restaurer.");
  let donnees = f.donnees;
  if (f.chiffre) {
    if (!motDePasse) throw refus('MOT_DE_PASSE_REQUIS', 'cette sauvegarde est protégée par un mot de passe. Saisissez-le pour la lire.');
    try {
      const cle = await cleChiffrement(motDePasse, depuisBase64(f.kdf.sel), f.kdf.iterations);
      const clair = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: depuisBase64(f.iv) }, cle, depuisBase64(f.donneesChiffrees));
      donnees = JSON.parse(new TextDecoder().decode(clair));
    } catch (_) {
      throw refus('MOT_DE_PASSE_INCORRECT', 'le mot de passe est incorrect (ou le fichier est abîmé). Vérifiez-le et recommencez.');
    }
  }
  if (!donnees || typeof donnees !== 'object') throw refus('FICHIER_INVALIDE', 'ce fichier de sauvegarde est vide ou incomplet.');
  if ((await empreinte(donnees)) !== f.empreinte) {
    throw refus('FICHIER_ALTERE', "ce fichier a été modifié ou abîmé depuis sa création (empreinte différente). Il ne sera pas restauré : utilisez une copie intacte.");
  }
  for (const [nom, lignes] of Object.entries(donnees)) {
    if (!REGISTRES_SAUVEGARDES.includes(nom)) throw refus('FICHIER_INVALIDE', `ce fichier contient un registre inconnu (« ${nom} »).`, { registre: nom });
    const cle = STORES[nom].cle || 'id';
    if (!Array.isArray(lignes) || lignes.some((o) => !o || typeof o !== 'object' || o[cle] === undefined || o[cle] === null)) {
      throw refus('FICHIER_INVALIDE', `le registre « ${nom} » de ce fichier est abîmé.`, { registre: nom });
    }
  }
  return { entete: { ...f, donnees: undefined, donneesChiffrees: undefined }, donnees };
}

// ------------------------------------------------------------------ copies internes

async function purger(type) {
  const metas = (await listerMetas()).filter((m) => m.type === type);
  for (const m of metas.slice(CONSERVER[type])) {
    await ecrire({ store: 'sauvegardes', module: MODULE, objet: { id: `contenu:${m.id}`, contenu: null } });
    await supprimerLogique({ store: 'sauvegardes', id: m.id, module: MODULE });
  }
}

/** Métadonnées des copies internes (jamais le contenu), de la plus récente à la plus ancienne. */
async function listerMetas() {
  const l = await lister({ store: 'sauvegardes', index: 'date', plage: { min: '', max: '\uffff' } });
  return l.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/**
 * Crée une copie interne (dans l'appareil) : type « manuelle », « automatique » ou « avant_restauration ».
 * Les copies internes protègent contre une fausse manœuvre, PAS contre la perte de l'appareil ou l'effacement des données du
 * navigateur : le fichier téléchargé (exporterSauvegarde) reste indispensable.
 */
export async function creerCopieInterne({ type = 'manuelle' } = {}) {
  if (!CONSERVER[type]) throw refus('TYPE_INVALIDE', `le type de copie « ${type} » n'existe pas.`);
  const donnees = await instantane();
  const texte = await assemblerFichier(donnees, null);
  const comptages = comptagesDe(donnees);
  const id = nouvelId();
  const meta = { id, type, date: maintenant(), taille: texte.length, comptages, total: totalDe(comptages), versionBase: infosBase().version };
  await transaction(['sauvegardes'], async (tx) => {
    await ecrireDans(tx, { store: 'sauvegardes', module: MODULE, objet: meta });
    await ecrireDans(tx, { store: 'sauvegardes', module: MODULE, objet: { id: `contenu:${id}`, metaId: id, contenu: texte } });
  });
  await purger(type);
  if (type === 'automatique') await ecrireParametre(CLE_DERNIERE_AUTO, meta.date);
  return meta;
}

/** Copie interne manuelle demandée par l'utilisateur (droit « sauvegarder »). */
export async function creerSauvegardeManuelle() {
  await acteur(ACTIONS.SAUVEGARDER);
  return creerCopieInterne({ type: 'manuelle' });
}

export async function listerSauvegardes() {
  return listerMetas();
}

/**
 * Copie interne automatique : une par heure au maximum, jamais sur une base vide. { force } ignore le délai.
 * Renvoie la copie créée, ou null si rien n'était à faire.
 */
export async function sauvegardeAutomatique({ force = false } = {}) {
  const derniere = await lireParametre(CLE_DERNIERE_AUTO, null);
  if (!force && derniere && Date.now() - new Date(derniere).getTime() < INTERVALLE_AUTO_MS) return null;
  const brut = await lireTout(REGISTRES_SAUVEGARDES);
  if (totalDe(comptagesDe(brut)) === 0) return null;
  return creerCopieInterne({ type: 'automatique' });
}

// ------------------------------------------------------------------ exportation (fichier)

/**
 * Construit le fichier de sauvegarde complet : { nom, texte, taille, chiffre, comptages }. Sans téléchargement (voir exporterSauvegarde).
 * motDePasse facultatif : chiffre le fichier (à ne pas perdre : sans lui, la sauvegarde est inutilisable).
 */
export async function construireSauvegarde({ motDePasse } = {}) {
  await acteur(ACTIONS.SAUVEGARDER);
  if (motDePasse !== undefined && motDePasse !== null && motDePasse !== '' && String(motDePasse).length < 6) {
    throw refus('MOT_DE_PASSE_TROP_COURT', 'le mot de passe doit contenir au moins 6 caractères.');
  }
  const donnees = await instantane();
  const texte = await assemblerFichier(donnees, motDePasse || null);
  const date = maintenant().replace(/[:T]/g, '-').slice(0, 16);
  return { nom: `guinee-ecole-sauvegarde-${date}.json`, texte, taille: texte.length, chiffre: !!motDePasse, comptages: comptagesDe(donnees) };
}

/** Construit puis télécharge le fichier de sauvegarde, et note la date de dernière exportation. */
export async function exporterSauvegarde({ motDePasse } = {}) {
  const f = await construireSauvegarde({ motDePasse });
  await enregistrerFichier({ nom: f.nom, contenu: f.texte, type: 'application/json' });
  await ecrireParametre(CLE_DERNIERE_EXPORTATION, maintenant());
  evenements.emettre('sauvegarde:exportee', { nom: f.nom, chiffre: f.chiffre });
  return { nom: f.nom, taille: f.taille, chiffre: f.chiffre, comptages: f.comptages };
}

// ------------------------------------------------------------------ envoi (WhatsApp, e-mail, Drive)

const CLE_CONTACT_WHATSAPP = `${PREFIXE_APPAREIL}envoi_whatsapp`;
const CLE_CONTACT_EMAIL = `${PREFIXE_APPAREIL}envoi_email`;

/** Contacts mémorisés pour l'envoi de la sauvegarde : { whatsapp, email } (chaînes, vides si non renseignés). */
export async function lireContactsEnvoi() {
  return { whatsapp: (await lireParametre(CLE_CONTACT_WHATSAPP, '')) || '', email: (await lireParametre(CLE_CONTACT_EMAIL, '')) || '' };
}

/**
 * Mémorise le numéro WhatsApp (indicatif + numéro, ex. 224 620 00 00 00 ; « + » et espaces acceptés) et/ou l'e-mail.
 * Une valeur vide efface le contact. Renvoie les valeurs nettoyées.
 */
export async function definirContactsEnvoi({ whatsapp = '', email = '' } = {}) {
  let tel = String(whatsapp ?? '').replace(/[\s.\-()]/g, '').replace(/^\+/, '').replace(/^00/, '');
  if (tel && !/^\d{8,15}$/.test(tel)) {
    throw refus('NUMERO_INVALIDE', 'le numéro WhatsApp doit contenir l\'indicatif du pays puis le numéro, par exemple 224620000000 (8 à 15 chiffres).');
  }
  const mail = String(email ?? '').trim();
  if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail)) {
    throw refus('EMAIL_INVALIDE', 'l\'adresse e-mail n\'est pas valable (exemple : nom@exemple.com).');
  }
  await ecrireParametre(CLE_CONTACT_WHATSAPP, tel);
  await ecrireParametre(CLE_CONTACT_EMAIL, mail);
  return { whatsapp: tel, email: mail };
}

/** Construit la sauvegarde pour l'envoyer (sans la télécharger) et note la date de dernière exportation. Renvoie { nom, texte, taille, chiffre }. */
export async function preparerEnvoi({ motDePasse } = {}) {
  const f = await construireSauvegarde({ motDePasse });
  await ecrireParametre(CLE_DERNIERE_EXPORTATION, maintenant());
  evenements.emettre('sauvegarde:exportee', { nom: f.nom, chiffre: f.chiffre });
  return { nom: f.nom, texte: f.texte, taille: f.taille, chiffre: f.chiffre };
}

// ------------------------------------------------------------------ restauration

/**
 * Aperçu AVANT de restaurer, sans rien modifier : contenu du fichier, contenu actuel, avertissements.
 * Refuse un fichier invalide, altéré, protégé (mot de passe), trop récent ou incohérent.
 */
export async function apercuRestauration({ texte, motDePasse }) {
  await acteur(ACTIONS.SAUVEGARDER);
  const { entete, donnees } = await lireFichier(texte, { motDePasse });
  const anomalies = verifierCoherence(donnees);
  if (anomalies.length) {
    throw refus('RESTAURATION_INCOHERENTE', `cette sauvegarde est incohérente (${anomalies.length} lien${anomalies.length > 1 ? 's' : ''} cassé${anomalies.length > 1 ? 's' : ''}, par exemple des élèves sans classe). Elle ne sera pas restaurée.`, { anomalies: anomalies.slice(0, 20), total: anomalies.length });
  }
  const actuel = comptagesDe(await lireTout(REGISTRES_SAUVEGARDES));
  const fichier = comptagesDe(donnees);
  const avertissements = [];
  if (totalDe(actuel) > 0) avertissements.push("Toutes les données actuellement sur cet appareil seront REMPLACÉES par celles du fichier. Une copie de sécurité interne sera créée juste avant.");
  if (entete.versionBase < infosBase().version) avertissements.push("Cette sauvegarde a été créée avec une version plus ancienne de l'application ; elle sera restaurée telle quelle.");
  return {
    creeLe: entete.creeLe, versionBase: entete.versionBase, chiffre: !!entete.chiffre,
    etablissements: donnees.etablissements.filter((e) => !e.supprimeLe).map((e) => ({ id: e.id, nom: e.nom })),
    comptagesFichier: fichier, comptagesActuels: actuel, totalFichier: totalDe(fichier), totalActuel: totalDe(actuel), avertissements,
  };
}

async function appliquer({ donnees }) {
  const actuelsAppareil = (await lireTout(['parametres'])).parametres.filter((p) => String(p.cle).startsWith(PREFIXE_APPAREIL));
  const aEcrire = {
    ...Object.fromEntries(REGISTRES_SAUVEGARDES.map((n) => [n, decoder(donnees[n] ?? [])])),
  };
  aEcrire.parametres = [...aEcrire.parametres.filter((p) => !String(p.cle).startsWith(PREFIXE_APPAREIL)), ...actuelsAppareil];
  await remplacerTout(REGISTRES_SAUVEGARDES, aEcrire);
  return comptagesDe(aEcrire);
}

/**
 * Restaure un fichier de sauvegarde : { texte, motDePasse?, confirme }. REMPLACE toutes les données de l'appareil.
 * Sans confirme: true → CONFIRMATION_REQUISE (rien n'est modifié). Copie de sécurité interne créée d'abord. Tout ou rien.
 */
export async function restaurer({ texte, motDePasse, confirme = false }) {
  await acteur(ACTIONS.SAUVEGARDER);
  const apercu = await apercuRestauration({ texte, motDePasse });
  if (!confirme) {
    throw erreur('CONFIRMATION_REQUISE', "la restauration remplace TOUTES les données de cet appareil par celles de la sauvegarde. Confirmez pour continuer : une copie de sécurité sera créée avant.", {
      titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { apercu },
    });
  }
  const { donnees } = await lireFichier(texte, { motDePasse });
  let securite = null;
  if (apercu.totalActuel > 0) securite = await creerCopieInterne({ type: 'avant_restauration' });
  const comptages = await appliquer({ donnees });
  evenements.emettre('base:restauree', { comptages, copieSecuriteId: securite ? securite.id : null });
  return { comptages, copieSecuriteId: securite ? securite.id : null };
}

/** Restaure une copie interne (ex. pour annuler une restauration). Mêmes protections que restaurer(). */
export async function restaurerCopieInterne({ id, confirme = false }) {
  await acteur(ACTIONS.SAUVEGARDER);
  let contenu;
  try {
    contenu = (await lire({ store: 'sauvegardes', id: `contenu:${id}` })).contenu;
  } catch (_) { contenu = null; }
  if (!contenu) throw refus('COPIE_INTROUVABLE', "cette copie interne n'existe plus (les plus anciennes sont supprimées automatiquement).");
  return restaurer({ texte: contenu, confirme });
}

// ------------------------------------------------------------------ état (pour l'écran)

/** État des sauvegardes : dernière exportation, rappel, copies internes, espace utilisé, stockage persistant. */
export async function etatSauvegarde() {
  const derniereExportation = await lireParametre(CLE_DERNIERE_EXPORTATION, null);
  const copies = await listerMetas();
  const comptages = comptagesDe(await lireTout(REGISTRES_SAUVEGARDES));
  const total = totalDe(comptages);
  const jours = derniereExportation ? Math.floor((Date.now() - new Date(derniereExportation).getTime()) / 86400000) : null;
  const stockage = await estimationStockage();
  return {
    derniereExportation, joursDepuisExportation: jours,
    rappelNecessaire: total > 0 && (jours === null || jours >= RAPPEL_JOURS),
    copiesInternes: copies.length, derniereCopieInterne: copies[0] ? copies[0].date : null,
    nombreEnregistrements: total, comptages,
    stockage: { ...stockage, pourcentage: stockage.utilise != null && stockage.quota ? Math.round((stockage.utilise / stockage.quota) * 1000) / 10 : null },
  };
}

export const demanderPersistance = () => demanderStockagePersistant();

// ------------------------------------------------------------------ planification et installation

let minuterie = null;
let arret = null;

/** Arrête la sauvegarde automatique planifiée (utile aux tests). */
export function arreterPlanification() {
  if (minuterie) clearTimeout(minuterie);
  minuterie = null;
  if (arret) arret();
  arret = null;
}

function planifier(delaiMs) {
  if (minuterie) clearTimeout(minuterie);
  minuterie = setTimeout(async () => {
    minuterie = null;
    try { await sauvegardeAutomatique(); } catch (e) { console.error('Sauvegarde automatique impossible', e); }
  }, delaiMs);
}

/** Appelé par le noyau au démarrage : branche l'écran et la sauvegarde automatique (au démarrage, puis après les modifications). */
export async function installer({ enregistrerVue }) {
  enregistrerVue('sauvegarde', vueSauvegarde);
  arreterPlanification();
  arret = evenements.ecouter('donnees:change', ({ store }) => { if (store !== 'sauvegardes' && store !== 'parametres') planifier(30000); });
  planifier(5000);
}
