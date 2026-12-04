// views/m05-matieres-baremes.view.js — Écrans « Matières » et « Barèmes ».
// N'appelle que l'API du module (m05), les API des modules 2 et 3 (lecture) et la façade du Module 1.

import { el, confirmer, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m05 from '../modules/m05-matieres-baremes.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';

/** Remplace le contenu de l'écran : aplatit les listes d'éléments et ignore les éléments vides (false, null) des affichages conditionnels. */
const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));

const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const libelleBareme = (b) => (b ? `${b.nom} (maximum ${m05.formaterNombre(b.maximum)})` : 'Aucun barème');
const SOURCES = { matiere_classe: 'barème propre à la matière dans la classe', matiere: 'barème de la matière', classe: 'barème par défaut de la classe' };

function messageSansEtablissement(conteneur, titre) {
  remplacer(
    conteneur,
    el('h1', {}, titre),
    el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."),
  );
}

function optionsBaremes(baremes, selectionId, vide) {
  return [
    vide !== undefined && el('option', { value: '', selected: !selectionId }, vide),
    ...baremes.map((b) => el('option', { value: b.id, selected: b.id === selectionId }, libelleBareme(b))),
  ];
}

/**
 * Exécute appel(confirme). Si le module répond par un avertissement (niveau « avertissement »), demande la
 * confirmation de l'utilisateur puis rappelle avec confirme = true. Toute autre erreur remonte.
 */
async function avecConfirmation(appel, { titre, libelleOui = 'Confirmer', danger = false }) {
  try {
    await appel(false);
  } catch (e) {
    if (e.niveau !== 'avertissement' || e.code === 'BAREME_VERROUILLE') throw e;
    const ok = await confirmer({ titre, message: e.message, libelleOui, danger });
    if (ok) await appel(true);
  }
}

// ------------------------------------------------------------------ Écran « Matières »

