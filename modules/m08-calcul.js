// modules/m08-calcul.js — MODULE 8 : moteur de calcul automatique (cahier des charges, sections 8, 9 et 11).
// Seul ce module écrit dans « resultats » (données DÉRIVÉES : on peut toujours les recalculer à partir des notes).
// Règles : ce fichier ne modifie jamais une note, une configuration ou un coefficient. Il lit les notes (Module 7) par l'index
// « evaluationId » du registre « notes », et la formule de chaque matière par l'API du Module 6.
// Il ne classe personne et ne calcule aucune statistique de classe (Module 9).
//
// Principes de calcul (voir README) :
//  - une note manquante n'est JAMAIS un zéro : la matière est « incomplète » et aucune moyenne n'est donnée ;
//  - une absence compte selon la règle de la configuration (« exclure » par défaut, « zéro » seulement si l'établissement l'a choisi) ;
//  - une dispense ou « non applicable » n'entre jamais dans le calcul ;
//  - par défaut, seules les notes VALIDÉES (Module 7) entrent dans un résultat officiel ; l'aperçu provisoire accepte aussi les autres ;
//  - chaque moyenne affichée est arrondie (2 décimales par défaut) et c'est cette valeur arrondie qui sert au calcul suivant :
//    on peut tout vérifier à la main à partir du bulletin.

import {
  lire, lister, ecrireDans, transaction, erreur, TITRES, evenements, maintenant, STATUT_NOTE, lireParametre, ErreurApp,
} from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { listerEleves } from './m04-eleves.js';
import { listerMatieresClasse, formaterNombre } from './m05-matieres-baremes.js';
import { formuleCalcul, listerEvaluations, listerPeriodes, etatPonderationsPeriodes } from './m06-evaluations-periodes.js';
import { vueCalculs } from '../views/m08-calcul.view.js';

const MODULE = 'M8';

export const BASE_PAR_DEFAUT = 20;

/** Situation d'une matière pour un élève. */
export const STATUT_MATIERE = Object.freeze({
  CALCULEE: 'calculee',
  DISPENSEE: 'dispensee', // toutes les évaluations sont des dispenses : la matière ne compte pas (ni moyenne, ni coefficient)
  INCOMPLETE: 'incomplete', // des notes obligatoires manquent (ou ne sont pas validées)
  NON_CALCULABLE: 'non_calculable', // renseignée, mais aucune note utilisable (absences exclues du calcul) ou formule sans évaluation
  NON_CONFIGUREE: 'non_configuree', // pas de méthode de calcul pour cette période (Module 6)
  SANS_BAREME: 'sans_bareme', // pas de barème (Module 5)
});

/** Situation d'un élève (moyenne générale). */
export const STATUT_RESULTAT = Object.freeze({
  CALCULEE: 'calculee',
  INCOMPLETE: 'incomplete',
  NON_CALCULABLE: 'non_calculable',
});

// ================================================================== FONCTIONS PURES (sans base de données : testables à la main)

/** Arrondit à `decimales` (demi vers le haut, sans erreur de virgule flottante : 1,005 → 1,01). */
export function arrondir(x, decimales = 2) {
  if (x === null || x === undefined || typeof x !== 'number' || !Number.isFinite(x)) return null;
  const texte = String(x);
  if (!texte.includes('e')) return Number(`${Math.round(Number(`${texte}e${decimales}`))}e-${decimales}`);
  const f = 10 ** decimales;
  return Math.round(x * f) / f;
}

/** Moyenne simple d'une liste de nombres (null si la liste est vide : jamais 0). */
export function moyenneSimple(valeurs) {
  return valeurs.length ? valeurs.reduce((s, v) => s + v, 0) / valeurs.length : null;
}

const libelleBas = (texte) => String(texte ?? '').toLocaleLowerCase('fr');

/**
 * Que vaut une évaluation pour le calcul ? Renvoie { evaluationId, libelle, obligatoire, statutNote, etat, valeur, raison }.
 *  etat « valeur »    : une valeur entre dans le calcul (note, ou zéro choisi par l'établissement pour une absence) ;
 *  etat « exclue »    : n'entre pas dans le calcul (absence « exclure », dispense, non applicable, évaluation facultative vide) ;
 *  etat « manquante » : note obligatoire non saisie ou non validée → la matière est incomplète.
 */
