// modules/m17-resultats.js — MODULE 17 : résultats d'une composition (Total, Moyenne, Classement avec mention, Bulletins),
// moyenne générale annuelle (3 compositions au primaire, 2 au collège/lycée) et option « moyenne de cours ».
// Ce module NE CALCULE AUCUNE MOYENNE DE MATIÈRE et n'écrit dans aucun registre de résultats : il lit M8 (obtenirResultats),
// M9 (classer / lireClassement) et M12 (archives) puis présente, exporte et copie. Seule exception : l'option « moyenne de cours »
// écrit des configurations de calcul via M6 (configurerPlusieurs) et un paramètre de l'établissement (« moyenneCours »).

import { lire, lister, erreur, TITRES, ecrireParametre, lireParametre, maintenant } from './m01-architecture.js';
import { etablissementCourant } from './m02-etablissements.js';
import { obtenirResultats, arrondir } from './m08-calcul.js';
import { classer, lireClassement, libelleRang } from './m09-classement.js';
import { niveauDeClasse } from '../core/niveaux.js';
import { listerPeriodes, configurerPlusieurs, listerCategories, NATURE_CATEGORIE } from './m06-evaluations-periodes.js';
import { listerMatieresClasse } from './m05-matieres-baremes.js';
import { listerAnnees, listerClasses } from './m03-annees-classes.js';
import { archiverPeriode } from './m12-archives.js';
import { produireBulletins, produireBulletinsAnnuelsPdf, telechargerBulletins } from './m10-bulletins.js';
import { mention } from './m10-pdf.js';
import { chargerXlsx } from './m11-export-excel.js';
import { vueResultats } from '../views/m17-resultats.view.js';

const MODULE = 'M17';
const TYPE_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Nombre de compositions à terminer avant la moyenne générale : 3 au primaire, 2 au collège et au lycée. */
export const COMPOSITIONS_REQUISES = Object.freeze({ primaire: 3, college: 2, lycee: 2 });
export function compositionsRequises(etab, classe = null) {
  const niveau = niveauDeClasse(classe ?? {}, etab);
  return COMPOSITIONS_REQUISES[niveau] ?? 2;
}

/**
 * « Premier trimestre » → « Moyenne générale 1er trimestre » ; « Deuxième semestre » → « Moyenne générale 2e semestre ».
 * Un nom de période personnalisé est repris tel quel : « Moyenne générale <nom> ».
 */
export function nomCourtPeriode(nomPeriode) {
  const brut = String(nomPeriode ?? '').trim();
  const ordinaux = [[/^premier\b/i, '1er'], [/^premi[eè]re\b/i, '1re'], [/^deuxi[eè]me\b/i, '2e'], [/^second(e)?\b/i, '2e'], [/^troisi[eè]me\b/i, '3e']];
  for (const [re, abrege] of ordinaux) if (re.test(brut)) return brut.replace(re, abrege).replace(/\s+/g, ' ').trim();
  return brut || 'Période';
}

export function libelleMoyennePeriode(nomPeriode) {
  const brut = String(nomPeriode ?? '').trim();
  const ordinaux = [[/^premier\b/i, '1er'], [/^premi[eè]re\b/i, '1re'], [/^deuxi[eè]me\b/i, '2e'], [/^second(e)?\b/i, '2e'], [/^troisi[eè]me\b/i, '3e']];
  let nom = brut;
  for (const [re, abrege] of ordinaux) if (re.test(brut)) { nom = brut.replace(re, abrege); break; }
  return `Moyenne générale ${nom || 'de la période'}`.replace(/\s+/g, ' ').trim();
}

const STATUTS_COMPLETS = ['calculee', 'dispensee'];
const nomFichierSur = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'export';
const nomEleve = (e) => `${e?.nom ?? ''} ${e?.prenom ?? ''}`.trim();

async function contexte(classeId) {
  if (!classeId) throw erreur('CLASSE_OBLIGATOIRE', 'choisissez une classe.', { titre: TITRES.SAISIE, module: MODULE });
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) {
    throw erreur('ACCES_REFUSE', "cet élément appartient à un autre établissement que celui dans lequel vous travaillez.", { titre: TITRES.ACCES, module: MODULE });
  }
  return { etab, classe };
}

// ------------------------------------------------------------------ une composition : Total, Moyenne, Classement

/**
 * Tableau des résultats d'une composition (période), trié de la plus forte moyenne à la plus faible.
 * Chaque ligne : { eleveId, eleve, matieres:{ matiereId: { points, moyenne } }, totalPoints, totalCoefficients, moyenne, rang, libelleRang, exAequo, mention, situation }.
 *  - points d'une matière = moyenne de la matière (sur le barème de la classe) × coefficient ;
 *  - total = somme des points des matières ; moyenne = celle du Module 8 (jamais recalculée ici) ;
 *  - un élève dont une note manque n'a ni total ni moyenne ni rang : la raison est dans « situation ».
 */
