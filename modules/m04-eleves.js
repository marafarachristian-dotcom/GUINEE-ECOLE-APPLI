// modules/m04-eleves.js — MODULE 4 : élèves.
// Seul ce module écrit dans le registre « eleves » (y compris le champ « ordre »).
// Règle du contrat : un élève existe sans aucune note. Ce fichier ne lit JAMAIS le registre des notes :
// pour savoir si un élève a des notes (suppression), il interroge le module de saisie par un « vérificateur »
// que le Module 7 enregistrera (definirVerificateurNotes).

import {
  lire, lister, ecrire, ecrireDans, transaction, supprimerLogique, historique, erreur, TITRES, evenements,
  lireFichierBinaire,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { definirExecuteurTransfert } from './m03-annees-classes.js';
import { vueEleves } from '../views/m04-eleves.view.js';

const MODULE = 'M4';
const TYPE_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ------------------------------------------------------------------ outils de texte

/** Nettoie un texte saisi : accents recomposés (NFC), espaces superflus supprimés. « Aïssatou   Binta » → « Aïssatou Binta ». */
const nettoyer = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '');
/** Pour comparer ou chercher : sans accents, sans majuscules, apostrophes unifiées. */
const simplifier = (v) =>
  String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim();
/** Matricule enregistré sous forme normalisée : sans espaces, en majuscules. */
const normaliserMatricule = (v) => nettoyer(typeof v === 'number' ? String(v) : v).replace(/\s+/g, '').toUpperCase();

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

// ------------------------------------------------------------------ validations

function exigerNom(valeur) {
  const n = nettoyer(valeur);
  if (!n) {
    throw erreur('NOM_OBLIGATOIRE', 'le nom de l\'élève est obligatoire. Veuillez le renseigner.', {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['nom'] },
    });
  }
  return n;
}

function validerSexe(valeur) {
  const s = simplifier(valeur);
  if (!s) return '';
  if (['m', 'masculin', 'garcon', 'homme'].includes(s)) return 'M';
  if (['f', 'feminin', 'fille', 'femme'].includes(s)) return 'F';
  throw erreur('SEXE_INVALIDE', `le sexe « ${valeur} » n'est pas reconnu. Utilisez M (masculin) ou F (féminin).`, {
    titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['sexe'] },
  });
}

/** Accepte AAAA-MM-JJ ou JJ/MM/AAAA (jour d'abord). Renvoie AAAA-MM-JJ ou null si vide. */
function validerDateNaissance(valeur) {
  const brut = nettoyer(typeof valeur === 'string' ? valeur : '');
  if (!brut) return null;
  let a; let m; let j;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(brut);
  if (r) [, a, m, j] = r;
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(brut))) [, j, m, a] = r;
  let iso = null;
  if (a) {
    const d = new Date(Date.UTC(+a, +m - 1, +j));
    if (d.getUTCFullYear() === +a && d.getUTCMonth() === +m - 1 && d.getUTCDate() === +j) iso = d.toISOString().slice(0, 10);
  }
  if (!iso || iso < '1900-01-01' || iso > new Date().toISOString().slice(0, 10)) {
    throw erreur('DATE_NAISSANCE_INVALIDE', `la date de naissance « ${valeur} » n'est pas valide. Utilisez JJ/MM/AAAA ou AAAA-MM-JJ, avec une date passée.`, {
      titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['date de naissance'] },
    });
  }
  return iso;
}

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

/** Champs communs d'une fiche, nettoyés et validés (sans le matricule, vérifié à part). */
function preparerFiche(donnees) {
  return {
    nom: exigerNom(donnees.nom),
    prenom: nettoyer(donnees.prenom),
    matricule: normaliserMatricule(donnees.matricule),
    sexe: validerSexe(donnees.sexe),
    dateNaissance: validerDateNaissance(donnees.dateNaissance),
  };
}

async function verifierMatricule({ etablissementId, matricule, ignorerId }) {
  if (!matricule) return; // matricule facultatif
  const pris = (await lister({ store: 'eleves', index: 'matricule', valeur: matricule }))
    .find((e) => e.etablissementId === etablissementId && e.id !== ignorerId);
  if (pris) throw erreurMatricule(matricule, pris);
}

