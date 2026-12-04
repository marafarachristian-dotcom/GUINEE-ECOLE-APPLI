// views/m03-annees-classes.view.js — Écrans « Années scolaires » et « Classes ».
// N'appelle que l'API du module (m03), l'API du module 2 et la façade du Module 1.

import { el, confirmer, choisir, notifier, afficherErreur, depuisException, MODE_ETABLISSEMENT } from '../modules/m01-architecture.js';
import * as m03 from '../modules/m03-annees-classes.js';
import { etablissementCourant, listerUtilisateurs } from '../modules/m02-etablissements.js';
import { NIVEAUX, CLES_NIVEAU, niveauDeClasse, decouperNomClasse } from '../core/niveaux.js';

/** « Notes sur 10 · admis à partir de 5/10 · 3 trimestres » : ce que le niveau règle tout seul. */
const resumeNiveau = (cle) => {
  const n = NIVEAUX[cle];
  if (!n) return '';
  return `Notes sur ${n.maximum} · moyenne d'admission ${n.moyenneAdmission}/${n.maximum} · ${n.nombrePeriodes} ${n.modelePeriodes}`;
};

/** Remplace le contenu de l'écran en ignorant les éléments vides (false, null) des affichages conditionnels. */
const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));

const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);

/** Renvoie null (sans erreur) quand le code d'erreur indique simplement « pas encore choisi ». */
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });

function messageSansEtablissement(conteneur, titre) {
  remplacer(conteneur, 
    el('h1', {}, titre),
    el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."),
  );
}

function agirAvec(afficher) {
  return async (fonction, messageSucces) => {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M3'));
    }
    await afficher();
  };
}

/**
 * Suppression d'une classe ou d'une année avec avertissement : on conseille de SAUVEGARDER ou d'ARCHIVER d'abord,
 * mais « Supprimer quand même » efface tout, définitivement, comme si rien n'avait jamais été enregistré.
 * appeler(confirme) : fonction du module (m03.supprimerClasse ou m03.supprimerAnnee). Renvoie true si la suppression a eu lieu.
 */
async function supprimerAvecAvertissement({ titre, motConfirmation, appeler, succes }) {
  try {
    await appeler(false);
    return true; // (ne se produit pas : la première demande exige toujours une confirmation)
  } catch (e) {
    if (e.code !== motConfirmation) { afficherErreur(depuisException(e, 'M3')); return false; }
    const contenu = e.details?.contenu;
    const choix = await choisir({
      titre,
      message: contenu ? 'Avant de continuer : pensez à sauvegarder vos données ou à archiver les bulletins. Cette suppression efface définitivement :' : e.message.charAt(0).toUpperCase() + e.message.slice(1),
      lignes: contenu ?? [],
      choix: [
        { valeur: 'sauvegarder', libelle: '💾 Sauvegarder d\u2019abord', style: 'principal', defaut: true },
        { valeur: 'archiver', libelle: '🗂 Archiver d\u2019abord (bulletins)', style: 'principal' },
        { valeur: 'supprimer', libelle: '🗑 Supprimer quand même — irréversible', style: 'danger' },
        { valeur: null, libelle: 'Annuler : garder les données' },
      ],
    });
    if (choix === 'sauvegarder') { location.hash = '#/sauvegarde'; return false; }
    if (choix === 'archiver') { location.hash = '#/archives'; return false; }
    if (choix !== 'supprimer') return false;
    try {
      await appeler(true);
      notifier(succes, 'succes');
      return true;
    } catch (e2) {
      afficherErreur(depuisException(e2, 'M3'));
      return false;
    }
  }
}

// ------------------------------------------------------------------ Années scolaires