export async function tableauComposition({ classeId, periodeId, typeNom = null }) {
  const { etab, classe } = await contexte(classeId);
  const niveau = niveauDeClasse(classe, etab);
  const periode = (await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id })).find((p) => p.id === periodeId);
  if (!periode) throw erreur('PERIODE_INTROUVABLE', "cette période n'existe pas pour l'année de la classe.", { titre: TITRES.SAISIE, module: MODULE });
  const { resultats } = await obtenirResultats({ classeId, periodeId });
  if (!resultats.length) throw erreur('AUCUN_RESULTAT', "cette classe n'a pas encore d'élèves ou de notes pour cette composition.", { titre: TITRES.INCOMPLET, module: MODULE });
  try { await classer({ classeId, periodeId }); } catch (e) { if (e.code !== 'RESULTATS_ABSENTS') throw e; }
  const rangs = new Map((await lireClassement({ classeId, periodeId })).map((l) => [l.eleveId, l]));

  const decimales = resultats[0].decimales ?? 2;
  const base = resultats[0].base ?? 20;
  const matieres = new Map();
  for (const r of resultats) for (const m of r.matieres ?? []) if (!matieres.has(m.matiereId)) matieres.set(m.matiereId, { matiereId: m.matiereId, nom: m.nom, coefficient: m.coefficient });

  // Matières « concernées » par un type d'évaluation : au moins un élève de la classe y a une note de ce type.
  const concernees = new Map();
  for (const r of resultats) for (const m of r.matieres ?? []) for (const c of m.categories ?? []) {
    if (c.nombreNotes > 0) { if (!concernees.has(c.nom)) concernees.set(c.nom, new Set()); concernees.get(c.nom).add(m.matiereId); }
  }

  // Idem par NATURE (cours / composition) : sert aux colonnes « Total cours » et « Total composition » du classement.
  const concerneesNature = { [NATURE_CATEGORIE.COURS]: new Set(), [NATURE_CATEGORIE.COMPOSITION]: new Set() };
  for (const r of resultats) for (const m of r.matieres ?? []) for (const c of m.categories ?? []) {
    if (c.nombreNotes > 0 && concerneesNature[c.nature]) concerneesNature[c.nature].add(m.matiereId);
  }

  const lignes = resultats.map((r) => {
    const calculee = r.statut === 'calculee' && typeof r.moyenneGenerale === 'number';
    const parMatiere = {};
    for (const m of r.matieres ?? []) {
      const ok = m.statut === 'calculee' && typeof m.moyenneSurBase === 'number';
      parMatiere[m.matiereId] = { points: ok ? arrondir(m.moyenneSurBase * m.coefficient, decimales) : null, moyenne: ok ? m.moyenneSurBase : null, statut: m.statut };
    }
    // Moyenne de chaque TYPE d'évaluation (Interrogation, Devoir, Composition…) sur le barème de la classe, pondérée par les coefficients.
    // Elle n'existe que si toutes les notes de ce type sont saisies pour cet élève (sinon null : jamais de moyenne partielle).
    const acc = {};
    for (const m of r.matieres ?? []) {
      const max = m.maximum || base;
      for (const c of m.categories ?? []) {
        const e = acc[c.nom] ?? (acc[c.nom] = { somme: 0, coef: 0, manque: false });
        // Une matière où personne n'a encore de note de ce type (ex. pas de devoir en musique) est ignorée : elle ne bloque pas les statistiques du type.
        if (!concernees.get(c.nom)?.has(m.matiereId)) continue;
        if (typeof c.moyenne === 'number' && c.nombreNotes > 0) { e.somme += c.moyenne * (base / max) * m.coefficient; e.coef += m.coefficient; } else e.manque = true;
      }
    }
    const parType = Object.fromEntries(Object.entries(acc).map(([nom, e]) => [nom, !e.manque && e.coef > 0 ? { moyenne: arrondir(e.somme / e.coef, decimales), total: arrondir(e.somme, decimales) } : null]));
    // Total des points par NATURE d'évaluation : pour chaque matière, moyenne des notes de cette nature (sur le barème de la classe) × coefficient, puis somme.
    // Comme pour les types, un total n'existe que si la note est saisie dans toutes les matières concernées (jamais de total partiel).
    const parNature = {};
    for (const nature of Object.keys(concerneesNature)) {
      const e = { somme: 0, coef: 0, manque: false };
      for (const m of r.matieres ?? []) {
        if (!concerneesNature[nature].has(m.matiereId)) continue;
        const max = m.maximum || base;
        const cats = (m.categories ?? []).filter((c) => c.nature === nature && typeof c.moyenne === 'number' && c.nombreNotes > 0);
        const nombre = cats.reduce((t, c) => t + c.nombreNotes, 0);
        if (!nombre) { e.manque = true; continue; }
        const moyenneMatiere = cats.reduce((t, c) => t + c.moyenne * c.nombreNotes, 0) / nombre;
        e.somme += moyenneMatiere * (base / max) * m.coefficient; e.coef += m.coefficient;
      }
      parNature[nature] = !e.manque && e.coef > 0 ? arrondir(e.somme, decimales) : null;
    }
    const rg = rangs.get(r.eleveId);
    return {
      eleveId: r.eleveId, eleve: r.eleve, matieres: parMatiere, parType, parNature,
      totalPoints: calculee ? arrondir(Object.values(parMatiere).reduce((t, x) => t + (x.points ?? 0), 0), decimales) : null,
      totalCoefficients: calculee ? r.sommeCoefficients : null,
      moyenne: calculee ? r.moyenneGenerale : null,
      rang: calculee && rg && rg.rang !== null ? rg.rang : null,
      libelleRang: calculee && rg && rg.rang !== null ? libelleRang(rg.rang) : '—',
      exAequo: !!(calculee && rg?.exAequo),
      mention: calculee ? mention(r.moyenneGenerale, base) : '—',
      detail: (r.matieres ?? []).map((m) => ({
        nom: m.nom, coefficient: m.coefficient, maximum: m.maximum, statut: m.statut,
        moyenne: parMatiere[m.matiereId]?.moyenne ?? null, points: parMatiere[m.matiereId]?.points ?? null,
        evaluations: (m.composants ?? []).flatMap((c) => (c.evaluations ?? []).map((e) => ({ libelle: e.libelle, valeur: e.etat === 'valeur' && typeof e.valeur === 'number' ? e.valeur : null, statutNote: e.statutNote, manquante: e.etat === 'manquante' }))),
      })),
      situation: calculee ? 'Classé' : ((r.motifs ?? [])[0]?.message ?? (r.statut === 'incomplete' ? 'Notes manquantes' : 'Non calculable')),
    };
  });
  const types = [];
  for (const l of lignes) for (const nom of Object.keys(l.parType)) if (!types.includes(nom)) types.push(nom);
  const classerPar = typeNom && types.includes(typeNom) ? typeNom : null;
  if (classerPar) {
    // « Classer par » un type : la moyenne, le total, la mention et le rang sont ceux de ce type seul (ex. l'interrogation du jour).
    for (const l of lignes) {
      const t = l.parType[classerPar];
      l.moyenne = t ? t.moyenne : null; l.totalPoints = t ? t.total : null;
      l.mention = t ? mention(t.moyenne, base) : '—';
      l.situation = t ? 'Classé' : `Notes « ${classerPar} » manquantes`;
    }
  }
  lignes.sort((a, b) => {
    if (a.moyenne === null && b.moyenne === null) return nomEleve(a.eleve).localeCompare(nomEleve(b.eleve), 'fr', { sensitivity: 'base' });
    if (a.moyenne === null) return 1;
    if (b.moyenne === null) return -1;
    return b.moyenne - a.moyenne || nomEleve(a.eleve).localeCompare(nomEleve(b.eleve), 'fr', { sensitivity: 'base' });
  });
  if (classerPar) {
    let rang = 0;
    lignes.forEach((l, i) => {
      if (l.moyenne === null) { l.rang = null; l.libelleRang = '—'; l.exAequo = false; return; }
      if (i === 0 || l.moyenne !== lignes[i - 1].moyenne) rang = i + 1;
      l.rang = rang; l.libelleRang = libelleRang(rang); l.exAequo = lignes.filter((x) => x.moyenne === l.moyenne).length > 1;
    });
  }
  return { classeId, periodeId, classeNom: classe.nom, periodeNom: periode.nom, ecoleNom: etab.nom ?? '', niveau, base, decimales, matieres: [...matieres.values()], types, typeNom: classerPar, lignes };
}