export function resoudreEvaluation({ evaluation, note, regleAbsence, brouillon = false }) {
  const obligatoire = evaluation.obligatoire !== false;
  const base = { evaluationId: evaluation.id, libelle: evaluation.libelle, obligatoire, statutNote: note?.statut ?? null };
  const manquante = (raison) => (obligatoire ? { ...base, etat: 'manquante', raison, valeur: null } : { ...base, etat: 'exclue', raison: 'facultative', valeur: null });
  if (!note || note.statut === STATUT_NOTE.NON_SAISIE) return manquante('non_saisie');
  const statut = note.statut;
  if (statut === STATUT_NOTE.SAISIE) {
    if (typeof note.valeur !== 'number' || !Number.isFinite(note.valeur)) return manquante('non_saisie');
    if (!note.validee && !brouillon) return manquante('non_validee');
    return { ...base, etat: 'valeur', valeur: note.valeur, raison: null };
  }
  const connus = [STATUT_NOTE.ABSENT, STATUT_NOTE.ABSENT_JUSTIFIE, STATUT_NOTE.DISPENSE, STATUT_NOTE.NON_APPLICABLE];
  if (!connus.includes(statut)) return manquante('statut_inconnu');
  if (!note.validee && !brouillon) return manquante('non_validee');
  if (statut === STATUT_NOTE.ABSENT || statut === STATUT_NOTE.ABSENT_JUSTIFIE) {
    const regle = statut === STATUT_NOTE.ABSENT ? regleAbsence?.absent : regleAbsence?.absentJustifie;
    if (regle === 'zero') return { ...base, etat: 'valeur', valeur: 0, raison: `${statut}_zero` };
    return { ...base, etat: 'exclue', raison: statut, valeur: null };
  }
  return { ...base, etat: 'exclue', raison: statut, valeur: null }; // dispense, non applicable
}

/**
 * Calcule la moyenne d'une matière pour UN élève à partir de la formule du Module 6.
 *  formule : résultat de formuleCalcul ; evaluations : Map evaluationId → évaluation (Module 6) ;
 *  notes : Map evaluationId → note de l'élève (Module 7), absente = jamais saisie.
 * → { statut, moyenne, composants, categories, manquantes, motif }
 */
export function calculerMatiere({ formule, evaluations, notes, decimales = 2, intermediaire = true, brouillon = false }) {
  const etape = (x) => (intermediaire ? arrondir(x, decimales) : x);
  const resolues = new Map();
  for (const c of formule.composants) {
    for (const id of c.evaluationIds) {
      const ev = evaluations.get(id);
      if (ev) resolues.set(id, resoudreEvaluation({ evaluation: ev, note: notes.get(id), regleAbsence: formule.regleAbsence, brouillon }));
    }
  }
  const composants = formule.composants.map((c) => {
    const liste = c.evaluationIds.map((id) => resolues.get(id)).filter(Boolean);
    const manquantes = liste.filter((e) => e.etat === 'manquante');
    const valeurs = liste.filter((e) => e.etat === 'valeur').map((e) => e.valeur);
    const exclues = liste.filter((e) => e.etat === 'exclue');
    let statut;
    if (liste.length === 0) statut = 'sans_evaluation';
    else if (manquantes.length) statut = 'incomplet';
    else if (valeurs.length) statut = 'calcule';
    else if (exclues.every((e) => e.raison === STATUT_NOTE.DISPENSE || e.raison === STATUT_NOTE.NON_APPLICABLE || e.raison === 'facultative')) statut = 'dispense';
    else statut = 'absence';
    return {
      cle: c.cle, libelle: c.libelle, poids: c.poids, statut,
      moyenne: statut === 'calcule' ? etape(moyenneSimple(valeurs)) : null,
      evaluations: liste.map((e) => ({ evaluationId: e.evaluationId, libelle: e.libelle, etat: e.etat, valeur: e.valeur, raison: e.raison, statutNote: e.statutNote })),
    };
  });

  // Moyenne de chaque catégorie d'évaluation (cahier des charges, section 11) — information pour le bulletin.
  const parCategorie = new Map();
  for (const c of formule.composants) {
    for (const id of c.evaluationIds) {
      const ev = evaluations.get(id);
      const r = resolues.get(id);
      if (!ev || !r) continue;
      const entree = parCategorie.get(ev.categorieId) || { categorieId: ev.categorieId, nom: ev.nomCategorie, nature: ev.nature, valeurs: [] };
      if (r.etat === 'valeur') entree.valeurs.push(r.valeur);
      parCategorie.set(ev.categorieId, entree);
    }
  }
  const categories = [...parCategorie.values()].map((c) => ({ categorieId: c.categorieId, nom: c.nom, nature: c.nature, nombreNotes: c.valeurs.length, moyenne: c.valeurs.length ? etape(moyenneSimple(c.valeurs)) : null }));

  const manquantes = composants.flatMap((c) => c.evaluations.filter((e) => e.etat === 'manquante').map((e) => ({ evaluationId: e.evaluationId, libelle: e.libelle, raison: e.raison })));
  const sortie = { statut: null, moyenne: null, composants, categories, manquantes, motif: null };
  if (manquantes.length) {
    sortie.statut = STATUT_MATIERE.INCOMPLETE;
    return sortie;
  }
  const vide = composants.find((c) => c.statut === 'sans_evaluation');
  if (vide) {
    sortie.statut = STATUT_MATIERE.NON_CALCULABLE;
    sortie.motif = `« ${vide.libelle} » n'a aucune évaluation : vérifiez la méthode de calcul de la matière.`;
    return sortie;
  }
  const absent = composants.find((c) => c.statut === 'absence');
  if (absent) {
    sortie.statut = STATUT_MATIERE.NON_CALCULABLE;
    sortie.motif = `« ${absent.libelle} » n'a aucune note utilisable (absence exclue du calcul). Saisissez la note, ou changez la règle d'absence de la matière si l'établissement compte l'absence comme zéro.`;
    return sortie;
  }
  const retenus = composants.filter((c) => c.statut === 'calcule');
  if (retenus.length === 0) {
    sortie.statut = STATUT_MATIERE.DISPENSEE;
    return sortie;
  }
  const poids = retenus.reduce((s, c) => s + c.poids, 0);
  sortie.statut = STATUT_MATIERE.CALCULEE;
  sortie.moyenne = arrondir(retenus.reduce((s, c) => s + c.poids * c.moyenne, 0) / poids, decimales);
  return sortie;
}