const erreurMatricule = (matricule, eleve) =>
  erreur('MATRICULE_DOUBLON', `le matricule « ${matricule} » est déjà attribué à ${[eleve.prenom, eleve.nom].filter(Boolean).join(' ')}. Un matricule doit être unique.`, {
    titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['matricule'], eleveId: eleve.id },
  });

/** Écriture : établissement courant (isolation) + droit « gerer_eleves ». Renvoie l'établissement et l'acteur. */
async function preparerEcriture() {
  const etab = await etablissementCourant();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.GERER_ELEVES });
  return { etab, acteurId: u ? u.id : null };
}

async function classeDeTravail(classeId, etab, { accepterArchivee = false } = {}) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (classe.archive && !accepterArchivee) {
    throw erreur('ELEMENT_ARCHIVE', 'cette classe est archivée : on ne peut plus y modifier la liste des élèves.', { titre: TITRES.PROTEGE, module: MODULE });
  }
  return classe;
}

async function eleveDeTravail(id, etab) {
  const eleve = await lire({ store: 'eleves', id });
  if (eleve.etablissementId !== etab.id) throw refuserAutreEtablissement();
  return eleve;
}

const prochainOrdre = (eleves) => eleves.reduce((max, e) => Math.max(max, Number.isFinite(e.ordre) ? e.ordre : 0), 0) + 1;
const parOrdre = (a, b) => (a.ordre ?? 0) - (b.ordre ?? 0) || String(a.nom).localeCompare(String(b.nom), 'fr');

// ------------------------------------------------------------------ fiches élèves

/** Crée un élève dans une classe. donnees : { classeId, nom, prenom?, matricule?, sexe?, dateNaissance? }. Aucune note n'est nécessaire. */
export async function creerEleve(donnees = {}) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(donnees.classeId, etab);
  const fiche = preparerFiche(donnees);
  await verifierMatricule({ etablissementId: etab.id, matricule: fiche.matricule });
  const dansClasse = await lister({ store: 'eleves', index: 'classeId', valeur: classe.id });
  const eleve = await ecrire({
    store: 'eleves', module: MODULE, utilisateurId: acteurId,
    objet: { ...fiche, etablissementId: etab.id, classeId: classe.id, anneeId: classe.anneeId, ordre: prochainOrdre(dansClasse), statut: 'actif' },
  });
  evenements.emettre('eleve:cree', { id: eleve.id, classeId: classe.id });
  return eleve;
}

