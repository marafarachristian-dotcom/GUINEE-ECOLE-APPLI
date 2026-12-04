// modules/m15-horsligne-sync.js — MODULE 15 : fonctionnement hors ligne, installation (PWA) et synchronisation FACULTATIVE.
// Seul ce module écrit dans « sync_queue » et seul il fait des requêtes réseau — et seulement via un « transport »
// que l'on branche explicitement (definirTransport). Sans transport, l'application reste 100 % locale.
//
// Principe de la synchronisation (aucun écrasement silencieux, aucun doublon, reprise après interruption) :
//  - sync_queue sert de REGISTRE : une ligne par élément (store + id) avec l'état « en_attente », « synchronise » ou « conflit ».
//  - Pousser : on envoie les éléments modifiés localement ; le serveur répond ok, ou conflit s'il a une version plus récente.
//  - Tirer  : on applique les changements distants ; si l'élément a AUSSI changé ici → conflit conservé, rien n'est écrasé.
//  - Un conflit reste en attente jusqu'à resoudreConflit({ id, choix: 'local' | 'distant' }).
//  - Le registre et le curseur sont enregistrés après chaque lot : une coupure laisse tout reprendre là où il en était.
//  - Exclus : journal, sauvegardes, paramètres de l'appareil, registre de synchronisation et toute donnée « simulation: true ».
//  - Archives : jamais modifiées ; une archive distante absente ici est simplement ajoutée.
//
// Contrat d'un transport : {
//   nom: 'texte',
//   async pousser(lot)  // lot = [{ store, objet, empreinteConnue }] → [{ store, id, statut: 'ok', empreinte } | { store, id, statut: 'conflit', distant: { objet, empreinte } }]
//   async tirer({ curseur }) // → { changements: [{ store, objet, empreinte }], curseur }
// }

import {
  lire, lister, ecrire, ecrireDans, transaction, erreur, TITRES, evenements, STORES,
  lireParametre, ecrireParametre, demanderStockagePersistant, estimationStockage,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';

const MODULE = 'M15';
const TAILLE_LOT = 50;
const NON_SYNCHRONISES = new Set(['journal', 'sync_queue', 'sauvegardes', 'parametres']);

export { demanderStockagePersistant };

// ------------------------------------------------------------------ service worker et réseau

let miseAJourEnAttente = null; // registration.waiting

/** Enregistre le Service Worker (cache hors ligne). Renvoie { etat: 'enregistre' | 'non_supporte' | 'erreur', miseAJourDisponible }. */
export async function enregistrerServiceWorker({ chemin = 'sw.js' } = {}) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return { etat: 'non_supporte', miseAJourDisponible: false };
  try {
    const reg = await navigator.serviceWorker.register(chemin);
    if (!reg) return { etat: 'non_supporte', miseAJourDisponible: false }; // navigateur ou contexte qui bloque les Service Workers
    const signaler = (worker) => {
      if (worker && navigator.serviceWorker.controller) {
        miseAJourEnAttente = worker;
        evenements.emettre('app:mise-a-jour', {});
      }
    };
    if (reg.waiting) signaler(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nouveau = reg.installing;
      if (nouveau) nouveau.addEventListener('statechange', () => { if (nouveau.state === 'installed') signaler(reg.waiting || nouveau); });
    });
    return { etat: 'enregistre', miseAJourDisponible: Boolean(miseAJourEnAttente) };
  } catch (e) {
    console.error('Service Worker non enregistré', e);
    return { etat: 'erreur', miseAJourDisponible: false };
  }
}

/** Active la nouvelle version de l'application (après accord de l'utilisateur) puis recharge. Les données ne sont pas touchées. */
export function activerMiseAJour() {
  if (!miseAJourEnAttente) return false;
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  miseAJourEnAttente.postMessage({ type: 'ACTIVER' });
  return true;
}

export const miseAJourDisponible = () => Boolean(miseAJourEnAttente);

// ------------------------------------------------------------------ transport et réglages

let transport = null;
/** Branche (ou retire avec null) le transport de synchronisation. Sans transport : application 100 % locale. */
export function definirTransport(t) {
  if (t !== null && (typeof t.pousser !== 'function' || typeof t.tirer !== 'function')) {
    throw erreur('TRANSPORT_INVALIDE', "le transport de synchronisation doit fournir « pousser » et « tirer ».", { titre: TITRES.CONFIG, module: MODULE });
  }
  transport = t;
}

async function acteur() {
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.SAUVEGARDER });
  return u ? u.id : null;
}