/**
 * Moyenne générale pondérée : somme(moyenne de la matière × coefficient) / somme(coefficients).
 * Les moyennes sont ramenées à la même base (celle de la classe) avant d'être combinées.
 * Aucune moyenne générale tant qu'une matière est incomplète, non configurée, sans barème ou non calculable.
 * → { statut, moyenneGenerale, sommeCoefficients, motifs }
 */
export function calculerMoyenneGenerale({ matieres, base = BASE_PAR_DEFAUT, decimales = 2, intermediaire = true }) {
  const bloquantes = matieres.filter((m) => ![STATUT_MATIERE.CALCULEE, STATUT_MATIERE.DISPENSEE].includes(m.statut));
  if (matieres.length === 0) {
    return { statut: STATUT_RESULTAT.NON_CALCULABLE, moyenneGenerale: null, sommeCoefficients: 0, motifs: [{ matiereId: null, nom: null, type: 'aucune_matiere', message: "cette classe n'a aucune matière : ajoutez des matières (menu « Matières »)." }] };
  }
  if (bloquantes.length) {
    const incomplet = bloquantes.some((m) => [STATUT_MATIERE.INCOMPLETE, STATUT_MATIERE.NON_CONFIGUREE, STATUT_MATIERE.SANS_BAREME].includes(m.statut));
    return { statut: incomplet ? STATUT_RESULTAT.INCOMPLETE : STATUT_RESULTAT.NON_CALCULABLE, moyenneGenerale: null, sommeCoefficients: 0, motifs: [] };
  }
  const comptees = matieres.filter((m) => m.statut === STATUT_MATIERE.CALCULEE);
  if (comptees.length === 0) {
    return { statut: STATUT_RESULTAT.NON_CALCULABLE, moyenneGenerale: null, sommeCoefficients: 0, motifs: [{ matiereId: null, nom: null, type: 'tout_dispense', message: 'toutes les matières sont des dispenses : il n\'y a aucune moyenne à calculer.' }] };
  }
  const somme = comptees.reduce((s, m) => s + m.coefficient, 0);
  const total = comptees.reduce((s, m) => {
    const surBase = m.maximum === base ? m.moyenne : (intermediaire ? arrondir((m.moyenne * base) / m.maximum, decimales) : (m.moyenne * base) / m.maximum);
    return s + surBase * m.coefficient;
  }, 0);
  return { statut: STATUT_RESULTAT.CALCULEE, moyenneGenerale: arrondir(total / somme, decimales), sommeCoefficients: somme, motifs: [] };
}