/** Modifie nom, prénom, matricule, sexe ou date de naissance. Pour changer de classe : transfererEleves (Module 3). */
export async function modifierEleve({ id, donnees = {} }) {
  const { etab, acteurId } = await preparerEcriture();
  const existant = await eleveDeTravail(id, etab);
  const fiche = preparerFiche({ ...existant, ...donnees });
  const objet = { id };
  for (const champ of ['nom', 'prenom', 'matricule', 'sexe', 'dateNaissance']) if (champ in donnees) objet[champ] = fiche[champ];
  if ('matricule' in donnees) await verifierMatricule({ etablissementId: etab.id, matricule: fiche.matricule, ignorerId: id });
  const resultat = await ecrire({ store: 'eleves', objet, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('eleve:modifie', { id });
  return resultat;
}

async function changerStatut(id, statut, evenement) {
  const { etab, acteurId } = await preparerEcriture();
  const existant = await eleveDeTravail(id, etab);
  if (existant.statut === statut) return existant;
  const resultat = await ecrire({ store: 'eleves', objet: { id, statut }, utilisateurId: acteurId, module: MODULE });
  evenements.emettre(evenement, { id, classeId: existant.classeId });
  return resultat;
}

/** Archive un élève (départ, abandon…) : il reste dans la base avec ses notes mais sort des listes et de l'effectif. */
export const archiverEleve = ({ id }) => changerStatut(id, 'archive', 'eleve:archive');
export const reactiverEleve = ({ id }) => changerStatut(id, 'actif', 'eleve:reactive');

let verificateurNotes = null;
/** Le Module 7 fournit ici une fonction({ eleveId }) → nombre de notes de l'élève (le Module 4 ne lit jamais les notes). */
export function definirVerificateurNotes(fonction) {
  verificateurNotes = typeof fonction === 'function' ? fonction : null;
}

/**
 * Supprime un élève (suppression LOGIQUE : la fiche reste en base). L'écran demande d'abord confirmation (confirmer).
 * Si l'élève a des notes : avertissement ELEVE_AVEC_NOTES, puis nouvel appel avec confirme: true.
 */
export async function supprimerEleve({ id, confirme = false }) {
  const { etab, acteurId } = await preparerEcriture();
  await eleveDeTravail(id, etab);
  const nbNotes = verificateurNotes ? Number(await verificateurNotes({ eleveId: id })) || 0 : 0;
  if (nbNotes > 0 && !confirme) {
    throw erreur(
      'ELEVE_AVEC_NOTES',
      `cet élève possède ${nbNotes} note${nbNotes > 1 ? 's' : ''}. La suppression retire sa fiche des listes mais conserve ses notes et les archives de résultats. Confirmez pour continuer.`,
      { titre: TITRES.PROTEGE, module: MODULE, niveau: 'avertissement', details: { eleveId: id, nbNotes } },
    );
  }
  const resultat = await supprimerLogique({ store: 'eleves', id, utilisateurId: acteurId, module: MODULE });
  evenements.emettre('eleve:supprime', { id });
  return resultat;
}

/** Élèves d'une classe, dans l'ordre de la liste (ordre). Les archivés seulement si inclureArchives. */
export async function listerEleves({ classeId, inclureArchives = false }) {
  const liste = await lister({ store: 'eleves', index: 'classeId', valeur: classeId });
  return liste.filter((e) => inclureArchives || e.statut !== 'archive').sort(parOrdre);
}

/** Recherche rapide (nom, prénom, matricule ; sans accents ni majuscules ; tous les mots doivent correspondre). Établissement courant. */
export async function chercherEleves({ texte, classeId, inclureArchives = false, limite = 100 }) {
  const etab = await etablissementCourant();
  const mots = simplifier(texte).split(' ').filter(Boolean);
  if (mots.length === 0) return [];
  const source = classeId
    ? await lister({ store: 'eleves', index: 'classeId', valeur: classeId })
    : await lister({ store: 'eleves' });
  return source
    .filter((e) => e.etablissementId === etab.id && (inclureArchives || e.statut !== 'archive'))
    .filter((e) => {
      const meule = simplifier(`${e.nom} ${e.prenom} ${e.matricule}`);
      return mots.every((m) => meule.includes(m));
    })
    .sort((a, b) => simplifier(a.nom).localeCompare(simplifier(b.nom), 'fr') || simplifier(a.prenom).localeCompare(simplifier(b.prenom), 'fr'))
    .slice(0, limite);
}

/** Fiche complète : élève, classe, année, historique des modifications, résultats archivés (lecture seule). */
export async function dossierEleve({ eleveId }) {
  const etab = await etablissementCourant();
  const eleve = await eleveDeTravail(eleveId, etab);
  const [classe, annee, journal, resultatsArchives] = await Promise.all([
    lireOuNull('classes', eleve.classeId),
    lireOuNull('annees', eleve.anneeId),
    historique({ entite: 'eleves', entiteId: eleveId }),
    lister({ store: 'archives_eleves', index: 'eleveId', valeur: eleveId }),
  ]);
  return { eleve, classe, annee, historique: journal, resultatsArchives };
}

// ------------------------------------------------------------------ ordre de la liste

async function renumeroter({ classeId, idsDansLOrdre, acteurId }) {
  const actuels = new Map((await lister({ store: 'eleves', index: 'classeId', valeur: classeId })).map((e) => [e.id, e]));
  await transaction(['eleves', 'journal'], async (tx) => {
    let rang = 1;
    for (const id of idsDansLOrdre) {
      if (actuels.get(id).ordre !== rang) await ecrireDans(tx, { store: 'eleves', module: MODULE, utilisateurId: acteurId, objet: { id, ordre: rang } });
      rang += 1;
    }
  });
  evenements.emettre('eleves:reordonnes', { classeId });
}

/** Place l'élève à la position indiquée (1 = premier) ; les autres gardent leur ordre relatif. L'ordre fixe la saisie séquentielle. */
export async function deplacerEleve({ id, position }) {
  const { etab, acteurId } = await preparerEcriture();
  const eleve = await eleveDeTravail(id, etab);
  await classeDeTravail(eleve.classeId, etab);
  const ids = (await listerEleves({ classeId: eleve.classeId, inclureArchives: true })).map((e) => e.id).filter((x) => x !== id);
  const cible = Math.min(Math.max(Math.trunc(Number(position)) || 1, 1), ids.length + 1);
  ids.splice(cible - 1, 0, id);
  await renumeroter({ classeId: eleve.classeId, idsDansLOrdre: ids, acteurId });
  return listerEleves({ classeId: eleve.classeId });
}

/** Remet la liste de la classe par ordre alphabétique (nom puis prénom, accents ignorés). */
export async function trierElevesAlphabetiquement({ classeId }) {
  const { etab, acteurId } = await preparerEcriture();
  await classeDeTravail(classeId, etab);
  const liste = await listerEleves({ classeId, inclureArchives: true });
  liste.sort((a, b) => simplifier(a.nom).localeCompare(simplifier(b.nom), 'fr') || simplifier(a.prenom).localeCompare(simplifier(b.prenom), 'fr'));
  await renumeroter({ classeId, idsDansLOrdre: liste.map((e) => e.id), acteurId });
  return listerEleves({ classeId });
}

// ------------------------------------------------------------------ transfert (appelé par le Module 3)

/** Déplace des élèves vers une autre classe en UNE transaction : classeId, anneeId, et ordre à la suite de la classe cible. */
async function executerTransfert({ eleveIds, classeCibleId, anneeId, utilisateurId }) {
  const dansCible = await lister({ store: 'eleves', index: 'classeId', valeur: classeCibleId });
  const eleves = await Promise.all(eleveIds.map((id) => lire({ store: 'eleves', id })));
  eleves.sort(parOrdre);
  let ordre = prochainOrdre(dansCible);
  await transaction(['eleves', 'journal'], async (tx) => {
    for (const e of eleves) {
      await ecrireDans(tx, { store: 'eleves', module: MODULE, utilisateurId, objet: { id: e.id, classeId: classeCibleId, anneeId, ordre } });
      ordre += 1;
    }
  });
}

// ------------------------------------------------------------------ import / export Excel et CSV

let promesseXlsx = null;
/** Charge la bibliothèque Excel locale (vendor/xlsx), sans Internet. */
function chargerXlsx() {
  if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
  if (!promesseXlsx) {
    promesseXlsx = new Promise((resolve, reject) => {
      const echec = () => { promesseXlsx = null; reject(erreur('BIBLIOTHEQUE_ABSENTE', "la bibliothèque Excel de l'application est introuvable (dossier vendor/xlsx). Réinstallez l'application.", { titre: TITRES.SYSTEME, module: MODULE })); };
      if (typeof document === 'undefined') return echec();
      const s = document.createElement('script');
      s.src = new URL('../vendor/xlsx/xlsx.full.min.js', import.meta.url).href;
      s.onload = () => (globalThis.XLSX ? resolve(globalThis.XLSX) : echec());
      s.onerror = echec;
      document.head.appendChild(s);
    });
  }
  return promesseXlsx;
}

const COLONNES = {
  matricule: ['matricule', 'n matricule', 'no matricule', 'numero matricule', 'numero de matricule'],
  nom: ['nom', 'nom de famille', 'nom famille'],
  prenom: ['prenom', 'prenoms'],
  sexe: ['sexe', 'genre'],
  dateNaissance: ['date de naissance', 'date naissance', 'naissance', 'ne le', 'nee le', 'date de naiss'],
};
const ENTETES_ATTENDUES = 'Matricule, Nom, Prénom, Sexe, Date de naissance';

const cleEntete = (v) => simplifier(v).replace(/[^a-z0-9]+/g, ' ').trim();

function decoderTexte(buffer) {
  let octets = new Uint8Array(buffer);
  if (octets[0] === 0xef && octets[1] === 0xbb && octets[2] === 0xbf) octets = octets.subarray(3);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(octets);
  } catch (_) {
    return new TextDecoder('windows-1252').decode(octets); // CSV enregistré par un Excel en français
  }
}

function analyserCsv(texte) {
  const premiere = texte.split(/\r?\n/, 1)[0] || '';
  const compte = (c) => premiere.split(c).length - 1;
  const sep = [';', '\t', ','].reduce((meilleur, c) => (compte(c) > compte(meilleur) ? c : meilleur), ';');
  const lignes = [];
  let ligne = []; let champ = ''; let guillemets = false;
  for (let i = 0; i < texte.length; i += 1) {
    const c = texte[i];
    if (guillemets) {
      if (c === '"' && texte[i + 1] === '"') { champ += '"'; i += 1; } else if (c === '"') guillemets = false; else champ += c;
    } else if (c === '"') guillemets = true;
    else if (c === sep) { ligne.push(champ); champ = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texte[i + 1] === '\n') i += 1;
      ligne.push(champ); lignes.push(ligne); ligne = []; champ = '';
    } else champ += c;
  }
  if (champ !== '' || ligne.length) { ligne.push(champ); lignes.push(ligne); }
  return lignes;
}

