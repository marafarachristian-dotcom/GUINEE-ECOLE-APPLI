// core/niveaux.js — Niveaux d'enseignement (primaire, collège, lycée) et réglages automatiques qui en découlent.
// Fichier de données pur : aucune dépendance. C'est la SEULE source de vérité pour :
//   - la liste des classes proposées à chaque niveau ;
//   - la note maximale (barème), la moyenne d'admission et le découpage de l'année (trimestres / semestres).

export const NIVEAUX = Object.freeze({
  primaire: Object.freeze({
    cle: 'primaire', libelle: 'Primaire',
    classes: Object.freeze(['CP1', 'CP2', 'CE1', 'CE2', 'CM1', 'CM2']),
    maximum: 10, moyenneAdmission: 5, modelePeriodes: 'trimestres', nombrePeriodes: 3,
  }),
  college: Object.freeze({
    cle: 'college', libelle: 'Collège',
    classes: Object.freeze(['7e année', '8e année', '9e année', '10e année']),
    maximum: 20, moyenneAdmission: 10, modelePeriodes: 'semestres', nombrePeriodes: 2,
  }),
  lycee: Object.freeze({
    cle: 'lycee', libelle: 'Lycée',
    classes: Object.freeze(['11e année', '12e année', 'Terminale']),
    maximum: 20, moyenneAdmission: 10, modelePeriodes: 'semestres', nombrePeriodes: 2,
  }),
});

export const CLES_NIVEAU = Object.freeze(['primaire', 'college', 'lycee']);
export const estNiveau = (v) => CLES_NIVEAU.includes(v);
export const rangNiveau = (cle) => { const i = CLES_NIVEAU.indexOf(cle); return i < 0 ? 99 : i; };

const sansAccent = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Devine le niveau d'après un texte libre (anciennes classes : « 7e année A », « CE1 B », « Terminale SM »…).
 * Renvoie 'primaire', 'college', 'lycee' ou null si rien ne correspond.
 */
export function niveauDepuisTexte(texte) {
  const t = sansAccent(texte);
  if (!t) return null;
  if (estNiveau(t)) return t;
  if (/(^|[^a-z0-9])(cp|ce|cm)\s?[12]?([^a-z0-9]|$)/.test(t) || /(^|[^a-z0-9])(cours preparatoire|cours elementaire|cours moyen)/.test(t)) return 'primaire';
  if (/terminale/.test(t) || /(^|[^0-9])(11|12)\s?(e|eme|ieme|e annee|eme annee)?([^0-9]|$)/.test(t)) return 'lycee';
  if (/(^|[^0-9])(7|8|9|10)\s?(e|eme|ieme)?([^0-9]|$)/.test(t)) return 'college';
  return null;
}

/** Niveau d'une classe : celui qui a été choisi ; sinon deviné d'après son nom ; sinon celui du type d'école de l'établissement ; sinon null. */
export function niveauDeClasse(classe, etablissement = null) {
  if (classe && estNiveau(classe.niveau)) return classe.niveau;
  const devine = niveauDepuisTexte(classe?.niveau) ?? niveauDepuisTexte(classe?.nom);
  if (devine) return devine;
  return estNiveau(etablissement?.typeEcole) ? etablissement.typeEcole : null;
}

/** Réglages automatiques d'un niveau (ou null). */
export const reglagesNiveau = (cle) => NIVEAUX[cle] ?? null;

/** Sépare « CE1 B » en { degre: 'CE1', section: 'B' } d'après la liste du niveau. degre vaut null si le nom n'est pas dans la liste. */
export function decouperNomClasse(nom, cle) {
  const liste = NIVEAUX[cle]?.classes ?? [];
  const brut = String(nom ?? '').replace(/\s+/g, ' ').trim();
  for (const degre of liste) {
    if (sansAccent(brut) === sansAccent(degre)) return { degre, section: '' };
    if (sansAccent(brut).startsWith(`${sansAccent(degre)} `)) return { degre, section: brut.slice(degre.length).trim() };
  }
  return { degre: null, section: '' };
}

export const composerNomClasse = (degre, section) => [String(degre ?? '').trim(), String(section ?? '').replace(/\s+/g, ' ').trim()].filter(Boolean).join(' ');