const pluriel = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`;
const RAISONS = { non_saisie: 'non saisie', non_validee: 'non validée', statut_inconnu: 'statut inconnu' };

/** Phrase expliquant pourquoi une matière n'a pas de moyenne (pour l'écran, le bulletin et le journal). */
export function motifMatiere(m) {
  if (m.statut === STATUT_MATIERE.INCOMPLETE) {
    const liste = m.manquantes.map((x) => `${libelleBas(x.libelle)}${x.raison === 'non_validee' ? ' (non validée)' : ''}`).join(', ');
    return `${m.nom} : ${pluriel(m.manquantes.length, 'note manquante', 'notes manquantes')} (${liste}).`;
  }
  if (m.statut === STATUT_MATIERE.NON_CONFIGUREE) return `${m.nom} : la méthode de calcul n'est pas définie pour cette période (menu « Évaluations et barèmes »).`;
  if (m.statut === STATUT_MATIERE.SANS_BAREME) return `${m.nom} : aucun barème n'est défini (menu « Matières »).`;
  if (m.statut === STATUT_MATIERE.NON_CALCULABLE) return `${m.nom} : ${m.motif}`;
  return null;
}

// ================================================================== OUTILS INTERNES

const refuserAutreEtablissement = () =>
  erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez. Changez d'établissement d'abord.", {
    titre: TITRES.ACCES, module: MODULE,
  });

const verrous = new Map();
function avecVerrou(cle, fonction) {
  const precedent = verrous.get(cle) || Promise.resolve();
  const suite = precedent.catch(() => {}).then(fonction);
  verrous.set(cle, suite);
  return suite;
}

const idResultat = (classeId, periodeId, eleveId) => `${classeId}_${periodeId}_${eleveId}`;

async function classeEtPeriode({ classeId, periodeId }, etab) {
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const periode = await lire({ store: 'periodes', id: periodeId });
  if (periode.etablissementId !== etab.id) throw refuserAutreEtablissement();
  if (periode.anneeId !== classe.anneeId) {
    throw erreur('PERIODE_AUTRE_ANNEE', "cette période n'appartient pas à l'année scolaire de la classe.", { titre: TITRES.CONFIG, module: MODULE, details: { classeId, periodeId } });
  }
  return { classe, periode };
}

async function baseDeLaClasse(classe) {
  if (!classe.baremeDefautId) return BASE_PAR_DEFAUT;
  try {
    return (await lire({ store: 'baremes', id: classe.baremeDefautId })).maximum;
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return BASE_PAR_DEFAUT;
    throw e;
  }
}

/** Charge une seule fois tout ce qu'il faut pour calculer une classe pour une période. */
async function chargerContexte({ classe, periode }) {
  const [eleves, lignesMatieres, evaluationsListe, decimalesBrut, intermediaireBrut, base] = await Promise.all([
    listerEleves({ classeId: classe.id }),
    listerMatieresClasse({ classeId: classe.id }),
    listerEvaluations({ classeId: classe.id, periodeId: periode.id }),
    lireParametre('arrondi', 2),
    lireParametre('arrondiIntermediaire', true),
    baseDeLaClasse(classe),
  ]);
  const decimales = Number.isInteger(decimalesBrut) && decimalesBrut >= 0 && decimalesBrut <= 4 ? decimalesBrut : 2;
  const evaluations = new Map(evaluationsListe.map((e) => [e.id, e]));
  const formules = new Map();
  const erreursFormule = new Map();
  for (const l of lignesMatieres) {
    try {
      formules.set(l.matiereId, await formuleCalcul({ classeId: classe.id, matiereId: l.matiereId, periodeId: periode.id }));
    } catch (e) {
      if (!(e instanceof ErreurApp) || !['CONFIG_ABSENTE', 'BAREME_ABSENT'].includes(e.code)) throw e;
      erreursFormule.set(l.matiereId, e.code === 'CONFIG_ABSENTE' ? STATUT_MATIERE.NON_CONFIGUREE : STATUT_MATIERE.SANS_BAREME);
    }
  }
  // Notes : une lecture par évaluation (index « evaluationId »), regroupées par élève.
  const notes = new Map(); // eleveId → Map(evaluationId → note)
  const idsEvaluations = new Set();
  for (const f of formules.values()) for (const c of f.composants) c.evaluationIds.forEach((id) => idsEvaluations.add(id));
  for (const evaluationId of idsEvaluations) {
    for (const n of await lister({ store: 'notes', index: 'evaluationId', valeur: evaluationId })) {
      if (!notes.has(n.eleveId)) notes.set(n.eleveId, new Map());
      notes.get(n.eleveId).set(evaluationId, n);
    }
  }
  return { classe, periode, eleves, lignesMatieres, evaluations, formules, erreursFormule, notes, decimales, intermediaire: intermediaireBrut !== false, base };
}