export async function vueAnnees(conteneur) {
  let edition = null;
  const agir = agirAvec(() => afficher());

  function formulaire() {
    const libelle = el('input', { id: 'a-libelle', type: 'text', required: true, placeholder: '2026-2027', value: edition?.libelle ?? '' });
    const debut = el('input', { id: 'a-debut', type: 'date', value: edition?.dateDebut ?? '' });
    const fin = el('input', { id: 'a-fin', type: 'date', value: edition?.dateFin ?? '' });
    const f = el(
      'form', { class: 'formulaire' },
      champ('Année scolaire (ex. 2026-2027)', libelle, 'a-libelle'),
      champ('Date de début (facultatif)', debut, 'a-debut'),
      champ('Date de fin (facultatif)', fin, 'a-fin'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Créer l\'année'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, edition ? 'Annuler les modifications' : 'Annuler / vider le formulaire'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { libelle: libelle.value, dateDebut: debut.value, dateFin: fin.value };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m03.modifierAnnee({ id, donnees }); edition = null; }, 'Année enregistrée.');
      } else {
        agir(() => m03.creerAnnee(donnees), 'Année créée.');
      }
    });
    return f;
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return messageSansEtablissement(conteneur, 'Années scolaires');
    const [annees, courante] = await Promise.all([
      m03.listerAnnees({ etablissementId: etab.id }),
      ouNull(m03.anneeCourante(), 'ANNEE_NON_CHOISIE'),
    ]);
    const cartes = annees.map((a) =>
      el(
        'div', { class: `carte${a.id === courante?.id ? ' courant' : ''}` },
        el('strong', {}, a.libelle), ' ', a.id === courante?.id && el('span', { class: 'etiquette' }, 'Année en cours'),
        a.dateDebut && a.dateFin && el('div', {}, `Du ${a.dateDebut} au ${a.dateFin}`),
        el(
          'div', { class: 'actions' },
          a.id !== courante?.id && el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => m03.choisirAnnee({ id: a.id })) }, 'Travailler dans cette année'),
          el('button', { class: 'bouton', type: 'button', onclick: () => { edition = a; afficher(); } }, 'Modifier'),
          el('button', {
            class: 'bouton bouton-danger', type: 'button',
            onclick: async () => {
              const ok = await confirmer({
                titre: 'Archiver cette année ?',
                message: `L'année « ${a.libelle} » et toutes ses classes seront archivées. Les élèves, les résultats et les archives sont conservés.`,
                libelleOui: 'Archiver', danger: true,
              });
              if (ok) agir(() => m03.archiverAnnee({ id: a.id }), 'Année archivée.');
            },
          }, 'Archiver'),
          el('button', {
            class: 'bouton bouton-danger', type: 'button',
            onclick: async () => {
              await supprimerAvecAvertissement({
                titre: `Supprimer l'année « ${a.libelle} » ?`, motConfirmation: 'ANNEE_A_CONFIRMER',
                appeler: (confirme) => m03.supprimerAnnee({ id: a.id, confirme }), succes: 'Année supprimée.',
              });
              await afficher();
            },
          }, 'Supprimer l\'année'),
        ),
      ),
    );
    remplacer(conteneur, 
      el('h1', {}, 'Années scolaires'),
      !annees.length && el('p', { class: 'avertissement' }, 'Aucune année scolaire. Créez la première ci-dessous.'),
      ...cartes,
      el('h2', {}, edition ? `Modifier « ${edition.libelle} »` : 'Nouvelle année scolaire'),
      formulaire(),
    );
  }

  await afficher();
}

// ------------------------------------------------------------------ Classes