/** Active ou désactive la synchronisation sur cet appareil (désactivée par défaut). */
export async function activerSynchronisation({ actif }) {
  await acteur();
  await ecrireParametre('sync_active', Boolean(actif));
  return Boolean(actif);
}

const cleCurseur = 'sync_curseur';
const idLigne = (store, id) => `${store}:${id}`;

async function lignesRegistre() {
  const lignes = await lister({ store: 'sync_queue' });
  return new Map(lignes.map((l) => [l.id, l]));
}

async function ecrireLigne(ligne, utilisateurId) {
  return ecrire({ store: 'sync_queue', objet: ligne, utilisateurId, module: MODULE });
}

/** État pour l'affichage : réseau, stockage, synchronisation. */
export async function etatReseau() {
  const lignes = await lister({ store: 'sync_queue' });
  const stockage = await estimationStockage().catch(() => ({ utilise: null, quota: null }));
  let persistant = false;
  try { persistant = Boolean(navigator.storage && (await navigator.storage.persisted())); } catch { /* inconnu */ }
  return {
    enLigne: typeof navigator === 'undefined' ? true : navigator.onLine,
    stockagePersistant: persistant,
    stockage,
    synchronisationActive: Boolean(await lireParametre('sync_active', false)),
    transportConfigure: Boolean(transport),
    enAttente: lignes.filter((l) => l.etat === 'en_attente').length,
    conflits: lignes.filter((l) => l.etat === 'conflit').length,
    miseAJourDisponible: Boolean(miseAJourEnAttente),
  };
}

// ------------------------------------------------------------------ préparation (détection des changements locaux)

/** Éléments synchronisables d'un registre, sans les données de simulation. */
async function elementsLocaux(store) {
  return (await lister({ store, inclureSupprimes: true })).filter((o) => o.simulation !== true);
}

/**
 * Repère les éléments créés ou modifiés depuis la dernière synchronisation et les place « en_attente ».
 * Renvoie le nombre d'éléments à envoyer. Ne modifie jamais les données de l'application.
 */
export async function preparerSynchronisation() {
  const utilisateurId = await acteur();
  const registre = await lignesRegistre();
  let n = 0;
  for (const store of Object.keys(STORES)) {
    if (NON_SYNCHRONISES.has(store)) continue;
    for (const objet of await elementsLocaux(store)) {
      const id = idLigne(store, objet.id);
      const ligne = registre.get(id);
      const version = objet.version ?? 1;
      if (ligne && ligne.etat === 'conflit') continue; // reste en conflit jusqu'à décision
      if (ligne && ligne.versionSynchronisee === version) continue; // déjà synchronisé
      if (ligne && ligne.etat === 'en_attente' && ligne.versionLocale === version) { n++; continue; }
      await ecrireLigne({ id, store, entiteId: objet.id, operation: 'upsert', versionLocale: version, versionSynchronisee: ligne?.versionSynchronisee ?? null, empreinteDistante: ligne?.empreinteDistante ?? null, etat: 'en_attente' }, utilisateurId);
      n++;
    }
  }
  return n;
}

// ------------------------------------------------------------------ application d'un changement distant

/** Écrit un élément distant localement, en tant que module propriétaire du registre. Les archives existantes ne sont jamais touchées. */
async function appliquerDistant({ store, objet }, utilisateurId) {
  const def = STORES[store];
  if (!def) return null; // registre inconnu de cette version : ignoré
  const existant = await lire({ store, id: objet.id, inclureSupprimes: true }).catch((e) => (e.code === 'ENREGISTREMENT_ABSENT' ? null : Promise.reject(e)));
  if (store === 'archives' && existant) return existant; // immuable
  const { version, modifieLe, ...champs } = objet;
  return ecrire({ store, objet: { ...champs }, utilisateurId, module: def.proprietaire });
}

// ------------------------------------------------------------------ synchronisation

/**
 * Synchronise avec le transport branché : pousse puis tire. Reprend où elle s'était arrêtée après une coupure.
 * Erreurs : SYNC_DESACTIVEE, SYNC_NON_CONFIGUREE, HORS_LIGNE (aucune donnée n'est touchée).
 * Renvoie { envoyes, recus, conflits, ignores }.
 */