export async function vueMatieres(conteneur) {
  let classeId = null;
  let edition = null; // matière en cours de modification

  async function agir(fonction, messageSucces) {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M5'));
    }
    await afficher();
  }

  function formulaireMatiere(baremes) {
    const nom = el('input', { id: 'm-nom', type: 'text', required: true, placeholder: 'Mathématiques', value: edition?.nom ?? '' });
    const coef = el('input', { id: 'm-coef', type: 'text', inputmode: 'decimal', placeholder: '1 si vous laissez vide', value: edition?.coefficientDefaut ?? '' });
    const bareme = el('select', { id: 'm-bareme' }, optionsBaremes(baremes, edition?.baremeId, 'Barème de la classe'));
    const f = el(
      'form', { class: 'formulaire' },
      champ('Nom de la matière', nom, 'm-nom'),
      champ('Coefficient (si vous ne mettez rien : 1)', coef, 'm-coef'),
      champ('Barème de la matière (facultatif)', bareme, 'm-bareme'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Ajouter une matière'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, edition ? 'Annuler les modifications' : 'Annuler / vider le formulaire'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, coefficientDefaut: coef.value, baremeId: bareme.value || null };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m05.modifierMatiere({ id, donnees }); edition = null; }, 'Matière enregistrée.');
      } else {
        agir(() => m05.creerMatiere(donnees), 'Matière ajoutée.');
      }
    });
    return f;
  }

  function carteMatiere(m, baremes) {
    const bareme = baremes.find((b) => b.id === m.baremeId);
    return el(
      'div', { class: 'carte' },
      el('strong', {}, m.nom),
      el('div', {}, m.coefficientDefaut ? `Coefficient proposé : ${m05.formaterNombre(m.coefficientDefaut)}` : 'Aucun coefficient proposé', ' · ', bareme ? libelleBareme(bareme) : 'Barème de la classe'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton', type: 'button', onclick: () => { edition = m; afficher(); } }, 'Modifier'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            const ok = await confirmer({
              titre: 'Supprimer cette matière ?',
              message: `La matière « ${m.nom} » sera retirée de toutes les classes. Les notes déjà saisies et les archives de résultats sont conservées.`,
              libelleOui: 'Supprimer', danger: true,
            });
            if (!ok) return;
            agir(() => avecConfirmation((confirme) => m05.supprimerMatiere({ id: m.id, confirme }), { titre: 'Cette matière a des notes', libelleOui: 'Supprimer quand même', danger: true }), 'Matière supprimée.');
          },
        }, 'Supprimer'),
      ),
    );
  }

  async function changerBaremeLigne(ligne, baremeId) {
    try {
      await m05.changerBaremeMatiere({ classeId, matiereId: ligne.matiereId, baremeId: baremeId || null });
    } catch (e) {
      if (e.code !== 'BAREME_VERROUILLE' || !baremeId) throw e;
      // La matière a des notes : on propose la conversion proportionnelle (elle conserve les notes d'origine).
      await avecConfirmation(
        (confirme) => m05.convertirBareme({ classeId, matiereId: ligne.matiereId, nouveauBaremeId: baremeId, confirme }),
        { titre: 'Convertir les notes ?', libelleOui: 'Convertir les notes' },
      );
    }
  }

  function tableMatieresClasse(lignes, baremes) {
    if (!lignes.length) return el('p', { class: 'vide' }, 'Aucune matière dans cette classe pour le moment.');
    return el(
      'div', { style: 'overflow-x:auto' },
      el(
        'table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Matière'), el('th', {}, 'Coefficient'), el('th', {}, 'Barème'), el('th', {}, 'Actions'))),
        el('tbody', {}, lignes.map((l) => {
          const coef = el('input', { type: 'text', inputmode: 'decimal', value: m05.formaterNombre(l.coefficient), size: 4, 'aria-label': `Coefficient de ${l.nom}` });
          const choix = el('select', { 'aria-label': `Barème de ${l.nom}` }, optionsBaremes(baremes, l.baremePropreId, `Hérité : ${l.bareme ? libelleBareme(l.bareme) : 'aucun'}`));
          choix.addEventListener('change', () => agir(() => changerBaremeLigne(l, choix.value), 'Barème enregistré.'));
          return el(
            'tr', {},
            el('td', {}, l.nom),
            el('td', {}, coef, ' ', el('button', {
              class: 'bouton', type: 'button',
              onclick: () => agir(() => avecConfirmation((confirme) => m05.modifierCoefficient({ classeId, matiereId: l.matiereId, coefficient: coef.value, confirme }), { titre: 'Changer le coefficient ?' }), 'Coefficient enregistré.'),
            }, 'Enregistrer')),
            el('td', {}, choix, l.baremeSource && el('div', { class: 'vide' }, `Source : ${SOURCES[l.baremeSource]}`)),
            el('td', {}, el('button', {
              class: 'bouton bouton-danger', type: 'button',
              onclick: async () => {
                const ok = await confirmer({ titre: 'Retirer cette matière ?', message: `« ${l.nom} » ne sera plus enseignée dans cette classe. Les notes et les archives sont conservées.`, libelleOui: 'Retirer', danger: true });
                if (ok) agir(() => avecConfirmation((confirme) => m05.retirerMatiereDeClasse({ classeId, matiereId: l.matiereId, confirme }), { titre: 'Cette matière a des notes', libelleOui: 'Retirer quand même', danger: true }), 'Matière retirée de la classe.');
              },
            }, 'Retirer')),
          );
        })),
      ),
    );
  }

  function formulaireAjout(matieres, lignes) {
    const deja = new Set(lignes.map((l) => l.matiereId));
    const libres = matieres.filter((m) => !deja.has(m.id));
    if (!libres.length) return el('p', { class: 'vide' }, matieres.length ? 'Toutes les matières du catalogue sont déjà dans cette classe.' : 'Ajoutez d\'abord des matières au catalogue ci-dessus.');
    const choix = el('select', { id: 'a-matiere' }, libres.map((m) => el('option', { value: m.id }, m.nom)));
    const coef = el('input', { id: 'a-coef', type: 'text', inputmode: 'decimal', placeholder: 'Coefficient' });
    const preremplir = () => { const m = libres.find((x) => x.id === choix.value); coef.value = m?.coefficientDefaut ? m05.formaterNombre(m.coefficientDefaut) : ''; };
    choix.addEventListener('change', preremplir);
    preremplir();
    const f = el(
      'form', { class: 'formulaire' },
      champ('Matière à ajouter à la classe', choix, 'a-matiere'),
      champ('Coefficient dans cette classe', coef, 'a-coef'),
      el('div', { class: 'actions' }, el('button', { class: 'bouton bouton-principal', type: 'submit' }, 'Ajouter à la classe')),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      agir(() => m05.associerMatiere({ classeId, matiereId: choix.value, coefficient: coef.value }), 'Matière ajoutée à la classe.');
    });
    return f;
  }

  function blocCopie(classes) {
    const autres = classes.filter((c) => c.id !== classeId);
    if (!autres.length) return null;
    const source = el('select', { id: 'c-source' }, autres.map((c) => el('option', { value: c.id }, c.nom)));
    return el(
      'div', { class: 'formulaire' },
      champ('Copier les matières d\'une autre classe', source, 'c-source'),
      el('div', { class: 'actions' }, el('button', {
        class: 'bouton', type: 'button',
        onclick: () => agir(async () => {
          const r = await m05.copierMatieres({ classeSourceId: source.value, classeCibleId: classeId });
          notifier(`${r.copiees} matière${r.copiees > 1 ? 's' : ''} copiée${r.copiees > 1 ? 's' : ''}${r.ignorees ? ` (${r.ignorees} déjà présente${r.ignorees > 1 ? 's' : ''})` : ''}.`, 'succes');
        }),
      }, 'Copier')),
    );
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return messageSansEtablissement(conteneur, 'Matières');
    const [baremes, matieres, annee] = await Promise.all([
      m05.listerBaremes({ etablissementId: etab.id }),
      m05.listerMatieres({ etablissementId: etab.id }),
      ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE'),
    ]);
    const classes = annee ? await listerClasses({ anneeId: annee.id }) : [];
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;
    const classe = classes.find((c) => c.id === classeId) || null;
    const lignes = classe ? await m05.listerMatieresClasse({ classeId }) : [];

    const choixClasse = el('select', { id: 'choix-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    choixClasse.addEventListener('change', () => { classeId = choixClasse.value; afficher(); });
    const baremeClasse = classe && el('select', { id: 'bareme-classe' }, optionsBaremes(baremes, classe.baremeDefautId, 'Aucun'));
    if (baremeClasse) baremeClasse.addEventListener('change', () => agir(() => m05.definirBaremeClasse({ classeId, baremeId: baremeClasse.value || null }), 'Barème de la classe enregistré.'));

    remplacer(
      conteneur,
      el('h1', {}, 'Matières'),
      el('h2', {}, 'Catalogue des matières de l\'établissement'),
      el('p', { class: 'vide' }, 'Le nom, le coefficient et le barème sont libres : aucune liste n\'est imposée. Le coefficient définitif se règle classe par classe plus bas.'),
      formulaireMatiere(baremes),
      matieres.length ? matieres.map((m) => carteMatiere(m, baremes)) : el('p', { class: 'vide' }, 'Aucune matière pour le moment.'),
      el('h2', {}, 'Matières d\'une classe'),
      classes.length
        ? el('div', { class: 'formulaire' }, champ('Classe', choixClasse, 'choix-classe'), classe && champ('Barème par défaut de la classe', baremeClasse, 'bareme-classe'))
        : el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe (menus « Années scolaires » et « Classes »)."),
      classe && tableMatieresClasse(lignes, baremes),
      classe && formulaireAjout(matieres, lignes),
      classe && blocCopie(classes),
    );
  }

  await afficher();
}

// ------------------------------------------------------------------ Écran « Barèmes »
// Le menu « Évaluations et barèmes » est partagé avec le Module 6 : cette fonction peut être appelée
// par le Module 6 pour afficher les barèmes dans son propre écran.

export async function vueBaremes(conteneur) {
  let edition = null;
  let resultatTest = null;

  async function agir(fonction, messageSucces) {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M5'));
    }
    await afficher();
  }

  function formulaire() {
    const nom = el('input', { id: 'b-nom', type: 'text', required: true, placeholder: 'Sur 15', value: edition?.nom ?? '' });
    const maximum = el('input', { id: 'b-max', type: 'text', inputmode: 'decimal', required: true, placeholder: '15', value: edition ? m05.formaterNombre(edition.maximum) : '' });
    const f = el(
      'form', { class: 'formulaire' },
      champ('Nom du barème', nom, 'b-nom'),
      champ('Note maximale', maximum, 'b-max'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, edition ? 'Enregistrer' : 'Créer le barème'),
        edition && el('button', { class: 'bouton', type: 'button', onclick: () => { edition = null; afficher(); } }, 'Annuler'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, maximum: maximum.value };
      if (edition) {
        const id = edition.id;
        agir(async () => { await m05.modifierBareme({ id, donnees }); edition = null; }, 'Barème enregistré.');
      } else {
        agir(() => m05.creerBareme(donnees), 'Barème créé.');
      }
    });
    return f;
  }

  function testeur(baremes) {
    const choix = el('select', { id: 't-bareme' }, baremes.map((b) => el('option', { value: b.id }, libelleBareme(b))));
    const note = el('input', { id: 't-note', type: 'text', inputmode: 'decimal', placeholder: '15' });
    const f = el(
      'form', { class: 'formulaire' },
      champ('Barème', choix, 't-bareme'), champ('Note à tester', note, 't-note'),
      el('div', { class: 'actions' }, el('button', { class: 'bouton', type: 'submit' }, 'Tester la note')),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const bareme = baremes.find((b) => b.id === choix.value);
      try {
        const n = m05.validerNote({ valeur: note.value, maximum: bareme.maximum });
        resultatTest = { ok: true, texte: `Note acceptée : ${m05.formaterNote(n, bareme.maximum)}.` };
      } catch (e) {
        resultatTest = { ok: false, texte: depuisException(e, 'M5').texteAffiche };
      }
      afficher();
    });
    return f;
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return messageSansEtablissement(conteneur, 'Barèmes de notation');
    const baremes = await m05.listerBaremes({ etablissementId: etab.id });
    const usages = await Promise.all(baremes.map((b) => m05.usageBareme({ baremeId: b.id })));
    remplacer(
      conteneur,
      el('h1', {}, 'Barèmes de notation'),
      el('p', { class: 'vide' }, 'Sur 10, sur 20 et sur 100 sont toujours disponibles. Vous pouvez créer un barème personnalisé (par exemple sur 15).'),
      baremes.map((b, i) => el(
        'div', { class: 'carte' },
        el('strong', {}, b.nom), ' ', el('span', { class: 'etiquette' }, b.standard ? 'Standard' : 'Personnalisé'),
        el('div', {}, `Note maximale : ${m05.formaterNombre(b.maximum)} · ${usages[i].total ? `utilisé ${usages[i].total} fois` : 'non utilisé'}`),
        !b.standard && el(
          'div', { class: 'actions' },
          el('button', { class: 'bouton', type: 'button', onclick: () => { edition = b; afficher(); } }, 'Modifier'),
          el('button', {
            class: 'bouton bouton-danger', type: 'button',
            onclick: async () => {
              const ok = await confirmer({ titre: 'Supprimer ce barème ?', message: `Le barème « ${b.nom} » sera supprimé. Il n'est utilisé nulle part.`, libelleOui: 'Supprimer', danger: true });
              if (ok) agir(() => m05.supprimerBareme({ id: b.id }), 'Barème supprimé.');
            },
          }, 'Supprimer'),
        ),
      )),
      el('h2', {}, edition ? 'Modifier le barème' : 'Nouveau barème personnalisé'),
      formulaire(),
      el('h2', {}, 'Tester une note'),
      el('p', { class: 'vide' }, 'Vérifiez ce que l\'application accepte ou refuse (note supérieure au maximum, négative, zéro, décimale…).'),
      testeur(baremes),
      resultatTest && el('p', { class: resultatTest.ok ? 'etiquette' : 'avertissement', role: resultatTest.ok ? 'status' : 'alert' }, resultatTest.texte),
    );
  }

  await afficher();
}