async function lireTableau(fichier) {
  if (!fichier || typeof fichier.arrayBuffer !== 'function') {
    throw erreur('IMPORT_FORMAT', 'aucun fichier n\'a été choisi.', { titre: TITRES.SAISIE, module: MODULE });
  }
  const buffer = await lireFichierBinaire(fichier);
  const o = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const estZip = o[0] === 0x50 && o[1] === 0x4b; // .xlsx
  const estOle = o[0] === 0xd0 && o[1] === 0xcf && o[2] === 0x11 && o[3] === 0xe0; // .xls
  if (!estZip && !estOle) return analyserCsv(decoderTexte(buffer));
  const XLSX = await chargerXlsx();
  try {
    const classeur = XLSX.read(buffer, { type: 'array' });
    const feuille = classeur.Sheets[classeur.SheetNames[0]];
    return XLSX.utils.sheet_to_json(feuille, { header: 1, raw: true, defval: '', blankrows: true });
  } catch (e) {
    throw erreur('IMPORT_FORMAT', "ce fichier n'a pas pu être lu. Utilisez un fichier Excel (.xlsx, .xls) ou CSV.", { titre: TITRES.SAISIE, module: MODULE });
  }
}

const texteCellule = (v) => (v === null || v === undefined ? '' : String(v));