export async function synchroniser() {
  const utilisateurId = await acteur();
  if (!(await lireParametre('sync_active', false))) {
    throw erreur('SYNC_DESACTIVEE', "la synchronisation est désactivée. Activez-la d'abord ; l'application fonctionne très bien sans.", { titre: TITRES.CONFIG, module: MODULE, niveau: 'avertissement' });
  }
  if (!transport) {
    throw erreur('SYNC_NON_CONFIGUREE', "aucun service de synchronisation n'est configuré sur cet appareil.", { titre: TITRES.CONFIG, module: MODULE, niveau: 'avertissement' });
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw erreur('HORS_LIGNE', "pas de connexion Internet. Vos données restent sur cet appareil ; réessayez quand la connexion revient.", { titre: TITRES.SYSTEME, module: MODULE, niveau: 'avertissement' });
  }
  const bilan = { envoyes: 0, recus: 0, conflits: 0, ignores: 0 };
  await preparerSynchronisation();

  // 1) Pousser, par lots ; le registre est mis à jour après chaque lot.
  let registre = await lignesRegistre();
  const attente = [...registre.values()].filter((l) => l.etat === 'en_attente');
  for (let i = 0; i < attente.length; i += TAILLE_LOT) {
    const lot = attente.slice(i, i + TAILLE_LOT);
    const items = [];
    for (const l of lot) {
      try {
        items.push({ ligne: l, objet: await lire({ store: l.store, id: l.entiteId, inclureSupprimes: true }) });
      } catch (e) { if (e.code !== 'ENREGISTREMENT_ABSENT') throw e; }
    }
    const reponses = await transport.pousser(items.map(({ ligne, objet }) => ({ store: ligne.store, objet, empreinteConnue: ligne.empreinteDistante })));
    for (const { ligne, objet } of items) {
      const r = reponses.find((x) => x.store === ligne.store && x.id === ligne.entiteId);
      if (!r) continue; // pas de réponse : reste en attente, repris la prochaine fois
      if (r.statut === 'ok') {
        await ecrireLigne({ id: ligne.id, etat: 'synchronise', versionSynchronisee: objet.version ?? 1, versionLocale: objet.version ?? 1, empreinteDistante: r.empreinte, distant: null }, utilisateurId);
        bilan.envoyes++;
      } else if (r.statut === 'conflit') {
        await ecrireLigne({ id: ligne.id, etat: 'conflit', distant: r.distant }, utilisateurId);
        bilan.conflits++;
      }
    }
  }

  // 2) Tirer, par lots, en mémorisant le curseur après chaque lot.
  registre = await lignesRegistre();
  let curseur = await lireParametre(cleCurseur, null);
  for (;;) {
    const rep = await transport.tirer({ curseur });
    for (const ch of rep.changements || []) {
      if (!ch.objet || ch.objet.simulation === true || NON_SYNCHRONISES.has(ch.store) || !STORES[ch.store]) { bilan.ignores++; continue; }
      const id = idLigne(ch.store, ch.objet.id);
      const ligne = registre.get(id);
      if (ligne && ligne.empreinteDistante === ch.empreinte) { bilan.ignores++; continue; } // déjà connu : pas de doublon
      const localModifie = ligne && (ligne.etat === 'en_attente' || ligne.etat === 'conflit');
      const existe = await lire({ store: ch.store, id: ch.objet.id, inclureSupprimes: true }).then(() => true, (e) => (e.code === 'ENREGISTREMENT_ABSENT' ? false : Promise.reject(e)));
      if (existe && !ligne) {
        // Élément local jamais synchronisé, présent aussi à distance : on ne choisit pas à la place de l'utilisateur.
        await ecrireLigne({ id, store: ch.store, entiteId: ch.objet.id, operation: 'upsert', versionLocale: (await lire({ store: ch.store, id: ch.objet.id, inclureSupprimes: true })).version ?? 1, versionSynchronisee: null, empreinteDistante: null, etat: 'conflit', distant: { objet: ch.objet, empreinte: ch.empreinte } }, utilisateurId);
        registre.set(id, { etat: 'conflit' });
        bilan.conflits++;
      } else if (localModifie) {
        await ecrireLigne({ id, store: ch.store, entiteId: ch.objet.id, operation: 'upsert', etat: 'conflit', distant: { objet: ch.objet, empreinte: ch.empreinte } }, utilisateurId);
        bilan.conflits++;
      } else {
        const ecrit = await appliquerDistant(ch, utilisateurId);
        const v = ecrit ? ecrit.version ?? 1 : 1;
        await ecrireLigne({ id, store: ch.store, entiteId: ch.objet.id, operation: 'upsert', versionLocale: v, versionSynchronisee: v, empreinteDistante: ch.empreinte, etat: 'synchronise', distant: null }, utilisateurId);
        registre.set(id, { empreinteDistante: ch.empreinte, etat: 'synchronise' });
        bilan.recus++;
      }
    }
    if (rep.curseur !== undefined) { await ecrireParametre(cleCurseur, rep.curseur); curseur = rep.curseur; }
    if (!rep.suite) break;
  }
  await ecrireParametre('sync_derniere', new Date().toISOString());
  evenements.emettre('sync:terminee', bilan);
  return bilan;
}

