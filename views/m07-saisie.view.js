// views/m07-saisie.view.js — Écran « Saisie des notes » : accueil (reprendre / nouvelle session) et saisie élève par élève.
// N'appelle que l'API du module (m07), la lecture des Modules 2, 3, 5 et 6, et la façade du Module 1.

import { el, confirmer, notifier, afficherErreur, depuisException, STATUT_NOTE } from '../modules/m01-architecture.js';
import * as m07 from '../modules/m07-saisie.js';
import { baremeEffectif, listerMatieresClasse, formaterNombre } from '../modules/m05-matieres-baremes.js';
import { listerPeriodes, listerCategories } from '../modules/m06-evaluations-periodes.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { listerAnnees, anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const pourcent = (n) => `${formaterNombre(n)} %`;

export async function vueSaisie(conteneur) {
  const s = {
    anneeId: null, classeId: null, periodeId: null, matieres: new Set(), categories: new Set(),
    sessionId: null, etat: null, baremes: new Map(), droits: null, champs: new Map(), incomplete: null, eleveId: null,
  };

  async function agir(fonction, messageSucces) {
    try {
      const r = await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
      return r;
    } catch (e) {
      afficherErreur(depuisException(e, 'M7'));
      return undefined;
    }
  }

  // ================================================================ ACCUEIL
  async function afficherAccueil() {
    s.sessionId = null; s.etat = null; s.incomplete = null; s.champs = new Map();
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) {
      remplacer(conteneur, el('h1', {}, 'Saisie des notes'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
      return;
    }
    s.droits = await m07.droitsSaisie();
    const annees = await listerAnnees({ etablissementId: etab.id });
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    if (!s.anneeId || !annees.some((a) => a.id === s.anneeId)) s.anneeId = courante?.id ?? annees[0]?.id ?? null;
    const sessions = await m07.listerSessions({ statut: 'en_cours' });

    const reprise = el(
      'div', {},
      el('h2', {}, 'Reprendre la saisie'),
      sessions.length === 0
        ? el('p', { class: 'vide' }, 'Aucune saisie en cours.')
        : sessions.map((x) => el(
          'div', { class: 'carte' },
          el('strong', {}, `${x.nomClasse} — ${x.nomPeriode}`),
          el('div', {}, x.nomsMatieres.length ? x.nomsMatieres.join(', ') : 'Toutes les matières'),
          el('div', { class: 'actions' }, el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => ouvrir(x.id) }, 'Reprendre')),
        )),
    );

    if (!s.anneeId) {
      remplacer(conteneur, el('h1', {}, 'Saisie des notes'), reprise, el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire, une classe et ses élèves."));
      return;
    }
    const classes = await listerClasses({ anneeId: s.anneeId });
    if (!s.classeId || !classes.some((c) => c.id === s.classeId)) s.classeId = classes[0]?.id ?? null;
    const periodes = await listerPeriodes({ anneeId: s.anneeId, classeId: s.classeId });
    if (!s.periodeId || !periodes.some((p) => p.id === s.periodeId)) s.periodeId = periodes[0]?.id ?? null;
    const matieres = s.classeId ? await listerMatieresClasse({ classeId: s.classeId }) : [];
    const categories = etab ? await listerCategories({ etablissementId: etab.id }) : [];

    const selAnnee = el('select', { id: 's-annee', onchange: (ev) => { s.anneeId = ev.target.value; s.classeId = null; s.periodeId = null; s.matieres.clear(); afficherAccueil(); } },
      annees.map((a) => el('option', { value: a.id, selected: a.id === s.anneeId }, a.libelle)));
    const selClasse = el('select', { id: 's-classe', onchange: (ev) => { s.classeId = ev.target.value; s.matieres.clear(); afficherAccueil(); } },
      classes.map((c) => el('option', { value: c.id, selected: c.id === s.classeId }, c.nom)));
    const selPeriode = el('select', { id: 's-periode', onchange: (ev) => { s.periodeId = ev.target.value; } },
      periodes.map((p) => el('option', { value: p.id, selected: p.id === s.periodeId }, p.nom)));

    const cases = (liste, ensemble, cle) => el(
      'div', { class: 'cases' },
      liste.map((x) => el('label', { class: 'case' }, el('input', {
        type: 'checkbox', checked: ensemble.has(x[cle]),
        onchange: (ev) => { if (ev.target.checked) ensemble.add(x[cle]); else ensemble.delete(x[cle]); },
      }), ' ', x.nom)),
    );

    let blocNouvelle;
    if (!classes.length) blocNouvelle = el('p', { class: 'avertissement' }, "Cette année n'a pas encore de classe.");
    else if (!periodes.length) blocNouvelle = el('p', { class: 'avertissement' }, "Cette année n'a pas encore de période : créez-la dans « Évaluations et barèmes ».");
    else if (!s.droits.saisir) blocNouvelle = el('p', { class: 'avertissement' }, "Votre compte peut consulter la saisie mais pas saisir de notes.");
    else {
      blocNouvelle = el(
        'div', { class: 'formulaire' },
        champ('Classe', selClasse, 's-classe'),
        champ('Période scolaire', selPeriode, 's-periode'),
        el('div', { class: 'champ' }, el('label', {}, 'Matières (aucune case cochée = toutes les matières)'), matieres.length ? cases(matieres.map((m) => ({ ...m, nom: m.nom })), s.matieres, 'matiereId') : el('span', { class: 'vide' }, 'Cette classe n\'a pas encore de matière.')),
        el('div', { class: 'champ' }, el('label', {}, 'Types d\'évaluation (aucune case cochée = tous)'), cases(categories, s.categories, 'id')),
        el('div', { class: 'actions' }, el('button', {
          class: 'bouton bouton-principal', type: 'button',
          onclick: () => agir(async () => {
            const r = await m07.demarrerSession({ classeId: s.classeId, periodeId: s.periodeId, matiereIds: [...s.matieres], categorieIds: [...s.categories] });
            if (r.reprise) notifier('Une saisie identique était déjà en cours : elle est reprise là où vous vous étiez arrêté.', 'info');
            await ouvrir(r.session.id);
          }),
        }, 'Commencer la saisie')),
      );
    }
    remplacer(conteneur, el('h1', {}, 'Saisie des notes'), reprise, el('h2', {}, 'Nouvelle saisie'), el('div', { class: 'formulaire' }, champ('Année scolaire', selAnnee, 's-annee')), blocNouvelle);
  }

  // ================================================================ SESSION DE SAISIE
  async function ouvrir(sessionId) {
    const etat = await agir(() => m07.reprendreSession({ sessionId }));
    if (!etat) { await afficherAccueil(); return; }
    s.sessionId = sessionId; s.etat = etat; s.incomplete = null; s.droits = await m07.droitsSaisie();
    s.eleveId = etat.curseur?.eleveId ?? etat.eleves[0]?.eleve.id;
    s.baremes = new Map();
    for (const id of etat.session.matiereIds) {
      const b = await ouNull(baremeEffectif({ classeId: etat.session.classeId, matiereId: id }), 'BAREME_ABSENT', 'ENREGISTREMENT_ABSENT');
      if (b) s.baremes.set(id, b.maximum);
    }
    afficherSession(etat.curseur?.evaluationId);
  }

  const ligneCourante = () => s.etat.eleves.find((l) => l.eleve.id === s.eleveId);
  const noteDe = (evaluationId) => ligneCourante().lignes.find((l) => l.evaluation.id === evaluationId)?.note ?? null;

  async function rafraichir() {
    s.etat = await m07.etatSession({ sessionId: s.sessionId });
    majIndicateurs();
  }

  function majIndicateurs() {
    const p = s.etat.progression;
    const l = ligneCourante();
    const rang = l ? l.rang : p.eleveRang;
    const zone = conteneur.querySelector('#progression');
    if (zone) {
      zone.replaceChildren(
        el('div', {}, el('strong', {}, `Élève ${rang} sur ${p.totalEleves}`)),
        el('div', {}, `Notes saisies : ${p.notesSaisies} sur ${p.notesAttendues}`),
        el('div', {}, `Progression : ${pourcent(p.pourcentage)}`),
        el('progress', { max: 100, value: p.pourcentage, 'aria-label': 'Progression de la saisie' }),
      );
    }
    for (const [evaluationId, c] of s.champs) {
      const note = noteDe(evaluationId);
      const renseignee = !!note && note.statut !== STATUT_NOTE.NON_SAISIE;
      c.ligne.classList.toggle('manquante', c.obligatoire && !renseignee);
      c.ligne.classList.toggle('validee', !!note?.validee);
    }
    const bilan = conteneur.querySelector('#bilan-eleve');
    if (bilan && l) {
      bilan.textContent = l.valide ? '✔ Élève validé' : (l.manquantes.length ? `${l.manquantes.length} note${l.manquantes.length > 1 ? 's' : ''} à renseigner` : 'Toutes les notes sont saisies : validez pour continuer');
    }
    const option = conteneur.querySelector('#s-eleve');
    if (option) for (const o of option.options) {
      const x = s.etat.eleves.find((e) => e.eleve.id === o.value);
      if (x) { o.textContent = `${x.valide ? '✔ ' : ''}${x.rang}. ${x.eleve.nom} ${x.eleve.prenom ?? ''}`; o.disabled = !x.accessible; }
    }
  }

  /** Enregistre le champ d'une évaluation (sauvegarde immédiate, sans bouton « Enregistrer »). */
  async function enregistrerChamp(c) {
    const note = noteDe(c.evaluation.id);
    let statut = c.select.value;
    const texte = c.input.value.trim();
    if (statut === STATUT_NOTE.SAISIE && texte === '') statut = STATUT_NOTE.NON_SAISIE;
    const restaurer = () => {
      c.select.value = note?.statut && note.statut !== STATUT_NOTE.NON_SAISIE ? note.statut : STATUT_NOTE.SAISIE;
      c.input.value = note?.statut === STATUT_NOTE.SAISIE && note.valeur !== null ? String(note.valeur).replace('.', ',') : '';
      c.input.disabled = c.select.value !== STATUT_NOTE.SAISIE;
    };
    try {
      if (statut === STATUT_NOTE.NON_SAISIE && !note) return;
      if (statut === STATUT_NOTE.SAISIE) {
        const controle = await m07.controlerNote({ evaluationId: c.evaluation.id, eleveId: s.eleveId, valeur: texte });
        if (controle.aberrante) {
          const ok = await confirmer({ titre: 'Note à vérifier', message: `Attention : ${controle.message}`, libelleOui: 'Oui, cette note est correcte', libelleNon: 'Non, je corrige' });
          if (!ok) { restaurer(); c.input.focus(); c.input.select(); return; }
        }
      }
      if (note?.validee) {
        const ok = await confirmer({ titre: 'Corriger une note validée ?', message: 'Cette note a déjà été validée. La correction est possible : l\'ancienne valeur, la nouvelle valeur, la date et l\'auteur seront conservés.', libelleOui: 'Corriger' });
        if (!ok) { restaurer(); return; }
      }
      await m07.enregistrerNote({ evaluationId: c.evaluation.id, eleveId: s.eleveId, statut, valeur: texte });
      s.incomplete = null; masquerPanneauIncomplet();
      await rafraichir();
    } catch (e) {
      afficherErreur(depuisException(e, 'M7'));
      restaurer();
      c.input.focus();
    }
  }

  function masquerPanneauIncomplet() {
    const p = conteneur.querySelector('#incomplet');
    if (p) p.replaceChildren();
  }

  /** Affiche « SAISIE INCOMPLÈTE » avec le nombre exact de notes manquantes et un accès direct à chaque champ. */
  async function montrerIncomplet(e) {
    const d = e.details || {};
    const zone = conteneur.querySelector('#incomplet');
    if (!zone) { afficherErreur(e); return; }
    const autreEleve = d.eleveId && d.eleveId !== s.eleveId;
    zone.replaceChildren(el(
      'div', { class: 'avertissement', role: 'alert' },
      el('strong', {}, `${e.titre} : `), `il reste ${d.nombre} note${d.nombre > 1 ? 's' : ''} à renseigner pour ${autreEleve ? 'un élève précédent' : 'cet élève'} :`,
      el('ul', {}, (d.champsConcernes || []).map((c) => el('li', {}, `${c.libelle}. `, el('button', {
        class: 'bouton', type: 'button',
        onclick: async () => {
          if (autreEleve) await aller(d.eleveId, c.evaluationId);
          else s.champs.get(c.evaluationId)?.input.focus();
        },
      }, autreEleve ? 'Ouvrir cet élève' : 'Aller à ce champ')))),
      el('div', {}, "Veuillez compléter les notes manquantes avant de passer à l'élève suivant."),
    ));
    zone.scrollIntoView?.({ block: 'nearest' });
  }

  async function aller(eleveId, evaluationId) {
    try {
      await m07.allerA({ sessionId: s.sessionId, eleveId, evaluationId });
      s.eleveId = eleveId; s.incomplete = null;
      s.etat = await m07.etatSession({ sessionId: s.sessionId });
      afficherSession(evaluationId);
    } catch (e) {
      if (e.code === 'SAISIE_INCOMPLETE') await montrerIncomplet(e); else afficherErreur(depuisException(e, 'M7'));
      const sel = conteneur.querySelector('#s-eleve');
      if (sel) sel.value = s.eleveId;
    }
  }

  async function valider() {
    try {
      const r = await m07.validerEleve({ sessionId: s.sessionId, eleveId: s.eleveId });
      s.etat = await m07.etatSession({ sessionId: s.sessionId });
      if (r.termine) {
        notifier('Saisie terminée : tous les élèves sont validés.', 'succes', 6000);
        afficherSession();
      } else {
        s.eleveId = r.curseur.eleveId;
        afficherSession(r.curseur.evaluationId);
      }
    } catch (e) {
      if (e.code === 'SAISIE_INCOMPLETE') await montrerIncomplet(e); else afficherErreur(depuisException(e, 'M7'));
    }
  }

  function ligneEvaluation(ev, note) {
    const maximum = s.baremes.get(ev.matiereId);
    const verrouille = !!note?.validee && !s.droits.corriger;
    const statutActuel = note && note.statut !== STATUT_NOTE.NON_SAISIE ? note.statut : STATUT_NOTE.SAISIE;
    const input = el('input', {
      id: `n-${ev.id}`, class: 'champ-note', type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next',
      'aria-label': `${ev.nomMatiere} — ${ev.libelle}`, placeholder: maximum ? `sur ${formaterNombre(maximum)}` : '',
      value: statutActuel === STATUT_NOTE.SAISIE && typeof note?.valeur === 'number' ? String(note.valeur).replace('.', ',') : '',
      disabled: verrouille || statutActuel !== STATUT_NOTE.SAISIE,
    });
    const select = el(
      'select', { 'aria-label': `Statut de ${ev.libelle}`, disabled: verrouille },
      Object.entries(m07.LIBELLES_STATUT).filter(([k]) => k !== STATUT_NOTE.NON_SAISIE).map(([k, v]) => el('option', { value: k, selected: k === statutActuel }, v)),
    );
    const ligne = el(
      'div', { class: 'saisie-ligne' },
      el('label', { for: `n-${ev.id}`, class: 'saisie-libelle' }, ev.libelle, !ev.obligatoire && el('small', { class: 'vide' }, ' (facultative)')),
      el('div', { class: 'saisie-controles' }, input, maximum ? el('span', { class: 'saisie-max' }, `/ ${formaterNombre(maximum)}`) : null, select),
    );
    const c = { evaluation: ev, input, select, ligne, obligatoire: ev.obligatoire };
    input.addEventListener('change', () => enregistrerChamp(c));
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      input.dispatchEvent(new Event('change'));
      const suivants = [...s.champs.values()].map((x) => x.input).filter((x) => !x.disabled);
      const i = suivants.indexOf(input);
      (suivants[i + 1] ?? conteneur.querySelector('#bouton-valider'))?.focus();
    });
    select.addEventListener('change', () => {
      input.disabled = select.value !== STATUT_NOTE.SAISIE;
      if (select.value !== STATUT_NOTE.SAISIE) input.value = '';
      enregistrerChamp(c);
      if (select.value === STATUT_NOTE.SAISIE) input.focus();
    });
    s.champs.set(ev.id, c);
    return ligne;
  }

  function afficherSession(focusEvaluationId) {
    const etat = s.etat;
    const l = ligneCourante();
    s.champs = new Map();
    if (!l) { afficherAccueil(); return; }
    const session = etat.session;
    const index = l.index;
    const dernier = index === etat.eleves.length - 1;
    const groupes = [];
    for (const ev of etat.evaluations) {
      let g = groupes.find((x) => x.matiereId === ev.matiereId);
      if (!g) { g = { matiereId: ev.matiereId, nom: ev.nomMatiere, lignes: [] }; groupes.push(g); }
      g.lignes.push(ligneEvaluation(ev, l.lignes.find((x) => x.evaluation.id === ev.id)?.note ?? null));
    }
    const selEleve = el(
      'select', { id: 's-eleve', 'aria-label': 'Aller à un élève', onchange: (ev) => aller(ev.target.value) },
      etat.eleves.map((x) => el('option', { value: x.eleve.id, selected: x.eleve.id === s.eleveId, disabled: !x.accessible }, `${x.valide ? '✔ ' : ''}${x.rang}. ${x.eleve.nom} ${x.eleve.prenom ?? ''}`)),
    );
    const peutValider = s.droits.valider;
    remplacer(
      conteneur,
      el('h1', {}, 'Saisie des notes'),
      el('div', { class: 'actions' }, el('button', { class: 'bouton', type: 'button', onclick: () => afficherAccueil() }, '← Quitter la saisie (tout est déjà enregistré)')),
      etat.complet && el('div', { class: 'carte courant' }, el('strong', {}, '✔ Saisie terminée'), el('div', {}, `Les ${etat.eleves.length} élèves sont validés. Vous pouvez encore corriger une note : la correction est conservée.`)),
      el('div', { id: 'progression', class: 'carte', 'aria-live': 'polite' }),
      el('div', { class: 'formulaire' }, champ('Élève', selEleve, 's-eleve')),
      el(
        'div', { class: 'carte courant' },
        el('h2', {}, `${l.eleve.nom} ${l.eleve.prenom ?? ''}`),
        el('div', { class: 'vide' }, `Matricule : ${l.eleve.matricule ?? '—'}`),
        el('div', { id: 'bilan-eleve', role: 'status' }),
      ),
      el('div', { id: 'incomplet' }),
      groupes.map((g) => el('section', { class: 'carte' }, el('h2', {}, g.nom), g.lignes)),
      el(
        'div', { class: 'actions saisie-actions' },
        index > 0 && el('button', { class: 'bouton', type: 'button', onclick: () => aller(etat.eleves[index - 1].eleve.id) }, '◀ Élève précédent'),
        el('button', {
          id: 'bouton-valider', class: 'bouton bouton-principal', type: 'button', disabled: !peutValider, onclick: valider,
        }, dernier ? 'Valider et terminer' : 'Valider et passer au suivant'),
        !dernier && etat.eleves[index + 1].accessible && el('button', { class: 'bouton', type: 'button', onclick: () => aller(etat.eleves[index + 1].eleve.id) }, 'Élève suivant ▶'),
      ),
      !peutValider && el('p', { class: 'avertissement' }, "Votre compte peut saisir les notes mais pas les valider."),
      el('p', { class: 'vide' }, `${session.matiereIds.length} matière(s) — session commencée le ${String(session.demarreLe).slice(0, 10)}.`),
    );
    majIndicateurs();
    const cible = (focusEvaluationId && s.champs.get(focusEvaluationId)) || [...s.champs.values()].find((c) => !c.input.disabled && !c.input.value);
    cible?.input.focus();
  }

  await afficherAccueil();
}
