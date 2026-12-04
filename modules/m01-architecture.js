// modules/m01-architecture.js — MODULE 1 : architecture et base de données.
// C'est la façade que tous les autres modules utilisent pour parler à la base.
// Exemple d'usage dans un autre module :
//   import { ecrire, lister, nouvelId } from './m01-architecture.js';

import {
  ouvrirBase, lire, lister, compter, ecrire, ecrireDans, lireDans, supprimerLogique,
  transaction, journaliser, historique, compterTout, infosBase, STORES, exporterTout, remplacerTout, definirGardeEcriture, purgerClasseDemonstration, purgerClasse, resumeClasse, purgerAnnee, purgerEtablissement,
} from '../core/db.js';
import { nouvelId, maintenant, STATUT_NOTE, ROLES, METHODE_CALCUL, MODE_ETABLISSEMENT } from '../core/ids.js';
import { evenements } from '../core/events.js';
import { ErreurApp, erreur, depuisException, TITRES } from '../core/errors.js';
import { confirmer, choisir, notifier, afficherErreur, el } from '../core/ui.js';
import {
  choisirFichier, reduireImage, lireFichierTexte, lireFichierBinaire, enregistrerFichier, imprimer,
  estimationStockage, demanderStockagePersistant,
} from '../core/platform.js';
import { listerModulesInstalles, MENU } from '../core/app.js';
import { vueAccueil, vueParametres } from '../views/m01-architecture.view.js';

export {
  ouvrirBase, lire, lister, compter, ecrire, ecrireDans, lireDans, supprimerLogique,
  transaction, journaliser, historique, compterTout, infosBase, STORES, exporterTout, remplacerTout, definirGardeEcriture, purgerClasseDemonstration, purgerClasse, resumeClasse, purgerAnnee, purgerEtablissement,
  nouvelId, maintenant, STATUT_NOTE, ROLES, METHODE_CALCUL, MODE_ETABLISSEMENT,
  evenements, ErreurApp, erreur, depuisException, TITRES,
  confirmer, choisir, notifier, afficherErreur, el,
  choisirFichier, reduireImage, lireFichierTexte, lireFichierBinaire, enregistrerFichier, imprimer,
  estimationStockage, demanderStockagePersistant, listerModulesInstalles, MENU,
};

/** Valeurs par défaut des paramètres de l'application. */
export const PARAMETRES_PAR_DEFAUT = Object.freeze({
  arrondi: 2, // nombre de décimales affichées pour les moyennes
  langue: 'fr',
  etablissementCourantId: null,
});

/** Lit un paramètre ; renvoie la valeur par défaut s'il n'a jamais été enregistré. */
export async function lireParametre(cle, defaut = PARAMETRES_PAR_DEFAUT[cle]) {
  try {
    return (await lire({ store: 'parametres', id: cle })).valeur;
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return defaut;
    throw e;
  }
}

export function ecrireParametre(cle, valeur) {
  return ecrire({ store: 'parametres', objet: { cle, valeur }, module: 'M1' });
}

/** Résumé technique : version de la base, nombre d'enregistrements par registre. */
export async function diagnostic() {
  return { base: infosBase(), stores: await compterTout() };
}

/** Appelé par le noyau au démarrage : branche les écrans de ce module. */
export async function installer({ enregistrerVue }) {
  enregistrerVue('tableau-de-bord', vueAccueil);
  enregistrerVue('parametres', vueParametres);
}
