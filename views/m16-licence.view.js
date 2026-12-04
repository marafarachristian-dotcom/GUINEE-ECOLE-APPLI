// views/m16-licence.view.js — Écrans du Module 16 : activation (bloquant) et page « Licence ».
import { el, notifier, depuisException } from '../modules/m01-architecture.js';
import * as m16 from '../modules/m16-licence.js';
import { EDITEUR, CONTACT_WHATSAPP } from '../core/licence-config.js';

const texteErreur = (e) => depuisException(e).texteAffiche;

async function copier(texte) {
  try { await navigator.clipboard.writeText(texte); notifier('Copié.'); } catch (e) { notifier('Copie impossible : sélectionnez le texte et copiez-le à la main.', 'erreur'); }
}

function carteIdentifiant(appareil) {
  const message = `Bonjour, je souhaite activer ${EDITEUR}. Identifiant de mon appareil : ${appareil}`;
  const lien = `https://wa.me/${CONTACT_WHATSAPP}?text=${encodeURIComponent(message)}`;
  return el('div', { class: 'carte' },
    el('p', {}, "Identifiant de cet appareil :"),
    el('p', { class: 'identifiant-appareil', id: 'identifiant-appareil' }, appareil),
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'bouton', onclick: () => copier(appareil) }, "Copier l'identifiant"),
      el('a', { class: 'bouton', href: lien, target: '_blank', rel: 'noopener' }, 'Envoyer par WhatsApp')),
  );
}

function formulaireCode({ libelleBouton, auSucces, activer }) {
  const champ = el('textarea', { id: 'champ-code', rows: 4, placeholder: 'Collez ici le code reçu (GE1.…)', autocomplete: 'off', spellcheck: 'false' });
  const message = el('p', { id: 'message-activation', class: 'message', role: 'alert' });
  const bouton = el('button', { type: 'button', id: 'bouton-activer', class: 'bouton principal' }, libelleBouton);
  bouton.addEventListener('click', async () => {
    message.textContent = '';
    bouton.disabled = true;
    try {
      await activer(champ.value);
      await auSucces();
    } catch (e) {
      message.textContent = texteErreur(e);
    } finally {
      bouton.disabled = false;
    }
  });
  return el('div', {}, champ, message, bouton);
}

/** Écran bloquant : tant qu'aucun code valable n'est saisi, rien d'autre n'est accessible. */
export function vueActivation(conteneur, { etat, activer }) {
  if (etat.etat === 'non_configuree') {
    conteneur.replaceChildren(
      el('h1', {}, 'Application non configurée'),
      el('p', { class: 'vide' }, "Cette version n'est pas encore configurée pour les licences (clé absente). Si vous êtes le fournisseur : exécutez « generer-licence.mjs init » puis republiez l'application."),
    );
    return;
  }
  conteneur.replaceChildren(
    el('h1', {}, 'Activation'),
    el('p', {}, `Pour utiliser ${EDITEUR}, un code d'activation est nécessaire.`),
    el('ol', {},
      el('li', {}, "Envoyez l'identifiant ci-dessous à votre fournisseur, après paiement."),
      el('li', {}, 'Vous recevez en retour un code.'),
      el('li', {}, 'Collez le code ici et touchez « Activer ».')),
    carteIdentifiant(etat.appareil),
    formulaireCode({ libelleBouton: 'Activer', activer, auSucces: async () => {} }),
    el('p', { class: 'aide' }, "Le code ne marche que sur cet appareil. N'effacez pas les données du navigateur : l'identifiant changerait et il faudrait un nouveau code."),
  );
}

const LIBELLES = { active: 'Active', bientot_expiree: 'Active (bientôt expirée)', expiree: 'Expirée : consultation seule', absente: 'Non activée', non_configuree: 'Non configurée' };

/** Page « Licence » du menu : état, date de fin, renouvellement. */
export async function vueLicence(conteneur) {
  const afficher = async () => {
    const e = await m16.etatLicence();
    const lignes = [['État', LIBELLES[e.etat] || e.etat]];
    if (e.nom) lignes.push(['Établissement', e.nom]);
    if (e.expireLe) lignes.push(['Valable jusqu\'au', m16.dateFr(e.expireLe)]);
    if (e.expireLe && e.jours >= 0) lignes.push(['Jours restants', String(e.jours)]);
    conteneur.replaceChildren(
      el('h1', {}, 'Licence'),
      el('div', { class: 'carte' }, ...lignes.map(([k, v]) => el('p', {}, el('strong', {}, `${k} : `), v))),
      carteIdentifiant(e.appareil),
      el('h2', {}, 'Renouveler'),
      el('p', {}, "Après paiement, collez ici le nouveau code. Il prolonge la licence sans toucher à vos données."),
      formulaireCode({ libelleBouton: 'Renouveler', activer: m16.activer, auSucces: async () => { notifier('Licence renouvelée.', 'succes'); m16.afficherBandeau(); await afficher(); } }),
    );
  };
  await afficher();
}