/** Résultat complet d'un élève (matières, moyenne générale, motifs). Aucune écriture. */
function calculerEleveAvecContexte(ctx, eleve, { brouillon = false } = {}) {
  const notesEleve = ctx.notes.get(eleve.id) || new Map();
  const matieres = ctx.lignesMatieres.map((l) => {
    const entete = { matiereId: l.matiereId, nom: l.nom, coefficient: l.coefficient };
    const echec = ctx.erreursFormule.get(l.matiereId);
    if (echec) return { ...entete, maximum: l.bareme?.maximum ?? null, methode: null, statut: echec, moyenne: null, moyenneSurBase: null, composants: [], categories: [], manquantes: [], motif: null };
    const formule = ctx.formules.get(l.matiereId);
    const r = calculerMatiere({ formule, evaluations: ctx.evaluations, notes: notesEleve, decimales: ctx.decimales, intermediaire: ctx.intermediaire, brouillon });
    const surBase = r.moyenne === null ? null : (formule.maximum === ctx.base ? r.moyenne : (ctx.intermediaire ? arrondir((r.moyenne * ctx.base) / formule.maximum, ctx.decimales) : (r.moyenne * ctx.base) / formule.maximum));
    return {
      ...entete, maximum: formule.maximum, methode: formule.methode, regleAbsence: formule.regleAbsence,
      statut: r.statut, moyenne: r.moyenne, moyenneSurBase: surBase, composants: r.composants, categories: r.categories, manquantes: r.manquantes, motif: r.motif,
    };
  });
  const general = calculerMoyenneGenerale({ matieres, base: ctx.base, decimales: ctx.decimales, intermediaire: ctx.intermediaire });
  const motifs = [
    ...matieres.map((m) => ({ m, message: motifMatiere(m) })).filter((x) => x.message).map((x) => ({ matiereId: x.m.matiereId, nom: x.m.nom, type: x.m.statut, message: x.message })),
    ...general.motifs,
  ];
  return {
    id: idResultat(ctx.classe.id, ctx.periode.id, eleve.id),
    etablissementId: ctx.classe.etablissementId, anneeId: ctx.classe.anneeId, classeId: ctx.classe.id, periodeId: ctx.periode.id, eleveId: eleve.id,
    eleve: { id: eleve.id, nom: eleve.nom, prenom: eleve.prenom, matricule: eleve.matricule ?? null, sexe: eleve.sexe ?? null, ordre: eleve.ordre },
    statut: general.statut, provisoire: !!brouillon, moyenneGenerale: general.moyenneGenerale, sommeCoefficients: general.sommeCoefficients,
    base: ctx.base, decimales: ctx.decimales, arrondiIntermediaire: ctx.intermediaire,
    matieres, motifs, calculeLe: maintenant(), obsolete: false,
  };
}

function resumer(resultats) {
  return {
    effectif: resultats.length,
    calcules: resultats.filter((r) => r.statut === STATUT_RESULTAT.CALCULEE).length,
    incomplets: resultats.filter((r) => r.statut === STATUT_RESULTAT.INCOMPLETE).length,
    nonCalculables: resultats.filter((r) => r.statut === STATUT_RESULTAT.NON_CALCULABLE).length,
  };
}

// ================================================================== CALCUL D'UNE PÉRIODE

/**
 * Calcule les résultats d'UN élève pour une période, sans rien enregistrer.
 * brouillon: true → les notes non encore validées entrent aussi dans le calcul (résultat marqué « provisoire »).
 */
export async function calculerEleve({ classeId, periodeId, eleveId, brouillon = false }) {
  const etab = await etablissementCourant();
  const { classe, periode } = await classeEtPeriode({ classeId, periodeId }, etab);
  const ctx = await chargerContexte({ classe, periode });
  const eleve = ctx.eleves.find((e) => e.id === eleveId);
  if (!eleve) throw erreur('ELEVE_HORS_CLASSE', "cet élève ne fait pas (ou plus) partie de cette classe.", { titre: TITRES.SAISIE, module: MODULE, details: { eleveId, classeId } });
  return calculerEleveAvecContexte(ctx, eleve, { brouillon });
}

