// views/m14-sauvegarde.view.js — Écran « Sauvegarde et restauration ».
// N'appelle que l'API du Module 14 et la façade du Module 1.

import { el, confirmer, notifier, afficherErreur, depuisException, choisirFichier, lireFichierTexte } from '../modules/m01-architecture.js';
import * as m14 from '../modules/m14-sauvegarde.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const mo = (octets) => `${(octets / 1048576).toFixed(octets < 10485760 ? 2 : 1).replace('.', ',')} Mo`;
const dateFr = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const TYPES = { manuelle: 'Copie manuelle', automatique: 'Copie automatique', avant_restauration: 'Avant une restauration' };
const LIBELLES = [
  ['etablissements', 'Établissements'], ['annees', 'Années scolaires'], ['classes', 'Classes'], ['eleves', 'Élèves'], ['matieres', 'Matières'],
  ['notes', 'Notes'], ['archives', 'Archives'], ['journal', 'Lignes d\'historique'],
];

export async function vueSauvegarde(conteneur) {
  const s = { etat: null, copies: [], fichierTexte: null, nomFichier: '', apercu: null, besoinMotDePasse: false, contacts: { whatsapp: '', email: '' } };

  async function agir(fonction) {
    try {
      await fonction();
    } catch (e) {
      afficherErreur(depuisException(e, 'M14'));
    }
  }

  async function charger() {
    s.etat = await m14.etatSauvegarde();
    s.copies = await m14.listerSauvegardes();
    s.contacts = await m14.lireContactsEnvoi();
  }

  // ---------------------------------------------------------------- sections

  function sectionEtat() {
    const e = s.etat;
    const st = e.stockage;
    return el(
      'section', { class: 'carte' },
      el('h2', {}, 'État de vos sauvegardes'),
      e.rappelNecessaire && el('p', { class: 'avertissement' }, e.derniereExportation
        ? `Votre dernière sauvegarde téléchargée date de ${e.joursDepuisExportation} jour${e.joursDepuisExportation > 1 ? 's' : ''}. Téléchargez-en une nouvelle.`
        : "Vous n'avez encore jamais téléchargé de sauvegarde. Faites-le maintenant : si le téléphone est perdu ou si les données du navigateur sont effacées, tout serait perdu."),
      el('p', {}, `Dernière sauvegarde téléchargée : ${e.derniereExportation ? dateFr(e.derniereExportation) : 'jamais'}.`),
      el('p', {}, `Dernière copie interne : ${e.derniereCopieInterne ? dateFr(e.derniereCopieInterne) : 'aucune'}. ${e.nombreEnregistrements} enregistrements sur cet appareil.`),
      el('p', {}, st.utilise != null
        ? `Espace utilisé par l'application : ${mo(st.utilise)}${st.quota ? ` sur ${mo(st.quota)} disponibles${st.pourcentage != null ? ` (${String(st.pourcentage).replace('.', ',')} %)` : ''}` : ''}.`
        : "Espace utilisé : information non disponible sur ce navigateur."),
      el('button', {
        class: 'bouton', type: 'button',
        onclick: () => agir(async () => {
          const ok = await m14.demanderPersistance();
          notifier(ok ? 'Le navigateur protégera mieux vos données contre un effacement automatique.' : "Le navigateur n'a pas accordé cette protection. Les sauvegardes téléchargées restent indispensables.", ok ? 'succes' : 'avertissement');
        }),
      }, 'Protéger les données contre l\'effacement automatique'),
      el('p', { class: 'avertissement' }, "Attention : désinstaller l'application ou effacer les données du navigateur supprime les données enregistrées sur cet appareil. Seul le fichier téléchargé vous protège."),
    );
  }

  function sectionExport() {
    const mdp = el('input', { type: 'password', id: 'sv-mdp', autocomplete: 'new-password' });
    const mdp2 = el('input', { type: 'password', id: 'sv-mdp2', autocomplete: 'new-password' });
    return el(
      'section', { class: 'carte' },
      el('h2', {}, 'Télécharger une sauvegarde complète'),
      el('p', {}, "Le fichier contient tout : élèves, classes, matières, notes, résultats, archives et historique. Conservez-le ailleurs que sur ce téléphone (ordinateur, clé USB, e-mail à vous-même)."),
      el('div', { class: 'formulaire' },
        el('div', { class: 'champ' }, el('label', { for: 'sv-mdp' }, 'Mot de passe du fichier (facultatif, 6 caractères minimum)'), mdp),
        el('div', { class: 'champ' }, el('label', { for: 'sv-mdp2' }, 'Confirmer le mot de passe'), mdp2)),
      el('p', { class: 'avertissement' }, 'Si vous mettez un mot de passe, notez-le : sans lui, la sauvegarde est impossible à lire. Il ne peut pas être retrouvé.'),
      el('div', { class: 'actions' }, el('button', {
        class: 'bouton bouton-principal', type: 'button',
        onclick: () => agir(async () => {
          if (mdp.value !== mdp2.value) { notifier('Les deux mots de passe ne sont pas identiques.', 'erreur'); return; }
          const r = await m14.exporterSauvegarde({ motDePasse: mdp.value || undefined });
          notifier(`Sauvegarde téléchargée : ${r.nom} (${mo(r.taille)}${r.chiffre ? ', protégée par mot de passe' : ''}). Rangez-la en lieu sûr.`, 'succes');
          mdp.value = ''; mdp2.value = '';
          await charger(); rendre();
        }),
      }, 'Télécharger la sauvegarde')),
    );
  }

  function sectionEnvoi() {
    const tel = el('input', { type: 'tel', id: 'ev-tel', inputmode: 'tel', autocomplete: 'off', placeholder: 'ex. 224 620 00 00 00', value: s.contacts.whatsapp });
    const mail = el('input', { type: 'email', id: 'ev-mail', autocomplete: 'off', placeholder: 'nom@exemple.com', value: s.contacts.email });
    const mdp = el('input', { type: 'password', id: 'ev-mdp', autocomplete: 'new-password', placeholder: 'facultatif, 6 caractères minimum' });
    const telecharger = (f) => {
      const a = el('a', { href: URL.createObjectURL(new Blob([f.texte], { type: 'application/json' })), download: f.nom });
      document.body.append(a); a.click(); a.remove();
    };
    const memoriser = async () => { s.contacts = await m14.definirContactsEnvoi({ whatsapp: tel.value, email: mail.value }); tel.value = s.contacts.whatsapp; mail.value = s.contacts.email; };
    const consigne = (f, destination) => notifier(`Fichier « ${f.nom} » téléchargé. ${destination} Joignez-le (icône trombone 📎 ou « Importer ») puis envoyez.`, 'succes', 15000);
    const envoyer = (cible) => agir(async () => {
      if (cible === 'whatsapp' && !tel.value.trim()) { notifier('Saisissez d\'abord votre numéro WhatsApp.', 'erreur'); tel.focus(); return; }
      if (cible === 'email' && !mail.value.trim()) { notifier('Saisissez d\'abord votre adresse e-mail.', 'erreur'); mail.focus(); return; }
      await memoriser();
      const f = await m14.preparerEnvoi({ motDePasse: mdp.value || undefined });
      telecharger(f);
      const texte = `Sauvegarde GUINÉE ÉCOLE du ${new Date().toLocaleDateString('fr-FR')}${f.chiffre ? ' (protégée par mot de passe)' : ''}`;
      if (cible === 'whatsapp') {
        window.open(`https://wa.me/${s.contacts.whatsapp}?text=${encodeURIComponent(texte)}`, '_blank', 'noopener');
        consigne(f, 'WhatsApp s\'ouvre sur votre conversation.');
      } else if (cible === 'email') {
        window.location.href = `mailto:${encodeURIComponent(s.contacts.email)}?subject=${encodeURIComponent(texte)}&body=${encodeURIComponent('Sauvegarde en pièce jointe.')}`;
        consigne(f, 'Votre messagerie s\'ouvre avec votre adresse.');
      } else {
        window.open('https://drive.google.com/drive/my-drive', '_blank', 'noopener');
        consigne(f, 'Google Drive s\'ouvre : choisissez « Nouveau » puis « Importer un fichier ».');
      }
      mdp.value = '';
      await charger(); rendre();
    });
    const partager = () => agir(async () => {
      await memoriser();
      const f = await m14.preparerEnvoi({ motDePasse: mdp.value || undefined });
      const fichier = new File([f.texte], f.nom, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
        try { await navigator.share({ files: [fichier], title: 'Sauvegarde GUINÉE ÉCOLE' }); notifier('Sauvegarde partagée.', 'succes'); } catch (e) { if (e.name !== 'AbortError') throw e; }
      } else {
        telecharger(f);
        notifier('Ce téléphone ne permet pas le partage direct : le fichier a été téléchargé. Utilisez les boutons WhatsApp, e-mail ou Drive.', 'avertissement', 12000);
      }
      mdp.value = '';
      await charger(); rendre();
    });
    return el(
      'section', { class: 'carte' },
      el('h2', {}, 'Envoyer ma sauvegarde (WhatsApp, e-mail, Google Drive)'),
      el('p', {}, "Saisissez une fois votre numéro et votre e-mail : ils sont mémorisés. Un bouton prépare le fichier, l'enregistre sur ce téléphone et ouvre WhatsApp, votre messagerie ou Drive. Vous n'avez plus qu'à joindre le fichier et envoyer."),
      el('div', { class: 'formulaire' },
        el('div', { class: 'champ' }, el('label', { for: 'ev-tel' }, 'Votre numéro WhatsApp (avec l\'indicatif du pays)'), tel),
        el('div', { class: 'champ' }, el('label', { for: 'ev-mail' }, 'Votre adresse e-mail'), mail),
        el('div', { class: 'champ' }, el('label', { for: 'ev-mdp' }, 'Mot de passe du fichier (conseillé : il contient les noms et notes des élèves)'), mdp)),
      el('div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => envoyer('whatsapp') }, 'Envoyer par WhatsApp'),
        el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => envoyer('email') }, 'Envoyer par e-mail'),
        el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => envoyer('drive') }, 'Mettre sur Google Drive'),
        el('button', { class: 'bouton', type: 'button', onclick: partager }, 'Partager le fichier directement (pièce jointe automatique)')),
      el('p', { class: 'vide' }, "Une application installée ne peut pas joindre un fichier à votre place dans WhatsApp, l'e-mail ou Drive : c'est une règle de sécurité du téléphone. Le bouton « Partager directement » joint le fichier tout seul quand votre téléphone le permet."),
    );
  }

  function tableauComptages(apercu) {
    return el('table', { class: 'tableau' },
      el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'Dans le fichier'), el('th', {}, 'Sur cet appareil'))),
      el('tbody', {}, LIBELLES.map(([cle, nom]) => el('tr', {}, el('td', {}, nom), el('td', {}, String(apercu.comptagesFichier[cle] ?? 0)), el('td', {}, String(apercu.comptagesActuels[cle] ?? 0))))));
  }

  function sectionRestauration() {
    const zone = [];
    if (s.fichierTexte && s.besoinMotDePasse) {
      const mdp = el('input', { type: 'password', id: 'rs-mdp', autocomplete: 'off' });
      zone.push(
        el('p', { class: 'avertissement' }, `Le fichier « ${s.nomFichier} » est protégé par un mot de passe.`),
        el('div', { class: 'champ' }, el('label', { for: 'rs-mdp' }, 'Mot de passe de la sauvegarde'), mdp),
        el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => verifier(mdp.value)) }, 'Lire le fichier'),
      );
    }
    if (s.apercu) {
      const a = s.apercu;
      zone.push(
        el('div', { class: 'carte courant' },
          el('strong', {}, `Sauvegarde du ${dateFr(a.creeLe)}`),
          el('p', {}, a.etablissements.length ? `Établissements : ${a.etablissements.map((x) => x.nom).join(', ')}` : 'Aucun établissement'),
          tableauComptages(a),
          a.avertissements.map((t) => el('p', { class: 'avertissement' }, t)),
          el('div', { class: 'actions' }, el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(lancerRestauration) }, 'Restaurer (remplace toutes les données)'))),
      );
    }
    return el(
      'section', { class: 'carte' },
      el('h2', {}, 'Restaurer une sauvegarde'),
      el('p', {}, "Pour retrouver vos données après un changement de téléphone ou sur un autre appareil : installez l'application, puis choisissez ici votre fichier de sauvegarde."),
      el('ol', {},
        el('li', {}, "Si votre sauvegarde est dans WhatsApp, dans un e-mail ou sur Drive : ouvrez-la et enregistrez-la sur ce téléphone (« Télécharger » ou « Enregistrer »). Le fichier s'appelle « guinee-ecole-… .json »."),
        el('li', {}, 'Revenez ici et appuyez sur le bouton ci-dessous : la liste des fichiers du téléphone s\'ouvre (importer / uploader le fichier).'),
        el('li', {}, "Choisissez le fichier, saisissez son mot de passe s'il en a un, vérifiez l'aperçu, puis confirmez la restauration.")),
      el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(choisir) }, 'Importer un fichier de sauvegarde (choisir dans le téléphone)'),
      ...zone,
    );
  }

  function sectionCopies() {
    return el(
      'section', { class: 'carte' },
      el('h2', {}, 'Copies internes (dans cet appareil)'),
      el('p', {}, "L'application garde quelques copies automatiques pour annuler une fausse manœuvre. Elles disparaissent avec l'application : elles ne remplacent pas le fichier téléchargé."),
      el('div', { class: 'actions' }, el('button', { class: 'bouton', type: 'button', onclick: () => agir(async () => { await m14.creerSauvegardeManuelle(); notifier('Copie interne créée.', 'succes'); await charger(); rendre(); }) }, 'Créer une copie interne maintenant')),
      s.copies.length === 0
        ? el('p', { class: 'vide' }, 'Aucune copie interne pour le moment.')
        : el('ul', { class: 'liste-eleves' }, s.copies.map((c) => el('li', {},
          el('span', {}, `${dateFr(c.date)} — ${TYPES[c.type] || c.type} — ${c.total} enregistrements, ${mo(c.taille)} `),
          el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => restaurerCopie(c)) }, 'Restaurer cette copie')))),
    );
  }

  // ---------------------------------------------------------------- actions

  async function choisir() {
    const fichier = await choisirFichier({ accept: '.json,application/json' });
    if (!fichier) return;
    s.fichierTexte = await lireFichierTexte(fichier);
    s.nomFichier = fichier.name;
    s.apercu = null;
    s.besoinMotDePasse = false;
    await verifier();
  }

  async function verifier(motDePasse) {
    s.motDePasse = motDePasse;
    try {
      s.apercu = await m14.apercuRestauration({ texte: s.fichierTexte, motDePasse });
      s.besoinMotDePasse = false;
    } catch (e) {
      s.apercu = null;
      if (e.code === 'MOT_DE_PASSE_REQUIS') { s.besoinMotDePasse = true; rendre(); return; }
      s.besoinMotDePasse = e.code === 'MOT_DE_PASSE_INCORRECT';
      rendre();
      throw e;
    }
    rendre();
  }

  async function executer(promesse) {
    const r = await promesse;
    notifier(`Restauration terminée : ${r.comptages.eleves ?? 0} élèves, ${r.comptages.notes ?? 0} notes, ${r.comptages.archives ?? 0} archives. L'application va se recharger.`, 'succes');
    setTimeout(() => { if (typeof location !== 'undefined' && !window.__testSansRechargement) location.reload(); }, 1800);
  }

  async function lancerRestauration() {
    const oui = await confirmer({
      titre: 'Remplacer toutes les données ?',
      message: 'Toutes les données de cet appareil seront remplacées par celles de la sauvegarde. Une copie de sécurité interne sera créée juste avant. Voulez-vous continuer ?',
      libelleOui: 'Oui, restaurer', libelleNon: 'Annuler',
    });
    if (!oui) return;
    await executer(m14.restaurer({ texte: s.fichierTexte, motDePasse: s.motDePasse, confirme: true }));
  }

  async function restaurerCopie(copie) {
    const oui = await confirmer({
      titre: 'Restaurer cette copie interne ?',
      message: `Les données actuelles seront remplacées par la copie du ${dateFr(copie.date)} (${copie.total} enregistrements). Une copie de sécurité sera créée avant. Continuer ?`,
      libelleOui: 'Oui, restaurer', libelleNon: 'Annuler',
    });
    if (!oui) return;
    await executer(m14.restaurerCopieInterne({ id: copie.id, confirme: true }));
  }

  function rendre() {
    remplacer(conteneur, el('h1', {}, 'Sauvegarde et restauration'), sectionEtat(), sectionExport(), sectionEnvoi(), sectionRestauration(), sectionCopies());
  }

  await agir(async () => { await charger(); rendre(); });
}
