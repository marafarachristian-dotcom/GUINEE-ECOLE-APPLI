// modules/m16-licence.js — Module 16 : licence annuelle liée à l'appareil, activée par un code.
//
// Principe : chaque appareil a un identifiant aléatoire (XXXXX-XXXXX). Le fournisseur reçoit cet identifiant (après paiement) et
// produit un code signé (ECDSA P-256) qui ne vaut QUE pour cet identifiant et jusqu'à une date. L'application ne contient que la clé
// publique : elle sait vérifier un code, jamais en fabriquer. Aucun serveur, tout fonctionne hors ligne.
//
// Règles :
//  - sans licence valable : l'application ne s'ouvre pas (écran d'activation) ;
//  - licence expirée : « consultation seule » — on peut consulter, exporter et sauvegarder, jamais saisir (verrou central dans core/db.js) ;
//  - la licence est gardée dans le stockage local du navigateur, PAS dans la base : une sauvegarde (Module 14) ne l'emporte donc pas ;
//  - reculer la date de l'appareil ne rend pas une licence expirée valable (la date la plus tardive déjà vue est retenue).
// Limite assumée : une application web ne peut pas être protégée à 100 % contre un expert ; ce système empêche le partage de lien et la copie.

import { erreur, TITRES, definirGardeEcriture } from './m01-architecture.js';
import { CLE_PUBLIQUE } from '../core/licence-cle-publique.js';
import { CONTACT_AFFICHE } from '../core/licence-config.js';
import { vueActivation, vueLicence } from '../views/m16-licence.view.js';

export const MODULE = 'M16';
export const JOURS_AVERTISSEMENT = 30;
const PREFIXE = 'GE1';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans I, O, 0, 1 : pas de confusion à la lecture
const CLE_APPAREIL = 'ge:appareil';
const CLE_LICENCE = 'ge:licence';
const CLE_VU = 'ge:vu';
const REGISTRES_LIBRES = new Set(['parametres', 'journal', 'sauvegardes', 'sync_queue']); // jamais bloqués (sauvegarde, réglages)

// ---------------------------------------------------------------- réglages (remplaçables par les tests)

function stockageNavigateur() {
  try {
    const s = globalThis.localStorage;
    s.setItem('ge:test', '1'); s.removeItem('ge:test');
    return s;
  } catch (e) {
    const m = new Map(); // stockage indisponible (navigation privée...) : l'identifiant change à chaque ouverture
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  }
}
const defauts = () => ({ clePublique: CLE_PUBLIQUE, stockage: stockageNavigateur(), maintenant: () => new Date() });
let reglages = defauts();
let licence = null; // dernière licence vérifiée : { appareil, expireLe, emisLe, nom }

/** Réservé aux tests : remplace la clé, le stockage ou l'horloge, et repart de zéro. */
export function configurer(options = {}) {
  reglages = { ...defauts(), ...options };
  licence = null;
  definirGardeEcriture(null);
}

// ---------------------------------------------------------------- outils

