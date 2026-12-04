// core/db.js — Base de données unique de GUINÉE ÉCOLE (IndexedDB).
// Une seule base, 24 stores. Aucun module n'ouvre sa propre base.
// Les définitions ci-dessous suivent à la lettre le contrat d'intégration (section 3).

import { nouvelId, maintenant } from './ids.js';
import { ErreurApp, TITRES, erreur, depuisException } from './errors.js';
import { emettre } from './events.js';

let nomBase = 'guinee_ecole_db';
let versionBase = 1;
let migrationsSupplementaires = {}; // réservé aux tests de migration

/** Raccourci : définit un index. Par défaut le nom de l'index = le nom du champ. */
const idx = (nom, chemin = nom, options = {}) => ({ nom, chemin, ...options });

/**
 * Description de tous les stores.
 *  - proprietaire : seul ce module écrit dans le store.
 *  - cle          : champ servant de clé primaire (« id » partout, sauf parametres).
 *  - journal      : false = les écritures ne sont pas consignées automatiquement
 *                   (données dérivées, volumineuses ou internes).
 *  - index        : un index composé se nomme avec les champs joints par « _ ».
 */
export const STORES = {
  etablissements: { proprietaire: 'M2', index: [idx('nom')] },
  utilisateurs: { proprietaire: 'M2', index: [idx('etablissementId')] },
  annees: { proprietaire: 'M3', index: [idx('etablissementId'), idx('libelle')] },
  periodes: { proprietaire: 'M6', index: [idx('anneeId'), idx('anneeId_ordre', ['anneeId', 'ordre'])] },
  classes: { proprietaire: 'M3', index: [idx('anneeId'), idx('etablissementId')] },
  classes_enseignants: { proprietaire: 'M3', index: [idx('classeId'), idx('utilisateurId')] },
  eleves: {
    proprietaire: 'M4',
    index: [idx('classeId'), idx('matricule'), idx('nom'), idx('classeId_ordre', ['classeId', 'ordre'])],
  },
  baremes: { proprietaire: 'M5', index: [idx('etablissementId')] },
  matieres: { proprietaire: 'M5', index: [idx('etablissementId')] },
  matieres_classes: { proprietaire: 'M5', index: [idx('classeId'), idx('classeId_matiereId', ['classeId', 'matiereId'])] },
  categories_eval: { proprietaire: 'M6', index: [idx('etablissementId')] },
  config_calcul: {
    proprietaire: 'M6',
    index: [idx('classeId_matiereId_periodeId', ['classeId', 'matiereId', 'periodeId'])],
  },
  evaluations: { proprietaire: 'M6', index: [idx('classeId_periodeId', ['classeId', 'periodeId']), idx('matiereId')] },
  notes: {
    proprietaire: 'M7',
    journal: false, // M7 journalise lui-même les corrections après validation (cahier des charges 10.8)
    index: [idx('evaluationId_eleveId', ['evaluationId', 'eleveId']), idx('eleveId'), idx('evaluationId')],
  },
  sessions_saisie: { proprietaire: 'M7', journal: false, index: [idx('classeId')] },
  resultats: {
    proprietaire: 'M8',
    journal: false,
    index: [idx('classeId_periodeId', ['classeId', 'periodeId']), idx('eleveId')],
  },
  classements: { proprietaire: 'M9', journal: false, index: [idx('classeId_periodeId', ['classeId', 'periodeId'])] },
  archives: {
    proprietaire: 'M12',
    index: [
      idx('classeId_periodeId_version', ['classeId', 'periodeId', 'version']),
      idx('eleveIds', 'eleveIds', { multiEntry: true }),
      idx('archiveLe'),
    ],
  },
  archives_eleves: {
    proprietaire: 'M12',
    journal: false,
    index: [idx('eleveId'), idx('matricule'), idx('archiveId')],
  },
  journal: { proprietaire: 'M1', journal: false, index: [idx('entite_entiteId', ['entite', 'entiteId']), idx('date')] },
  conversions_bareme: { proprietaire: 'M5', index: [idx('matiereId')] },
  parametres: { proprietaire: 'M1', cle: 'cle', index: [] },
  sauvegardes: { proprietaire: 'M14', journal: false, index: [idx('date')] },
  sync_queue: { proprietaire: 'M15', journal: false, index: [idx('etat')] },
};