/** Une date Excel arrive sous forme de nombre (jours depuis 1899-12-30) : on la convertit en AAAA-MM-JJ. */
function dateDeCellule(v) {
  if (typeof v === 'number' && v > 0) return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10);
  return texteCellule(v);
}

function reconnaitreEntetes(lignes) {
  for (let i = 0; i < Math.min(lignes.length, 15); i += 1) {
    const carte = {};
    (lignes[i] || []).forEach((cellule, col) => {
      const cle = cleEntete(cellule);
      for (const [champ, synonymes] of Object.entries(COLONNES)) if (!(champ in carte) && synonymes.includes(cle)) carte[champ] = col;
    });
    if ('nom' in carte) return { indexEntete: i, carte };
  }
  const trouvees = (lignes.find((l) => (l || []).some((c) => texteCellule(c).trim())) || []).map(texteCellule).filter((t) => t.trim());
  throw erreur(
    'IMPORT_COLONNES',
    `la colonne « Nom » est introuvable. Colonnes attendues : ${ENTETES_ATTENDUES} (seule « Nom » est obligatoire). Colonnes trouvées : ${trouvees.join(', ') || 'aucune'}.`,
    { titre: TITRES.SAISIE, module: MODULE, details: { attendues: ENTETES_ATTENDUES, trouvees } },
  );
}

/**
 * Importe des élèves depuis un fichier Excel (.xlsx, .xls) ou CSV, dans une classe.
 * Les lignes valides sont ajoutées à la suite de la liste en une seule opération ; les autres sont signalées dans le
 * rapport, jamais écrasées. Avec apercu: true, rien n'est enregistré (pour prévisualiser).
 * Renvoie { apercu, importes, ignores: [{ligne, nom, code, raison}], colonnes, lignesLues }.
 */