export async function vueClasses(conteneur) {
  let edition = null;
  let anneeChoisie = null;
  const agir = agirAvec(() => afficher());

  function formulaire(anneeId) {
    const niveauActuel = edition ? niveauDeClasse(edition) : null;
    const decoupe = edition && niveauActuel ? decouperNomClasse(edition.nom, niveauActuel) : { degre: null, section: '' };
    const ancienNom = edition && !decoupe.degre ? edition.nom : null; // ancienne classe dont le nom n'est pas dans la liste

    const niveau = el('select', { id: 'c-niveau', required: true },
      el('option', { value: '', selected: !niveauActuel }, '— Choisissez le niveau —'),
      CLES_NIVEAU.map((k) => el('option', { value: k, selected: k === niveauActuel }, NIVEAUX[k].libelle)));
    const degre = el('select', { id: 'c-degre', required: true });
    const section = el('input', { id: 'c-section', type: 'text', maxlength: '20', placeholder: 'Ex. A, B, SM (facultatif)', value: decoupe.section });
    const nomLibre = el('input', { id: 'c-nom-libre', type: 'text', maxlength: '40', placeholder: 'Ex. CE1-A, 7ème année B, 2nde Scientifique 2', value: ancienNom ?? '' });
    const champSection = champ('3. Section ou lettre (facultatif)', section, 'c-section');
    const champNomLibre = champ('Nom de la classe (à saisir vous-même)', nomLibre, 'c-nom-libre');
    const infoSection = el('p', { class: 'vide' }, 'Plusieurs classes du même niveau ? Écrivez la lettre ou le numéro : « CE1 » + « A » donne « CE1 A », « CE1 » + « B » donne « CE1 B ». Si le nom voulu n\'est pas dans la liste, choisissez « Autre : saisir moi-même le nom ».');
    const majAutre = () => {
      const libre = degre.value === '__autre__';
      champNomLibre.hidden = !libre;
      nomLibre.required = libre;
      champSection.hidden = libre;
      infoSection.hidden = libre;
    };
    const info = el('p', { class: 'etiquette', role: 'status' });
    const seuil = el('input', { id: 'c-seuil', type: 'number', step: 'any', min: '0', value: edition?.seuilReussite ?? '' });
    const demo = el('input', { id: 'c-demo', type: 'checkbox' });

    const majListe = (garder) => {
      const k = niveau.value;
      const options = [el('option', { value: '', selected: !garder }, k ? '— Choisissez la classe —' : "— Choisissez d'abord le niveau —")];
      for (const c of NIVEAUX[k]?.classes ?? []) options.push(el('option', { value: c, selected: c === garder }, c));
      if (k) options.push(el('option', { value: '__autre__', selected: garder === '__autre__' }, 'Autre : saisir moi-même le nom…'));
      degre.replaceChildren(...options);
      degre.disabled = !k;
      majAutre();
      info.textContent = k ? `Réglé automatiquement : ${resumeNiveau(k)}.` : '';
    };
    niveau.addEventListener('change', () => majListe(null));
    degre.addEventListener('change', () => { majAutre(); if (degre.value === '__autre__') nomLibre.focus(); });
    majListe(ancienNom && !decoupe.degre ? '__autre__' : decoupe.degre);

    const f = el(
      'form', { class: 'formulaire' },
      champ('1. Niveau', niveau, 'c-niveau'),
      champ('2. Classe', degre, 'c-degre'),
      info,
      champSection,
      champNomLibre,
      infoSection,
      el('p', { class: 'vide' }, 'Le barème (sur 10 ou sur 20), la moyenne d\'admission et les périodes (trimestres ou semestres) se règlent tout seuls : vous n\'avez rien à configurer dans « Évaluations et barèmes ».'),
      el('details', {}, el('summary', {}, 'Réglage avancé (facultatif)'),
        champ('Note minimale pour être admis', seuil, 'c-seuil'),
        el('p', { class: 'vide' }, 'Laissez vide : l\'application prend la moitié de la note maximale (5 sur 10 au primaire, 10 sur 20 au collège et au lycée).')),
      !edition && el('label', { class: 'case' }, demo, ' Classe de démonstration (pour essayer : à la fin vous pourrez la conserver ou tout supprimer)'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Créer la classe'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, edition ? 'Annuler les modifications' : 'Annuler / vider le formulaire'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const seuilReussite = seuil.value === '' ? null : Number(seuil.value);
      const donnees = degre.value === '__autre__'
        ? { niveau: niveau.value, nom: nomLibre.value.replace(/\s+/g, ' ').trim(), seuilReussite }
        : { niveau: niveau.value, degre: degre.value, section: section.value, seuilReussite };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m03.modifierClasse({ id, donnees }); edition = null; }, 'Classe enregistrée. Les réglages du niveau sont appliqués automatiquement.');
      } else {
        agir(() => m03.creerClasse({ ...donnees, anneeId, demonstration: demo.checked }), 'Classe créée. Les réglages du niveau sont appliqués automatiquement.');
      }
    });
    return f;
  }

  async function blocEnseignants(classe, etab) {
    const [affectes, tous] = await Promise.all([
      m03.listerEnseignants({ classeId: classe.id }),
      listerUtilisateurs({ etablissementId: etab.id }),
    ]);
    const ids = new Set(affectes.map((u) => u.id));
    const possibles = tous.filter((u) => !ids.has(u.id) && (u.role === 'enseignant' || u.role === 'admin'));
    const choix = el('select', { 'aria-label': 'Enseignant à affecter' }, possibles.map((u) => el('option', { value: u.id }, u.nom)));
    return el(
      'div', {},
      el('div', {}, 'Enseignants : ', affectes.length ? '' : el('em', {}, 'aucun')),
      ...affectes.map((u) => el('span', { class: 'etiquette' }, u.nom, ' ',
        el('button', { class: 'bouton', type: 'button', 'aria-label': `Retirer ${u.nom}`, onclick: () => agir(() => m03.retirerEnseignant({ classeId: classe.id, utilisateurId: u.id })) }, '✕'))),
      possibles.length > 0 && el('div', { class: 'actions' }, choix,
        el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m03.affecterEnseignant({ classeId: classe.id, utilisateurId: choix.value }), 'Enseignant affecté.') }, 'Affecter')),
    );
  }

  /** Fin d'une démonstration : « Enregistrer » garde la classe, « Ne pas enregistrer » efface tout. */
  function boutonsDemonstration(classe) {
    return el(
      'div', { class: 'actions' },
      el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => m03.conserverClasse({ id: classe.id }), 'Classe enregistrée : elle est conservée.') }, 'Enregistrer cette classe'),
      el('button', {
        class: 'bouton bouton-danger', type: 'button',
        onclick: async () => {
          try { await m03.supprimerClasseDemonstration({ id: classe.id }); } catch (e) {
            if (e.code !== 'CLASSE_DEMO_A_CONFIRMER') { afficherErreur(depuisException(e, 'M3')); return; }
            if (!(await confirmer({ titre: 'Ne pas enregistrer : tout supprimer ?', message: e.message, libelleOui: 'Tout supprimer', danger: true }))) return;
            await agir(() => m03.supprimerClasseDemonstration({ id: classe.id, confirme: true }), 'Classe de démonstration supprimée.');
            return;
          }
          await afficher();
        },
      }, 'Ne pas enregistrer (tout supprimer)'),
    );
  }

  async function carte(classe, etab) {
    const effectif = await m03.effectifClasse({ classeId: classe.id });
    return el(
      'div', { class: 'carte' },
      el('strong', {}, classe.nom), ' ', niveauDeClasse(classe) && el('span', { class: 'etiquette' }, NIVEAUX[niveauDeClasse(classe)].libelle), ' ', classe.demonstration && el('span', { class: 'etiquette' }, 'Démonstration'),
      el('div', {}, `${effectif} élève${effectif > 1 ? 's' : ''}`, classe.seuilReussite != null && ` · seuil de réussite : ${classe.seuilReussite}`),
      niveauDeClasse(classe) && el('div', { class: 'vide' }, resumeNiveau(niveauDeClasse(classe))),
      etab.mode === MODE_ETABLISSEMENT.ETABLISSEMENT && (await blocEnseignants(classe, etab)),
      classe.demonstration && boutonsDemonstration(classe),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = classe; afficher(); } }, 'Modifier'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            const lancer = async (confirme) => m03.archiverClasse({ id: classe.id, confirme });
            try {
              await lancer(false);
              notifier('Classe archivée.', 'succes');
            } catch (e) {
              if (e.code !== 'CLASSE_NON_VIDE') afficherErreur(depuisException(e, 'M3'));
              else if (await confirmer({ titre: 'Archiver une classe non vide ?', message: e.message, libelleOui: 'Archiver quand même', danger: true })) {
                await agir(() => lancer(true), 'Classe archivée.');
                return;
              }
            }
            await afficher();
          },
        }, 'Archiver'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            await supprimerAvecAvertissement({
              titre: `Supprimer la classe « ${classe.nom} » ?`, motConfirmation: 'CLASSE_A_CONFIRMER',
              appeler: (confirme) => m03.supprimerClasse({ id: classe.id, confirme }), succes: 'Classe supprimée : plus aucune donnée enregistrée.',
            });
            await afficher();
          },
        }, 'Supprimer la classe'),
      ),
    );
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return messageSansEtablissement(conteneur, 'Classes');
    const annees = await m03.listerAnnees({ etablissementId: etab.id });
    if (!annees.length) {
      remplacer(conteneur, el('h1', {}, 'Classes'), el('p', { class: 'avertissement' }, 'Créez d\'abord une année scolaire (menu « Années scolaires »).'));
      return;
    }
    const courante = await ouNull(m03.anneeCourante(), 'ANNEE_NON_CHOISIE');
    if (!anneeChoisie || !annees.some((a) => a.id === anneeChoisie)) anneeChoisie = (courante ?? annees[0]).id;
    const selecteur = el('select', { id: 'c-annee', onchange: (ev) => { anneeChoisie = ev.target.value; edition = null; afficher(); } },
      annees.map((a) => el('option', { value: a.id, selected: a.id === anneeChoisie }, a.libelle)));
    const classes = await m03.listerClasses({ anneeId: anneeChoisie });
    const cartes = await Promise.all(classes.map((c) => carte(c, etab)));
    remplacer(conteneur, 
      el('h1', {}, 'Classes'),
      champ('Année scolaire', selecteur, 'c-annee'),
      !classes.length && el('p', { class: 'vide' }, 'Aucune classe dans cette année. Créez-en une ci-dessous.'),
      ...cartes,
      el('h2', {}, edition ? `Modifier « ${edition.nom} »` : 'Nouvelle classe'),
      formulaire(anneeChoisie),
    );
  }

  await afficher();
}