/** Migrations numérotées. La version 1 crée tous les stores. Toute évolution = une nouvelle entrée. */
const MIGRATIONS = {
  1: (db) => {
    for (const [nom, def] of Object.entries(STORES)) {
      const magasin = db.createObjectStore(nom, { keyPath: def.cle || 'id' });
      for (const i of def.index) magasin.createIndex(i.nom, i.chemin, { multiEntry: !!i.multiEntry });
    }
  },
};

// ---------------------------------------------------------------- ouverture

let promesseBase = null;

export function ouvrirBase() {
  if (promesseBase) return promesseBase;
  promesseBase = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(erreur('DB_OUVERTURE', "ce navigateur ne permet pas d'enregistrer des données sur l'appareil. Utilisez Chrome ou Edge à jour."));
      return;
    }
    const requete = indexedDB.open(nomBase, versionBase);
    requete.onupgradeneeded = (ev) => {
      const migrations = { ...MIGRATIONS, ...migrationsSupplementaires };
      for (let v = ev.oldVersion + 1; v <= ev.newVersion; v++) {
        if (migrations[v]) migrations[v](requete.result, requete.transaction);
      }
    };
    requete.onsuccess = () => {
      const db = requete.result;
      db.onversionchange = () => {
        db.close();
        promesseBase = null;
      };
      resolve(db);
    };
    requete.onblocked = () =>
      reject(erreur('DB_OUVERTURE', "l'application est ouverte dans un autre onglet. Fermez-le puis rechargez cette page."));
    requete.onerror = () => reject(depuisException(requete.error, 'M1', 'DB_OUVERTURE'));
  }).catch((e) => {
    promesseBase = null;
    throw e instanceof ErreurApp ? e : depuisException(e, 'M1', 'DB_OUVERTURE');
  });
  return promesseBase;
}

export async function fermerBase() {
  if (!promesseBase) return;
  const db = await promesseBase;
  db.close();
  promesseBase = null;
}

/** Réservé aux tests : change le nom, la version et les migrations, puis oblige à rouvrir la base. */
export async function configurerPourTest({ nom, version, migrations } = {}) {
  await fermerBase();
  if (nom) nomBase = nom;
  if (version) versionBase = version;
  migrationsSupplementaires = migrations || {};
}

export async function supprimerBasePourTest(nom = nomBase) {
  await fermerBase();
  await new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(nom);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => resolve();
  });
}

// ---------------------------------------------------------------- outils

const attendre = (requete) =>
  new Promise((resolve, reject) => {
    requete.onsuccess = () => resolve(requete.result);
    requete.onerror = () => reject(requete.error);
  });

function definition(store) {
  const def = STORES[store];
  if (!def) throw erreur('STORE_INCONNU', `le registre « ${store} » n'existe pas.`);
  return def;
}

/**
 * Exécute fn(tx) dans UNE transaction. Si fn échoue, tout est annulé (rien n'est enregistré à moitié).
 * Dans fn, n'attendez que des opérations IndexedDB (ecrireDans, lireDans...) : pas de fetch, pas de délai.
 */
export async function transaction(noms, fn, mode = 'readwrite') {
  const db = await ouvrirBase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(noms, mode);
    } catch (e) {
      reject(depuisException(e));
      return;
    }
    let resultat;
    tx.oncomplete = () => {
      resolve(resultat);
      if (tx.__ecritures && tx.__ecritures.length) emettre('ecriture:validee', { ecritures: tx.__ecritures }); // écoutée par le Module 15
    };
    tx.onerror = () => reject(depuisException(tx.error));
    tx.onabort = () => reject(depuisException(tx.error || new Error('Opération annulée')));
    Promise.resolve()
      .then(() => fn(tx))
      .then((r) => {
        resultat = r;
      })
      .catch((e) => {
        try {
          tx.abort();
        } catch (_) {
          /* déjà terminée */
        }
        reject(e instanceof ErreurApp ? e : depuisException(e));
      });
  });
}

