// modules/m11-export-excel.js — MODULE 11 : exportation Excel des résultats (cahier des charges, section 14).
// Ce module ne CALCULE rien et n'ÉCRIT rien dans la base : il lit les résultats validés du Module 8, met en forme un classeur Excel
// (bibliothèque locale vendor/xlsx, sans Internet) et renvoie { nom, contenu, type, resume, avertissements } à passer à enregistrerFichier().
// Règles : une note manquante reste une CASE VIDE (jamais 0) ; absent = « ABS », dispensé = « DISP » ; une moyenne impossible reste vide
// avec la raison dans la colonne « Situation ». Seuls les résultats VALIDÉS sont exportés (jamais le brouillon).
//
// Trois points de branchement (modules non livrés avec celui-ci) — voir README :
//  - definirFournisseurClassement : rangs (Module 9). Par défaut, le module essaie d'importer m09-classement.js ;
//    sans rangs, l'export reste valable (colonne « Rang » vide, ordre de la liste de classe) et un avertissement l'indique ;
//  - definirFournisseurAppreciations : appréciations (Module 10) ; sans elles, la colonne « Appréciation » est omise ;
//  - definirFournisseurArchive : une archive figée (Module 12) → exporterArchive.

import { lire, lister, erreur, TITRES, maintenant } from './m01-architecture.js';
import { etablissementCourant } from './m02-etablissements.js';
import { listerEleves } from './m04-eleves.js';
import { listerPeriodes, listerEvaluations } from './m06-evaluations-periodes.js';
import { obtenirResultats, calculerAnnuel } from './m08-calcul.js';
import { vueClassementsAvecExport, vueClassementsComplet } from '../views/m11-export-excel.view.js';

const MODULE = 'M11';
const TYPE_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PERIODE_ANNEE = 'annee'; // identifiant « période » du classement annuel (même valeur que le Module 9)

// ================================================================== OUTILS

