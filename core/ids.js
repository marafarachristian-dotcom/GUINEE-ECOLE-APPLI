// core/ids.js — Identifiants, dates et valeurs fixes partagées par tous les modules.
// Les valeurs ci-dessous sont définies UNE SEULE FOIS ici : ne jamais les réécrire ailleurs.

export const STATUT_NOTE = Object.freeze({
  SAISIE: 'saisie',
  NON_SAISIE: 'non_saisie',
  ABSENT: 'absent',
  ABSENT_JUSTIFIE: 'absent_justifie',
  DISPENSE: 'dispense',
  NON_APPLICABLE: 'non_applicable',
});

export const ROLES = Object.freeze({
  ADMIN: 'admin',
  ENSEIGNANT: 'enseignant',
  LECTEUR: 'lecteur',
});

export const METHODE_CALCUL = Object.freeze({
  COMPOSITION: 'composition',
  COURS_COMPOSITION: 'cours_composition',
  PERSONNALISEE: 'personnalisee',
});

export const MODE_ETABLISSEMENT = Object.freeze({
  INDIVIDUEL: 'individuel',
  ETABLISSEMENT: 'etablissement',
});

/** Génère un identifiant UUID v4 (texte). */
export function nouvelId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // Solution de repli si randomUUID n'existe pas (anciens navigateurs).
  const octets = new Uint8Array(16);
  if (c && c.getRandomValues) c.getRandomValues(octets);
  else for (let i = 0; i < 16; i++) octets[i] = Math.floor(Math.random() * 256);
  octets[6] = (octets[6] & 0x0f) | 0x40;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  const h = [...octets].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Date et heure actuelles au format ISO 8601 (UTC). */
export function maintenant() {
  return new Date().toISOString();
}