// ---------------------------------------------------------------- lecture

export async function lireDans(tx, { store, id, inclureSupprimes = false }) {
  const objet = await attendre(tx.objectStore(store).get(id));
  if (!objet || (!inclureSupprimes && objet.supprimeLe)) {
    throw erreur('ENREGISTREMENT_ABSENT', "cet élément n'existe pas ou a été supprimé.", {
      titre: TITRES.PROTEGE,
      details: { store, id },
    });
  }
  return objet;
}

/** Lit un enregistrement par son identifiant. Lève ENREGISTREMENT_ABSENT s'il n'existe pas. */
export async function lire({ store, id, inclureSupprimes = false }) {
  definition(store);
  return transaction([store], (tx) => lireDans(tx, { store, id, inclureSupprimes }), 'readonly');
}

/**
 * Liste des enregistrements d'un store.
 *  - index + valeur : filtre par index (valeur = tableau pour un index composé).
 *  - index + plage  : { min, max } (bornes incluses).
 * Les enregistrements supprimés logiquement sont exclus, sauf si inclureSupprimes = true.
 */
export async function lister({ store, index, valeur, plage, inclureSupprimes = false }) {
  definition(store);
  // Garde-fou : un index sans valeur ne doit JAMAIS renvoyer silencieusement tout le registre
  // (ex. classeId perdu par erreur → élèves de toutes les classes).
  if (index && !plage && (valeur === undefined || valeur === null)) {
    throw erreur('INDEX_SANS_VALEUR', `la recherche dans « ${store} » par « ${index} » n'a reçu aucune valeur. Opération annulée pour protéger vos données.`, {
      titre: TITRES.SYSTEME,
      details: { store, index },
    });
  }
  return transaction(
    [store],
    async (tx) => {
      const source = index ? tx.objectStore(store).index(index) : tx.objectStore(store);
      let bornes;
      if (index && plage) bornes = IDBKeyRange.bound(plage.min, plage.max);
      else if (index && valeur !== undefined) bornes = IDBKeyRange.only(valeur);
      const tous = await attendre(source.getAll(bornes));
      return inclureSupprimes ? tous : tous.filter((o) => !o.supprimeLe);
    },
    'readonly',
  );
}

export async function compter(parametres) {
  return (await lister(parametres)).length;
}

// ---------------------------------------------------------------- écriture + journal

// Numéro de séquence croissant : garantit l'ordre du journal même si deux actions
// ont lieu dans la même milliseconde.
let derniereSequence = 0;
const sequenceSuivante = () => (derniereSequence = Math.max(derniereSequence + 1, Date.now() * 1000));

const erreurJournalProtege = () =>
  erreur('JOURNAL_PROTEGE', "le journal des modifications est en ajout seul : il ne peut être ni modifié ni supprimé.", { titre: TITRES.PROTEGE });

/** Remplace les fichiers (Blob, ex. logo) par un résumé pour ne pas les recopier à chaque ligne du journal. */
function allegerPourJournal(objet) {
  if (!objet || typeof objet !== 'object') return objet;
  const copie = {};
  for (const [k, v] of Object.entries(objet)) {
    copie[k] = typeof Blob !== 'undefined' && v instanceof Blob ? { fichier: true, taille: v.size, type: v.type } : v;
  }
  return copie;
}

function entreeJournal({ entite, entiteId, action, ancien, nouveau, utilisateurId }) {
  const date = maintenant();
  return {
    id: nouvelId(),
    sequence: sequenceSuivante(),
    entite,
    entiteId,
    action,
    ancienneValeur: allegerPourJournal(ancien) ?? null,
    nouvelleValeur: allegerPourJournal(nouveau) ?? null,
    utilisateurId: utilisateurId ?? null,
    date,
    creeLe: date,
    modifieLe: date,
    version: 1,
    supprimeLe: null,
  };
}

function consigner(tx, donnees) {
  tx.objectStore('journal').add(entreeJournal(donnees));
}