/**
 * Calcule les résultats de TOUTE la classe pour une période.
 *  - par défaut (brouillon: false) : notes validées seulement ; les résultats sont enregistrés (registre « resultats ») en une seule
 *    opération, et les élèves partis de la classe sont retirés ; droit « valider_notes » requis ;
 *  - brouillon: true : aperçu provisoire, rien n'est enregistré.
 * → { resultats (dans l'ordre de la liste des élèves), resume, enregistre }
 */
export async function calculerClasse({ classeId, periodeId, brouillon = false }) {
  const etab = await etablissementCourant();
  const { classe, periode } = await classeEtPeriode({ classeId, periodeId }, etab);
  let acteurId = null;
  if (!brouillon && !classe.archive) {
    const u = await utilisateurCourant();
    await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.VALIDER_NOTES });
    acteurId = u ? u.id : null;
  }
  return avecVerrou(`calcul:${classeId}`, async () => {
    const ctx = await chargerContexte({ classe, periode });
    const resultats = ctx.eleves.map((e) => calculerEleveAvecContexte(ctx, e, { brouillon }));
    if (brouillon || classe.archive) return { resultats, resume: resumer(resultats), enregistre: false };
    const presents = new Set(resultats.map((r) => r.id));
    const anciens = await lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
    const ecrits = await transaction(['resultats'], async (tx) => {
      const date = maintenant();
      const liste = [];
      for (const r of resultats) liste.push(await ecrireDans(tx, { store: 'resultats', module: MODULE, utilisateurId: acteurId, objet: { ...r, supprimeLe: null } }));
      for (const a of anciens) if (!presents.has(a.id)) await ecrireDans(tx, { store: 'resultats', module: MODULE, utilisateurId: acteurId, objet: { id: a.id, supprimeLe: date } });
      return liste;
    });
    const resume = resumer(ecrits);
    evenements.emettre('resultats:calcules', { classeId, periodeId, ...resume });
    return { resultats: ecrits, resume, enregistre: true };
  });
}

/**
 * Résultats ENREGISTRÉS d'une classe pour une période, dans l'ordre de la liste des élèves, sans rien recalculer.
 * → { resultats, aJour, raison } : aJour est faux si un résultat est périmé (note, méthode, coefficient… modifiés depuis)
 * ou si la liste des élèves a changé. Dans ce cas, appeler calculerClasse (ou obtenirResultats).
 */
export async function lireResultats({ classeId, periodeId }) {
  const etab = await etablissementCourant();
  const { classe } = await classeEtPeriode({ classeId, periodeId }, etab);
  const [stockes, eleves] = await Promise.all([
    lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classeId, periodeId] }),
    listerEleves({ classeId: classe.id }),
  ]);
  const parEleve = new Map(stockes.map((r) => [r.eleveId, r]));
  const resultats = eleves.map((e) => parEleve.get(e.id)).filter(Boolean);
  let raison = null;
  if (resultats.length < eleves.length) raison = 'resultats_absents';
  else if (resultats.some((r) => r.obsolete)) raison = 'resultats_perimes';
  return { resultats, aJour: raison === null, raison };
}

/** Résultats à jour de la classe : ceux qui sont enregistrés s'ils sont à jour, sinon ils sont recalculés puis enregistrés. */
export async function obtenirResultats({ classeId, periodeId }) {
  const lus = await lireResultats({ classeId, periodeId });
  if (lus.aJour) return { resultats: lus.resultats, resume: resumer(lus.resultats), enregistre: true, recalcule: false };
  const r = await calculerClasse({ classeId, periodeId });
  return { ...r, recalcule: true };
}

// ================================================================== PÉRIMER LES RÉSULTATS ENREGISTRÉS

/**
 * Marque comme « périmés » les résultats enregistrés concernés par un changement (note, méthode, coefficient, barème…).
 * Rien n'est supprimé : les résultats sont recalculés au prochain calcul. periodeId et eleveId sont facultatifs (plus précis = moins de résultats touchés).
 */
export async function perimerResultats({ classeId, periodeId, eleveId }) {
  return avecVerrou(`calcul:${classeId}`, async () => {
    let cibles;
    if (periodeId && eleveId) {
      try {
        cibles = [await lire({ store: 'resultats', id: idResultat(classeId, periodeId, eleveId) })];
      } catch (e) {
        if (e.code === 'ENREGISTREMENT_ABSENT') return 0;
        throw e;
      }
    } else if (periodeId) {
      cibles = await lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classeId, periodeId] });
    } else {
      cibles = await lister({ store: 'resultats', index: 'classeId_periodeId', plage: { min: [classeId, ''], max: [classeId, '\uffff'] } });
    }
    const aMarquer = cibles.filter((r) => !r.obsolete && (!eleveId || r.eleveId === eleveId));
    if (!aMarquer.length) return 0;
    await transaction(['resultats'], async (tx) => {
      for (const r of aMarquer) await ecrireDans(tx, { store: 'resultats', module: MODULE, objet: { id: r.id, obsolete: true } });
    });
    return aMarquer.length;
  });
}