// ------------------------------------------------------------------ conflits

/** Conflits en attente de décision : [{ id, store, entiteId, local, distant }] (rien n'a été écrasé). */
export async function listerConflits() {
  const lignes = (await lister({ store: 'sync_queue', index: 'etat', valeur: 'conflit' }));
  const sortie = [];
  for (const l of lignes) {
    const local = await lire({ store: l.store, id: l.entiteId, inclureSupprimes: true }).catch(() => null);
    sortie.push({ id: l.id, store: l.store, entiteId: l.entiteId, local, distant: l.distant?.objet ?? null });
  }
  return sortie;
}

/**
 * Tranche un conflit. choix : 'local' (garder cette version ; elle sera renvoyée) ou 'distant' (adopter la version distante).
 * Dans les deux cas l'autre version reste dans le journal de l'application (distant) ou sur le serveur (local).
 */
export async function resoudreConflit({ id, choix }) {
  const utilisateurId = await acteur();
  if (!['local', 'distant'].includes(choix)) {
    throw erreur('CHOIX_INVALIDE', "choisissez « local » (garder cet appareil) ou « distant » (adopter l'autre version).", { titre: TITRES.SAISIE, module: MODULE });
  }
  const ligne = await lire({ store: 'sync_queue', id });
  if (ligne.etat !== 'conflit') {
    throw erreur('PAS_UN_CONFLIT', "cet élément n'est pas en conflit.", { titre: TITRES.SAISIE, module: MODULE });
  }
  if (choix === 'local') {
    // On garde le local : il est renvoyé au prochain envoi en prenant pour base la version distante vue.
    await ecrireLigne({ id, etat: 'en_attente', empreinteDistante: ligne.distant?.empreinte ?? ligne.empreinteDistante, distant: null }, utilisateurId);
  } else {
    const ecrit = await appliquerDistant({ store: ligne.store, objet: ligne.distant.objet }, utilisateurId);
    const v = ecrit ? ecrit.version ?? 1 : 1;
    await ecrireLigne({ id, etat: 'synchronise', versionLocale: v, versionSynchronisee: v, empreinteDistante: ligne.distant.empreinte, distant: null }, utilisateurId);
  }
  evenements.emettre('sync:conflit-resolu', { id, choix });
  return { id, choix };
}

// ------------------------------------------------------------------ installation dans l'application

/** Appelé par le noyau au démarrage : enregistre le Service Worker et affiche l'état hors ligne / la mise à jour dans l'en-tête. */
export async function installer() {
  // Après une restauration (Module 14) : l'ancien registre de synchronisation ne correspond plus aux données ; on le vide (il se reconstruit).
  evenements.ecouter('base:restauree', () => {
    transaction(['sync_queue'], (tx) => new Promise((ok, ko) => { const r = tx.objectStore('sync_queue').clear(); r.onsuccess = () => ok(); r.onerror = () => ko(r.error); }))
      .then(() => ecrireParametre(cleCurseur, null))
      .catch((e) => console.error('Registre de synchronisation non réinitialisé', e));
  });
  if (typeof document === 'undefined') return;
  const entete = document.getElementById('entete');
  if (entete && !document.getElementById('etat-reseau')) {
    const badge = document.createElement('span');
    badge.id = 'etat-reseau';
    badge.className = 'badge-reseau';
    badge.hidden = navigator.onLine;
    badge.textContent = 'Hors ligne';
    const maj = document.createElement('button');
    maj.id = 'bouton-maj';
    maj.type = 'button';
    maj.className = 'bouton-maj';
    maj.hidden = true;
    maj.textContent = 'Mise à jour disponible — appuyer pour installer';
    maj.addEventListener('click', activerMiseAJour);
    entete.append(badge, maj);
    window.addEventListener('online', () => { badge.hidden = true; });
    window.addEventListener('offline', () => { badge.hidden = false; });
    evenements.ecouter('app:mise-a-jour', () => { maj.hidden = false; });
    const lien = document.createElement('link');
    lien.rel = 'stylesheet';
    lien.href = new URL('../css/m15-horsligne-sync.css', import.meta.url).href;
    document.head.append(lien);
  }
  await enregistrerServiceWorker();
  demanderStockagePersistant().catch(() => {});
}