/** Bibliothèque Excel locale (comme le Module 4) : aucun accès à Internet. */
let promesseXlsx = null;
export function chargerXlsx() {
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

const simplifier = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const nomFichierSur = (t) => simplifier(t).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'export';
const nomFeuille = (t) => String(t).replace(/[\[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Feuille';
const formatDecimal = (d) => (d > 0 ? `0.${'0'.repeat(d)}` : '0');
const dateFrancaise = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const refuserAutreEtablissement = () => erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", { titre: TITRES.ACCES, module: MODULE });

async function contexteClasse(classeId) {
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const annee = await lire({ store: 'annees', id: classe.anneeId });
  return { etab, classe, annee };
}

/** Construit une feuille à partir d'un tableau de lignes ; colonnesDecimales : indices des colonnes de moyennes (format Excel « 0,00 »). */
function feuille(XLSX, lignes, { largeurs = [], colonnesDecimales = [], decimales = 2, filtre = true } = {}) {
  const f = XLSX.utils.aoa_to_sheet(lignes);
  for (let r = 1; r < lignes.length; r++) {
    for (const c of colonnesDecimales) {
      const cellule = f[XLSX.utils.encode_cell({ r, c })];
      if (cellule && cellule.t === 'n') cellule.z = formatDecimal(decimales);
    }
  }
  f['!cols'] = (lignes[0] || []).map((_, i) => ({ wch: largeurs[i] ?? 14 }));
  if (filtre && lignes.length > 1 && lignes[0].length) f['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lignes.length - 1, c: lignes[0].length - 1 } }) };
  return f;
}

async function fabriquerFichier(nom, feuilles) {
  const XLSX = await chargerXlsx();
  const classeur = XLSX.utils.book_new();
  for (const [titre, fn] of feuilles) XLSX.utils.book_append_sheet(classeur, fn(XLSX), nomFeuille(titre));
  return { nom, contenu: XLSX.write(classeur, { type: 'array', bookType: 'xlsx' }), type: TYPE_XLSX };
}

const LEGENDE = [
  ['Case vide', "note non saisie, ou moyenne impossible à calculer (jamais comptée comme zéro). La raison figure dans la colonne « Situation »."],
  ['ABS', 'élève absent'], ['ABS J', 'absence justifiée'], ['DISP', 'élève dispensé'], ['N/A', 'évaluation non applicable'],
  ['Rang', 'classement de compétition : deux élèves à égalité ont le même rang et le suivant saute (1, 2, 2, 4).'],
];

// ================================================================== POINTS DE BRANCHEMENT

let fournisseurClassement = null;
let fournisseurAppreciations = null;
let fournisseurArchive = null;

/**
 * fn({ classeId, periodeId }) → Map eleveId → { rang, exAequo } (ou un tableau de { eleveId, rang, exAequo }). periodeId vaut « annee » pour l'année complète.
 * Sans fournisseur, le module essaie le Module 9 (m09-classement.js). null remet le comportement par défaut.
 */
export function definirFournisseurClassement(fn) { fournisseurClassement = typeof fn === 'function' ? fn : null; }
/** fn({ classeId, periodeId, eleveId }) → { generale: 'texte' } (Module 10). */
export function definirFournisseurAppreciations(fn) { fournisseurAppreciations = typeof fn === 'function' ? fn : null; }
/** fn({ archiveId }) → modèle d'export (voir exporterArchive) construit par le Module 12. */
export function definirFournisseurArchive(fn) { fournisseurArchive = typeof fn === 'function' ? fn : null; }

const versMap = (r) => {
  if (!r) return null;
  if (r instanceof Map) return r;
  const liste = Array.isArray(r) ? r : (r.eleves || []);
  return new Map(liste.map((l) => [l.eleveId, { rang: l.rang ?? null, exAequo: !!l.exAequo }]));
};

/** → { rangs: Map|null, avertissement: string|null } */
async function chargerRangs({ classeId, periodeId }) {
  try {
    if (fournisseurClassement) {
      const r = versMap(await fournisseurClassement({ classeId, periodeId }));
      return r ? { rangs: r, avertissement: null } : { rangs: null, avertissement: 'Les rangs ne sont pas disponibles : la colonne « Rang » est vide.' };
    }
    let m9;
    try { m9 = await import('./m09-classement.js'); } catch (e) { return { rangs: null, avertissement: "Le classement (Module 9) n'est pas installé : la colonne « Rang » est vide et l'ordre est celui de la liste de classe." }; }
    if (periodeId === PERIODE_ANNEE) return { rangs: null, avertissement: 'Le classement annuel n\'est pas disponible : la colonne « Rang » est vide.' };
    const lignes = await m9.lireClassement({ classeId, periodeId }); // lecture seule : le classement enregistré par le Module 9
    if (!lignes.length) return { rangs: null, avertissement: "Le classement (Module 9) n'est pas encore calculé pour cette période : la colonne « Rang » est vide et l'ordre est celui de la liste de classe." };
    const classement = lignes;
    return { rangs: versMap(classement), avertissement: null };
  } catch (e) {
    return { rangs: null, avertissement: `Les rangs n'ont pas pu être obtenus (${e && e.message ? e.message : e}) : la colonne « Rang » est vide.` };
  }
}

async function chargerAppreciation({ classeId, periodeId, eleveId }) {
  if (!fournisseurAppreciations) return null;
  try { return (await fournisseurAppreciations({ classeId, periodeId, eleveId }))?.generale ?? null; } catch (e) { return null; }
}

// ================================================================== MODÈLE D'EXPORT D'UNE PÉRIODE
// Modèle = { titre, etablissement, annee, classe, periode, base, decimales, genereLe, source, matieres:[{ matiereId, nom, coefficient, maximum, evaluations:[{ evaluationId, libelle }] }],
//            eleves:[{ eleveId, eleve:{ nom, prenom, matricule, ordre }, statut, moyenneGenerale, rang, exAequo, motifs:[texte], appreciation,
//                      matieres:{ matiereId: { statut, moyenne } }, notes:{ evaluationId: nombre | 'ABS' | 'ABS J' | 'DISP' | 'N/A' | null } }],
//            avertissements:[texte] }

/** Valeur de la case d'une évaluation : un nombre, un statut en abrégé, ou null (non saisie — jamais 0). */
function celluleNote(e) {
  if (e.etat === 'manquante') return null;
  switch (e.statutNote) {
    case 'saisie': return typeof e.valeur === 'number' && e.etat === 'valeur' ? e.valeur : null;
    case 'absent': return 'ABS';
    case 'absent_justifie': return 'ABS J';
    case 'dispense': return 'DISP';
    case 'non_applicable': return 'N/A';
    default: return null;
  }
}

async function modeleDepuisResultats({ etab, classe, annee, periode, resultats, rangs, avertissement }) {
  const matieres = new Map();
  for (const r of resultats) {
    for (const m of r.matieres) {
      const e = matieres.get(m.matiereId) || { matiereId: m.matiereId, nom: m.nom, coefficient: m.coefficient, maximum: m.maximum, evaluations: new Map() };
      for (const c of m.composants || []) for (const ev of c.evaluations || []) if (!e.evaluations.has(ev.evaluationId)) e.evaluations.set(ev.evaluationId, { evaluationId: ev.evaluationId, libelle: ev.libelle });
      matieres.set(m.matiereId, e);
    }
  }
  const eleves = [];
  for (const r of resultats) {
    const notes = {};
    const parMatiere = {};
    for (const m of r.matieres) {
      parMatiere[m.matiereId] = { statut: m.statut, moyenne: m.moyenne };
      for (const c of m.composants || []) for (const ev of c.evaluations || []) notes[ev.evaluationId] = celluleNote(ev);
    }
    const rg = rangs ? rangs.get(r.eleveId) : null;
    eleves.push({
      eleveId: r.eleveId, eleve: r.eleve, statut: r.statut, moyenneGenerale: r.moyenneGenerale, rang: rg?.rang ?? null, exAequo: !!rg?.exAequo,
      motifs: (r.motifs || []).map((x) => x.message), appreciation: await chargerAppreciation({ classeId: classe.id, periodeId: periode.id, eleveId: r.eleveId }),
      matieres: parMatiere, notes,
    });
  }
  const avertissements = [];
  if (avertissement) avertissements.push(avertissement);
  const sansMoyenne = eleves.filter((e) => e.moyenneGenerale === null).length;
  if (sansMoyenne) avertissements.push(`${sansMoyenne} élève${sansMoyenne > 1 ? 's n\'ont' : ' n\'a'} pas de moyenne générale (notes manquantes ou calcul impossible) : cellule vide et raison dans « Situation ».`);
  return {
    titre: 'Résultats', etablissement: etab.nom, annee: annee.libelle, classe: classe.nom, periode: periode.nom,
    base: resultats[0]?.base ?? 20, decimales: resultats[0]?.decimales ?? 2, genereLe: maintenant(), source: 'Résultats validés (Module 8)',
    matieres: [...matieres.values()].map((m) => ({ ...m, evaluations: [...m.evaluations.values()] })), eleves, avertissements,
  };
}

/** Élèves dans l'ordre du classement (rang croissant), puis ceux sans rang dans l'ordre de la liste de classe. */
function ordonner(eleves) {
  const classes = eleves.filter((e) => e.rang !== null).sort((a, b) => a.rang - b.rang || (a.eleve.ordre ?? 0) - (b.eleve.ordre ?? 0));
  const autres = eleves.filter((e) => e.rang === null).sort((a, b) => (a.eleve.ordre ?? 0) - (b.eleve.ordre ?? 0));
  return [...classes, ...autres];
}

const SITUATION = { calculee: 'Moyenne calculée', incomplete: 'Incomplet', non_calculable: 'Non calculable' };
const situation = (e) => (e.statut === 'calculee' ? (e.rang !== null ? 'Classé' : SITUATION.calculee) : `${SITUATION[e.statut] ?? e.statut}${e.motifs.length ? ` : ${e.motifs.join(' ; ')}` : ''}`);
const celluleMoyenne = (m) => (!m ? null : m.statut === 'calculee' && typeof m.moyenne === 'number' ? m.moyenne : (m.statut === 'dispensee' ? 'DISP' : null));

/** Écrit le classeur d'une période (feuilles : Classement, Notes, Coefficients, Informations) à partir d'un modèle. */
async function classeurDepuisModele(modele, nomFichier) {
  const eleves = ordonner(modele.eleves);
  const avecAppreciation = eleves.some((e) => e.appreciation);
  const d = modele.decimales;
  const entete = ['Rang', 'Ex æquo', 'Matricule', 'Nom', 'Prénom', ...modele.matieres.map((m) => `${m.nom} (/${m.maximum})`), `Moyenne générale (/${modele.base})`, ...(avecAppreciation ? ['Appréciation'] : []), 'Situation'];
  const classement = [entete, ...eleves.map((e) => [
    e.rang, e.exAequo ? 'Oui' : null, e.eleve.matricule ?? null, e.eleve.nom, e.eleve.prenom,
    ...modele.matieres.map((m) => celluleMoyenne(e.matieres[m.matiereId])), e.moyenneGenerale ?? null, ...(avecAppreciation ? [e.appreciation ?? null] : []), situation(e),
  ])];
  const colMoy = modele.matieres.map((_, i) => 5 + i).concat([5 + modele.matieres.length]);
  const colonnesNotes = modele.matieres.flatMap((m) => m.evaluations.map((ev) => ({ cle: ev.evaluationId, titre: `${m.nom} – ${ev.libelle}` })));
  const notes = [['Matricule', 'Nom', 'Prénom', ...colonnesNotes.map((c) => c.titre)], ...eleves.map((e) => [e.eleve.matricule ?? null, e.eleve.nom, e.eleve.prenom, ...colonnesNotes.map((c) => e.notes[c.cle] ?? null)])];
  const sommeCoef = modele.matieres.reduce((s, m) => s + (typeof m.coefficient === 'number' ? m.coefficient : 0), 0);
  const coefficients = [['Matière', 'Coefficient', 'Barème (maximum)'], ...modele.matieres.map((m) => [m.nom, m.coefficient ?? null, m.maximum ?? null]), ['Total des coefficients', sommeCoef, null]];
  const classes = eleves.filter((e) => e.rang !== null).length;
  const informations = [
    ['Information', 'Valeur'], ['Établissement', modele.etablissement], ['Année scolaire', modele.annee], ['Classe', modele.classe], ['Période', modele.periode],
    ['Effectif de la classe', eleves.length], ['Élèves classés', classes], ['Source', modele.source], ['Généré le', dateFrancaise(modele.genereLe)],
    ...modele.avertissements.map((a) => ['Attention', a]), [null, null], ['Légende', null], ...LEGENDE,
  ];
  const fichier = await fabriquerFichier(nomFichier, [
    ['Classement', (X) => feuille(X, classement, { largeurs: [7, 9, 16, 22, 22], colonnesDecimales: colMoy, decimales: d })],
    ['Notes', (X) => feuille(X, notes, { largeurs: [16, 22, 22] })],
    ['Coefficients', (X) => feuille(X, coefficients, { largeurs: [28, 13, 18], filtre: false })],
    ['Informations', (X) => feuille(X, informations, { largeurs: [28, 90], filtre: false })],
  ]);
  return { ...fichier, resume: { effectif: eleves.length, classes, sansMoyenne: eleves.filter((e) => e.moyenneGenerale === null).length, matieres: modele.matieres.length }, avertissements: modele.avertissements };
}

// ================================================================== EXPORTS

/** Classement et résultats d'une classe pour une période (résultats validés). */
export async function exporterClassement({ classeId, periodeId }) {
  const { etab, classe, annee } = await contexteClasse(classeId);
  const periode = (await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id })).find((p) => p.id === periodeId);
  if (!periode) throw erreur('PERIODE_INTROUVABLE', "cette période n'existe pas pour l'année de la classe.", { titre: TITRES.SAISIE, module: MODULE, details: { periodeId } });
  const { resultats } = await obtenirResultats({ classeId, periodeId });
  const { rangs, avertissement } = await chargerRangs({ classeId, periodeId });
  const modele = await modeleDepuisResultats({ etab, classe, annee, periode, resultats, rangs, avertissement });
  return classeurDepuisModele(modele, `Classement_${nomFichierSur(classe.nom)}_${nomFichierSur(periode.nom)}_${nomFichierSur(annee.libelle)}.xlsx`);
}

/** Exporte une archive figée (Module 12) : le fournisseur renvoie le modèle d'export (même forme que ci-dessus, fidèle à l'archive). */
export async function exporterArchive({ archiveId }) {
  if (!fournisseurArchive) throw erreur('ARCHIVES_INDISPONIBLES', "l'export d'une archive n'est pas encore disponible (module des archives non installé).", { titre: TITRES.CONFIG, module: MODULE });
  const m = await fournisseurArchive({ archiveId });
  const modele = { titre: 'Archive', genereLe: maintenant(), avertissements: [], decimales: 2, base: 20, ...m, source: m.source ?? 'Archive figée (Module 12)' };
  return classeurDepuisModele(modele, `Archive_${nomFichierSur(modele.classe)}_${nomFichierSur(modele.periode)}_${nomFichierSur(modele.annee)}.xlsx`);
}

/** Résultats de l'année complète : moyennes de chaque période, moyenne annuelle, rang annuel, moyennes annuelles par matière. */
export async function exporterAnnee({ classeId }) {
  const { etab, classe, annee } = await contexteClasse(classeId);
  const annuel = await calculerAnnuel({ classeId });
  const { rangs, avertissement } = await chargerRangs({ classeId, periodeId: PERIODE_ANNEE });
  const d = annuel.decimales;
  const eleves = ordonner(annuel.eleves.map((l) => ({ ...l, rang: rangs?.get(l.eleveId)?.rang ?? null, exAequo: !!rangs?.get(l.eleveId)?.exAequo, motifs: (l.motifs || []).map((x) => x.message) })));
  const entete = ['Rang', 'Ex æquo', 'Matricule', 'Nom', 'Prénom', ...annuel.periodes.map((p) => `${p.nom} (${p.ponderation} %)`), `Moyenne annuelle (/${annuel.base})`, 'Situation'];
  const lignes = [entete, ...eleves.map((e) => [e.rang, e.exAequo ? 'Oui' : null, e.eleve.matricule ?? null, e.eleve.nom, e.eleve.prenom,
    ...annuel.periodes.map((p) => e.periodes.find((x) => x.periodeId === p.id)?.moyenneGenerale ?? null), e.moyenneGenerale ?? null,
    e.statut === 'calculee' ? (e.rang !== null ? 'Classé' : SITUATION.calculee) : `${SITUATION[e.statut] ?? e.statut}${e.motifs.length ? ` : ${e.motifs.join(' ; ')}` : ''}`])];
  const nomsMatieres = new Map();
  for (const e of eleves) for (const m of e.matieres) nomsMatieres.set(m.matiereId, m.nom);
  const parMatiere = [['Matricule', 'Nom', 'Prénom', ...nomsMatieres.values()], ...eleves.map((e) => [e.eleve.matricule ?? null, e.eleve.nom, e.eleve.prenom,
    ...[...nomsMatieres.keys()].map((id) => celluleMoyenne(e.matieres.find((m) => m.matiereId === id)))])];
  const avertissements = avertissement ? [avertissement] : [];
  const sans = eleves.filter((e) => e.moyenneGenerale === null).length;
  if (sans) avertissements.push(`${sans} élève${sans > 1 ? 's n\'ont' : ' n\'a'} pas de moyenne annuelle (une période incomplète ou sans résultat) : cellule vide et raison dans « Situation ».`);
  const nbPeriodes = annuel.periodes.length;
  const infos = [['Information', 'Valeur'], ['Établissement', etab.nom], ['Année scolaire', annee.libelle], ['Classe', classe.nom], ['Effectif de la classe', eleves.length], ['Source', 'Moyenne annuelle (Module 8) : résultats validés'],
    ['Généré le', dateFrancaise(maintenant())], ...avertissements.map((a) => ['Attention', a]), [null, null], ['Légende', null], ...LEGENDE,
    ['Moyennes par matière', `ramenées sur ${annuel.base} (base de la classe) ; vides si une période n'a pas de moyenne pour la matière.`]];
  const fichier = await fabriquerFichier(`Annee_${nomFichierSur(classe.nom)}_${nomFichierSur(annee.libelle)}.xlsx`, [
    ['Année', (X) => feuille(X, lignes, { largeurs: [7, 9, 16, 22, 22], colonnesDecimales: Array.from({ length: nbPeriodes + 1 }, (_, i) => 5 + i), decimales: d })],
    ['Matières (année)', (X) => feuille(X, parMatiere, { largeurs: [16, 22, 22], colonnesDecimales: Array.from({ length: nomsMatieres.size }, (_, i) => 3 + i), decimales: d })],
    ['Informations', (X) => feuille(X, infos, { largeurs: [28, 90], filtre: false })],
  ]);
  return { ...fichier, resume: { effectif: eleves.length, periodes: nbPeriodes, sansMoyenne: sans }, avertissements };
}

/** Fiche d'un élève : pour chaque matière, la moyenne de chaque période ; moyenne générale, rang et effectif par période ; moyenne annuelle si possible. */
export async function exporterEleve({ classeId, eleveId }) {
  const { etab, classe, annee } = await contexteClasse(classeId);
  const eleve = (await listerEleves({ classeId, inclureArchives: true })).find((e) => e.id === eleveId);
  if (!eleve) throw erreur('ELEVE_HORS_CLASSE', 'cet élève ne fait pas (ou plus) partie de cette classe.', { titre: TITRES.SAISIE, module: MODULE, details: { eleveId, classeId } });
  const periodes = await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id });
  const avertissements = [];
  const donnees = [];
  let decimales = 2;
  for (const p of periodes) {
    try {
      const { resultats } = await obtenirResultats({ classeId, periodeId: p.id });
      const r = resultats.find((x) => x.eleveId === eleveId);
      if (r) decimales = r.decimales;
      const { rangs, avertissement } = await chargerRangs({ classeId, periodeId: p.id });
      if (avertissement && !avertissements.includes(avertissement)) avertissements.push(avertissement);
      donnees.push({ periode: p, resultat: r || null, rang: rangs?.get(eleveId)?.rang ?? null, effectif: resultats.length });
    } catch (e) {
      avertissements.push(`${p.nom} : résultats non disponibles (${e && e.message ? e.message : e}).`);
      donnees.push({ periode: p, resultat: null, rang: null, effectif: null });
    }
  }
  let annuelEleve = null;
  try { annuelEleve = (await calculerAnnuel({ classeId, eleveId })).eleves[0] || null; } catch (e) { avertissements.push(`Moyenne annuelle non disponible : ${e && e.message ? e.message : e}`); }
  const matieres = new Map();
  for (const x of donnees) for (const m of x.resultat?.matieres || []) if (!matieres.has(m.matiereId)) matieres.set(m.matiereId, { nom: m.nom, coefficient: m.coefficient, maximum: m.maximum });
  const entete = ['Matière', 'Coefficient', 'Barème', ...periodes.map((p) => p.nom), ...(annuelEleve ? ['Moyenne annuelle (sur la base de la classe)'] : [])];
  const lignes = [entete, ...[...matieres.entries()].map(([id, m]) => [m.nom, m.coefficient ?? null, m.maximum ?? null,
    ...donnees.map((x) => celluleMoyenne(x.resultat?.matieres.find((y) => y.matiereId === id))),
    ...(annuelEleve ? [celluleMoyenne(annuelEleve.matieres.find((y) => y.matiereId === id))] : [])])];
  lignes.push(['Moyenne générale', null, null, ...donnees.map((x) => x.resultat?.moyenneGenerale ?? null), ...(annuelEleve ? [annuelEleve.moyenneGenerale ?? null] : [])]);
  lignes.push(['Rang', null, null, ...donnees.map((x) => x.rang), ...(annuelEleve ? [null] : [])]);
  lignes.push(['Effectif de la classe', null, null, ...donnees.map((x) => x.effectif), ...(annuelEleve ? [null] : [])]);
  lignes.push(['Situation', null, null, ...donnees.map((x) => (!x.resultat ? 'Pas de résultat' : x.resultat.statut === 'calculee' ? 'Moyenne calculée' : `${SITUATION[x.resultat.statut] ?? x.resultat.statut}`)), ...(annuelEleve ? [SITUATION[annuelEleve.statut] ?? annuelEleve.statut] : [])]);
  const infos = [['Information', 'Valeur'], ['Établissement', etab.nom], ['Année scolaire', annee.libelle], ['Classe', classe.nom], ['Matricule', eleve.matricule ?? null], ['Nom', eleve.nom], ['Prénom', eleve.prenom],
    ['Généré le', dateFrancaise(maintenant())], ...avertissements.map((a) => ['Attention', a]), [null, null], ['Légende', null], ...LEGENDE];
  const colMoy = Array.from({ length: periodes.length + (annuelEleve ? 1 : 0) }, (_, i) => 3 + i);
  const fichier = await fabriquerFichier(`Eleve_${nomFichierSur(eleve.nom)}_${nomFichierSur(eleve.prenom)}_${nomFichierSur(annee.libelle)}.xlsx`, [
    ['Fiche élève', (X) => feuille(X, lignes, { largeurs: [28, 12, 9], colonnesDecimales: colMoy, decimales, filtre: false })],
    ['Informations', (X) => feuille(X, infos, { largeurs: [28, 90], filtre: false })],
  ]);
  return { ...fichier, resume: { periodes: periodes.length, matieres: matieres.size }, avertissements };
}

/** Notes d'UNE évaluation (par exemple une composition) pour toute la classe. */
export async function exporterComposition({ classeId, periodeId, evaluationId }) {
  const { etab, classe, annee } = await contexteClasse(classeId);
  const evaluation = (await listerEvaluations({ classeId, periodeId })).find((e) => e.id === evaluationId);
  if (!evaluation) throw erreur('EVALUATION_INTROUVABLE', "cette évaluation n'existe pas pour cette classe et cette période.", { titre: TITRES.SAISIE, module: MODULE, details: { evaluationId } });
  const periode = (await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id })).find((p) => p.id === periodeId);
  const eleves = await listerEleves({ classeId });
  const notes = new Map((await lister({ store: 'notes', index: 'evaluationId', valeur: evaluationId })).map((n) => [n.eleveId, n]));
  const ABREV = { saisie: null, absent: 'ABS', absent_justifie: 'ABS J', dispense: 'DISP', non_applicable: 'N/A', non_saisie: null };
  const lignes = [['N°', 'Matricule', 'Nom', 'Prénom', 'Note', 'Statut', 'Validée'], ...eleves.map((e, i) => {
    const n = notes.get(e.id);
    const valeur = n && n.statut === 'saisie' && typeof n.valeur === 'number' ? n.valeur : null;
    return [i + 1, e.matricule ?? null, e.nom, e.prenom, valeur ?? (n ? ABREV[n.statut] ?? null : null), !n || n.statut === 'non_saisie' ? 'Non saisie' : (valeur !== null ? 'Note' : (ABREV[n.statut] ?? n.statut)), !n || n.statut === 'non_saisie' ? null : (n.validee ? 'Oui' : 'Non')];
  })];
  const sansNote = lignes.slice(1).filter((l) => l[5] === 'Non saisie').length;
  const avertissements = sansNote ? [`${sansNote} élève${sansNote > 1 ? 's' : ''} sans note saisie : case vide (jamais zéro).`] : [];
  const infos = [['Information', 'Valeur'], ['Établissement', etab.nom], ['Année scolaire', annee.libelle], ['Classe', classe.nom], ['Période', periode?.nom ?? ''], ['Matière', evaluation.nomMatiere], ['Évaluation', evaluation.libelle],
    ['Généré le', dateFrancaise(maintenant())], ...avertissements.map((a) => ['Attention', a]), [null, null], ['Légende', null], ...LEGENDE];
  const fichier = await fabriquerFichier(`Notes_${nomFichierSur(classe.nom)}_${nomFichierSur(evaluation.nomMatiere)}_${nomFichierSur(evaluation.libelle)}.xlsx`, [
    ['Notes', (X) => feuille(X, lignes, { largeurs: [5, 16, 22, 22, 9, 14, 9], colonnesDecimales: [4] })],
    ['Informations', (X) => feuille(X, infos, { largeurs: [28, 90], filtre: false })],
  ]);
  return { ...fichier, resume: { effectif: eleves.length, sansNote }, avertissements };
}

