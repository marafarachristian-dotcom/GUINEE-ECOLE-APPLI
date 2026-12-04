// modules/m12-archives.js — MODULE 12 : archives et historique.
// Seul ce module écrit dans « archives » et « archives_eleves » (contrat, règle « qui écrit quoi »).
// Une archive est IMMUABLE : le noyau refuse toute modification ou suppression (ARCHIVE_IMMUABLE).
// Une correction crée la version N+1 (motif obligatoire) ; la version N reste lisible pour toujours.
//
// Sources : les résultats à jour du Module 8 (obtenirResultats, copiés en entier : une archive ne relit jamais « resultats »)
// et le classement du Module 9 (classer / lireClassement / statsClassement). M12 ne calcule ni moyenne ni rang.
//
// Numéro de version : champ « numeroVersion ». Le champ « version » est celui du noyau (toujours 1 à la création) : il sert
// seulement à l'index « classeId_periodeId_version » que le Module 6 lit pour protéger les périodes archivées.

import {
  lire, lister, ecrireDans, transaction, erreur, TITRES, evenements, maintenant, enregistrerFichier,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { obtenirResultats } from './m08-calcul.js';
import { classer, lireClassement, statsClassement, periodesAvecResultats } from './m09-classement.js';
import { vueArchives } from '../views/m12-archives.view.js';

const MODULE = 'M12';
const STATUTS_OK = ['calculee', 'dispensee'];

// ------------------------------------------------------------------ outils

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

const copie = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x));