/**
 * Écrit (crée ou modifie) un enregistrement DANS une transaction déjà ouverte.
 * - Création : id généré, creeLe, modifieLe, version = 1, supprimeLe = null.
 * - Modification : les champs fournis sont fusionnés avec l'existant ; version + 1 ; creeLe conservé.
 * - archives : jamais modifiables (ARCHIVE_IMMUABLE). Une correction = nouvelle archive (nouvelle version).
 * - module (facultatif) : si fourni, doit être le propriétaire du store, sinon ACCES_STORE_INTERDIT (aucune exception).
 */
export async function ecrireDans(tx, { store, objet, utilisateurId, module }) {
  const def = definition(store);
  if (module && module !== def.proprietaire) {
    throw erreur('ACCES_STORE_INTERDIT', `le module ${module} n'a pas le droit d'écrire dans « ${store} » (propriétaire : ${def.proprietaire}).`, {
      titre: TITRES.ACCES,
      module,
      details: { store, proprietaire: def.proprietaire },
    });
  }
  if (store === 'journal') throw erreurJournalProtege();
  if (gardeEcriture) gardeEcriture(store);
  const cle = def.cle || 'id';
  if (cle === 'cle' && !objet.cle) throw erreur('CLE_ABSENTE', 'cet enregistrement doit avoir une clé.', { details: { store } });

  const magasin = tx.objectStore(store);
  const existant = objet[cle] !== undefined ? await attendre(magasin.get(objet[cle])) : undefined;

  if (store === 'archives' && existant) {
    throw erreur('ARCHIVE_IMMUABLE', 'une archive validée ne peut pas être modifiée. Créez une nouvelle version pour corriger un résultat.', {
      titre: TITRES.PROTEGE,
      details: { id: objet.id },
    });
  }

  const date = maintenant();
  let final;
  if (existant) {
    final = { ...existant, ...objet, [cle]: existant[cle], creeLe: existant.creeLe, modifieLe: date, version: (existant.version || 0) + 1 };
  } else {
    final = { ...objet, creeLe: date, modifieLe: date, version: 1, supprimeLe: objet.supprimeLe ?? null };
    if (cle === 'id' && !final.id) final.id = nouvelId();
  }
  await attendre(magasin.put(final));
  noterEcriture(tx, store, final[cle], existant ? 'modification' : 'creation');

  if (def.journal !== false) {
    consigner(tx, {
      entite: store,
      entiteId: final[cle],
      action: existant ? 'modification' : 'creation',
      ancien: existant,
      nouveau: final,
      utilisateurId,
    });
  }
  return final;
}

// ---------------------------------------------------------------- garde d'écriture (Module 16 : licence)
let gardeEcriture = null;
/** Le Module 16 branche ici sa vérification : elle reçoit le nom du registre et lève une erreur pour refuser l'écriture. */
export function definirGardeEcriture(fonction) { gardeEcriture = typeof fonction === 'function' ? fonction : null; }

/** Note une écriture dans la transaction ; elle est annoncée (« ecriture:validee ») seulement si la transaction réussit. */
function noterEcriture(tx, store, id, action) {
  if (!tx.__ecritures) tx.__ecritures = [];
  tx.__ecritures.push({ store, id, action });
}

// ---------------------------------------------------------------- sauvegarde / restauration (Module 14)

/** Lit TOUS les enregistrements de TOUS les registres (y compris supprimés logiquement et journal) : { store: [enregistrements] }. */
export async function exporterTout() {
  const noms = Object.keys(STORES);
  return transaction(noms, async (tx) => {
    const sortie = {};
    for (const nom of noms) sortie[nom] = await attendre(tx.objectStore(nom).getAll());
    return sortie;
  }, 'readonly');
}

/**
 * REMPLACE tout le contenu de la base par `donnees` ({ store: [enregistrements] }), en UNE transaction : tout ou rien.
 * Réservé à la restauration (Module 14). Contourne volontairement les protections d'écriture (archives, journal) :
 * on remet exactement l'état sauvegardé. Un registre absent de `donnees` est vidé.
 */