// ================================================================== MOYENNES ANNUELLES

/**
 * Moyennes annuelles d'une classe : moyenne générale annuelle = somme(pondération de la période × moyenne générale de la période) / somme des pondérations,
 * et de même pour chaque matière. Les pondérations des périodes (Module 6) doivent faire 100 % (ANNEE_PONDERATIONS_INCOHERENTES sinon).
 * Une période de pondération 0 % n'est pas prise en compte. Aucune moyenne annuelle si une période pondérée n'a pas de moyenne.
 * Utilise les résultats enregistrés quand ils sont à jour, sinon les recalcule en mémoire (sans rien écrire).
 */
export async function calculerAnnuel({ classeId, eleveId }) {
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw refuserAutreEtablissement();
  const etat = await etatPonderationsPeriodes({ anneeId: classe.anneeId, classeId: classe.id });
  if (etat.periodes.length === 0) {
    throw erreur('AUCUNE_PERIODE', "cette année scolaire n'a pas de périodes. Créez-les dans « Évaluations et barèmes ».", { titre: TITRES.CONFIG, module: MODULE, details: { classeId } });
  }
  if (!etat.coherent) {
    throw erreur('ANNEE_PONDERATIONS_INCOHERENTES', `la somme des pondérations des périodes est de ${formaterNombre(etat.total)} % au lieu de 100 %. Corrigez-les dans « Évaluations et barèmes » avant de calculer la moyenne annuelle.`, {
      titre: TITRES.CONFIG, module: MODULE, details: { total: etat.total, classeId },
    });
  }
  const ponderees = etat.periodes.filter((p) => p.ponderation > 0);
  const parPeriode = new Map();
  for (const p of ponderees) {
    const lus = await lireResultats({ classeId, periodeId: p.id });
    if (lus.aJour) {
      parPeriode.set(p.id, lus.resultats);
    } else {
      const ctx = await chargerContexte({ classe, periode: p });
      parPeriode.set(p.id, ctx.eleves.map((e) => calculerEleveAvecContexte(ctx, e)));
    }
  }
  const [eleves, decimalesBrut, intermediaireBrut, base] = await Promise.all([listerEleves({ classeId }), lireParametre('arrondi', 2), lireParametre('arrondiIntermediaire', true), baseDeLaClasse(classe)]);
  const decimales = Number.isInteger(decimalesBrut) && decimalesBrut >= 0 && decimalesBrut <= 4 ? decimalesBrut : 2;
  const intermediaire = intermediaireBrut !== false;
  const cible = eleveId ? eleves.filter((e) => e.id === eleveId) : eleves;
  if (eleveId && cible.length === 0) throw erreur('ELEVE_HORS_CLASSE', "cet élève ne fait pas (ou plus) partie de cette classe.", { titre: TITRES.SAISIE, module: MODULE, details: { eleveId, classeId } });

  const lignes = cible.map((eleve) => {
    const periodesEleve = ponderees.map((p) => ({ periode: p, resultat: (parPeriode.get(p.id) || []).find((r) => r.eleveId === eleve.id) || null }));
    const detail = periodesEleve.map(({ periode, resultat }) => ({ periodeId: periode.id, nom: periode.nom, poids: periode.ponderation, statut: resultat ? resultat.statut : 'absent', moyenneGenerale: resultat ? resultat.moyenneGenerale : null }));
    const incompletes = periodesEleve.filter(({ resultat }) => !resultat || resultat.statut === STATUT_RESULTAT.INCOMPLETE);
    const nonCalculables = periodesEleve.filter(({ resultat }) => resultat && resultat.statut === STATUT_RESULTAT.NON_CALCULABLE);
    const motifs = [...incompletes, ...nonCalculables].map(({ periode, resultat }) => ({
      periodeId: periode.id, type: resultat?.statut ?? 'absent',
      message: `${periode.nom} : ${!resultat ? 'aucun résultat' : resultat.statut === STATUT_RESULTAT.NON_CALCULABLE ? 'moyenne non calculable' : 'résultats incomplets'}.`,
    }));
    let moyenneGenerale = null;
    let statut = STATUT_RESULTAT.CALCULEE;
    if (incompletes.length) statut = STATUT_RESULTAT.INCOMPLETE;
    else if (nonCalculables.length) statut = STATUT_RESULTAT.NON_CALCULABLE;
    else {
      const poids = periodesEleve.reduce((s, x) => s + x.periode.ponderation, 0);
      moyenneGenerale = arrondir(periodesEleve.reduce((s, x) => s + x.periode.ponderation * x.resultat.moyenneGenerale, 0) / poids, decimales);
    }
    // Matières : moyenne annuelle seulement si la matière a une moyenne dans TOUTES les périodes pondérées.
    const idsMatieres = new Map();
    for (const { resultat } of periodesEleve) for (const m of resultat?.matieres || []) idsMatieres.set(m.matiereId, m.nom);
    const matieres = [...idsMatieres].map(([matiereId, nom]) => {
      const vues = periodesEleve.map(({ periode, resultat }) => ({ periode, m: resultat?.matieres.find((x) => x.matiereId === matiereId) || null }));
      const coefficient = vues.find((v) => v.m)?.m.coefficient ?? null;
      if (vues.every((v) => v.m && v.m.statut === STATUT_MATIERE.DISPENSEE)) return { matiereId, nom, coefficient, statut: STATUT_MATIERE.DISPENSEE, moyenne: null };
      if (!vues.every((v) => v.m && v.m.statut === STATUT_MATIERE.CALCULEE)) return { matiereId, nom, coefficient, statut: STATUT_MATIERE.INCOMPLETE, moyenne: null };
      const poids = vues.reduce((s, v) => s + v.periode.ponderation, 0);
      return { matiereId, nom, coefficient, statut: STATUT_MATIERE.CALCULEE, moyenne: arrondir(vues.reduce((s, v) => s + v.periode.ponderation * v.m.moyenneSurBase, 0) / poids, decimales) };
    });
    return { eleveId: eleve.id, eleve: { id: eleve.id, nom: eleve.nom, prenom: eleve.prenom, matricule: eleve.matricule ?? null, ordre: eleve.ordre }, statut, moyenneGenerale, periodes: detail, matieres, motifs };
  });
  return { classeId, anneeId: classe.anneeId, base, decimales, arrondiIntermediaire: intermediaire, periodes: ponderees.map((p) => ({ id: p.id, nom: p.nom, ponderation: p.ponderation })), eleves: lignes };
}

