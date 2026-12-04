// views/m02-etablissements.view.js — Écran « Établissements » (et comptes en mode établissement).
// N'appelle que l'API du module (m02-etablissements.js) et la façade du Module 1.

import {
  el, confirmer, notifier, afficherErreur, depuisException, choisirFichier, reduireImage, MODE_ETABLISSEMENT, ROLES,
} from '../modules/m01-architecture.js';
import * as m02 from '../modules/m02-etablissements.js';

const LIBELLE_MODE = { individuel: 'Enseignant individuel', etablissement: 'Établissement' };
const LIBELLE_TYPE_ECOLE = { primaire: 'École primaire', college: 'Collège', lycee: 'Lycée' };
const LIBELLE_ROLE = { admin: 'Administrateur', enseignant: 'Enseignant', lecteur: 'Lecteur' };

const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);

export async function vueEtablissements(conteneur) {
  let edition = null; // établissement en cours de modification (ou null = création)

  async function agir(fonction, messageSucces) {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M2'));
    }
    await afficher();
  }

  function formulaireEtablissement() {
    let logo = edition ? edition.logo : null;
    const nom = el('input', { id: 'f-nom', type: 'text', required: true, value: edition?.nom ?? '' });
    const adresse = el('input', { id: 'f-adresse', type: 'text', value: edition?.adresse ?? '' });
    const directeur = el('input', { id: 'f-directeur', type: 'text', value: edition?.directeur ?? '' });
    const mode = el(
      'select', { id: 'f-mode' },
      Object.values(MODE_ETABLISSEMENT).map((m) => el('option', { value: m, selected: (edition?.mode ?? 'individuel') === m }, LIBELLE_MODE[m])),
    );
    const admin = el('input', { id: 'f-admin', type: 'text' });
    const blocAdmin = champ('Nom de l\'administrateur (premier compte)', admin, 'f-admin');
    const apercu = el('img', { class: 'logo-apercu', alt: 'Logo de l\'école : touchez pour le changer', hidden: !logo, style: 'cursor:pointer;max-width:120px;max-height:120px' });
    if (logo) apercu.src = URL.createObjectURL(logo);
    const majAdmin = () => { blocAdmin.hidden = edition || mode.value !== 'etablissement'; };
    mode.addEventListener('change', majAdmin);
    majAdmin();

    // Toucher le logo (ou le bouton) ouvre la galerie / les fichiers du téléphone pour choisir l'image.
    const boutonLogo = el('button', { class: 'bouton', type: 'button', onclick: () => agirLogo() }, logo ? 'Changer le logo' : '📷 Choisir un logo dans le téléphone');
    apercu.addEventListener('click', () => agirLogo());
    const aideLogo = el('p', { class: 'vide' }, 'Le logo est gardé sur cet appareil et imprimé en haut de chaque bulletin, même sans connexion Internet.');
    function agirLogo(parFichiers = false) {
      // Par défaut : galerie / photos. En cas de « autorisations refusées » (Android), le bouton « Parcourir les fichiers » ouvre le sélecteur de fichiers, qui n'exige pas l'accès aux photos.
      return choisirFichier({ accept: parFichiers ? '' : 'image/*' }).then(async (f) => {
        if (!f) return;
        if (!String(f.type).startsWith('image/')) { notifier('Choisissez une image (photo ou fichier PNG, JPG).', 'avertissement'); return; }
        logo = await reduireImage(f);
        if (apercu.src) URL.revokeObjectURL(apercu.src);
        apercu.src = URL.createObjectURL(logo);
        apercu.hidden = false;
        boutonLogo.textContent = 'Changer le logo';
        if (edition) {
          // Établissement déjà créé : le logo est enregistré tout de suite, sans devoir valider tout le formulaire.
          try { await m02.modifierEtablissement({ id: edition.id, donnees: { logo } }); notifier('Logo enregistré. Il apparaîtra sur les bulletins.', 'succes'); } catch (e) { afficherErreur(depuisException(e, 'M2')); }
        } else notifier('Logo choisi. Il sera enregistré avec l\'établissement.', 'succes');
      });
    }

    const formulaire = el(
      'form', { class: 'formulaire' },
      champ('Nom de l\'établissement', nom, 'f-nom'),
      champ('Adresse', adresse, 'f-adresse'),
      champ('Directeur / enseignant responsable', directeur, 'f-directeur'),
      el('p', { class: 'vide' }, 'Le niveau (primaire, collège ou lycée) se choisit dans chaque classe, menu « Classes » : le barème sur 10 ou sur 20 et les trimestres ou semestres se règlent alors tout seuls.'),
      champ('Mode d\'utilisation', mode, 'f-mode'),
      blocAdmin,
      el('div', { class: 'champ' }, el('label', {}, 'Logo (pour les bulletins)'), apercu, boutonLogo,
        el('button', { class: 'bouton', type: 'button', onclick: () => agirLogo(true) }, '📁 Parcourir les fichiers du téléphone'),
        el('p', { class: 'vide' }, "Si le message « autorisations refusées » apparaît : utilisez « Parcourir les fichiers », ou autorisez l'accès aux photos (Paramètres du téléphone → Applications → Chrome ou GUINÉE ÉCOLE → Autorisations → Photos et vidéos → Autoriser)."),
        aideLogo),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Créer l\'établissement'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, edition ? 'Annuler les modifications' : 'Annuler / tout effacer du formulaire'),
      ),
    );
    formulaire.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, adresse: adresse.value, directeur: directeur.value, mode: mode.value, logo };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m02.modifierEtablissement({ id, donnees }); edition = null; }, 'Établissement enregistré.');
      } else {
        if (mode.value === 'etablissement') donnees.administrateur = admin.value;
        agir(() => m02.creerEtablissement(donnees), 'Établissement créé.');
      }
    });
    return formulaire;
  }

  function carteEtablissement(e, courantId) {
    const estCourant = e.id === courantId;
    return el(
      'div', { class: `carte${estCourant ? ' courant' : ''}` },
      el('strong', {}, e.nom), ' ', el('span', { class: 'etiquette' }, LIBELLE_MODE[e.mode] || e.mode),
      e.typeEcole && el('span', { class: 'etiquette' }, ` ${LIBELLE_TYPE_ECOLE[e.typeEcole] || e.typeEcole}`),
      estCourant && el('span', { class: 'etiquette' }, ' En cours'),
      (e.adresse || e.directeur) && el('div', {}, [e.adresse, e.directeur].filter(Boolean).join(' · ')),
      el(
        'div', { class: 'actions' },
        !estCourant && el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => m02.choisirEtablissement({ id: e.id })) }, 'Travailler dans cet établissement'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = e; afficher(); } }, 'Modifier'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            const ok = await confirmer({
              titre: 'Archiver cet établissement ?',
              message: `« ${e.nom} » ne sera plus proposé dans les listes. Ses données et ses archives sont conservées.`,
              libelleOui: 'Archiver', danger: true,
            });
            if (ok) agir(() => m02.archiverEtablissement({ id: e.id }), 'Établissement archivé.');
          },
        }, 'Archiver'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            try { await m02.supprimerEtablissement({ id: e.id }); } catch (err) {
              if (err.code !== 'ETABLISSEMENT_A_CONFIRMER') { afficherErreur(depuisException(err, 'M2')); return; }
              const ok = await confirmer({ titre: 'Supprimer cet établissement ?', message: `${err.message}\n\nVoulez-vous continuer et tout supprimer, ou garder l'établissement ?`, libelleOui: 'Oui, tout supprimer', danger: true });
              if (ok) await agir(() => m02.supprimerEtablissement({ id: e.id, confirme: true }), 'Établissement supprimé.');
              return;
            }
            await afficher();
          },
        }, 'Supprimer'),
      ),
    );
  }

  async function sectionComptes(courant) {
    const [comptes, actuel] = await Promise.all([
      m02.listerUtilisateurs({ etablissementId: courant.id, inclureInactifs: true }),
      m02.utilisateurCourant(),
    ]);
    const nom = el('input', { id: 'c-nom', type: 'text', required: true });
    const role = el('select', { id: 'c-role' }, Object.values(ROLES).map((r) => el('option', { value: r }, LIBELLE_ROLE[r])));
    const ajout = el(
      'form', { class: 'formulaire' },
      champ('Nom du nouvel utilisateur', nom, 'c-nom'), champ('Rôle', role, 'c-role'),
      el('div', { class: 'actions' }, el('button', { class: 'bouton bouton-principal', type: 'submit' }, 'Ajouter le compte')),
    );
    ajout.addEventListener('submit', (ev) => {
      ev.preventDefault();
      agir(() => m02.creerUtilisateur({ etablissementId: courant.id, nom: nom.value, role: role.value }), 'Compte créé.');
    });
    const lignes = comptes.map((u) =>
      el(
        'tr', {},
        el('td', {}, u.nom, u.id === actuel?.id && el('span', { class: 'etiquette' }, ' Vous')),
        el('td', {}, LIBELLE_ROLE[u.role]),
        el('td', {}, u.actif === false ? 'Désactivé' : 'Actif'),
        el(
          'td', {},
          u.actif !== false && u.id !== actuel?.id && el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m02.choisirUtilisateur({ id: u.id }), `Vous travaillez en tant que ${u.nom}.`) }, 'Travailler en tant que'),
          ' ',
          el('button', {
            class: 'bouton', type: 'button',
            onclick: () => agir(() => m02.modifierUtilisateur({ id: u.id, donnees: { actif: u.actif === false } })),
          }, u.actif === false ? 'Réactiver' : 'Désactiver'),
        ),
      ),
    );
    return el(
      'section', {},
      el('h2', {}, `Comptes de « ${courant.nom} »`),
      !actuel && comptes.length > 0 && el('p', { class: 'avertissement' }, 'Choisissez le compte avec lequel vous travaillez : sans compte choisi, les modifications sont refusées.'),
      el('table', { class: 'tableau' }, el('thead', {}, el('tr', {}, ['Nom', 'Rôle', 'État', 'Actions'].map((t) => el('th', {}, t)))), el('tbody', {}, lignes)),
      el('h2', {}, 'Ajouter un compte'),
      ajout,
    );
  }

  async function afficher() {
    const [liste, courant] = await Promise.all([
      m02.listerEtablissements(),
      m02.etablissementCourant().catch((e) => { if (e.code === 'ETABLISSEMENT_NON_CHOISI') return null; throw e; }),
    ]);
    const morceaux = [
      el('h1', {}, 'Établissements'),
      !courant && el('p', { class: 'avertissement' }, liste.length ? 'Choisissez l\'établissement dans lequel vous travaillez.' : 'Commencez par créer votre établissement (ou votre espace d\'enseignant individuel).'),
      ...liste.map((e) => carteEtablissement(e, courant?.id)),
      el('h2', {}, edition ? `Modifier « ${edition.nom} »` : 'Nouvel établissement'),
      formulaireEtablissement(),
    ];
    if (courant && courant.mode === MODE_ETABLISSEMENT.ETABLISSEMENT) morceaux.push(await sectionComptes(courant));
    conteneur.replaceChildren(...morceaux.filter(Boolean));
  }

  await afficher();
}