export async function remplacerTout(donnees) {
  const noms = Object.keys(STORES);
  for (const nom of Object.keys(donnees)) {
    if (!STORES[nom]) throw erreur('STORE_INCONNU', `le registre « ${nom} » n'existe pas dans cette version de l'application.`, { titre: TITRES.SAUVEGARDE });
  }
  await transaction(noms, async (tx) => {
    for (const nom of noms) {
      const magasin = tx.objectStore(nom);
      await attendre(magasin.clear());
      for (const enregistrement of donnees[nom] || []) await attendre(magasin.put(enregistrement));
    }
  });
  emettre('base:restauree', {});
}

/** Écrit un enregistrement (une transaction). Émet l'événement « donnees:change ». */
export async function ecrire({ store, objet, utilisateurId, module }) {
  const def = definition(store); // refuse tout de suite un registre inconnu
  const final = await transaction([store, 'journal'], (tx) => ecrireDans(tx, { store, objet, utilisateurId, module }));
  emettre('donnees:change', { store, id: final[def.cle || 'id'], action: 'ecriture' });
  return final;
}

/**
 * Suppression LOGIQUE : l'enregistrement reste en base (supprimeLe renseigné), consigné au journal.
 * La confirmation de l'utilisateur doit avoir été demandée AVANT (ui.confirmer).
 * Les archives ne peuvent jamais être supprimées.
 */
export async function supprimerLogique({ store, id, utilisateurId, module }) {
  const def = definition(store); // refuse tout de suite un registre inconnu
  if (store === 'archives') {
    throw erreur('ARCHIVE_IMMUABLE', 'une archive validée ne peut pas être supprimée.', { titre: TITRES.PROTEGE });
  }
  if (store === 'journal') throw erreurJournalProtege();
  if (gardeEcriture) gardeEcriture(store);
  if (module && module !== def.proprietaire) {
    throw erreur('ACCES_STORE_INTERDIT', `le module ${module} n'a pas le droit de supprimer dans « ${store} ».`, { titre: TITRES.ACCES, module });
  }
  const resultat = await transaction([store, 'journal'], async (tx) => {
    const existant = await lireDans(tx, { store, id });
    const date = maintenant();
    const final = { ...existant, supprimeLe: date, modifieLe: date, version: (existant.version || 0) + 1 };
    await attendre(tx.objectStore(store).put(final));
    noterEcriture(tx, store, id, 'suppression');
    if (def.journal !== false) consigner(tx, { entite: store, entiteId: id, action: 'suppression', ancien: existant, nouveau: final, utilisateurId });
    return final;
  });
  emettre('donnees:change', { store, id, action: 'suppression' });
  return resultat;
}

/**
 * Suppression DÉFINITIVE d'une classe de démonstration et de tout ce qui s'y rattache (élèves, évaluations, notes, réglages de calcul,
 * résultats, classements, archives). Refusée si la classe n'est pas marquée « démonstration » : une vraie classe ne peut jamais
 * être effacée par cette voie. Tout ou rien (une seule transaction). Le journal des modifications n'est pas touché.
 */
export async function purgerClasseDemonstration({ classeId }) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.demonstration !== true) {
    throw erreur('CLASSE_NON_DEMONSTRATION', "cette classe n'est pas une classe de démonstration : elle ne peut pas être supprimée définitivement. Utilisez « Archiver ».", { titre: TITRES.PROTEGE });
  }
  return purgerClasseInterne(classe);
}

/**
 * Suppression DÉFINITIVE d'une vraie classe (élèves, notes, résultats, classements, archives de bulletins, traces du journal).
 * Sans forcer: true, refusée si des archives validées existent (CLASSE_AVEC_ARCHIVES). L'écran, lui, avertit l'utilisateur
 * (sauvegarder / archiver d'abord) puis appelle avec forcer: true s'il choisit « Supprimer quand même » :
 * l'application revient alors comme si cette classe n'avait jamais été enregistrée.
 */
export async function purgerClasse({ classeId, forcer = false }) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (!forcer) {
    const archives = await lister({ store: 'archives', index: 'classeId_periodeId_version', plage: { min: [classeId, ''], max: [classeId, '\uffff'] }, inclureSupprimes: true });
    if (archives.length) {
      throw erreur('CLASSE_AVEC_ARCHIVES', `cette classe contient ${archives.length} archive(s) validée(s) (bulletins figés) : elles ne peuvent pas être effacées. Utilisez « Archiver ».`, { titre: TITRES.PROTEGE });
    }
  }
  return purgerClasseInterne(classe, { effacerTraces: true });
}