// ================================================================== INSTALLATION

/**
 * Appelé par le noyau au démarrage. Le menu n'a pas d'entrée « Exportation » : l'écran d'export (vueExportExcel) se place dans l'écran
 * « Calculs et classements ». Si le Module 9 est installé, c'est SON écran qui doit l'intégrer (voir README) ; sinon ce module
 * affiche lui-même « Moyennes » + « Export Excel » sur cette route.
 */
export async function installer({ enregistrerVue }) {
  let m9 = null;
  try { m9 = await import('./m09-classement.js'); } catch (e) { /* Module 9 pas encore installé */ }
  if (!m9) { enregistrerVue('classements', vueClassementsAvecExport); return; }
  // Assemblage : rangs lus dans le classement enregistré par le Module 9 (lecture seule) ; l'année est classée ici, sans rien écrire.
  definirFournisseurClassement(async ({ classeId, periodeId }) => {
    if (periodeId !== PERIODE_ANNEE) {
      const lignes = await m9.lireClassement({ classeId, periodeId });
      return lignes.length ? lignes.map((l) => ({ eleveId: l.eleveId, rang: l.rang, exAequo: l.exAequo })) : null;
    }
    const annuel = await calculerAnnuel({ classeId });
    const valides = annuel.eleves.filter((e) => typeof e.moyenneGenerale === 'number').sort((a, b) => b.moyenneGenerale - a.moyenneGenerale);
    let rang = 0;
    const sortie = valides.map((e, i) => { if (i === 0 || e.moyenneGenerale !== valides[i - 1].moyenneGenerale) rang = i + 1; return { eleveId: e.eleveId, rang }; });
    return sortie.map((l) => ({ ...l, exAequo: sortie.filter((x) => x.rang === l.rang).length > 1 }));
  });
  try {
    const m12 = await import('./m12-archives.js');
    definirFournisseurArchive(async ({ archiveId }) => {
      const a = await lire({ store: 'archives', id: archiveId });
      return modeleDepuisArchive(a);
    });
    void m12;
  } catch (e) { /* Module 12 absent : exporterArchive refusera clairement */ }
  enregistrerVue('classements', vueClassementsComplet);
}