const enBase64Url = (octets) => btoa(String.fromCharCode(...octets)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function deBase64Url(texte) {
  const rempli = texte.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (texte.length % 4)) % 4);
  return Uint8Array.from(atob(rempli), (c) => c.charCodeAt(0));
}
const deuxChiffres = (n) => String(n).padStart(2, '0');
const jourDe = (d) => `${d.getFullYear()}-${deuxChiffres(d.getMonth() + 1)}-${deuxChiffres(d.getDate())}`;
const enJours = (iso) => { const [a, m, j] = iso.split('-').map(Number); return Math.round(Date.UTC(a, m - 1, j) / 86400000); };
/** Nombre de jours de `de` à `a` (négatif si `a` est avant `de`). */
export const ecartJours = (de, a) => enJours(a) - enJours(de);
export const dateFr = (iso) => iso.split('-').reverse().join('/');
export const normaliserAppareil = (texte) => String(texte || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const formaterAppareil = (id) => `${id.slice(0, 5)}-${id.slice(5)}`;
const contact = () => CONTACT_AFFICHE || 'votre fournisseur';

// ---------------------------------------------------------------- identifiant de l'appareil

/** Identifiant de cet appareil (créé au premier appel, puis conservé). Format : XXXXX-XXXXX. */
export function identifiantAppareil() {
  let id = normaliserAppareil(reglages.stockage.getItem(CLE_APPAREIL));
  if (id.length !== 10 || [...id].some((c) => !ALPHABET.includes(c))) {
    id = [...globalThis.crypto.getRandomValues(new Uint8Array(10))].map((o) => ALPHABET[o % ALPHABET.length]).join('');
    reglages.stockage.setItem(CLE_APPAREIL, id);
  }
  return formaterAppareil(id);
}

// ---------------------------------------------------------------- lecture et vérification d'un code

const codeIllisible = () => erreur('CODE_ILLISIBLE', "ce code n'est pas lisible. Recopiez-le en entier, sans rien ajouter ni retirer.", { titre: TITRES.LICENCE, module: MODULE });

/** Vérifie la signature d'un code et renvoie son contenu. Ne regarde ni l'appareil ni la date. */
export async function lireCode(code) {
  if (!reglages.clePublique) {
    throw erreur('LICENCE_NON_CONFIGUREE', "cette version de l'application n'est pas encore configurée pour les licences. Contactez " + contact() + '.', { titre: TITRES.LICENCE, module: MODULE });
  }
  const brut = String(code || '').replace(/\s+/g, '');
  const m = new RegExp(`^${PREFIXE}\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)$`).exec(brut);
  if (!m) throw codeIllisible();
  let donnees; let signature;
  try { donnees = deBase64Url(m[1]); signature = deBase64Url(m[2]); } catch (e) { throw codeIllisible(); }
  if (signature.length !== 64) throw codeIllisible();
  let authentique = false;
  try {
    const cle = await globalThis.crypto.subtle.importKey('jwk', reglages.clePublique, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    authentique = await globalThis.crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, cle, signature, donnees);
  } catch (e) { authentique = false; }
  if (!authentique) {
    throw erreur('CODE_INVALIDE', "ce code n'est pas valide. Vérifiez qu'il est recopié en entier ; s'il l'est, demandez-en un nouveau à " + contact() + '.', { titre: TITRES.LICENCE, module: MODULE });
  }
  let p;
  try { p = JSON.parse(new TextDecoder().decode(donnees)); } catch (e) { throw codeIllisible(); }
  const dateOk = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (!p || p.v !== 1 || typeof p.a !== 'string' || !dateOk(p.e) || !dateOk(p.d)) throw codeIllisible();
  return { appareil: normaliserAppareil(p.a), expireLe: p.e, emisLe: p.d, nom: typeof p.n === 'string' ? p.n : '', code: brut };
}

// ---------------------------------------------------------------- date retenue (jamais en arrière)

function aujourdhui() {
  const reelle = jourDe(reglages.maintenant());
  const vu = reglages.stockage.getItem(CLE_VU);
  const horlogeRecule = !!vu && reelle < vu;
  const jour = horlogeRecule ? vu : reelle;
  if (jour !== vu) reglages.stockage.setItem(CLE_VU, jour);
  return { jour, horlogeRecule };
}

// ---------------------------------------------------------------- état de la licence

async function charger() {
  licence = null;
  const enregistre = reglages.stockage.getItem(CLE_LICENCE);
  if (!enregistre || !reglages.clePublique) return;
  try {
    const l = await lireCode(enregistre);
    if (l.appareil === normaliserAppareil(identifiantAppareil())) licence = l;
  } catch (e) { licence = null; }
}

/**
 * État immédiat (sans attente), recalculé avec la date du moment :
 * 'non_configuree' | 'absente' | 'active' | 'bientot_expiree' (30 jours ou moins) | 'expiree' (consultation seule).
 */
export function etatLicenceSync() {
  const appareil = identifiantAppareil();
  if (!reglages.clePublique) return { etat: 'non_configuree', appareil };
  if (!licence) return { etat: 'absente', appareil };
  const { jour, horlogeRecule } = aujourdhui();
  const jours = ecartJours(jour, licence.expireLe);
  const etat = jours < 0 ? 'expiree' : jours <= JOURS_AVERTISSEMENT ? 'bientot_expiree' : 'active';
  return { etat, jours, expireLe: licence.expireLe, emisLe: licence.emisLe, nom: licence.nom, appareil, horlogeRecule };
}

export async function etatLicence() {
  await charger();
  return etatLicenceSync();
}

/** Active (ou renouvelle) la licence avec un code. Lève une erreur claire si le code ne convient pas. */
export async function activer(code) {
  const l = await lireCode(code);
  if (l.appareil !== normaliserAppareil(identifiantAppareil())) {
    throw erreur('AUTRE_APPAREIL', "ce code a été préparé pour un autre appareil. Envoyez à " + contact() + " l'identifiant affiché sur cet écran pour recevoir un code adapté.", { titre: TITRES.LICENCE, module: MODULE });
  }
  const { jour } = aujourdhui();
  if (ecartJours(jour, l.expireLe) < 0) {
    throw erreur('CODE_EXPIRE', `ce code n'est plus valable (il expirait le ${dateFr(l.expireLe)}). Demandez-en un nouveau à ${contact()}.`, { titre: TITRES.LICENCE, module: MODULE });
  }
  if (licence && l.expireLe <= licence.expireLe) {
    throw erreur('DATE_NON_POSTERIEURE', `votre licence est déjà valable jusqu'au ${dateFr(licence.expireLe)} : ce code n'apporte pas de durée supplémentaire.`, { titre: TITRES.LICENCE, module: MODULE });
  }
  reglages.stockage.setItem(CLE_LICENCE, l.code);
  licence = l;
  definirGardeEcriture(garde);
  return etatLicenceSync();
}

// ---------------------------------------------------------------- verrou d'écriture

function garde(store) {
  if (REGISTRES_LIBRES.has(store)) return;
  const e = etatLicenceSync();
  if (e.etat === 'active' || e.etat === 'bientot_expiree') return;
  const message = e.etat === 'expiree'
    ? `votre licence a expiré le ${dateFr(e.expireLe)}. L'application est en consultation seule : vous pouvez consulter, exporter et sauvegarder vos données, mais plus en saisir. Contactez ${contact()} pour renouveler.`
    : "aucune licence valable n'est activée sur cet appareil.";
  throw erreur('LICENCE_EXPIREE', message, { titre: TITRES.LICENCE, module: MODULE, details: { etat: e.etat } });
}

// ---------------------------------------------------------------- bandeau d'information

export function texteBandeau(e) {
  const plus = e.horlogeRecule ? " La date de cet appareil semble avoir été reculée : elle n'est pas prise en compte." : '';
  if (e.etat === 'expiree') return `Licence expirée le ${dateFr(e.expireLe)} : consultation seule (export et sauvegarde possibles). Contactez ${contact()} pour renouveler.${plus}`;
  if (e.etat === 'bientot_expiree') return `Votre licence expire dans ${e.jours} jour${e.jours > 1 ? 's' : ''} (le ${dateFr(e.expireLe)}). Pensez à la renouveler auprès de ${contact()}.${plus}`;
  return e.horlogeRecule ? plus.trim() : '';
}

export function afficherBandeau(e = etatLicenceSync()) {
  if (typeof document === 'undefined') return;
  const contenu = document.getElementById('contenu');
  let bandeau = document.getElementById('bandeau-licence');
  const texte = texteBandeau(e);
  if (!texte) { bandeau?.remove(); return; }
  if (!bandeau) {
    if (!contenu || !contenu.parentNode) return;
    bandeau = document.createElement('div');
    bandeau.id = 'bandeau-licence';
    bandeau.setAttribute('role', 'status');
    contenu.parentNode.insertBefore(bandeau, contenu);
  }
  bandeau.className = `bandeau-licence ${e.etat === 'expiree' ? 'expiree' : 'bientot'}`;
  bandeau.textContent = texte;
}

// ---------------------------------------------------------------- portail (appelé par le noyau avant tout)

/** Laisse passer si une licence est présente (valable ou expirée) ; sinon affiche l'écran d'activation et attend un code valable. */
export async function controlerAcces({ conteneur } = {}) {
  definirGardeEcriture(garde);
  const e = await etatLicence();
  if (e.etat === 'active' || e.etat === 'bientot_expiree' || e.etat === 'expiree') { afficherBandeau(e); return e; }
  const zone = conteneur || document.getElementById('contenu');
  document.body.classList.add('verrouille');
  await new Promise((resolve) => {
    vueActivation(zone, { etat: e, activer: async (code) => { const r = await activer(code); resolve(); return r; } });
  });
  document.body.classList.remove('verrouille');
  zone.replaceChildren();
  const apres = etatLicenceSync();
  afficherBandeau(apres);
  return apres;
}

let ecouteInstallee = false;
export async function installer({ enregistrerVue }) {
  definirGardeEcriture(garde);
  enregistrerVue('licence', vueLicence);
  if (!ecouteInstallee && typeof window !== 'undefined') {
    ecouteInstallee = true;
    window.addEventListener('hashchange', () => afficherBandeau());
  }
}