/** Ce qui sera effacé avec une classe (comptes par registre) — sans rien supprimer. Sert à l'avertissement avant suppression. */
export async function resumeClasse({ classeId }) {
  const classe = await lire({ store: 'classes', id: classeId });
  const panier = nouveauPanier();
  await collecterClasse(classe, panier);
  const n = (st) => panier.m.get(st)?.size ?? 0;
  return { eleves: n('eleves'), notes: n('notes'), evaluations: n('evaluations'), resultats: n('resultats'), classements: n('classements'), archives: n('archives') };
}

const nouveauPanier = () => {
  const m = new Map();
  return {
    m,
    noter(store, objets) {
      const c = STORES[store].cle || 'id';
      const sous = m.get(store) ?? new Map();
      for (const o of objets) sous.set(o[c], o);
      m.set(store, sous);
    },
  };
};

async function collecterClasse(classe, panier) {
  const classeId = classe.id;
  const parClasse = (store, index) => lister({ store, index, valeur: classeId, inclureSupprimes: true });
  const parPlage = (store, index) => lister({ store, index, plage: { min: [classeId, ''], max: [classeId, '\uffff'] }, inclureSupprimes: true });
  const { noter } = panier;
  const eleves = await parClasse('eleves', 'classeId');
  const evaluations = await parPlage('evaluations', 'classeId_periodeId');
  const archives = await parPlage('archives', 'classeId_periodeId_version');
  noter('eleves', eleves);
  noter('evaluations', evaluations);
  noter('archives', archives);
  noter('config_calcul', await parPlage('config_calcul', 'classeId_matiereId_periodeId'));
  noter('matieres_classes', await parClasse('matieres_classes', 'classeId'));
  noter('classes_enseignants', await parClasse('classes_enseignants', 'classeId'));
  noter('sessions_saisie', await parClasse('sessions_saisie', 'classeId'));
  noter('resultats', await parPlage('resultats', 'classeId_periodeId'));
  noter('classements', await parPlage('classements', 'classeId_periodeId'));
  for (const e of evaluations) noter('notes', await lister({ store: 'notes', index: 'evaluationId', valeur: e.id, inclureSupprimes: true }));
  for (const e of eleves) {
    noter('notes', await lister({ store: 'notes', index: 'eleveId', valeur: e.id, inclureSupprimes: true }));
    noter('archives_eleves', await lister({ store: 'archives_eleves', index: 'eleveId', valeur: e.id, inclureSupprimes: true }));
  }
  for (const a of archives) noter('archives_eleves', await lister({ store: 'archives_eleves', index: 'archiveId', valeur: a.id, inclureSupprimes: true }));
  noter('classes', [classe]);
  return archives.length;
}

async function executerSuppression(panier) {
  const resume = {};
  await transaction([...panier.m.keys()], async (tx) => {
    for (const [store, objets] of panier.m) {
      for (const id of objets.keys()) await attendre(tx.objectStore(store).delete(id));
      resume[store] = objets.size;
    }
  });
  return resume;
}

/**
 * Ajoute au panier les traces des enregistrements à effacer : lignes du journal des modifications et lignes d'attente de
 * synchronisation (« store:id »). Ainsi rien ne subsiste de la classe supprimée.
 */
async function ajouterTraces(panier) {
  const journal = await lister({ store: 'journal', inclureSupprimes: true });
  panier.noter('journal', journal.filter((l) => panier.m.get(l.entite)?.has(l.entiteId)));
  const attente = await lister({ store: 'sync_queue', inclureSupprimes: true });
  panier.noter('sync_queue', attente.filter((l) => {
    const i = String(l.id).indexOf(':');
    return i > 0 && panier.m.get(String(l.id).slice(0, i))?.has(String(l.id).slice(i + 1));
  }));
}