// ------------------------------------------------------------------ compositions précédentes (recherche)

/**
 * Toutes les compositions (classe × période) qui ont des résultats, de toutes les années de l'établissement, les plus récentes d'abord.
 * Sert à la barre de recherche « compositions précédentes » : chaque entrée s'ouvre avec tableauComposition().
 */
export async function historiqueCompositions() {
  const etab = await etablissementCourant();
  const sortie = [];
  const annees = await listerAnnees({ etablissementId: etab.id, inclureArchivees: true });
  for (const annee of annees) {
    const classes = await listerClasses({ anneeId: annee.id, inclureArchivees: true });
    for (const classe of classes) {
      const periodes = await listerPeriodes({ anneeId: annee.id, classeId: classe.id });
      for (const p of periodes) {
        const lignes = await lister({ store: 'resultats', index: 'classeId_periodeId', valeur: [classe.id, p.id] });
        if (lignes.length) sortie.push({ anneeId: annee.id, anneeLibelle: annee.libelle, classeId: classe.id, classeNom: classe.nom, periodeId: p.id, periodeNom: p.nom, effectif: lignes.length });
      }
      // Moyenne générale et classement général de l'année : proposés dès que toutes les périodes requises sont terminées.
      try {
        const etat = await etatMoyenneGenerale({ classeId: classe.id });
        if (etat.disponible) sortie.push({ anneeId: annee.id, anneeLibelle: annee.libelle, classeId: classe.id, classeNom: classe.nom, periodeId: null, periodeNom: 'Moyenne générale', effectif: 0, annuel: true });
      } catch { /* classe d'un autre établissement ou sans résultats */ }
    }
  }
  return sortie;
}

