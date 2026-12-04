// core/events.js — Bus d'événements interne.
// Nom d'un événement : « entite:action » en minuscules (ex. eleve:cree, note:validee).
// Les modules communiquent par appel d'API ou par événement, jamais en lisant le code d'un autre module.

const ecouteurs = new Map();

/** Écoute un événement. Renvoie une fonction qui arrête l'écoute. */
export function ecouter(nom, fonction) {
  if (!ecouteurs.has(nom)) ecouteurs.set(nom, new Set());
  ecouteurs.get(nom).add(fonction);
  return () => ecouteurs.get(nom)?.delete(fonction);
}

/** Émet un événement. Une erreur dans un écouteur n'empêche pas les autres de recevoir l'événement. */
export function emettre(nom, donnees = {}) {
  const liste = ecouteurs.get(nom);
  if (!liste) return;
  for (const fonction of [...liste]) {
    try {
      fonction(donnees);
    } catch (e) {
      console.error(`Erreur dans un écouteur de « ${nom} »`, e);
    }
  }
}

export const evenements = { ecouter, emettre };