// ================================================================== INSTALLATION

let arreterEcoute = [];

function surErreur(contexte) {
  return (e) => console.error(`Module 8 (${contexte})`, e);
}

/**
 * Branche les écouteurs : un résultat enregistré est périmé dès qu'une note, une méthode, un coefficient, un barème ou une
 * évaluation change ; la fin d'une session de saisie déclenche le calcul de la classe.
 */
export function brancherEcouteurs(actif = true) {
  arreterEcoute.forEach((f) => f());
  arreterEcoute = [];
  if (!actif) return;
  const ecouter = (nom, fonction) => arreterEcoute.push(evenements.ecouter(nom, fonction));
  const perimer = (nom, contexte = {}) => ecouter(nom, (d = {}) => {
    const classeIds = d.classeIds ?? [d.classeId ?? (contexte.parId ? d.id : null)].filter(Boolean);
    for (const classeId of classeIds) perimerResultats({ classeId, periodeId: contexte.periode === false ? undefined : d.periodeId, eleveId: contexte.eleve ? d.eleveId : undefined }).catch(surErreur(nom));
  });
  perimer('note:enregistree', { eleve: true });
  perimer('note:corrigee', { eleve: true });
  perimer('config:modifiee');
  perimer('config:supprimee');
  perimer('evaluation:modifiee');
  perimer('coefficient:modifie', { periode: false });
  perimer('bareme:converti', { periode: false });
  perimer('matiere:associee', { periode: false });
  perimer('matiere:retiree', { periode: false });
  perimer('matiere:modifiee', { periode: false });
  perimer('matiere:supprimee', { periode: false });
  perimer('classe:modifiee', { periode: false, parId: true });
  ecouter('saisie:terminee', ({ classeId, periodeId } = {}) => {
    if (classeId && periodeId) calculerClasse({ classeId, periodeId }).catch(surErreur('saisie:terminee'));
  });
}

/** Appelé par le noyau au démarrage : branche les écouteurs puis l'écran « Calculs et classements ». */
export async function installer({ enregistrerVue }) {
  brancherEcouteurs(true);
  enregistrerVue('classements', vueCalculs);
}
