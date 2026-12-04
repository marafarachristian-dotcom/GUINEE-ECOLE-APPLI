// core/app.js — Démarrage, menu principal et navigation.
// Routes de la forme  #/classes  (aucun serveur nécessaire, compatible GitHub Pages).

import { ouvrirBase, lire } from './db.js';
import { ecouter } from './events.js';
import { MODULES, PORTAIL } from './registre.js';
import { depuisException } from './errors.js';
import { afficherErreur, el } from './ui.js';
import { installerParcours } from './parcours.js';

/** Les 14 entrées du menu principal (cahier des charges, section 22). */
export const MENU = [
  { route: 'tableau-de-bord', titre: 'Tableau de bord', module: 'M13' },
  { route: 'etablissements', titre: 'Établissements', module: 'M2' },
  { route: 'annees', titre: 'Années scolaires', module: 'M3' },
  { route: 'classes', titre: 'Classes', module: 'M3' },
  { route: 'eleves', titre: 'Élèves', module: 'M4' },
  { route: 'matieres', titre: 'Matières', module: 'M5' },
  { route: 'evaluations', titre: 'Évaluations et barèmes', module: 'M5 et M6' },
  { route: 'notes', titre: 'Saisie des notes', module: 'M7' },
  { route: 'saisie', titre: 'Saisie élève par élève', module: 'M7' },
  { route: 'classements', titre: 'Calculs et classements', module: 'M8 et M9' },
  { route: 'resultats', titre: 'Résultats de composition', module: 'M17' },
  { route: 'bulletins', titre: 'Bulletins', module: 'M10' },
  { route: 'archives', titre: 'Archives / Historique', module: 'M12' },
  { route: 'sauvegarde', titre: 'Sauvegarde et restauration', module: 'M14' },
  { route: 'parametres', titre: 'Paramètres', module: 'M1' },
  { route: 'licence', titre: 'Licence', module: 'M16' },
];

const vues = new Map();
const modulesInstalles = [];

/** Un module appelle cette fonction pour afficher son écran. Le dernier enregistrement remplace le précédent. */
export function enregistrerVue(route, fonction) {
  vues.set(route, fonction);
}

export const listerModulesInstalles = () => [...modulesInstalles];

function vueNonInstallee(entree) {
  return (conteneur) => {
    conteneur.append(
      el('h1', {}, entree.titre),
      el('p', { class: 'vide' }, `Cet écran sera disponible avec le module ${entree.module}, qui n'est pas encore installé.`),
    );
  };
}

function routeCourante() {
  const brut = location.hash.replace(/^#\/?/, '');
  return MENU.find((m) => m.route === brut) || MENU[0];
}

function marquerMenu(route) {
  document.querySelectorAll('#menu a').forEach((a) => {
    const actif = a.dataset.route === route;
    a.classList.toggle('actif', actif);
    if (actif) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

async function afficherRoute() {
  const entree = routeCourante();
  marquerMenu(entree.route);
  document.body.classList.remove('menu-ouvert');
  const conteneur = document.getElementById('contenu');
  conteneur.replaceChildren();
  conteneur.scrollTop = 0;
  try {
    await (vues.get(entree.route) || vueNonInstallee(entree))(conteneur, { entree });
  } catch (e) {
    afficherErreur(depuisException(e));
  }
}

/** Les enseignants ordinaires ne voient pas les réglages avancés : seul l'administrateur y accède (ou le mode « un seul utilisateur »). */
const REGLAGES_AVANCES = ['evaluations', 'etablissements', 'sauvegarde', 'parametres'];
async function masquerReglagesAvances() {
  let admin = true;
  try {
    const id = (await lire({ store: 'parametres', id: 'utilisateurCourantId' })).valeur;
    if (id) admin = (await lire({ store: 'utilisateurs', id })).role === 'admin';
  } catch { admin = true; }
  for (const a of document.querySelectorAll('#menu a')) if (REGLAGES_AVANCES.includes(a.dataset.route)) a.hidden = !admin;
}

function construireMenu() {
  const nav = document.getElementById('menu');
  nav.replaceChildren(
    ...MENU.map((m) => el('a', { href: `#/${m.route}`, 'data-route': m.route }, m.titre)),
  );
  masquerReglagesAvances();
  ecouter('donnees:change', masquerReglagesAvances);
  document.getElementById('bouton-menu').addEventListener('click', () => document.body.classList.toggle('menu-ouvert'));
}

async function installerModules() {
  for (const chemin of MODULES) {
    try {
      const module = await import(chemin);
      if (typeof module.installer === 'function') await module.installer({ enregistrerVue, MENU });
      modulesInstalles.push(chemin.split('/').pop().replace('.js', ''));
    } catch (e) {
      console.error(`Module non chargé : ${chemin}`, e);
      afficherErreur(depuisException(e, 'M1', 'MODULE_NON_CHARGE'));
    }
  }
}

export async function demarrer() {
  try {
    construireMenu();
    const portail = await import(PORTAIL);
    await portail.controlerAcces(); // bloque tant qu'aucune licence valable n'est activée
    await ouvrirBase();
    await installerModules();
    window.addEventListener('hashchange', afficherRoute);
    window.addEventListener('unhandledrejection', (ev) => afficherErreur(depuisException(ev.reason)));
    installerParcours();
    await afficherRoute();
  } catch (e) {
    afficherErreur(depuisException(e));
  }
}

if (typeof document !== 'undefined' && document.getElementById('contenu')) demarrer();