/** Transforme une archive du Module 12 en modèle d'export, sans rien recalculer : tout vient de l'archive. */
async function modeleDepuisArchive(a) {
  const etab = await etablissementCourant();
  const classement = new Map((a.classement || []).map((l) => [l.eleveId, l]));
  const matieres = new Map();
  for (const r of a.resultats) for (const m of r.matieres || []) {
    if (!matieres.has(m.matiereId)) matieres.set(m.matiereId, { matiereId: m.matiereId, nom: m.nom, coefficient: m.coefficient, maximum: m.maximum, evaluations: new Map() });
    for (const c of m.composants || []) for (const e of c.evaluations || []) matieres.get(m.matiereId).evaluations.set(e.evaluationId, { evaluationId: e.evaluationId, libelle: e.libelle });
  }
  const eleves = a.resultats.map((r) => {
    const c = classement.get(r.eleveId);
    const notes = {};
    const parMatiere = {};
    for (const m of r.matieres || []) {
      parMatiere[m.matiereId] = { statut: m.statut, moyenne: m.moyenne };
      for (const comp of m.composants || []) for (const e of comp.evaluations || []) notes[e.evaluationId] = e.etat === 'valeur' ? e.valeur : null;
    }
    return { eleveId: r.eleveId, eleve: { nom: r.eleve?.nom ?? '', prenom: r.eleve?.prenom ?? '', matricule: r.eleve?.matricule ?? '', ordre: r.eleve?.ordre ?? 0 },
      statut: r.statut, moyenneGenerale: r.moyenneGenerale ?? null, rang: c?.rang ?? null, exAequo: !!c?.exAequo,
      motifs: (r.motifs || []).map((x) => x.message), appreciation: null, matieres: parMatiere, notes };
  });
  return { etablissement: etab.nom, annee: a.anneeId, classe: a.classeNom, periode: a.periodeNom, base: a.resultats[0]?.base ?? 20, decimales: a.resultats[0]?.decimales ?? 2,
    source: `Archive ${a.id} (version ${a.numeroVersion})`, matieres: [...matieres.values()].map((m) => ({ ...m, evaluations: [...m.evaluations.values()] })), eleves };
}