// ------------------------------------------------------------------ copier et exporter (Excel)

const fr = (n, d) => (typeof n === 'number' ? n.toFixed(d).replace('.', ',') : '');
const texteRang = (l) => (l.rang === null ? '—' : `${l.libelleRang}${l.exAequo ? ' ex æquo' : ''}`);

/** Colonnes « Moyenne <type> » : seulement s'il y a au moins deux types et qu'on ne classe pas par un type. */
export const colonnesTypes = (t) => (t.types && t.types.length > 1 && !t.typeNom ? t.types : []);

/** Lignes du tableau de classement (en-tête compris) : même contenu pour Excel et pour « Copier ». */
export function lignesClassement(t, { nombres = false } = {}) {
  const num = (n, d) => (nombres ? (typeof n === 'number' ? n : null) : fr(n, d));
  const colTypes = colonnesTypes(t);
  const entete = ['Rang', 'Matricule', 'Nom', 'Prénom', ...t.matieres.map((m) => `${m.nom} (coef. ${m.coefficient})`), ...colTypes.map((n) => `Moyenne ${n}`), 'Total des points', t.typeNom ? `Moyenne (${t.typeNom})` : libelleMoyennePeriode(t.periodeNom), 'Mention', 'Situation'];
  const corps = t.lignes.map((l) => [
    texteRang(l), l.eleve?.matricule ?? '', l.eleve?.nom ?? '', l.eleve?.prenom ?? '',
    ...t.matieres.map((m) => num(l.matieres[m.matiereId]?.moyenne ?? null, t.decimales)),
    ...colTypes.map((n) => num(l.parType[n]?.moyenne ?? null, t.decimales)),
    num(l.totalPoints, t.decimales), num(l.moyenne, t.decimales), l.mention, l.situation,
  ]);
  return [entete, ...corps];
}

/** Texte à coller (colonnes séparées par des tabulations) dans Excel, Word ou un outil d'impression. */
export const texteAcopier = (t) => lignesClassement(t).map((l) => l.join('\t')).join('\n');

/**
 * « Papier » du classement (Excel et « Copier ») : une ligne par élève, du premier au dernier.
 *  Colonnes : Nom et prénoms | total des points de composition (primaire)
 *             ou total des points de cours puis de composition (collège et lycée) | moyenne générale | rang | mention.
 *  Si l'on classe par un seul type d'évaluation, une seule colonne de total (celle de ce type) est donnée.
 */
export function lignesPapierClassement(t, { nombres = false } = {}) {
  const num = (n) => (nombres ? (typeof n === 'number' ? n : null) : fr(n, t.decimales));
  const secondaire = t.niveau === 'college' || t.niveau === 'lycee';
  const colonnesTotaux = t.typeNom
    ? [{ titre: `Total des points (${t.typeNom})`, valeur: (l) => l.totalPoints }]
    : secondaire
      ? [{ titre: 'Total des points de cours', valeur: (l) => l.parNature?.[NATURE_CATEGORIE.COURS] ?? null }, { titre: 'Total des points de composition', valeur: (l) => l.parNature?.[NATURE_CATEGORIE.COMPOSITION] ?? null }]
      : [{ titre: 'Total des points de composition', valeur: (l) => l.parNature?.[NATURE_CATEGORIE.COMPOSITION] ?? l.totalPoints }];
  const entete = ['Nom et prénoms', ...colonnesTotaux.map((c) => c.titre), t.typeNom ? `Moyenne (${t.typeNom})` : libelleMoyennePeriode(t.periodeNom), 'Rang', 'Mention'];
  const corps = t.lignes.map((l) => [
    nomEleve(l.eleve), ...colonnesTotaux.map((c) => num(c.valeur(l))), num(l.moyenne), texteRang(l), l.mention,
  ]);
  return [entete, ...corps];
}

