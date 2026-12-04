// views/m04-eleves.view.js — Écran « Élèves » : liste d'une classe, fiche, recherche, import et export Excel.
// N'appelle que l'API du module (m04), les API des modules 2 et 3 (lecture) et la façade du Module 1.

import {
  el, confirmer, notifier, afficherErreur, depuisException, choisirFichier, enregistrerFichier,
} from '../modules/m01-architecture.js';
import * as m04 from '../modules/m04-eleves.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { listerAnnees, anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';

/** Remplace le contenu de l'écran en ignorant les éléments vides (false, null) des affichages conditionnels. */
const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));

const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const dateFr = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

export async function vueEleves(conteneur) {
  let anneeId = null;
  let classeId = null;
  let edition = null; // élève en cours de modification
  let rapport = null; // aperçu d'import en attente de confirmation
  let fichierImport = null;
  let dossier = null;

  async function agir(fonction, messageSucces) {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M4'));
    }
    await afficher();
  }

  async function telecharger(fabrique) {
    try {
      await enregistrerFichier(await fabrique());
    } catch (e) {
      afficherErreur(depuisException(e, 'M4'));
    }
  }

  function formulaire() {
    const nom = el('input', { id: 'e-nom', type: 'text', required: true, value: edition?.nom ?? '' });
    const prenom = el('input', { id: 'e-prenom', type: 'text', value: edition?.prenom ?? '' });
    const matricule = el('input', { id: 'e-matricule', type: 'text', value: edition?.matricule ?? '' });
    const sexe = el('select', { id: 'e-sexe' }, [['', '—'], ['M', 'Masculin'], ['F', 'Féminin']].map(([v, l]) => el('option', { value: v, selected: (edition?.sexe ?? '') === v }, l)));
    const naissance = el('input', { id: 'e-naissance', type: 'date', value: edition?.dateNaissance ?? '' });
    const f = el(
      'form', { class: 'formulaire' },
      champ('Nom', nom, 'e-nom'), champ('Prénom', prenom, 'e-prenom'), champ('Matricule (facultatif)', matricule, 'e-matricule'),
      champ('Sexe', sexe, 'e-sexe'), champ('Date de naissance', naissance, 'e-naissance'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Ajouter l\'élève'),
        edition && el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, 'Annuler'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, prenom: prenom.value, matricule: matricule.value, sexe: sexe.value, dateNaissance: naissance.value };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m04.modifierEleve({ id, donnees }); edition = null; }, 'Fiche enregistrée.');
      } else {
        agir(() => m04.creerEleve({ ...donnees, classeId }), 'Élève ajouté.');
      }
    });
    return f;
  }

  function ligne(e, rang, total) {
    const actions = el(
      'td', {},
      el('button', { class: 'bouton', type: 'button', disabled: rang === 1, 'aria-label': `Monter ${e.nom}`, onclick: () => agir(() => m04.deplacerEleve({ id: e.id, position: rang - 1 })) }, '↑'),
      el('button', { class: 'bouton', type: 'button', disabled: rang === total, 'aria-label': `Descendre ${e.nom}`, onclick: () => agir(() => m04.deplacerEleve({ id: e.id, position: rang + 1 })) }, '↓'),
      el('button', { class: 'bouton', type: 'button', onclick: () => { edition = e; afficher(); } }, 'Modifier'),
      el('button', { class: 'bouton', type: 'button', onclick: async () => { try { dossier = await m04.dossierEleve({ eleveId: e.id }); } catch (err) { afficherErreur(depuisException(err, 'M4')); } await afficher(); } }, 'Dossier'),
      el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m04.archiverEleve({ id: e.id }), 'Élève archivé.') }, 'Archiver'),
      el('button', {
        class: 'bouton bouton-danger', type: 'button',
        onclick: async () => {
          const sur = await confirmer({
            titre: 'Supprimer cet élève ?', libelleOui: 'Supprimer', danger: true,
            message: `La fiche de ${e.prenom} ${e.nom} sera retirée des listes. Elle reste conservée dans la base (suppression logique).`,
          });
          if (!sur) return;
          try {
            await m04.supprimerEleve({ id: e.id });
            notifier('Élève supprimé.', 'succes');
          } catch (err) {
            if (err.code === 'ELEVE_AVEC_NOTES' && await confirmer({ titre: 'Cet élève a des notes', message: err.message, libelleOui: 'Supprimer quand même', danger: true })) {
              await m04.supprimerEleve({ id: e.id, confirme: true }).then(() => notifier('Élève supprimé.', 'succes'), (e2) => afficherErreur(depuisException(e2, 'M4')));
            } else if (err.code !== 'ELEVE_AVEC_NOTES') afficherErreur(depuisException(err, 'M4'));
          }
          await afficher();
        },
      }, 'Supprimer'),
    );
    return el('tr', {}, el('td', { class: 'num' }, rang), el('td', {}, e.matricule), el('td', {}, e.nom), el('td', {}, e.prenom), el('td', {}, e.sexe), el('td', {}, dateFr(e.dateNaissance)), actions);
  }

  function blocRapport() {
    if (!rapport) return null;
    return el(
      'div', { class: 'carte' },
      el('strong', {}, `${rapport.importes} élève${rapport.importes > 1 ? 's' : ''} prêt${rapport.importes > 1 ? 's' : ''} à être importé${rapport.importes > 1 ? 's' : ''}`),
      ` sur ${rapport.lignesLues} ligne${rapport.lignesLues > 1 ? 's' : ''} lue${rapport.lignesLues > 1 ? 's' : ''}.`,
      rapport.ignores.length > 0 && el(
        'div', {},
        el('p', { class: 'avertissement' }, `${rapport.ignores.length} ligne(s) ne seront PAS importées :`),
        el('table', { class: 'tableau' }, el('tbody', {}, rapport.ignores.map((i) => el('tr', {}, el('td', { class: 'num' }, `Ligne ${i.ligne}`), el('td', {}, i.nom), el('td', {}, i.raison))))),
      ),
      el(
        'div', { class: 'actions' },
        rapport.importes > 0 && el('button', {
          class: 'bouton bouton-principal', type: 'button',
          onclick: () => agir(async () => { const r = await m04.importerEleves({ classeId, fichier: fichierImport }); rapport = null; fichierImport = null; notifier(`${r.importes} élève(s) importé(s).`, 'succes'); }),
        }, 'Confirmer l\'import'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { rapport = null; fichierImport = null; afficher(); } }, 'Annuler'),
      ),
    );
  }

  function blocDossier() {
    if (!dossier) return null;
    const { eleve, classe, annee, historique, resultatsArchives } = dossier;
    return el(
      'div', { class: 'carte courant' },
      el('strong', {}, `${eleve.prenom} ${eleve.nom}`), ' ', el('span', { class: 'etiquette' }, eleve.statut === 'archive' ? 'Archivé' : 'Actif'),
      el('div', {}, `Matricule : ${eleve.matricule || '—'} · Sexe : ${eleve.sexe || '—'} · Né(e) le : ${dateFr(eleve.dateNaissance) || '—'}`),
      el('div', {}, `Classe : ${classe ? classe.nom : '—'} · Année : ${annee ? annee.libelle : '—'}`),
      el('div', {}, `${historique.length} modification(s) enregistrée(s) · ${resultatsArchives.length} résultat(s) archivé(s)`),
      el('div', { class: 'actions' }, el('button', { class: 'bouton', type: 'button', onclick: () => { dossier = null; afficher(); } }, 'Fermer')),
    );
  }

  function blocRecherche(classesParId) {
    const zone = el('div', {});
    const saisie = el('input', { id: 'e-recherche', type: 'search', placeholder: 'Nom, prénom ou matricule…' });
    saisie.addEventListener('input', async () => {
      try {
        const trouves = await m04.chercherEleves({ texte: saisie.value });
        zone.replaceChildren(trouves.length
          ? el('table', { class: 'tableau' }, el('tbody', {}, trouves.map((e) => el('tr', {}, el('td', {}, e.nom), el('td', {}, e.prenom), el('td', {}, e.matricule), el('td', {}, classesParId.get(e.classeId) || '—')))))
          : (saisie.value.trim() ? el('p', { class: 'vide' }, 'Aucun élève trouvé.') : ''));
      } catch (err) { afficherErreur(depuisException(err, 'M4')); }
    });
    return el('div', {}, champ('Rechercher un élève (toutes les classes)', saisie, 'e-recherche'), zone);
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) { remplacer(conteneur, el('h1', {}, 'Élèves'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »).")); return; }
    const annees = await listerAnnees({ etablissementId: etab.id });
    if (!annees.length) { remplacer(conteneur, el('h1', {}, 'Élèves'), el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe.")); return; }
    if (!anneeId || !annees.some((a) => a.id === anneeId)) anneeId = (await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE') ?? annees[0]).id;
    const classes = await listerClasses({ anneeId });
    if (!classeId || !classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;

    const choixAnnee = el('select', { id: 'e-annee', onchange: (ev) => { anneeId = ev.target.value; classeId = null; edition = null; rapport = null; afficher(); } },
      annees.map((a) => el('option', { value: a.id, selected: a.id === anneeId }, a.libelle)));
    const entete = [el('h1', {}, 'Élèves'), blocRecherche(new Map(classes.map((c) => [c.id, c.nom]))), champ('Année scolaire', choixAnnee, 'e-annee')];
    if (!classeId) {
      remplacer(conteneur, ...entete, el('p', { class: 'avertissement' }, "Cette année n'a pas encore de classe. Créez-en une (menu « Classes »)."));
      return;
    }
    const choixClasse = el('select', { id: 'e-classe', onchange: (ev) => { classeId = ev.target.value; edition = null; rapport = null; afficher(); } },
      classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    const eleves = await m04.listerEleves({ classeId });
    const choisir = async () => {
      const f = await choisirFichier({ accept: '.xlsx,.xls,.csv' });
      if (!f) return;
      try { rapport = await m04.importerEleves({ classeId, fichier: f, apercu: true }); fichierImport = f; } catch (e) { afficherErreur(depuisException(e, 'M4')); }
      await afficher();
    };
    remplacer(conteneur, 
      ...entete,
      champ('Classe', choixClasse, 'e-classe'),
      blocDossier(),
      el('p', {}, `${eleves.length} élève${eleves.length > 1 ? 's' : ''} dans cette classe.`),
      eleves.length
        ? el('div', { style: 'overflow-x:auto' }, el('table', { class: 'tableau' },
          el('thead', {}, el('tr', {}, ['N°', 'Matricule', 'Nom', 'Prénom', 'Sexe', 'Naissance', 'Actions'].map((t) => el('th', {}, t)))),
          el('tbody', {}, eleves.map((e, i) => ligne(e, i + 1, eleves.length)))))
        : el('p', { class: 'vide' }, 'Aucun élève. Ajoutez-en ou importez un fichier Excel.'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton', type: 'button', onclick: choisir }, 'Importer (Excel ou CSV)'),
        el('button', { class: 'bouton', type: 'button', onclick: () => telecharger(() => m04.exporterEleves({ classeId })) }, 'Exporter la liste (Excel)'),
        el('button', { class: 'bouton', type: 'button', onclick: () => telecharger(() => m04.modeleImportEleves()) }, 'Télécharger le modèle'),
        eleves.length > 1 && el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m04.trierElevesAlphabetiquement({ classeId }), 'Liste triée par ordre alphabétique.') }, 'Trier A → Z'),
      ),
      blocRapport(),
      el('h2', {}, edition ? `Modifier ${edition.prenom} ${edition.nom}` : 'Nouvel élève'),
      formulaire(),
    );
  }

  await afficher();
}