async function purgerClasseInterne(classe, { effacerTraces = false } = {}) {
  if (gardeEcriture) gardeEcriture('classes');
  const panier = nouveauPanier();
  await collecterClasse(classe, panier);
  if (effacerTraces) await ajouterTraces(panier);
  const resume = await executerSuppression(panier);
  emettre('donnees:change', { store: 'classes', id: classe.id, action: 'suppression' });
  return resume;
}

async function collecterAnnee(annee, panier) {
  let archives = 0;
  const classes = await lister({ store: 'classes', index: 'anneeId', valeur: annee.id, inclureSupprimes: true });
  for (const c of classes) archives += await collecterClasse(c, panier);
  panier.noter('periodes', await lister({ store: 'periodes', index: 'anneeId', valeur: annee.id, inclureSupprimes: true }));
  panier.noter('annees', [annee]);
  return archives;
}

/** Suppression DÉFINITIVE d'une année scolaire : ses classes, élèves, notes, périodes... Refusée si des archives validées existent. */
export async function purgerAnnee({ anneeId, forcer = false }) {
  const annee = await lire({ store: 'annees', id: anneeId });
  if (gardeEcriture) gardeEcriture('annees');
  const panier = nouveauPanier();
  const archives = await collecterAnnee(annee, panier);
  if (archives && !forcer) throw erreur('ANNEE_AVEC_ARCHIVES', `cette année contient ${archives} archive(s) validée(s) (bulletins figés) : elles ne peuvent pas être effacées. Utilisez « Archiver ».`, { titre: TITRES.PROTEGE });
  if (forcer) await ajouterTraces(panier);
  const resume = await executerSuppression(panier);
  emettre('donnees:change', { store: 'annees', id: anneeId, action: 'suppression' });
  return resume;
}

/** Suppression DÉFINITIVE d'un établissement et de tout son contenu. Refusée si des archives validées existent. */
export async function purgerEtablissement({ etablissementId }) {
  const etab = await lire({ store: 'etablissements', id: etablissementId });
  if (gardeEcriture) gardeEcriture('etablissements');
  const panier = nouveauPanier();
  let archives = 0;
  for (const a of await lister({ store: 'annees', index: 'etablissementId', valeur: etablissementId, inclureSupprimes: true })) archives += await collecterAnnee(a, panier);
  if (archives) throw erreur('ETABLISSEMENT_AVEC_ARCHIVES', `cet établissement contient ${archives} archive(s) validée(s) (bulletins figés) : elles ne peuvent pas être effacées. Utilisez « Archiver ».`, { titre: TITRES.PROTEGE });
  const matieres = await lister({ store: 'matieres', index: 'etablissementId', valeur: etablissementId, inclureSupprimes: true });
  panier.noter('matieres', matieres);
  for (const m of matieres) panier.noter('conversions_bareme', await lister({ store: 'conversions_bareme', index: 'matiereId', valeur: m.id, inclureSupprimes: true }));
  for (const st of ['baremes', 'categories_eval', 'utilisateurs']) {
    panier.noter(st, await lister({ store: st, index: 'etablissementId', valeur: etablissementId, inclureSupprimes: true }));
  }
  panier.noter('etablissements', [etab]);
  const resume = await executerSuppression(panier);
  emettre('donnees:change', { store: 'etablissements', id: etablissementId, action: 'suppression' });
  return resume;
}

/** Consigne manuellement une action (ex. correction d'une note après validation, M7). */
export function journaliser({ entite, entiteId, action, ancien, nouveau, utilisateurId }) {
  return transaction(['journal'], (tx) => {
    consigner(tx, { entite, entiteId, action, ancien, nouveau, utilisateurId });
  });
}

/** Historique des modifications d'un enregistrement, du plus ancien au plus récent. */
export async function historique({ entite, entiteId }) {
  const lignes = await lister({ store: 'journal', index: 'entite_entiteId', valeur: [entite, entiteId] });
  return lignes.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

/** Nombre d'enregistrements par store (diagnostic). */
export async function compterTout() {
  const resultat = {};
  for (const nom of Object.keys(STORES)) resultat[nom] = (await lister({ store: nom, inclureSupprimes: true })).length;
  return resultat;
}

export const infosBase = () => ({ nom: nomBase, version: versionBase });