/** Texte à coller dans Excel ou Word (même contenu que le papier Excel). */
export const texteAcopierPapier = (t) => lignesPapierClassement(t).map((l) => l.join('\t')).join('\n');

/** Fichier Excel du classement, au format « papier » (voir lignesPapierClassement). */
export async function exporterPapierClassementExcel(t) {
  const XLSX = await chargerXlsx();
  const lignesTab = lignesPapierClassement(t, { nombres: true });
  const titre = [`${t.ecoleNom ? `${t.ecoleNom} — ` : ''}Classement — ${t.classeNom} — ${t.periodeNom}${t.typeNom ? ` — par ${t.typeNom}` : ''}`];
  const lignes = [titre, [], ...lignesTab];
  const f = XLSX.utils.aoa_to_sheet(lignes);
  const enteteIdx = 2;
  const nbTotaux = lignesTab[0].length - 4; // colonnes de totaux
  for (let r = enteteIdx + 1; r < lignes.length; r++) {
    for (let c = 1; c <= nbTotaux + 1; c++) {
      const cel = f[XLSX.utils.encode_cell({ r, c })];
      if (cel && cel.t === 'n') cel.z = t.decimales > 0 ? `0.${'0'.repeat(t.decimales)}` : '0';
    }
  }
  f['!cols'] = lignesTab[0].map((_, i) => ({ wch: i === 0 ? 34 : i === lignesTab[0].length - 1 ? 16 : 20 }));
  const classeur = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(classeur, f, 'Classement');
  return { nom: `Classement_${nomFichierSur(t.classeNom)}_${nomFichierSur(t.periodeNom)}${t.typeNom ? `_${nomFichierSur(t.typeNom)}` : ''}.xlsx`, contenu: XLSX.write(classeur, { type: 'array', bookType: 'xlsx' }), type: TYPE_XLSX };
}

/** Fichier Excel DÉTAILLÉ (une colonne par matière, matricule, situation). */
export async function exporterClassementExcel(t) {
  const XLSX = await chargerXlsx();
  const titre = [`Classement — ${t.classeNom} — ${t.periodeNom}${t.typeNom ? ` — par ${t.typeNom}` : ''}`];
  const lignes = [titre, [], ...lignesClassement(t, { nombres: true })];
  const f = XLSX.utils.aoa_to_sheet(lignes);
  const enteteIdx = 2;
  for (let r = enteteIdx + 1; r < lignes.length; r++) {
    for (let c = 4; c <= 4 + t.matieres.length + colonnesTypes(t).length + 1; c++) {
      const cel = f[XLSX.utils.encode_cell({ r, c })];
      if (cel && cel.t === 'n') cel.z = t.decimales > 0 ? `0.${'0'.repeat(t.decimales)}` : '0';
    }
  }
  f['!cols'] = lignes[enteteIdx].map((_, i) => ({ wch: i === 2 || i === 3 ? 20 : i >= 4 + t.matieres.length ? 14 : 12 }));
  const classeur = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(classeur, f, 'Classement');
  return { nom: `Classement_${nomFichierSur(t.classeNom)}_${nomFichierSur(t.periodeNom)}${t.typeNom ? `_${nomFichierSur(t.typeNom)}` : ''}.xlsx`, contenu: XLSX.write(classeur, { type: 'array', bookType: 'xlsx' }), type: TYPE_XLSX };
}

// ------------------------------------------------------------------ bulletins

/**
 * Génère les bulletins PDF de la composition, classés par rang. Les bulletins viennent d'une archive (M12) : si rien n'a changé
 * depuis la dernière archive on la réutilise, sinon une nouvelle version est créée automatiquement.
 */
export async function genererBulletins({ classeId, periodeId }) {
  await obtenirResultats({ classeId, periodeId });
  try {
    await archiverPeriode({ classeId, periodeId, motif: 'Mise à jour avant édition des bulletins', confirme: true });
  } catch (e) {
    if (e.code !== 'AUCUN_CHANGEMENT') throw e;
  }
  const pdf = await produireBulletins({ classeId, periodeId, tri: 'rang' });
  await telechargerBulletins(pdf);
  return pdf;
}

