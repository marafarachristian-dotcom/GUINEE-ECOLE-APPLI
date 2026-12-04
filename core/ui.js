// core/ui.js — Éléments d'interface communs : confirmation, messages, construction de HTML.
// Aucune bibliothèque externe. Rien n'est exécuté au chargement du fichier.

/** Crée un élément HTML : el('button', { class: 'bouton', onclick: f }, 'Texte'). */
export function el(balise, attributs = {}, ...enfants) {
  const noeud = document.createElement(balise);
  for (const [cle, valeur] of Object.entries(attributs || {})) {
    if (valeur === false || valeur == null) continue;
    if (cle.startsWith('on') && typeof valeur === 'function') noeud.addEventListener(cle.slice(2), valeur);
    else if (cle === 'class') noeud.className = valeur;
    else noeud.setAttribute(cle, valeur === true ? '' : valeur);
  }
  for (const enfant of enfants.flat()) {
    if (enfant == null || enfant === false) continue;
    noeud.append(enfant instanceof Node ? enfant : document.createTextNode(String(enfant)));
  }
  return noeud;
}

/**
 * Demande une confirmation avant une action sensible (suppression, conversion...).
 * Renvoie une promesse : true si l'utilisateur confirme, false s'il annule.
 */
export function confirmer({ titre = 'Confirmation', message, libelleOui = 'Confirmer', libelleNon = 'Annuler', danger = false }) {
  return new Promise((resolve) => {
    const boite = el('dialog', { class: 'boite' });
    const fermer = (reponse) => {
      boite.close();
      boite.remove();
      resolve(reponse);
    };
    const non = el('button', { class: 'bouton', type: 'button', onclick: () => fermer(false) }, libelleNon);
    const oui = el('button', { class: `bouton ${danger ? 'bouton-danger' : 'bouton-principal'}`, type: 'button', onclick: () => fermer(true) }, libelleOui);
    boite.append(el('h2', {}, titre), el('p', {}, message), el('div', { class: 'boite-actions' }, non, oui));
    boite.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      fermer(false);
    });
    document.body.append(boite);
    boite.showModal();
    (danger ? non : oui).focus();
  });
}

/**
 * Boîte à PLUSIEURS choix (ex. « Sauvegarder d'abord », « Archiver d'abord », « Supprimer quand même », « Annuler »).
 * choix : [{ valeur, libelle, style: 'principal' | 'danger' | 'normal', defaut? }]. Renvoie la valeur du bouton touché ;
 * la touche Échap renvoie null. Le bouton marqué « defaut » (sinon le premier) reçoit le focus.
 */
export function choisir({ titre = 'Choisissez', message, lignes = [], choix = [] }) {
  return new Promise((resolve) => {
    const boite = el('dialog', { class: 'boite boite-choix' });
    const fermer = (valeur) => {
      boite.close();
      boite.remove();
      resolve(valeur);
    };
    const boutons = choix.map((c) => el('button', {
      class: `bouton ${c.style === 'danger' ? 'bouton-danger' : c.style === 'principal' ? 'bouton-principal' : ''}`.trim(),
      type: 'button', onclick: () => fermer(c.valeur),
    }, c.libelle));
    boite.append(
      el('h2', {}, titre),
      message && el('p', {}, message),
      lignes.length > 0 && el('ul', {}, lignes.map((l) => el('li', {}, l))),
      el('div', { class: 'boite-actions boite-choix-actions' }, boutons),
    );
    boite.addEventListener('cancel', (ev) => { ev.preventDefault(); fermer(null); });
    document.body.append(boite);
    boite.showModal();
    const i = choix.findIndex((c) => c.defaut === true);
    boutons[i >= 0 ? i : 0]?.focus();
  });
}

/** Petit message temporaire. type : 'info' | 'succes' | 'erreur'. */
export function notifier(message, type = 'info', duree = 4000) {
  let zone = document.getElementById('messages');
  if (!zone) {
    zone = el('div', { id: 'messages', 'aria-live': 'polite' });
    document.body.append(zone);
  }
  const carte = el('div', { class: `message message-${type}`, role: type === 'erreur' ? 'alert' : 'status' }, message);
  zone.append(carte);
  if (duree) setTimeout(() => carte.remove(), duree);
  carte.addEventListener('click', () => carte.remove());
  return carte;
}

/** Affiche une ErreurApp : « TITRE : message », plus la liste des champs concernés s'il y en a. */
export function afficherErreur(err) {
  const carte = notifier(err.texteAffiche || String(err), 'erreur', 0);
  const champs = err.details && err.details.champs;
  if (Array.isArray(champs) && champs.length) {
    carte.append(el('ul', {}, champs.map((c) => el('li', {}, typeof c === 'string' ? c : c.libelle))));
  }
  carte.append(el('small', {}, ' (touchez pour fermer)'));
  return carte;
}
