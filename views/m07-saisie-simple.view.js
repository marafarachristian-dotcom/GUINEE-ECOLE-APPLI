// views/m07-saisie-simple.view.js — « Saisie des notes » en 3 choix : classe, période, matière. Puis un bouton par rubrique cochée.
// Aucune configuration technique n'est demandée : les périodes, les évaluations et la méthode de calcul sont préparées automatiquement.

import { el, confirmer, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m07 from '../modules/m07-saisie.js';
import { listerMatieresClasse, associerToutesLesMatieres, formaterNombre } from '../modules/m05-matieres-baremes.js';
import { listerPeriodes, lireTypesEvaluation, typesImposes, definirTypesEvaluation, appliquerReglagesNiveau, TYPES_EVALUATION } from '../modules/m06-evaluations-periodes.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { listerAnnees, anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (c, ...n) => c.replaceChildren(...n.flat().filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (p, ...codes) => p.catch((e) => { if (codes.includes(e.code)) return null; throw e; });

export async function vueSaisieSimple(conteneur) {
  const s = { anneeId: null, classeId: null, periodeId: null, matiereId: null, typeCle: null, extMatiereId: null, extMode: null, deverrouilles: new Set(), reglees: new Set() };

  async function agir(fonction, succes) {
    try { const r = await fonction(); if (succes) notifier(succes, 'succes'); return r; } catch (e) { afficherErreur(depuisException(e, 'M7')); return undefined; }
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return remplacer(conteneur, el('h1', {}, 'Saisie des notes'), el('p', { class: 'avertissement' }, "Créez d'abord votre établissement (menu « Établissements »)."));
    const annees = await listerAnnees({ etablissementId: etab.id });
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    if (!s.anneeId || !annees.some((a) => a.id === s.anneeId)) s.anneeId = courante?.id ?? annees[0]?.id ?? null;
    if (!s.anneeId) return remplacer(conteneur, el('h1', {}, 'Saisie des notes'), el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire (menu « Années scolaires »)."));
    const classes = await listerClasses({ anneeId: s.anneeId });
    if (!classes.length) return remplacer(conteneur, el('h1', {}, 'Saisie des notes'), el('p', { class: 'avertissement' }, "Créez d'abord une classe (menu « Classes »)."));
    if (!classes.some((c) => c.id === s.classeId)) s.classeId = classes[0].id;
    // Périodes, barème, matières et méthode de calcul se règlent TOUT SEULS selon le niveau (primaire, collège, lycée) : inutile d'ouvrir « Évaluations et barèmes ».
    if (!s.reglees.has(s.classeId)) { s.reglees.add(s.classeId); await appliquerReglagesNiveau({ classeId: s.classeId }); }
    const periodes = await listerPeriodes({ anneeId: s.anneeId, classeId: s.classeId });
    if (!periodes.some((p) => p.id === s.periodeId)) s.periodeId = periodes[0]?.id ?? null;
    try { await associerToutesLesMatieres({ classeId: s.classeId }); } catch { /* sans droit : on affiche ce qui existe */ }
    const matieres = await listerMatieresClasse({ classeId: s.classeId });
    s.matieres = matieres;
    if (!matieres.some((m) => m.matiereId === s.matiereId)) s.matiereId = null;
    const types = await lireTypesEvaluation({ classeId: s.classeId });
    const typesFiges = await typesImposes({ classeId: s.classeId });
    // Le système choisit tout seul la première matière NON terminée et bloque la saisie quand tout est fait.
    let etat = [];
    if (s.periodeId && matieres.length) { try { etat = await m07.etatMatieres({ classeId: s.classeId, periodeId: s.periodeId }); } catch { etat = []; } }
    if (!s.matiereId) {
      const premiere = etat.find((x) => !x.complete);
      s.matiereId = (premiere ?? etat[0] ?? matieres[0])?.matiereId ?? null;
      s.typeCle = premiere?.rubriques.find((r) => !r.complete)?.cle ?? s.typeCle;
    }
    const matiereTerminee = new Set(etat.filter((x) => x.complete).map((x) => x.matiereId));
    s.toutesSaisies = etat.length > 0 && etat.every((x) => x.complete);

    const choix = (id, liste, valeur, cle, nom, apres) => el('select', {
      id, onchange: (ev) => { s[cle] = ev.target.value; apres?.(); afficher(); },
    }, liste.map((x) => el('option', { value: x[cle === 'matiereId' ? 'matiereId' : 'id'], selected: x[cle === 'matiereId' ? 'matiereId' : 'id'] === valeur }, nom(x))));

    const cases = el('div', { class: 'cases' }, TYPES_EVALUATION.map((t) => el('label', { class: 'case' }, el('input', {
      type: 'checkbox', checked: !!types[t.cle], disabled: typesFiges,
      onchange: async (ev) => {
        const coche = ev.target.checked;
        const voulus = { ...types, [t.cle]: coche };
        try {
          try { await definirTypesEvaluation({ types: voulus, classeId: s.classeId }); } catch (e) {
            if (e.code !== 'CONFIG_AVEC_NOTES') throw e;
            // AJOUTER un type (devoir après composition) ne retire aucune note : on l'applique sans alarmer l'utilisateur.
            if (coche && !(e.details && e.details.evaluationsRetirees > 0)) {
              await definirTypesEvaluation({ types: voulus, classeId: s.classeId, confirme: true });
            } else {
              const ok = await confirmer({ titre: coche ? 'Des notes existent déjà' : `Retirer « ${t.nom} » ?`, message: `${e.message}`, libelleOui: coche ? 'Continuer' : 'Retirer quand même', danger: true });
              if (!ok) { await afficher(); return; }
              await definirTypesEvaluation({ types: voulus, classeId: s.classeId, confirme: true });
            }
          }
          if (coche) { s.typeCle = t.cle; notifier(`« ${t.nom} » ajouté : cliquez sur « ${t.nom} » ci-dessous pour saisir ses notes. Les notes déjà saisies sont conservées.`, 'succes', 7000); }
          else notifier('Choix enregistrés.', 'succes');
        } catch (e) { afficherErreur(depuisException(e, 'M6')); }
        await afficher();
      },
    }), ' ', t.nom, t.aide ? el('small', { class: 'vide' }, ` (${t.aide})`) : null)));

    remplacer(
      conteneur,
      el('h1', {}, 'Saisie des notes'),
      el('div', { class: 'formulaire' },
        annees.length > 1 && champ('Année scolaire', choix('n-annee', annees, s.anneeId, 'anneeId', (a) => a.libelle, () => { s.classeId = null; s.periodeId = null; }), 'n-annee'),
        champ('1. Classe', choix('n-classe', classes, s.classeId, 'classeId', (c) => c.nom, () => { s.matiereId = null; s.typeCle = null; s.extMatiereId = null; }), 'n-classe'),
        champ('2. Période', choix('n-periode', periodes, s.periodeId, 'periodeId', (p) => p.nom, () => { s.matiereId = null; s.typeCle = null; }), 'n-periode'),
        champ('3. Matière', matieres.length ? choix('n-matiere', matieres, s.matiereId, 'matiereId', (m) => (matiereTerminee.has(m.matiereId) ? `${m.nom} ✓ saisie` : m.nom)) : el('p', { class: 'avertissement' }, "Cette classe n'a pas encore de matière : ajoutez-les dans le menu « Matières »."), 'n-matiere'),
        el('div', { class: 'champ' }, el('label', {}, typesFiges ? '4. Type d\'évaluation (primaire : pas de note de cours, la moyenne est calculée uniquement avec la note de composition)' : '4. Types d\'évaluation utilisés dans votre école (cochez TOUS ceux que vous utilisez ; pour passer de la composition au devoir, cochez « Devoir » SANS décocher « Composition »)'), cases),
      ),
      s.toutesSaisies && el('div', { class: 'avertissement', role: 'alert' },
        el('strong', {}, 'Toutes les matières sont déjà saisies pour cette période : aucune matière disponible. '),
        'La saisie est bloquée pour éviter de remplir une matière deux fois. Choisissez une autre période, ou ajoutez une matière (menu « Matières ») ou un type d\u2019évaluation (point 4) pour continuer.'),
      el('div', { id: 'rubrique' }),
      el('div', { id: 'extremes', class: 'carte' }),
    );
    if (s.classeId && s.periodeId && s.matiereId) await afficherRubrique();
    await afficherExtremes();
  }

  /**
   * Après un enregistrement réussi : on reste sur la matière s'il lui reste un autre type à saisir, sinon on passe TOUT SEUL à la
   * matière suivante non terminée. Quand tout est saisi, la saisie est bloquée avec un message. Renvoie true si l'écran est déjà rafraîchi.
   */
  async function passerALaSuite(nomMatiere) {
    let etat = [];
    try { etat = await m07.etatMatieres({ classeId: s.classeId, periodeId: s.periodeId }); } catch { return false; }
    const actuelle = etat.find((x) => x.matiereId === s.matiereId);
    if (!actuelle) return false;
    const autreType = actuelle.rubriques.find((r) => !r.complete);
    if (autreType) {
      s.typeCle = autreType.cle;
      notifier(`« ${nomMatiere} » : il reste « ${autreType.nom} » à saisir.`, 'succes', 6000);
      await afficherRubrique();
      await afficherExtremes();
      return true;
    }
    const i = etat.indexOf(actuelle);
    const suivante = [...etat.slice(i + 1), ...etat.slice(0, i)].find((x) => !x.complete);
    if (suivante) {
      s.matiereId = suivante.matiereId;
      s.typeCle = suivante.rubriques.find((r) => !r.complete)?.cle ?? null;
      notifier(`« ${nomMatiere} » est enregistrée. Matière suivante : « ${suivante.nom} ».`, 'succes', 6000);
    } else {
      notifier('Toutes les matières sont saisies pour cette période : aucune matière disponible.', 'succes', 9000);
    }
    await afficher();
    return true;
  }

  /** Panneau « Note maximale et note minimale » : on choisit une matière, puis le bouton donne l'élève (nom, prénom) et sa note. */
  async function afficherExtremes() {
    const zone = conteneur.querySelector('#extremes');
    if (!zone) return;
    const matieres = s.matieres || [];
    if (!s.classeId || !s.periodeId || !matieres.length) return remplacer(zone);
    if (!matieres.some((m) => m.matiereId === s.extMatiereId)) s.extMatiereId = s.matiereId ?? matieres[0].matiereId;
    const liste = el('select', { id: 'ext-matiere', 'aria-label': 'Matière' }, matieres.map((m) => el('option', { value: m.matiereId, selected: m.matiereId === s.extMatiereId }, m.nom)));
    liste.addEventListener('change', () => { s.extMatiereId = liste.value; afficherExtremes(); });
    const bouton = (texte, mode) => el('button', {
      class: `bouton${s.extMode === mode ? ' bouton-principal' : ''}`, type: 'button', 'data-mode': mode,
      onclick: () => { s.extMatiereId = liste.value; s.extMode = mode; afficherExtremes(); },
    }, texte);
    let resultat = el('p', { class: 'vide' }, 'Choisissez une matière, puis cliquez sur « Note maximale » ou « Note minimale ».');
    if (s.extMode) {
      let d = null;
      try { d = await m07.extremesMatiere({ classeId: s.classeId, periodeId: s.periodeId, matiereId: s.extMatiereId }); } catch (e) { afficherErreur(depuisException(e, 'M7')); }
      if (d) {
        const max = s.extMode === 'max';
        const avecNotes = d.rubriques.filter((r) => r.effectif > 0);
        const sur = d.maximum ? ` / ${formaterNombre(d.maximum)}` : '';
        resultat = avecNotes.length
          ? el('ul', {}, avecNotes.map((r) => {
            const eleves = max ? r.maxEleves : r.minEleves;
            const valeur = max ? r.maxValeur : r.minValeur;
            return el('li', {}, el('strong', {}, `${max ? 'Note maximale' : 'Note minimale'} — ${d.nom} (${r.nom}) : `),
              eleves.map((e) => `${e.nom} ${e.prenom ?? ''}`.trim()).join(' ; '), ` — ${formaterNombre(valeur)}${sur}`);
          }))
          : el('p', { class: 'avertissement' }, `Aucune note chiffrée n'est encore enregistrée pour « ${d.nom} ».`);
      }
    }
    remplacer(zone, el('h2', {}, 'Note maximale et note minimale'), champ('Matière', liste, 'ext-matiere'),
      el('div', { class: 'actions' }, bouton('Note maximale', 'max'), bouton('Note minimale', 'min')), el('div', { id: 'ext-resultat' }, resultat));
  }

  async function afficherRubrique() {
    const zone = conteneur.querySelector('#rubrique');
    let d;
    try { d = await m07.lireRubrique({ classeId: s.classeId, periodeId: s.periodeId, matiereId: s.matiereId, typeCle: s.typeCle }); } catch (e) { afficherErreur(depuisException(e, 'M7')); return; }
    s.typeCle = d.rubrique;
    if (!d.eleves.length) return remplacer(zone, el('p', { class: 'avertissement' }, "Cette classe n'a pas encore d'élèves : ajoutez-les dans le menu « Élèves »."));
    const onglets = el('div', { class: 'actions' }, d.rubriques.map((r) => el('button', {
      class: `bouton${r.cle === d.rubrique ? ' bouton-principal' : ''}`, type: 'button',
      onclick: () => { s.typeCle = r.cle; afficherRubrique(); },
    }, r.nom)));
    const saisies = d.eleves.map(({ eleve, note }) => el('input', {
      type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'champ-note', enterkeyhint: 'next',
      'aria-label': `Note de ${eleve.nom} ${eleve.prenom ?? ''}`, placeholder: d.maximum ? `sur ${formaterNombre(d.maximum)}` : '',
      value: note && typeof note.valeur === 'number' ? String(note.valeur).replace('.', ',') : ({ absent: 'ABS', absent_justifie: 'ABSJ', dispense: 'DISP' }[note?.statut] ?? ''),
    }));
    const verrouille = (d.complete && d.evaluation && !s.deverrouilles.has(d.evaluation.id)) || s.toutesSaisies === true;
    const nomMatiere = ((s.matieres || []).find((m) => m.matiereId === s.matiereId) || {}).nom ?? 'Cette matière';
    saisies.forEach((inp) => {
      inp.disabled = verrouille;
      inp.addEventListener('change', () => {
        const t = inp.value.trim().replace(',', '.');
        if (t === '') { inp.classList.remove('invalide'); return; }
        if (['ABS', 'ABSJ', 'DISP'].includes(t.toUpperCase().replace(/[^A-Z]/g, ''))) { inp.value = t.toUpperCase().replace(/[^A-Z]/g, ''); inp.classList.remove('invalide'); return; }
        const n = Number(t);
        if (!Number.isFinite(n) || n < 0) { inp.classList.add('invalide'); notifier(`« ${inp.value} » n'est pas une note valable. Écrivez un nombre, par exemple 7 ou 7,5.`, 'avertissement', 6000); inp.value = ''; inp.focus(); return; }
        if (d.maximum && n > d.maximum) { inp.classList.add('invalide'); notifier(`La note maximale est ${formaterNombre(d.maximum)} : ${inp.value} n'est pas possible. Corrigez la note.`, 'avertissement', 7000); inp.value = ''; inp.focus(); return; }
        inp.classList.remove('invalide');
      });
    });
    saisies.forEach((inp, i) => inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); (saisies[i + 1] ?? conteneur.querySelector('#bouton-enregistrer'))?.focus(); } }));
    const nomRubrique = d.rubriques.find((r) => r.cle === d.rubrique)?.nom ?? '';
    remplacer(
      zone,
      el('h2', {}, 'Que voulez-vous saisir ?'),
      onglets,
      verrouille && !s.toutesSaisies && el('div', { class: 'avertissement', role: 'alert' },
        el('strong', {}, `${nomMatiere} (${nomRubrique}) a déjà été saisie avec ses notes. `), 'Pour saisir un autre type (devoir, interrogation…), cochez-le dans la liste du point 4 puis cliquez sur son bouton ; sinon choisissez une autre matière ou une autre période.'),
      el('h2', {}, `${nomRubrique}${d.maximum ? ` — notes sur ${formaterNombre(d.maximum)}` : ''}`),
      !verrouille && el('p', { class: 'champ-aide' }, 'Toutes les notes sont obligatoires : l\u2019enregistrement est refusé s\u2019il en manque une. Élève absent : écrivez ABS ; absence justifiée : ABSJ ; dispensé : DISP.'),
      el('table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'N°'), el('th', {}, 'Nom et prénom'), el('th', {}, 'Note'))),
        el('tbody', {}, d.eleves.map(({ eleve }, i) => el('tr', {}, el('td', { class: 'num' }, i + 1), el('td', {}, `${eleve.nom} ${eleve.prenom ?? ''}`), el('td', {}, saisies[i]))))),
      !verrouille && el('div', { class: 'actions' }, el('button', {
        id: 'bouton-enregistrer', class: 'bouton bouton-principal', type: 'button',
        onclick: async () => {
          if (!d.evaluation) { afficherErreur(depuisException(new Error("Cette rubrique n'a pas d'évaluation. Cochez-la dans « Types d'évaluation »."), 'M7')); return; }
          // Toutes les notes sont obligatoires : on bloque AVANT d'enregistrer et on montre le premier élève sans note.
          const sansNote = saisies.map((inp, i) => ({ inp, eleve: d.eleves[i].eleve })).filter((x) => x.inp.value.trim() === '');
          saisies.forEach((inp) => inp.classList.remove('invalide'));
          if (sansNote.length) {
            sansNote.forEach((x) => x.inp.classList.add('invalide'));
            const n1 = `${sansNote[0].eleve.nom} ${sansNote[0].eleve.prenom ?? ''}`.trim();
            notifier(`Vous n'avez pas saisi toutes les notes : il manque la note de ${n1}${sansNote.length > 1 ? ` et de ${sansNote.length - 1} autre(s) élève(s)` : ''}. Rien n'a été enregistré. Écrivez ABS si l'élève était absent, DISP s'il est dispensé.`, 'avertissement', 12000);
            sansNote[0].inp.focus();
            return;
          }
          const r = await agir(() => m07.enregistrerRubrique({ evaluationId: d.evaluation.id, notes: d.eleves.map(({ eleve }, i) => ({ eleveId: eleve.id, valeur: saisies[i].value })) }));
          if (!r) return;
          if (r.erreurs.length) {
            const noms = new Map(d.eleves.map(({ eleve }) => [eleve.id, `${eleve.nom} ${eleve.prenom ?? ''}`]));
            notifier(`${r.enregistrees} note(s) enregistrée(s). À corriger : ${r.erreurs.map((x) => `${noms.get(x.eleveId)} (${x.message})`).join(' ; ')}`, 'avertissement', 12000);
          } else {
            notifier(`${r.enregistrees} note(s) enregistrée(s). Les moyennes seront calculées automatiquement.`, 'succes');
            if (await passerALaSuite(nomMatiere)) return;
          }
          await afficherRubrique();
          await afficherExtremes();
        },
      }, 'Enregistrer les notes'), el('a', { class: 'bouton', href: '#/resultats' }, 'Calculer la moyenne de la période et le classement →')),
      verrouille && el('div', { class: 'actions' }, el('a', { class: 'bouton', href: '#/resultats' }, 'Calculer la moyenne de la période et le classement →')),
    );
    if (!verrouille) saisies.find((x) => !x.value)?.focus();
  }

  await afficher();
}