/** JSON canonique (clés triées) : même contenu → même texte, quel que soit l'ordre des champs. */
function canonique(v) {
  if (Array.isArray(v)) return `[${v.map(canonique).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonique(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

/** Empreinte SHA-256 (repli FNV-1a si le navigateur n'offre pas crypto.subtle, par exemple hors HTTPS). */
export async function empreinte(valeur) {
  const texte = canonique(valeur);
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const tampon = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(texte));
    return `sha256:${Array.from(new Uint8Array(tampon)).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  let h = 2166136261;
  for (let i = 0; i < texte.length; i++) { h ^= texte.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `fnv:${(h >>> 0).toString(16)}`;
}

const refuserAutreEtablissement = () => erreur('AUTRE_ETABLISSEMENT', "cette donnée appartient à un autre établissement.", { titre: TITRES.ACCES, module: MODULE });

async function preparer(classeId, action) {
  if (!classeId) throw erreur('CLASSE_OBLIGATOIRE', 'choisissez une classe.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] } });
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action });
  return { etab, classe, acteurId: u ? u.id : null };
}

function exigerPeriode(periodeId) {
  if (typeof periodeId !== 'string' || !periodeId.trim()) {
    throw erreur('PERIODE_OBLIGATOIRE', 'choisissez une période.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['période'] } });
  }
}

/** Ce qui est protégé par l'empreinte d'intégrité (tout le contenu métier, rien de ce que le noyau ajoute). */
const contenuProtege = (a) => ({
  anneeId: a.anneeId, classeId: a.classeId, periodeId: a.periodeId, numeroVersion: a.numeroVersion,
  resultats: a.resultats, classement: a.classement, stats: a.stats,
});

/** Données « stables » : sans horodatage ni champs du noyau, pour détecter qu'une nouvelle version ne change rien. */
function donneesStables(resultats, classement) {
  const nettoyer = (r) => {
    const { calculeLe, obsolete, creeLe, modifieLe, version, supprimeLe, ...reste } = r;
    return reste;
  };
  return { resultats: resultats.map(nettoyer).sort((a, b) => String(a.eleveId).localeCompare(String(b.eleveId))), classement };
}

const PLAGE = (classeId, periodeId) => ({ min: [classeId, periodeId, -Infinity], max: [classeId, periodeId, Infinity] });

async function archivesDuGroupe(classeId, periodeId) {
  const l = await lister({ store: 'archives', index: 'classeId_periodeId_version', plage: PLAGE(classeId, periodeId) });
  return l.sort((a, b) => a.numeroVersion - b.numeroVersion);
}

// ------------------------------------------------------------------ écriture (seule porte d'entrée)

/** Périodes de la classe pour lesquelles des résultats existent (donc archivables). */
export async function periodesArchivables({ classeId } = {}) {
  await preparer(classeId, ACTIONS.LIRE);
  return periodesAvecResultats({ classeId });
}

/**
 * Archive les résultats et le classement d'une classe pour une période.
 * - Première fois : version 1. Ensuite : version N+1, le motif est obligatoire.
 * - Élèves « incomplets » ou « non calculables » : avertissement RESULTATS_INCOMPLETS, puis rappel avec confirme: true.
 * - Refuse si rien n'a changé depuis la dernière version (AUCUN_CHANGEMENT).
 */
export async function archiverPeriode({ classeId, periodeId, motif = '', confirme = false } = {}) {
  const { etab, classe, acteurId } = await preparer(classeId, ACTIONS.ARCHIVER);
  exigerPeriode(periodeId);
  const periode = await lire({ store: 'periodes', id: periodeId });

  const { resultats: brut } = await obtenirResultats({ classeId, periodeId });
  if (!brut.length) {
    throw erreur('AUCUN_RESULTAT', "il n'y a aucun résultat à archiver pour cette classe et cette période. Calculez d'abord les moyennes.", { titre: TITRES.INCOMPLET, module: MODULE });
  }
  const resultats = copie(brut).sort((a, b) => `${a.eleve?.nom ?? ''}${a.eleve?.prenom ?? ''}`.localeCompare(`${b.eleve?.nom ?? ''}${b.eleve?.prenom ?? ''}`, 'fr', { sensitivity: 'base' }));

  const incomplets = resultats.filter((r) => !STATUTS_OK.includes(r.statut));
  if (incomplets.length && !confirme) {
    throw erreur('RESULTATS_INCOMPLETS', `${incomplets.length} élève${incomplets.length > 1 ? 's n\'ont' : ' n\'a'} pas de moyenne générale (notes manquantes ou calcul impossible). L'archive les conservera avec leur état « incomplet » et sans rang.`, {
      titre: TITRES.INCOMPLET, module: MODULE, niveau: 'avertissement', details: { classeId, periodeId, incomplets: incomplets.length },
    });
  }

  await classer({ classeId, periodeId });
  const classement = copie(await lireClassement({ classeId, periodeId }));
  const stats = copie(await statsClassement({ classeId, periodeId }));

  const existantes = await archivesDuGroupe(classeId, periodeId);
  const derniere = existantes[existantes.length - 1] ?? null;
  const numeroVersion = (derniere?.numeroVersion ?? 0) + 1;
  if (numeroVersion > 1 && !String(motif).trim()) {
    throw erreur('MOTIF_OBLIGATOIRE', 'une correction crée une nouvelle version : indiquez le motif de la correction.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['motif'] } });
  }
  const empreinteDonnees = await empreinte(donneesStables(resultats, classement));
  if (derniere && derniere.empreinteDonnees === empreinteDonnees) {
    throw erreur('AUCUN_CHANGEMENT', `les résultats sont identiques à la version ${derniere.numeroVersion} : aucune nouvelle version n'est nécessaire.`, { titre: TITRES.PROTEGE, module: MODULE, niveau: 'information' });
  }

  const archiveLe = maintenant();
  const base = {
    id: `${classeId}_${periodeId}_v${numeroVersion}`,
    etablissementId: etab.id, anneeId: classe.anneeId, classeId, classeNom: classe.nom, periodeId, periodeNom: periode.nom,
    numeroVersion, motif: String(motif).trim(), archiveLe, archivePar: acteurId,
    eleveIds: resultats.map((r) => r.eleveId), effectif: resultats.length, resultats, classement, stats,
  };
  const empreinteIntegrite = await empreinte(contenuProtege(base));
  const objet = { ...base, empreinte: empreinteIntegrite, empreinteDonnees };
  const rangDe = new Map(classement.map((l) => [l.eleveId, l]));

  const archive = await transaction(['archives', 'archives_eleves', 'journal'], async (tx) => {
    const a = await ecrireDans(tx, { store: 'archives', objet, utilisateurId: acteurId, module: MODULE }); // ARCHIVE_IMMUABLE si l'id existe déjà
    for (const r of resultats) {
      const c = rangDe.get(r.eleveId);
      await ecrireDans(tx, {
        store: 'archives_eleves', module: MODULE, utilisateurId: acteurId,
        objet: {
          id: `${a.id}_${r.eleveId}`, etablissementId: etab.id, archiveId: a.id, numeroVersion, anneeId: classe.anneeId,
          classeId, classeNom: classe.nom, periodeId, periodeNom: periode.nom, archiveLe,
          eleveId: r.eleveId, matricule: r.eleve?.matricule ?? '', nom: r.eleve?.nom ?? '', prenom: r.eleve?.prenom ?? '',
          statut: r.statut, moyenneGenerale: r.moyenneGenerale ?? null, rang: c?.rang ?? null, exAequo: !!c?.exAequo, effectif: resultats.length,
        },
      });
    }
    return a;
  });
  evenements.emettre('archive:creee', { archiveId: archive.id, classeId, periodeId, numeroVersion });
  return archive;
}

// ------------------------------------------------------------------ lecture

/** Toutes les versions d'une période, de la plus ancienne à la plus récente. */
export async function versionsArchive({ classeId, periodeId } = {}) {
  await preparer(classeId, ACTIONS.LIRE);
  exigerPeriode(periodeId);
  return archivesDuGroupe(classeId, periodeId);
}

/** Une version précise, ou la plus récente. Renvoie null s'il n'y a aucune archive. Utilisée par le Module 10 (bulletins). */
export async function lireArchive({ classeId, periodeId, numeroVersion } = {}) {
  const l = await versionsArchive({ classeId, periodeId });
  if (!l.length) return null;
  return numeroVersion ? (l.find((a) => a.numeroVersion === numeroVersion) ?? null) : l[l.length - 1];
}

/** Dernière version de chaque période archivée d'une classe, dans l'ordre des périodes archivées. */
export async function listerArchives({ classeId } = {}) {
  await preparer(classeId, ACTIONS.LIRE);
  const l = await lister({ store: 'archives', index: 'classeId_periodeId_version', plage: { min: [classeId, '', -Infinity], max: [classeId, '\uffff', Infinity] } });
  const derniere = new Map();
  for (const a of l) {
    const c = derniere.get(a.periodeId);
    if (!c || a.numeroVersion > c.numeroVersion) derniere.set(a.periodeId, a);
  }
  const nbVersions = new Map();
  for (const a of l) nbVersions.set(a.periodeId, (nbVersions.get(a.periodeId) ?? 0) + 1);
  return [...derniere.values()].map((a) => ({ ...a, nbVersions: nbVersions.get(a.periodeId) })).sort((a, b) => String(a.archiveLe).localeCompare(String(b.archiveLe)));
}

/** Parcours d'un élève : dernière version de chaque période archivée (toutes classes et années de l'établissement). */
export async function historiqueEleve({ eleveId } = {}) {
  if (!eleveId) throw erreur('ELEVE_OBLIGATOIRE', 'choisissez un élève.', { titre: TITRES.SAISIE, module: MODULE });
  const etab = await etablissementCourant();
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.LIRE });
  const l = (await lister({ store: 'archives_eleves', index: 'eleveId', valeur: eleveId })).filter((x) => x.etablissementId === etab.id);
  const derniere = new Map();
  for (const x of l) {
    const cle = `${x.classeId}|${x.periodeId}`;
    const c = derniere.get(cle);
    if (!c || x.numeroVersion > c.numeroVersion) derniere.set(cle, x);
  }
  return [...derniere.values()].sort((a, b) => String(a.archiveLe).localeCompare(String(b.archiveLe)));
}

/** Différences entre deux versions d'une même période : moyenne, rang ou statut modifiés, élèves ajoutés ou retirés. */
export function comparerVersions(a, b) {
  const vue = (arch) => new Map(arch.resultats.map((r) => [r.eleveId, {
    nom: `${r.eleve?.nom ?? ''} ${r.eleve?.prenom ?? ''}`.trim(), statut: r.statut, moyenne: r.moyenneGenerale ?? null,
    rang: arch.classement.find((c) => c.eleveId === r.eleveId)?.rang ?? null,
  }]));
  const va = vue(a);
  const vb = vue(b);
  const diffs = [];
  for (const [id, x] of va) {
    const y = vb.get(id);
    if (!y) diffs.push({ eleveId: id, nom: x.nom, type: 'retire' });
    else if (x.moyenne !== y.moyenne || x.rang !== y.rang || x.statut !== y.statut) diffs.push({ eleveId: id, nom: y.nom, type: 'modifie', moyenne: [x.moyenne, y.moyenne], rang: [x.rang, y.rang], statut: [x.statut, y.statut] });
  }
  for (const [id, y] of vb) if (!va.has(id)) diffs.push({ eleveId: id, nom: y.nom, type: 'ajoute' });
  return diffs;
}

// ------------------------------------------------------------------ contrôle et export

/** Vrai si le contenu de l'archive correspond encore à son empreinte. */
export async function verifierIntegrite(archive) {
  return (await empreinte(contenuProtege(copie(archive)))) === archive.empreinte;
}

/** Contrôle toutes les versions archivées d'une classe. */
export async function verifierArchivesClasse({ classeId } = {}) {
  await preparer(classeId, ACTIONS.LIRE);
  const l = await lister({ store: 'archives', index: 'classeId_periodeId_version', plage: { min: [classeId, '', -Infinity], max: [classeId, '\uffff', Infinity] } });
  const alterees = [];
  for (const a of l) if (!(await verifierIntegrite(a))) alterees.push(a.id);
  return { total: l.length, alterees, ok: alterees.length === 0 };
}

/** Enregistre une version d'archive dans un fichier JSON (copie lisible, hors de l'application). */
export async function exporterArchive({ classeId, periodeId, numeroVersion } = {}) {
  const a = await lireArchive({ classeId, periodeId, numeroVersion });
  if (!a) throw erreur('ARCHIVE_ABSENTE', "aucune archive pour cette classe et cette période.", { titre: TITRES.INCOMPLET, module: MODULE });
  const nom = `archive_${String(a.classeNom).replace(/[^A-Za-z0-9]+/g, '_')}_${String(a.periodeNom).replace(/[^A-Za-z0-9]+/g, '_')}_v${a.numeroVersion}.json`;
  return enregistrerFichier({ nom, contenu: JSON.stringify(a, null, 2), type: 'application/json' });
}

/** Appelé par le noyau au démarrage : branche l'écran « Archives / Historique ». */
export async function installer({ enregistrerVue }) {
  enregistrerVue('archives', vueArchives);
}