// ------------------------------------------------------------------ moyenne générale (année)

/** Combien de compositions sont terminées (tous les élèves ont une moyenne) et si la moyenne générale est disponible. */
export async function etatMoyenneGenerale({ classeId }) {
  const { etab, classe } = await contexte(classeId);
  const periodes = await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id });
  const etat = [];
  for (const p of periodes) {
    let complete = false;
    try {
      const { resultats } = await obtenirResultats({ classeId, periodeId: p.id });
      complete = resultats.length > 0 && resultats.every((r) => STATUTS_COMPLETS.includes(r.statut));
    } catch { complete = false; }
    etat.push({ periodeId: p.id, nom: p.nom, ponderation: p.ponderation ?? 0, complete });
  }
  const requis = compositionsRequises(etab, classe);
  const terminees = etat.filter((p) => p.complete).length;
  return { requis, terminees, disponible: terminees >= requis, periodes: etat, typeEcole: etab.typeEcole ?? null, niveau: niveauDeClasse(classe, etab) };
}

/**
 * Moyenne générale de l'année = moyenne des moyennes de période (1er, 2e, 3e trimestre ou 1er, 2e semestre), pondérée par les pondérations des périodes
 * (à parts égales si elles sont toutes à 0). Un élève sans moyenne dans une composition terminée n'a pas de moyenne générale.
 */
export async function moyenneGenerale({ classeId }) {
  const etat = await etatMoyenneGenerale({ classeId });
  if (!etat.disponible) {
    throw erreur('MOYENNE_GENERALE_INDISPONIBLE', `la moyenne générale sera disponible quand ${etat.requis} compositions seront terminées (${etat.terminees} terminée${etat.terminees > 1 ? 's' : ''} pour l'instant).`, { titre: TITRES.INCOMPLET, module: MODULE, details: etat });
  }
  const terminees = etat.periodes.filter((p) => p.complete);
  const somme = terminees.reduce((s, p) => s + p.ponderation, 0);
  const poids = (p) => (somme > 0 ? p.ponderation : 1);
  const par = new Map();
  let base = 20; let decimales = 2;
  for (const p of terminees) {
    const { resultats } = await obtenirResultats({ classeId, periodeId: p.periodeId });
    base = resultats[0]?.base ?? base; decimales = resultats[0]?.decimales ?? decimales;
    for (const r of resultats) {
      const ligne = par.get(r.eleveId) ?? { eleveId: r.eleveId, eleve: r.eleve, parPeriode: {} };
      ligne.parPeriode[p.periodeId] = typeof r.moyenneGenerale === 'number' ? r.moyenneGenerale : null;
      par.set(r.eleveId, ligne);
    }
  }
  // Décision de passage : moyenne générale ≥ seuil de réussite de la classe (à défaut, la moitié du barème).
  const { classe: classeDecision } = await contexte(classeId);
  const seuil = typeof classeDecision.seuilReussite === 'number' ? classeDecision.seuilReussite : base / 2;
  const lignes = [...par.values()].map((l) => {
    const valeurs = terminees.map((p) => l.parPeriode[p.periodeId]);
    const complet = valeurs.every((v) => typeof v === 'number');
    const total = terminees.reduce((s, p) => s + poids(p), 0);
    const moyenne = complet ? arrondir(terminees.reduce((s, p) => s + poids(p) * l.parPeriode[p.periodeId], 0) / total, decimales) : null;
    return { ...l, moyenne, mention: moyenne === null ? '—' : mention(moyenne, base), decision: moyenne === null ? '—' : (moyenne >= seuil ? 'Admis(e) en classe supérieure' : 'Non admis(e)') };
  });
  const classes = lignes.filter((l) => l.moyenne !== null).sort((a, b) => b.moyenne - a.moyenne);
  let rang = 0;
  classes.forEach((l, i) => { if (i === 0 || l.moyenne !== classes[i - 1].moyenne) rang = i + 1; l.rang = rang; l.exAequo = classes.filter((x) => x.moyenne === l.moyenne).length > 1; });
  lignes.forEach((l) => { if (l.moyenne === null) { l.rang = null; l.exAequo = false; } });
  lignes.sort((a, b) => (a.rang ?? 1e9) - (b.rang ?? 1e9) || nomEleve(a.eleve).localeCompare(nomEleve(b.eleve), 'fr', { sensitivity: 'base' }));
  return { base, decimales, seuil, periodes: terminees, lignes };
}

/**
 * Bulletins annuels PDF (un par élève, classés du 1er au dernier) : moyenne générale de l'année, rang final, moyennes par période,
 * moyenne annuelle de chaque matière et décision de passage. Même disponibilité que la moyenne générale (compositions requises terminées).
 */
