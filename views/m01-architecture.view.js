// views/m01-architecture.view.js — Écrans du module 1 : accueil provisoire et paramètres techniques.
// Ce fichier n'appelle que l'API du module (m01-architecture.js) et les outils du noyau.

import { el, compterTout, infosBase, STORES, estimationStockage, demanderStockagePersistant, listerModulesInstalles } from '../modules/m01-architecture.js';

const enMo = (octets) => (octets == null ? 'inconnu' : `${(octets / 1048576).toFixed(1)} Mo`);

export async function vueAccueil(conteneur) {
  conteneur.append(
    el('h1', {}, 'GUINÉE ÉCOLE'),
    el('p', {}, "Bienvenue. Le noyau de l'application est installé : base de données, navigation et protections de base."),
    el('p', { class: 'vide' }, "Les écrans de gestion (établissements, classes, élèves, notes…) apparaîtront au fur et à mesure de l'installation des modules."),
    el('p', {}, `Modules installés : ${listerModulesInstalles().join(', ') || 'aucun'}.`),
  );
}

export async function vueParametres(conteneur) {
  const [comptes, stockage] = await Promise.all([compterTout(), estimationStockage()]);
  const base = infosBase();
  const lignes = Object.keys(STORES).map((nom) =>
    el('tr', {}, el('td', {}, nom), el('td', {}, STORES[nom].proprietaire), el('td', { class: 'num' }, comptes[nom])),
  );
  const retourPersistance = el('span', {});
  const boutonPersistance = el(
    'button',
    {
      class: 'bouton',
      type: 'button',
      onclick: async () => {
        const ok = await demanderStockagePersistant();
        retourPersistance.textContent = ok
          ? ' Stockage protégé : le navigateur ne devrait pas effacer vos données.'
          : " Le navigateur n'a pas accepté. Installez l'application et faites des sauvegardes régulières.";
      },
    },
    'Protéger mes données contre l’effacement',
  );
  conteneur.append(
    el('h1', {}, 'Paramètres'),
    el('h2', {}, 'Stockage sur cet appareil'),
    el('p', {}, `Base « ${base.nom} », version ${base.version}. Espace utilisé : ${enMo(stockage.utilise)} sur ${enMo(stockage.quota)} disponibles.`),
    el('p', {}, boutonPersistance, retourPersistance),
    el('p', { class: 'avertissement' }, "Attention : désinstaller l'application ou effacer les données du navigateur supprime les données de cet appareil. Faites des sauvegardes régulières."),
    el('h2', {}, 'Contenu de la base'),
    el('table', { class: 'tableau' }, el('thead', {}, el('tr', {}, el('th', {}, 'Registre'), el('th', {}, 'Module'), el('th', {}, 'Éléments'))), el('tbody', {}, lignes)),
  );
}
