// views/m06-evaluations-periodes.view.js — Écran « Évaluations et barèmes » : périodes, catégories, méthodes de calcul, barèmes.
// N'appelle que l'API du module (m06), l'API du Module 5 (lecture) et les API des modules 2 et 3 (lecture).
// L'onglet « Barèmes » réutilise l'écran du Module 5 (vueBaremes) : rien n'est perdu.

import { el, confirmer, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m06 from '../modules/m06-evaluations-periodes.js';
import * as m05 from '../modules/m05-matieres-baremes.js';
import { vueBaremes } from './m05-matieres-baremes.view.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerAnnees, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nombre = (n) => m05.formaterNombre(n);

/** Exécute appel(confirme). Si le module répond par un avertissement, demande confirmation puis rappelle avec confirme = true. */
async function avecConfirmation(appel, { titre, libelleOui = 'Confirmer', danger = false }) {
  try {
    return await appel(false);
  } catch (e) {
    if (e.niveau !== 'avertissement') throw e;
    const ok = await confirmer({ titre, message: e.message, libelleOui, danger });
    return ok ? appel(true) : null;
  }
}

const NATURES = { cours: 'Cours (interrogation, devoir…)', composition: 'Composition' };
const ONGLETS = [['auto', 'Réglages automatiques'], ['periodes', 'Périodes (avancé)'], ['categories', 'Catégories (avancé)'], ['methodes', 'Méthodes et évaluations (avancé)'], ['baremes', 'Barèmes (avancé)']];

export async function vueEvaluations(conteneur) {
  let onglet = 'auto';
  let anneeId = null;
  let classeId = null;
  let periodeId = null;
  let editionPeriode = null;
  let editionCategorie = null;
  let formulaire = null; // configuration en cours de saisie : { matiereId, methode, pc, pk, nombres, poids, absent, absentJustifie, matieres, periodes }

  async function agir(fonction, messageSucces) {
    try {
      await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M6'));
    }
    await afficher();
  }

  // ---------------------------------------------------------------- onglet Réglages automatiques

  function ligneReglage(libelle, valeur) {
    return el('div', {}, el('span', { class: 'vide' }, `${libelle} : `), el('strong', {}, valeur));
  }

  async function ongletAuto(zone) {
    const annee = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    const classes = annee ? await listerClasses({ anneeId: annee.id }) : [];
    if (!classes.length) {
      return remplacer(zone, el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe (menus « Années scolaires » et « Classes »). Dès qu'une classe existe, tous les réglages ci-dessous se font tout seuls."));
    }
    for (const c of classes) await m06.appliquerReglagesNiveau({ classeId: c.id });
    const resumes = [];
    for (const c of classes) resumes.push(await m06.reglagesAutomatiquesClasse({ classeId: c.id }));
    remplacer(
      zone,
      el('p', {}, 'Tout est réglé automatiquement d\'après le niveau choisi dans chaque classe : vous n\'avez rien à configurer. Les onglets « avancé » ne servent que si vous voulez changer un réglage vous-même.'),
      resumes.map((r) => el(
        'div', { class: 'carte' },
        el('strong', {}, r.nomClasse), ' ', el('span', { class: 'etiquette' }, r.libelleNiveau),
        !r.niveau && el('p', { class: 'avertissement' }, 'Le niveau de cette classe n\'est pas reconnu. Ouvrez le menu « Classes », cliquez sur « Modifier » et choisissez le niveau (primaire, collège ou lycée).'),
        r.maximum != null && ligneReglage('Barème', `notes sur ${nombre(r.maximum)}`),
        r.moyenneAdmission != null && ligneReglage('Moyenne pour être admis (matière et générale)', `${nombre(r.moyenneAdmission)} sur ${nombre(r.maximum)}`),
        r.periodes.length > 0 && ligneReglage(r.modelePeriodes === 'semestres' ? 'Semestres' : 'Trimestres', r.periodes.join(' · ')),
        ligneReglage('Méthode d\'évaluation', r.methode),
        r.niveau && !r.coherent && el('p', { class: 'avertissement' }, 'Cette classe n\'utilise pas le barème de son niveau, car des notes existent déjà avec un autre barème. Pour le changer sans perdre les notes, utilisez l\'onglet « Barèmes (avancé) » et sa conversion.'),
        el('div', { class: 'actions' }, el('button', {
          class: 'bouton', type: 'button',
          onclick: () => agir(() => m06.appliquerReglagesNiveau({ classeId: r.classeId }), 'Réglages vérifiés et appliqués.'),
        }, 'Vérifier / réappliquer les réglages')),
      )),
    );
  }

  // ---------------------------------------------------------------- onglet Périodes

  function choixAnnee(annees) {
    const choix = el('select', { id: 'p-annee' }, annees.map((a) => el('option', { value: a.id, selected: a.id === anneeId }, a.libelle)));
    choix.addEventListener('change', () => { anneeId = choix.value; editionPeriode = null; afficher(); });
    return champ('Année scolaire', choix, 'p-annee');
  }

  function formulairePeriode() {
    const nom = el('input', { id: 'p-nom', type: 'text', required: true, placeholder: 'Premier trimestre', value: editionPeriode?.nom ?? '' });
    const debut = el('input', { id: 'p-debut', type: 'date', value: editionPeriode?.dateDebut ?? '' });
    const fin = el('input', { id: 'p-fin', type: 'date', value: editionPeriode?.dateFin ?? '' });
    const f = el(
      'form', { class: 'formulaire' },
      champ('Nom de la période', nom, 'p-nom'), champ('Début (facultatif)', debut, 'p-debut'), champ('Fin (facultatif)', fin, 'p-fin'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, editionPeriode ? 'Enregistrer' : 'Ajouter la période'),
        editionPeriode && el('button', { class: 'bouton', type: 'button', onclick: () => { editionPeriode = null; afficher(); } }, 'Annuler'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, dateDebut: debut.value, dateFin: fin.value };
      if (editionPeriode) {
        const id = editionPeriode.id;
        agir(async () => { await m06.modifierPeriode({ id, donnees }); editionPeriode = null; }, 'Période enregistrée.');
      } else {
        agir(() => m06.creerPeriode({ anneeId, ...donnees }), 'Période ajoutée.');
      }
    });
    return f;
  }

  function blocPonderations(periodes) {
    const saisies = periodes.map((p) => el('input', { type: 'text', inputmode: 'decimal', size: 5, value: nombre(p.ponderation), 'aria-label': `Pondération de ${p.nom}` }));
    const total = el('strong', { role: 'status' });
    const maj = () => {
      const somme = m06.sommePonderations(saisies.map((s) => Number(String(s.value).replace(',', '.')) || 0));
      total.textContent = `Total : ${nombre(somme)} %${somme === 100 ? ' ✔' : ' — doit faire 100 %'}`;
      total.className = somme === 100 ? 'etiquette' : 'avertissement';
    };
    saisies.forEach((s) => s.addEventListener('input', maj));
    maj();
    return el(
      'div', { class: 'formulaire' },
      el('h2', {}, 'Pondération des périodes (moyenne annuelle)'),
      el('p', { class: 'vide' }, 'Part de chaque période dans la moyenne annuelle. La somme doit faire exactement 100 %.'),
      periodes.map((p, i) => champ(p.nom, saisies[i], null)),
      total,
      el('div', { class: 'actions' }, el('button', {
        class: 'bouton bouton-principal', type: 'button',
        onclick: () => agir(() => m06.definirPonderationsPeriodes({ anneeId, ponderations: periodes.map((p, i) => ({ periodeId: p.id, ponderation: saisies[i].value })) }), 'Pondérations enregistrées.'),
      }, 'Enregistrer les pondérations')),
    );
  }

  async function ongletPeriodes(zone, etab) {
    const annees = await listerAnnees({ etablissementId: etab.id });
    if (!annees.length) return remplacer(zone, el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire (menu « Années scolaires »)."));
    if (!annees.some((a) => a.id === anneeId)) anneeId = (await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE'))?.id ?? annees[0].id;
    const periodes = await m06.listerPeriodes({ anneeId });
    remplacer(
      zone,
      el('div', { class: 'formulaire' }, choixAnnee(annees)),
      periodes.length === 0 && el(
        'div', { class: 'carte' },
        el('p', {}, "Cette année n'a pas encore de périodes. Choisissez un découpage :"),
        el(
          'div', { class: 'actions' },
          el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => m06.creerPeriodesParDefaut({ anneeId, modele: 'trimestres' }), 'Trois trimestres créés.') }, 'Créer 3 trimestres'),
          el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m06.creerPeriodesParDefaut({ anneeId, modele: 'semestres' }), 'Deux semestres créés.') }, 'Créer 2 semestres'),
        ),
        el('p', { class: 'vide' }, 'Vous pouvez aussi ajouter vos propres périodes avec le formulaire plus bas.'),
      ),
      periodes.map((p, i) => el(
        'div', { class: 'carte' },
        el('strong', {}, p.nom), ' ', el('span', { class: 'etiquette' }, `${nombre(p.ponderation)} %`),
        el('div', { class: 'vide' }, p.dateDebut || p.dateFin ? `Du ${p.dateDebut ?? '…'} au ${p.dateFin ?? '…'}` : 'Dates non renseignées'),
        el(
          'div', { class: 'actions' },
          el('button', { class: 'bouton', type: 'button', disabled: i === 0, 'aria-label': `Monter ${p.nom}`, onclick: () => agir(() => m06.reordonnerPeriodes({ anneeId, periodeIds: echanger(periodes, i, i - 1) })) }, '↑'),
          el('button', { class: 'bouton', type: 'button', disabled: i === periodes.length - 1, 'aria-label': `Descendre ${p.nom}`, onclick: () => agir(() => m06.reordonnerPeriodes({ anneeId, periodeIds: echanger(periodes, i, i + 1) })) }, '↓'),
          el('button', { class: 'bouton', type: 'button', onclick: () => { editionPeriode = p; afficher(); } }, 'Modifier'),
          el('button', {
            class: 'bouton bouton-danger', type: 'button',
            onclick: async () => {
              const ok = await confirmer({ titre: 'Supprimer cette période ?', message: `La période « ${p.nom} » sera supprimée avec ses méthodes de calcul et ses évaluations.`, libelleOui: 'Supprimer', danger: true });
              if (ok) agir(() => avecConfirmation((confirme) => m06.supprimerPeriode({ id: p.id, confirme }), { titre: 'Cette période contient des évaluations', libelleOui: 'Supprimer quand même', danger: true }), 'Période supprimée.');
            },
          }, 'Supprimer'),
        ),
      )),
      periodes.length > 0 && blocPonderations(periodes),
      el('h2', {}, editionPeriode ? 'Modifier la période' : 'Nouvelle période'),
      formulairePeriode(),
    );
  }

  const echanger = (periodes, i, j) => {
    const ids = periodes.map((p) => p.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    return ids;
  };

  // ---------------------------------------------------------------- onglet Catégories

  async function ongletCategories(zone, etab) {
    const categories = await m06.listerCategories({ etablissementId: etab.id });
    const usages = await Promise.all(categories.map((c) => m06.usageCategorie({ categorieId: c.id })));
    const nom = el('input', { id: 'c-nom', type: 'text', required: true, placeholder: 'Travail de groupe', value: editionCategorie?.nom ?? '' });
    const nature = el('select', { id: 'c-nature' }, Object.entries(NATURES).map(([v, l]) => el('option', { value: v, selected: v === (editionCategorie?.nature ?? 'cours') }, l)));
    const f = el(
      'form', { class: 'formulaire' },
      champ('Nom de la catégorie', nom, 'c-nom'), champ('Nature', nature, 'c-nature'),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, editionCategorie ? 'Enregistrer' : 'Ajouter la catégorie'),
        editionCategorie && el('button', { class: 'bouton', type: 'button', onclick: () => { editionCategorie = null; afficher(); } }, 'Annuler'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const donnees = { nom: nom.value, nature: nature.value };
      if (editionCategorie) {
        const id = editionCategorie.id;
        agir(async () => { await m06.modifierCategorie({ id, donnees }); editionCategorie = null; }, 'Catégorie enregistrée.');
      } else {
        agir(() => m06.creerCategorie(donnees), 'Catégorie ajoutée.');
      }
    });
    remplacer(
      zone,
      el('p', { class: 'vide' }, 'Les catégories servent à construire les méthodes de calcul. « Cours » regroupe les interrogations, devoirs, travaux pratiques… ; « Composition » est l\'examen de la période.'),
      categories.length ? categories.map((c, i) => el(
        'div', { class: 'carte' },
        el('strong', {}, c.nom), ' ', el('span', { class: 'etiquette' }, c.nature === 'composition' ? 'Composition' : 'Cours'),
        el('div', { class: 'vide' }, usages[i].total ? `Utilisée dans ${usages[i].configurations} méthode${usages[i].configurations > 1 ? 's' : ''} de calcul` : 'Non utilisée'),
        el(
          'div', { class: 'actions' },
          el('button', { class: 'bouton', type: 'button', onclick: () => { editionCategorie = c; afficher(); } }, 'Modifier'),
          el('button', {
            class: 'bouton bouton-danger', type: 'button',
            onclick: async () => {
              const ok = await confirmer({ titre: 'Supprimer cette catégorie ?', message: `La catégorie « ${c.nom} » sera supprimée.`, libelleOui: 'Supprimer', danger: true });
              if (ok) agir(() => m06.supprimerCategorie({ id: c.id }), 'Catégorie supprimée.');
            },
          }, 'Supprimer'),
        ),
      )) : el('p', { class: 'vide' }, 'Aucune catégorie pour le moment.'),
      el('h2', {}, editionCategorie ? 'Modifier la catégorie' : 'Nouvelle catégorie'),
      f,
    );
  }

  // ---------------------------------------------------------------- onglet Méthodes et évaluations

  function ouvrirFormulaire(ligne, categories, periodes) {
    const cfg = ligne.configuration;
    const nombres = {};
    const poids = {};
    if (cfg) {
      for (const c of cfg.categories) { nombres[c.categorieId] = c.nombre; if (c.poids !== null) poids[c.categorieId] = c.poids; }
    } else {
      const premierCours = categories.find((c) => c.nature === 'cours');
      const premiereCompo = categories.find((c) => c.nature === 'composition');
      if (premierCours) nombres[premierCours.id] = 2;
      if (premiereCompo) nombres[premiereCompo.id] = 1;
    }
    formulaire = {
      matiereId: ligne.matiereId, nom: ligne.nom, methode: cfg?.methode ?? 'cours_composition',
      pc: cfg?.ponderationCours ?? 40, pk: cfg?.ponderationComposition ?? 60, nombres, poids,
      absent: cfg?.regleAbsence?.absent ?? 'exclure', absentJustifie: cfg?.regleAbsence?.absentJustifie ?? 'exclure',
      matieres: new Set([ligne.matiereId]), periodes: new Set([periodeId]),
    };
    return periodes;
  }

  function blocFormulaire(categories, lignes, periodes) {
    const F = formulaire;
    const methode = el('select', { id: 'f-methode' }, ['composition', 'cours_composition', 'personnalisee'].map((m) => el('option', { value: m, selected: m === F.methode }, m06.nomMethode(m))));
    methode.addEventListener('change', () => { F.methode = methode.value; afficher(); });

    const lier = (controle, cle) => { controle.addEventListener('input', () => { F[cle] = controle.value; }); return controle; };
    const pc = lier(el('input', { id: 'f-pc', type: 'text', inputmode: 'decimal', size: 5, value: nombre(F.pc) }), 'pc');
    const pk = lier(el('input', { id: 'f-pk', type: 'text', inputmode: 'decimal', size: 5, value: nombre(F.pk) }), 'pk');

    const visibles = categories.filter((c) => F.methode === 'composition' ? c.nature === 'composition' : true);
    const lignesCategories = visibles.map((c) => {
      const n = el('input', { type: 'text', inputmode: 'numeric', size: 3, value: F.nombres[c.id] ?? 0, 'aria-label': `Nombre d'évaluations : ${c.nom}` });
      n.addEventListener('input', () => { F.nombres[c.id] = n.value; });
      const p = el('input', { type: 'text', inputmode: 'decimal', size: 5, value: F.poids[c.id] !== undefined ? nombre(F.poids[c.id]) : '', 'aria-label': `Poids en % : ${c.nom}` });
      p.addEventListener('input', () => { F.poids[c.id] = p.value; });
      return el('tr', {}, el('td', {}, c.nom), el('td', {}, c.nature === 'composition' ? 'Composition' : 'Cours'), el('td', {}, n), F.methode === 'personnalisee' && el('td', {}, p));
    });

    const regle = (cle, libelle) => {
      const s = el('select', { 'aria-label': libelle }, [
        el('option', { value: 'exclure', selected: F[cle] === 'exclure' }, "L'évaluation n'entre pas dans le calcul"),
        el('option', { value: 'zero', selected: F[cle] === 'zero' }, 'Comptée comme zéro (règle choisie par l\'établissement)'),
      ]);
      s.addEventListener('change', () => { F[cle] = s.value; });
      return champ(libelle, s, null);
    };

    const casesMatieres = lignes.map((l) => {
      const c = el('input', { type: 'checkbox', checked: F.matieres.has(l.matiereId), disabled: l.matiereId === F.matiereId });
      c.addEventListener('change', () => { c.checked ? F.matieres.add(l.matiereId) : F.matieres.delete(l.matiereId); });
      return el('label', {}, c, ' ', l.nom);
    });
    const casesPeriodes = periodes.map((p) => {
      const c = el('input', { type: 'checkbox', checked: F.periodes.has(p.id), disabled: p.id === periodeId });
      c.addEventListener('change', () => { c.checked ? F.periodes.add(p.id) : F.periodes.delete(p.id); });
      return el('label', {}, c, ' ', p.nom);
    });

    const f = el(
      'form', { class: 'formulaire carte' },
      el('h2', {}, `Méthode de calcul : ${F.nom}`),
      champ('Méthode', methode, 'f-methode'),
      F.methode === 'cours_composition' && el('div', { class: 'formulaire' }, champ('Moyenne des cours (%)', pc, 'f-pc'), champ('Composition (%)', pk, 'f-pk'), el('p', { class: 'vide' }, 'La somme doit faire 100 %.')),
      el(
        'div', { style: 'overflow-x:auto' },
        el(
          'table', { class: 'tableau' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Catégorie'), el('th', {}, 'Nature'), el('th', {}, "Nombre d'évaluations"), F.methode === 'personnalisee' && el('th', {}, 'Poids (%)'))),
          el('tbody', {}, lignesCategories),
        ),
      ),
      F.methode === 'personnalisee' && el('p', { class: 'vide' }, 'Mettez 0 pour une catégorie non utilisée. La somme des poids doit faire 100 %.'),
      el('h2', {}, "En cas d'absence"),
      el('p', { class: 'vide' }, "Une absence n'est jamais transformée en zéro sans que vous l'ayez choisi ici. Une dispense n'entre jamais dans le calcul."),
      regle('absent', 'Élève absent'), regle('absentJustifie', 'Absence justifiée'),
      lignes.length > 1 && el('div', {}, el('strong', {}, 'Appliquer aussi à ces matières'), el('div', { class: 'formulaire' }, casesMatieres)),
      periodes.length > 1 && el('div', {}, el('strong', {}, 'Appliquer aussi à ces périodes'), el('div', { class: 'formulaire' }, casesPeriodes)),
      el(
        'div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'submit' }, 'Enregistrer la méthode'),
        el('button', { class: 'bouton', type: 'button', onclick: () => { formulaire = null; afficher(); } }, 'Annuler'),
      ),
    );
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const entree = {
        classeId, matiereIds: [...F.matieres], periodeIds: [...F.periodes], methode: F.methode,
        ponderationCours: F.pc, ponderationComposition: F.pk,
        categories: visibles.map((c) => ({ categorieId: c.id, nombre: F.nombres[c.id] ?? 0, poids: F.poids[c.id] })),
        regleAbsence: { absent: F.absent, absentJustifie: F.absentJustifie },
      };
      agir(async () => {
        const r = await avecConfirmation((confirme) => m06.configurerPlusieurs({ ...entree, confirme }), { titre: 'Des notes existent déjà', libelleOui: 'Changer quand même', danger: true });
        if (r) formulaire = null;
      }, 'Méthode de calcul enregistrée.');
    });
    return f;
  }

  function tableEtat(etat, categories, periodes) {
    if (!etat.length) return el('p', { class: 'avertissement' }, "Cette classe n'a pas encore de matières (menu « Matières »).");
    return el(
      'div', { style: 'overflow-x:auto' },
      el(
        'table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Matière'), el('th', {}, 'Méthode de calcul'), el('th', {}, 'Évaluations'), el('th', {}, 'Actions'))),
        el('tbody', {}, etat.map((l) => el(
          'tr', {},
          el('td', {}, l.nom),
          el('td', {}, l.configuree ? m06.nomMethode(l.methode) : el('span', { class: 'avertissement' }, 'Non configurée')),
          el('td', { class: 'num' }, l.nombreEvaluations),
          el(
            'td', {},
            el('button', { class: 'bouton', type: 'button', onclick: () => { ouvrirFormulaire(l, categories, periodes); afficher(); } }, l.configuree ? 'Modifier' : 'Configurer'),
            l.configuree && ' ',
            l.configuree && el('button', {
              class: 'bouton bouton-danger', type: 'button',
              onclick: async () => {
                const ok = await confirmer({ titre: 'Retirer cette méthode ?', message: `La méthode de « ${l.nom} » et ses évaluations seront retirées pour cette période.`, libelleOui: 'Retirer', danger: true });
                if (ok) agir(() => avecConfirmation((confirme) => m06.supprimerConfiguration({ classeId, matiereId: l.matiereId, periodeId, confirme }), { titre: 'Des notes existent déjà', libelleOui: 'Retirer quand même', danger: true }), 'Méthode retirée.');
              },
            }, 'Retirer'),
          ),
        ))),
      ),
    );
  }

  function tableEvaluations(evaluations) {
    if (!evaluations.length) return el('p', { class: 'vide' }, 'Aucune évaluation pour le moment : elles sont créées quand vous enregistrez une méthode de calcul.');
    return el(
      'div', { style: 'overflow-x:auto' },
      el(
        'table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Matière'), el('th', {}, 'Évaluation'), el('th', {}, 'Date'), el('th', {}, 'Obligatoire'))),
        el('tbody', {}, evaluations.map((e) => {
          const libelle = el('input', { type: 'text', value: e.libelle, 'aria-label': `Libellé de ${e.libelle}` });
          libelle.addEventListener('change', () => agir(() => m06.modifierEvaluation({ id: e.id, donnees: { libelle: libelle.value } })));
          const date = el('input', { type: 'date', value: e.date ?? '', 'aria-label': `Date de ${e.libelle}` });
          date.addEventListener('change', () => agir(() => m06.modifierEvaluation({ id: e.id, donnees: { date: date.value } })));
          const oblig = el('input', { type: 'checkbox', checked: e.obligatoire, 'aria-label': `${e.libelle} obligatoire` });
          oblig.addEventListener('change', () => agir(() => m06.modifierEvaluation({ id: e.id, donnees: { obligatoire: oblig.checked } })));
          return el('tr', {}, el('td', {}, e.nomMatiere), el('td', {}, libelle), el('td', {}, date), el('td', {}, oblig));
        })),
      ),
    );
  }

  async function ongletMethodes(zone, etab) {
    const annee = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    const classes = annee ? await listerClasses({ anneeId: annee.id }) : [];
    if (!classes.length) {
      return remplacer(zone, el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire, une classe et ses matières (menus « Années scolaires », « Classes » et « Matières »)."));
    }
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0].id;
    const classe = classes.find((c) => c.id === classeId);
    const periodes = await m06.listerPeriodes({ anneeId: classe.anneeId, classeId: classe.id });
    if (!periodes.length) {
      return remplacer(zone, el('p', { class: 'avertissement' }, "Cette année n'a pas de périodes. Créez-les d'abord dans l'onglet « Périodes »."));
    }
    if (!periodes.some((p) => p.id === periodeId)) periodeId = periodes[0].id;
    const [categories, etat, evaluations] = await Promise.all([
      m06.listerCategories({ etablissementId: etab.id }),
      m06.etatConfiguration({ classeId, periodeId }),
      m06.listerEvaluations({ classeId, periodeId }),
    ]);
    const choixClasse = el('select', { id: 'm-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    choixClasse.addEventListener('change', () => { classeId = choixClasse.value; formulaire = null; afficher(); });
    const choixPeriode = el('select', { id: 'm-periode' }, periodes.map((p) => el('option', { value: p.id, selected: p.id === periodeId }, p.nom)));
    choixPeriode.addEventListener('change', () => { periodeId = choixPeriode.value; formulaire = null; afficher(); });

    const autres = periodes.filter((p) => p.id !== periodeId);
    const source = autres.length ? el('select', { id: 'm-source' }, autres.map((p) => el('option', { value: p.id }, p.nom))) : null;

    remplacer(
      zone,
      el('div', { class: 'formulaire' }, champ('Classe', choixClasse, 'm-classe'), champ('Période', choixPeriode, 'm-periode')),
      el('h2', {}, 'Méthode de calcul de chaque matière'),
      tableEtat(etat, categories, periodes),
      formulaire && etat.some((l) => l.matiereId === formulaire.matiereId) && blocFormulaire(categories, etat, periodes),
      source && el(
        'div', { class: 'formulaire' },
        champ('Copier les méthodes d\'une autre période', source, 'm-source'),
        el('div', { class: 'actions' }, el('button', {
          class: 'bouton', type: 'button',
          onclick: () => agir(async () => {
            const r = await m06.copierConfiguration({ classeId, depuisPeriodeId: source.value, versPeriodeId: periodeId });
            notifier(`${r.copiees} méthode${r.copiees > 1 ? 's' : ''} copiée${r.copiees > 1 ? 's' : ''}${r.ignorees ? ` (${r.ignorees} déjà présente${r.ignorees > 1 ? 's' : ''} ou ignorée${r.ignorees > 1 ? 's' : ''})` : ''}.`, 'succes');
          }),
        }, 'Copier ici')),
      ),
      el('h2', {}, 'Évaluations de la période'),
      tableEvaluations(evaluations),
    );
  }

  // ---------------------------------------------------------------- ensemble

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    const entete = el(
      'div', { class: 'actions', role: 'tablist', 'aria-label': 'Rubriques' },
      ONGLETS.map(([cle, titre]) => el('button', {
        class: `bouton ${cle === onglet ? 'bouton-principal' : ''}`, type: 'button', role: 'tab', 'aria-selected': cle === onglet ? 'true' : 'false',
        onclick: () => { onglet = cle; afficher(); },
      }, titre)),
    );
    const zone = el('div', { style: 'margin-top:12px' });
    remplacer(conteneur, el('h1', {}, 'Évaluations et barèmes'), entete, zone);
    if (!etab) return remplacer(zone, el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
    try {
      if (onglet === 'auto') await ongletAuto(zone);
      else if (onglet === 'periodes') await ongletPeriodes(zone, etab);
      else if (onglet === 'categories') await ongletCategories(zone, etab);
      else if (onglet === 'methodes') await ongletMethodes(zone, etab);
      else await vueBaremes(zone);
    } catch (e) {
      afficherErreur(depuisException(e, 'M6'));
    }
  }

  await afficher();
}