export async function genererBulletinsAnnuels({ classeId }) {
  const g = await moyenneGenerale({ classeId });
  const { etab, classe } = await contexte(classeId);
  let annee = null;
  try { annee = await lire({ store: 'annees', id: classe.anneeId }); } catch { annee = null; }
  const somme = g.periodes.reduce((t, p) => t + p.ponderation, 0);
  const poids = (p) => (somme > 0 ? p.ponderation : 1);
  const parPeriode = [];
  for (const p of g.periodes) {
    const { resultats } = await obtenirResultats({ classeId, periodeId: p.periodeId });
    parPeriode.push({ p, par: new Map(resultats.map((r) => [r.eleveId, r])) });
  }
  const classes = g.lignes.filter((l) => l.moyenne !== null);
  const valeurs = classes.map((l) => l.moyenne);
  const stats = valeurs.length ? {
    moyenneClasse: arrondir(valeurs.reduce((a, b) => a + b, 0) / valeurs.length, g.decimales),
    meilleure: Math.max(...valeurs), plusFaible: Math.min(...valeurs),
    tauxReussite: (valeurs.filter((m) => m >= g.seuil).length / valeurs.length) * 100,
  } : null;
  const editeLe = maintenant();
  const fiches = g.lignes.map((l) => {
    const infos = new Map();
    for (const { par } of parPeriode) for (const m of par.get(l.eleveId)?.matieres ?? []) infos.set(m.matiereId, { nom: m.nom, coefficient: m.coefficient, maximum: m.maximum });
    const matieres = [...infos].map(([id, info]) => {
      const vues = parPeriode.map(({ p, par }) => ({ p, m: (par.get(l.eleveId)?.matieres ?? []).find((x) => x.matiereId === id) ?? null }));
      if (vues.every((v) => v.m && v.m.statut === 'dispensee')) return { ...info, statut: 'dispensee', moyenne: null, moyenneSurBase: null };
      const utiles = vues.filter((v) => v.m && v.m.statut === 'calculee' && typeof v.m.moyenneSurBase === 'number');
      const attendues = vues.filter((v) => !(v.m && v.m.statut === 'dispensee')).length;
      if (!utiles.length) return { ...info, statut: 'incomplete', moyenne: null, moyenneSurBase: null };
      const pds = utiles.reduce((t, v) => t + poids(v.p), 0);
      const moy = arrondir(utiles.reduce((t, v) => t + poids(v.p) * v.m.moyenneSurBase, 0) / pds, g.decimales);
      return { ...info, statut: utiles.length === attendues ? 'calculee' : 'incomplete', moyenne: moy, moyenneSurBase: moy };
    });
    const calculees = matieres.filter((m) => m.statut === 'calculee');
    const moyenne = l.moyenne;
    const admis = moyenne !== null && moyenne >= g.seuil;
    return {
      ecole: { nom: etab.nom, adresse: etab.adresse || '', directeur: etab.directeur || '' },
      anneeLibelle: annee?.libelle ?? '', periodeNom: 'Moyenne générale de l\u2019année', classeNom: classe.nom, effectif: classes.length || g.lignes.length, editeLe,
      eleve: { nom: l.eleve?.nom ?? '', prenom: l.eleve?.prenom ?? '', matricule: l.eleve?.matricule ?? '' },
      statut: moyenne === null ? 'incomplete' : 'calculee', moyenneGenerale: moyenne, base: g.base, decimales: g.decimales,
      matieres,
      totalCoefficients: moyenne === null ? '' : calculees.reduce((t, m) => t + (Number(m.coefficient) || 0), 0),
      totalPoints: moyenne === null ? null : arrondir(calculees.reduce((t, m) => t + m.moyenneSurBase * m.coefficient, 0), g.decimales),
      rang: l.rang === null ? null : { libelle: libelleRang(l.rang), exAequo: !!l.exAequo, effectif: classes.length },
      stats, motifs: [], annuel: true,
      decisionCourte: moyenne === null ? '—' : (admis ? 'ADMIS(E)' : 'NON ADMIS(E)'),
      observationAnnuelle: moyenne === null ? '' : `Décision du conseil de classe : ${admis ? 'admis(e) en classe supérieure' : 'non admis(e) en classe supérieure'}. Moyennes par période : ${g.periodes.map((p) => `${p.nom} ${fr(l.parPeriode[p.periodeId], g.decimales)}`).join(' ; ')}.`,
      trace: { numeroVersion: 1, archiveLe: editeLe, empreinte: '', motif: '' },
    };
  });
  const pdf = await produireBulletinsAnnuelsPdf({ classeId, fiches, classeNom: classe.nom });
  await telechargerBulletins(pdf);
  return pdf;
}