export async function importerEleves({ classeId, fichier, apercu = false }) {
  const { etab, acteurId } = await preparerEcriture();
  const classe = await classeDeTravail(classeId, etab);
  const lignes = await lireTableau(fichier);
  const { indexEntete, carte } = reconnaitreEntetes(lignes);

  const existants = await lister({ store: 'eleves' });
  const parMatricule = new Map(existants.filter((e) => e.etablissementId === etab.id && e.matricule).map((e) => [e.matricule, e]));
  const dansFichier = new Map();
  const valides = []; const ignores = []; let lues = 0;

  for (let i = indexEntete + 1; i < lignes.length; i += 1) {
    const cellules = lignes[i] || [];
    const valeur = (champ) => (champ in carte ? cellules[carte[champ]] : '');
    if (cellules.every((c) => !texteCellule(c).trim())) continue; // ligne vide
    lues += 1;
    const numeroLigne = i + 1;
    const nomBrut = nettoyer(texteCellule(valeur('nom')));
    try {
      const fiche = preparerFiche({
        nom: texteCellule(valeur('nom')), prenom: texteCellule(valeur('prenom')), matricule: texteCellule(valeur('matricule')),
        sexe: texteCellule(valeur('sexe')), dateNaissance: dateDeCellule(valeur('dateNaissance')),
      });
      if (fiche.matricule && parMatricule.has(fiche.matricule)) throw erreurMatricule(fiche.matricule, parMatricule.get(fiche.matricule));
      if (fiche.matricule && dansFichier.has(fiche.matricule)) {
        throw erreur('MATRICULE_DOUBLON', `le matricule « ${fiche.matricule} » apparaît déjà à la ligne ${dansFichier.get(fiche.matricule)} du fichier.`, { titre: TITRES.SAISIE, module: MODULE });
      }
      if (fiche.matricule) dansFichier.set(fiche.matricule, numeroLigne);
      valides.push(fiche);
    } catch (e) {
      if (!e.code) throw e;
      ignores.push({ ligne: numeroLigne, nom: nomBrut, code: e.code, raison: e.message });
    }
  }

  const colonnes = Object.keys(carte);
  if (!apercu && valides.length) {
    const dansClasse = await lister({ store: 'eleves', index: 'classeId', valeur: classe.id });
    let ordre = prochainOrdre(dansClasse);
    await transaction(['eleves', 'journal'], async (tx) => {
      for (const fiche of valides) {
        await ecrireDans(tx, {
          store: 'eleves', module: MODULE, utilisateurId: acteurId,
          objet: { ...fiche, etablissementId: etab.id, classeId: classe.id, anneeId: classe.anneeId, ordre, statut: 'actif' },
        });
        ordre += 1;
      }
    });
    evenements.emettre('eleves:importes', { classeId: classe.id, nombre: valides.length });
  }
  return { apercu, importes: valides.length, ignores, colonnes, lignesLues: lues };
}

const nomFichierSur = (texte) => simplifier(texte).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'classe';
const formatFrancais = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

/** Exporte la liste d'une classe en Excel (accents conservés). Renvoie { nom, contenu, type } pour enregistrerFichier(). */
export async function exporterEleves({ classeId, inclureArchives = false }) {
  const etab = await etablissementCourant();
  const classe = await classeDeTravail(classeId, etab, { accepterArchivee: true });
  const annee = await lireOuNull('annees', classe.anneeId);
  const eleves = await listerEleves({ classeId, inclureArchives });
  const XLSX = await chargerXlsx();
  const lignes = [['N°', 'Matricule', 'Nom', 'Prénom', 'Sexe', 'Date de naissance']];
  eleves.forEach((e, i) => lignes.push([i + 1, e.matricule, e.nom, e.prenom, e.sexe, formatFrancais(e.dateNaissance)]));
  const classeur = XLSX.utils.book_new();
  const feuille = XLSX.utils.aoa_to_sheet(lignes);
  feuille['!cols'] = [{ wch: 5 }, { wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 6 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(classeur, feuille, 'Élèves');
  const contenu = XLSX.write(classeur, { type: 'array', bookType: 'xlsx' });
  return { nom: `Eleves_${nomFichierSur(classe.nom)}${annee ? `_${nomFichierSur(annee.libelle)}` : ''}.xlsx`, contenu, type: TYPE_XLSX };
}

/** Fichier Excel vide avec les bons titres de colonnes, à remplir puis importer. */
export async function modeleImportEleves() {
  const XLSX = await chargerXlsx();
  const classeur = XLSX.utils.book_new();
  const feuille = XLSX.utils.aoa_to_sheet([['Matricule', 'Nom', 'Prénom', 'Sexe', 'Date de naissance']]);
  feuille['!cols'] = [{ wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 6 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(classeur, feuille, 'Élèves');
  return { nom: 'Modele_import_eleves.xlsx', contenu: XLSX.write(classeur, { type: 'array', bookType: 'xlsx' }), type: TYPE_XLSX };
}

/** Appelé par le noyau au démarrage : branche l'écran « Élèves » et le transfert d'élèves du Module 3. */
export async function installer({ enregistrerVue }) {
  enregistrerVue('eleves', vueEleves);
  definirExecuteurTransfert(executerTransfert);
}