export function lignesMoyenneGenerale(g, { nombres = false } = {}) {
  const num = (n) => (nombres ? (typeof n === 'number' ? n : null) : fr(n, g.decimales));
  return [
    ['Rang', 'Matricule', 'Nom', 'Prénom', ...g.periodes.map((p) => p.nom), 'Moyenne générale', 'Mention', 'Décision'],
    ...g.lignes.map((l) => [l.rang === null ? '—' : `${libelleRang(l.rang)}${l.exAequo ? ' ex æquo' : ''}`, l.eleve?.matricule ?? '', l.eleve?.nom ?? '', l.eleve?.prenom ?? '',
      ...g.periodes.map((p) => num(l.parPeriode[p.periodeId])), num(l.moyenne), l.mention, l.decision ?? '—']),
  ];
}

export async function exporterMoyenneGeneraleExcel({ classeId }) {
  const { classe } = await contexte(classeId);
  const g = await moyenneGenerale({ classeId });
  const XLSX = await chargerXlsx();
  const f = XLSX.utils.aoa_to_sheet([[`Moyenne générale — ${classe.nom}`], [], ...lignesMoyenneGenerale(g, { nombres: true })]);
  f['!cols'] = [{ wch: 10 }, { wch: 12 }, { wch: 20 }, { wch: 20 }, ...g.periodes.map(() => ({ wch: 14 })), { wch: 16 }, { wch: 12 }];
  const classeur = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(classeur, f, 'Moyenne generale');
  return { nom: `Moyenne_generale_${nomFichierSur(classe.nom)}.xlsx`, contenu: XLSX.write(classeur, { type: 'array', bookType: 'xlsx' }), type: TYPE_XLSX };
}

// ------------------------------------------------------------------ option « moyenne de cours »

/** Réglage de l'établissement : { actif, nombreCours }. */
export async function lireOptionMoyenneCours() {
  const v = await lireParametre('moyenneCours', null);
  return { actif: !!v?.actif, nombreCours: Number.isInteger(v?.nombreCours) ? v.nombreCours : 2 };
}

/**
 * Applique « moyenne de la période = (moyenne de cours + moyenne de composition) / 2 » à toutes les matières de la classe,
 * pour les périodes données (toutes si aucune). Utilise la méthode « cours_composition » du Module 6 à 50 % / 50 %.
 * Si des notes existent déjà, M6 lève CONFIG_AVEC_NOTES : rappeler avec confirme: true.
 */
export async function appliquerMoyenneCours({ classeId, periodeIds, nombreCours = 2, confirme = false }) {
  const { etab, classe } = await contexte(classeId);
  if (!Number.isInteger(nombreCours) || nombreCours < 1 || nombreCours > 20) {
    throw erreur('NOMBRE_EVALUATIONS_INVALIDE', "le nombre de notes de cours doit être un entier entre 1 et 20.", { titre: TITRES.SAISIE, module: MODULE });
  }
  const categories = await listerCategories({ etablissementId: etab.id });
  const cours = categories.find((c) => c.nature === NATURE_CATEGORIE.COURS && /interrogation/i.test(c.nom)) ?? categories.find((c) => c.nature === NATURE_CATEGORIE.COURS);
  const compo = categories.find((c) => c.nature === NATURE_CATEGORIE.COMPOSITION);
  if (!cours || !compo) throw erreur('CATEGORIE_INCONNUE', "il faut une catégorie de cours (ex. « Interrogation ») et une catégorie « Composition ».", { titre: TITRES.CONFIG, module: MODULE });
  const matiereIds = (await listerMatieresClasse({ classeId })).map((l) => l.matiereId);
  if (!matiereIds.length) throw erreur('CONFIG_INVALIDE', "cette classe n'a aucune matière (menu « Matières »).", { titre: TITRES.CONFIG, module: MODULE });
  const ids = periodeIds?.length ? periodeIds : (await listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id })).map((p) => p.id);
  const r = await configurerPlusieurs({
    classeId, matiereIds, periodeIds: ids, confirme,
    methode: 'cours_composition', ponderationCours: 50, ponderationComposition: 50,
    categories: [{ categorieId: cours.id, nombre: nombreCours }, { categorieId: compo.id, nombre: 1 }],
  });
  await ecrireParametre('moyenneCours', { actif: true, nombreCours });
  return r;
}

export async function installer({ enregistrerVue }) {
  enregistrerVue('resultats', vueResultats);
}
