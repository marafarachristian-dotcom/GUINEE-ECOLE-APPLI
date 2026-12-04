// views/m17-resultats.view.js — Écran « Résultats de composition » : Total → Moyenne → Classement → Bulletins,
// moyenne générale de l'année et option « moyenne de cours ». N'appelle que l'API du module m17 et la lecture des modules 2 et 3.

import { el, lire, notifier, afficherErreur, depuisException, enregistrerFichier } from '../modules/m01-architecture.js';
import * as m17 from '../modules/m17-resultats.js';
import { listerPeriodes, lireTypesEvaluation, appliquerReglagesNiveau, TYPES_EVALUATION } from '../modules/m06-evaluations-periodes.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerClasses, conserverClasse, supprimerClasseDemonstration } from '../modules/m03-annees-classes.js';
import { confirmer } from '../modules/m01-architecture.js';
import { copierTexte } from '../core/platform.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nb = (n, d = 2) => (typeof n === 'number' ? n.toFixed(d).replace('.', ',') : '—');
const nom = (e) => `${e?.nom ?? ''} ${e?.prenom ?? ''}`.trim();
/** « Moyenne générale 1er trimestre » / « Moyenne générale 2e semestre » : le nom suit celui de la période choisie. */
const moyennePeriode = (nomPeriode) => m17.libelleMoyennePeriode(nomPeriode);
/** Ordre de la liste : Composition, Cours, Interrogation, Devoir ; la moyenne générale de la période vient en dernier. */
const ORDRE_TYPES = ['composition', 'cours', 'interrogation', 'devoir'];

export async function vueResultats(conteneur) {
  const s = { classeId: null, periodeId: null, etape: null, tableau: null, general: null, nombreCours: 2, ouvert: null, horsAnnee: null, typeNom: null, reglees: new Set() };
  const simple = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const ETIQUETTE_NOTE = { absent: 'ABS', absent_justifie: 'ABS J', dispense: 'DISP', non_applicable: 'N/A' };

  async function agir(fonction, succes) {
    try {
      const r = await fonction();
      if (succes) notifier(succes, 'succes');
      return r;
    } catch (e) {
      afficherErreur(depuisException(e, 'M17'));
      return undefined;
    }
  }

  async function charger() {
    s.tableau = (await agir(() => m17.tableauComposition({ classeId: s.classeId, periodeId: s.periodeId, typeNom: s.typeNom }))) ?? null;
  }

  function tableau() {
    const t = s.tableau;
    if (!t || !s.etape) return null;
    const d = t.decimales;
    const colonnesMatieres = s.etape === 'total';
    const colTypes = m17.colonnesTypes(t);
    const entete = [
      s.etape === 'classement' && el('th', {}, 'Rang'), el('th', {}, 'Élève'),
      colonnesMatieres && t.matieres.map((m) => el('th', {}, `${m.nom} (coef. ${m.coefficient})`)),
      s.etape !== 'total' && colTypes.map((n) => el('th', {}, `Moy. ${n}`)),
      el('th', {}, 'Total des points'),
      s.etape !== 'total' && el('th', {}, `${t.typeNom ? `Moyenne ${t.typeNom}` : moyennePeriode(t.periodeNom)} (/${nb(t.base, 0)})`),
      s.etape === 'classement' && el('th', {}, 'Mention'), el('th', {}, 'Situation'),
    ];
    const largeur = 3 + (colonnesMatieres ? t.matieres.length : 0) + (s.etape === 'classement' ? 2 : 0) + (s.etape !== 'total' ? 1 + colTypes.length : 0);
    const lignes = t.lignes.flatMap((l) => [el(
      'tr', { class: 'ligne-eleve', 'data-nom': simple(nom(l.eleve)), style: 'cursor:pointer', title: 'Touchez pour voir toutes les notes de cette composition', onclick: () => { s.ouvert = s.ouvert === l.eleveId ? null : l.eleveId; afficher(); } },
      s.etape === 'classement' && el('td', {}, l.rang === null ? '—' : `${l.libelleRang}${l.exAequo ? ' ex æquo' : ''}`),
      el('td', {}, nom(l.eleve)),
      colonnesMatieres && t.matieres.map((m) => el('td', { class: 'num' }, nb(l.matieres[m.matiereId]?.points ?? null, d))),
      s.etape !== 'total' && colTypes.map((n) => el('td', { class: 'num' }, nb(l.parType[n]?.moyenne ?? null, d))),
      el('td', { class: 'num' }, el('strong', {}, nb(l.totalPoints, d))),
      s.etape !== 'total' && el('td', { class: 'num' }, el('strong', {}, nb(l.moyenne, d))),
      s.etape === 'classement' && el('td', {}, l.mention),
      el('td', { class: l.moyenne === null ? 'vide' : '' }, l.situation),
    ), s.ouvert === l.eleveId && el('tr', { class: 'detail-eleve', 'data-nom': simple(nom(l.eleve)) }, el('td', { colspan: largeur }, detailEleve(l)))]);
    const recherche = el('input', { id: 'r-eleve', type: 'search', placeholder: 'Rechercher un élève…', 'aria-label': 'Rechercher un élève' });
    recherche.addEventListener('input', () => {
      const q = simple(recherche.value.trim());
      conteneur.querySelectorAll('tr.ligne-eleve, tr.detail-eleve').forEach((tr) => { tr.style.display = !q || tr.dataset.nom.includes(q) ? '' : 'none'; });
    });
    return el('div', {}, recherche, el('div', { style: 'overflow-x:auto' }, el('table', { class: 'tableau' }, el('thead', {}, el('tr', {}, entete)), el('tbody', {}, lignes))));
  }

  /** Toutes les notes de la composition d'un élève, matière par matière. */
  function detailEleve(l) {
    const d = s.tableau.decimales;
    const note = (e) => (e.valeur !== null ? nb(e.valeur, e.valeur % 1 ? 2 : 0) : (ETIQUETTE_NOTE[e.statutNote] ?? (e.manquante ? 'non saisie' : '—')));
    return el(
      'div', { class: 'carte' },
      el('h3', {}, `${nom(l.eleve)} — ${s.tableau.classeNom}, ${s.tableau.periodeNom}`),
      el('p', {}, `Rang : ${l.rang === null ? '—' : `${l.libelleRang}${l.exAequo ? ' ex æquo' : ''}`} ; total des points : ${nb(l.totalPoints, d)} ; moyenne : ${nb(l.moyenne, d)} ; mention : ${l.mention}`),
      el('div', { style: 'overflow-x:auto' }, el('table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Matière'), el('th', {}, 'Notes'), el('th', {}, 'Moyenne'), el('th', {}, 'Coef.'), el('th', {}, 'Points'))),
        el('tbody', {}, l.detail.map((m) => el('tr', {},
          el('td', {}, m.nom),
          el('td', {}, m.evaluations.length ? m.evaluations.map((e) => `${e.libelle} : ${note(e)}`).join(' ; ') : '—'),
          el('td', { class: 'num' }, m.moyenne === null ? (m.statut === 'calculee' ? '—' : 'non calculée') : nb(m.moyenne, d)),
          el('td', { class: 'num' }, nb(m.coefficient, m.coefficient % 1 ? 1 : 0)),
          el('td', { class: 'num' }, nb(m.points, d)))))),
      ),
    );
  }

  /** Barre de recherche des compositions précédentes (toutes classes et toutes années) : touchez-en une pour rouvrir son classement. */
  /** Bandeau de fin de démonstration : Enregistrer (conserver) ou Ne pas enregistrer (tout supprimer). */
  function bandeauDemonstration(classe) {
    if (!classe || classe.demonstration !== true) return null;
    return el(
      'div', { class: 'carte' },
      el('p', { class: 'avertissement' }, `« ${classe.nom} » est une classe de démonstration. Quand vous avez fini d'essayer :`),
      el('div', { class: 'actions' },
        el('button', { class: 'bouton bouton-principal', type: 'button', onclick: async () => { if (await agir(() => conserverClasse({ id: classe.id }), 'Classe enregistrée : elle est conservée.') !== undefined) afficher(); } }, 'Enregistrer cette classe'),
        el('button', {
          class: 'bouton bouton-danger', type: 'button',
          onclick: async () => {
            try { await supprimerClasseDemonstration({ id: classe.id }); } catch (e) {
              if (e.code !== 'CLASSE_DEMO_A_CONFIRMER') { afficherErreur(depuisException(e, 'M17')); return; }
              if (!(await confirmer({ titre: 'Ne pas enregistrer : tout supprimer ?', message: e.message, libelleOui: 'Tout supprimer', danger: true }))) return;
              const ok = await agir(() => supprimerClasseDemonstration({ id: classe.id, confirme: true }), 'Classe de démonstration supprimée.');
              if (ok !== undefined) { s.classeId = null; s.tableau = null; s.etape = null; s.general = null; s.horsAnnee = null; s.ouvert = null; afficher(); }
            }
          },
        }, 'Ne pas enregistrer (tout supprimer)')),
    );
  }

  async function panneauHistorique() {
    const liste = (await agir(() => m17.historiqueCompositions())) ?? [];
    if (!liste.length) return null;
    const champRecherche = el('input', { id: 'r-histo', type: 'search', placeholder: 'Ex. : 7e année A 2026-2027', 'aria-label': 'Rechercher une évaluation : nom de la classe et année scolaire' });
    const boutons = liste.map((h) => {
      const texte = h.annuel ? `${h.classeNom} — Moyenne générale et classement général de l'année — ${h.anneeLibelle}` : `${h.classeNom} — ${h.periodeNom} — ${h.anneeLibelle} (${h.effectif} élève${h.effectif > 1 ? 's' : ''})`;
      const b = el('button', {
        class: 'bouton', type: 'button', 'data-q': simple(texte), style: 'display:block;margin:4px 0;text-align:left',
        onclick: async () => {
          s.classeId = h.classeId; s.horsAnnee = h; s.ouvert = null; s.general = null;
          if (h.annuel) { s.tableau = null; s.etape = null; s.general = (await agir(() => m17.moyenneGenerale({ classeId: h.classeId }))) ?? null; afficher(); return; }
          s.periodeId = h.periodeId;
          await charger();
          s.etape = s.tableau ? 'classement' : null;
          afficher();
        },
      }, texte);
      return b;
    });
    champRecherche.addEventListener('input', () => {
      const mots = simple(champRecherche.value.trim()).split(/\s+/).filter(Boolean);
      boutons.forEach((b) => { b.style.display = mots.every((m) => b.dataset.q.includes(m)) ? 'block' : 'none'; });
    });
    return el('details', { class: 'carte', open: true }, el('summary', {}, 'Rechercher une évaluation (classe + année scolaire)'), champRecherche, el('div', { style: 'max-height:220px;overflow-y:auto' }, boutons));
  }

  function blocClassement() {
    if (s.etape !== 'classement' || !s.tableau) return null;
    const secondaire = s.tableau.niveau === 'college' || s.tableau.niveau === 'lycee';
    return el(
      'div', { class: 'carte' },
      el('p', {}, secondaire
        ? 'Papier Excel : nom et prénoms du premier au dernier, total des points de cours, total des points de composition, moyenne générale, rang et mention.'
        : 'Papier Excel : nom et prénoms du premier au dernier, total des points de composition, moyenne générale, rang et mention.'),
      el('div', { class: 'actions' },
        el('button', {
          class: 'bouton bouton-principal', type: 'button',
          onclick: () => agir(async () => { const f = await m17.exporterPapierClassementExcel(s.tableau); await enregistrerFichier(f); }, 'Fichier Excel prêt.'),
        }, 'Télécharger le papier Excel'),
        el('button', {
          class: 'bouton', type: 'button',
          onclick: async () => {
            const ok = await copierTexte(m17.texteAcopierPapier(s.tableau));
            if (ok) notifier('Classement copié : collez-le dans Excel ou Word pour imprimer.', 'succes');
            else afficherErreur(depuisException(new Error("La copie n'est pas possible sur cet appareil. Utilisez « Télécharger le papier Excel »."), 'M17'));
          },
        }, 'Copier'),
        el('button', {
          class: 'bouton', type: 'button',
          onclick: () => agir(async () => { const f = await m17.exporterClassementExcel(s.tableau); await enregistrerFichier(f); }, 'Fichier Excel détaillé prêt.'),
        }, 'Excel détaillé (par matière)')),
    );
  }

  /** « des 3 trimestres » / « des 2 semestres » selon les périodes de la classe. */
  function unitePeriodes(etat) {
    const n = etat.periodes.length;
    const semestres = etat.periodes.some((p) => /semestre/i.test(p.nom));
    return `des ${n} ${semestres ? 'semestres' : 'trimestres'}`;
  }

  async function panneauGeneral() {
    const etat = await ouNull(m17.etatMoyenneGenerale({ classeId: s.classeId }));
    if (!etat) return null;
    const message = etat.disponible
      ? `Moyenne générale disponible : ${etat.terminees} composition${etat.terminees > 1 ? 's' : ''} terminée${etat.terminees > 1 ? 's' : ''} sur ${etat.requis} requises.`
      : `Moyenne générale indisponible : ${etat.terminees} composition${etat.terminees > 1 ? 's' : ''} terminée${etat.terminees > 1 ? 's' : ''} sur ${etat.requis} requises (${etat.requis} au ${etat.requis === 3 ? 'primaire' : 'collège et au lycée'}).`;
    const g = s.general;
    return el(
      'div', { class: 'carte' },
      el('h2', {}, 'Moyenne générale de l\'année'),
      el('p', { class: etat.disponible ? 'etiquette' : 'avertissement' }, message),
      el('ul', {}, etat.periodes.map((p) => el('li', {}, `${p.nom} : ${p.complete ? 'terminée' : 'incomplète'}`))),
      el('div', { class: 'actions' },
        etat.disponible && el('button', {
          class: 'bouton bouton-principal', type: 'button',
          onclick: async () => { s.general = (await agir(() => m17.moyenneGenerale({ classeId: s.classeId }))) ?? null; afficher(); },
        }, `Moyenne générale de l'année (moyenne ${unitePeriodes(etat)})`),
        g && el('button', { class: 'bouton', type: 'button', onclick: () => agir(async () => enregistrerFichier(await m17.exporterMoyenneGeneraleExcel({ classeId: s.classeId })), 'Fichier Excel prêt.') }, 'Télécharger Excel'),
        g && el('button', {
          class: 'bouton', type: 'button',
          onclick: async () => { const ok = await copierTexte(m17.lignesMoyenneGenerale(g).map((l) => l.join('\t')).join('\n')); if (ok) notifier('Moyenne générale copiée.', 'succes'); },
        }, 'Copier'),
        g && el('button', { class: 'bouton bouton-principal', type: 'button', onclick: () => agir(() => m17.genererBulletinsAnnuels({ classeId: s.classeId }), 'Bulletins annuels générés (classés du 1er au dernier).') }, 'Générer les bulletins annuels (PDF)')),
      g && el('div', { style: 'overflow-x:auto' }, el('table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Rang'), el('th', {}, 'Élève'), g.periodes.map((p) => el('th', {}, p.nom)), el('th', {}, 'Moyenne générale'), el('th', {}, 'Mention'), el('th', {}, 'Décision'))),
        el('tbody', {}, g.lignes.map((l) => el('tr', {}, el('td', {}, l.rang === null ? '—' : `${l.rang === 1 ? '1er' : `${l.rang}e`}${l.exAequo ? ' ex æquo' : ''}`), el('td', {}, nom(l.eleve)),
          g.periodes.map((p) => el('td', { class: 'num' }, nb(l.parPeriode[p.periodeId], g.decimales))), el('td', { class: 'num' }, el('strong', {}, nb(l.moyenne, g.decimales))), el('td', {}, l.mention), el('td', {}, l.decision ?? '—')))))),
    );
  }

  async function panneauCours(periodes) {
    const option = await m17.lireOptionMoyenneCours();
    const saisie = el('input', { id: 'r-cours', type: 'number', min: 1, max: 20, value: option.nombreCours });
    const toutes = el('input', { id: 'r-toutes', type: 'checkbox', checked: true });
    const appliquer = async (confirme) => {
      const ids = toutes.checked ? undefined : [s.periodeId];
      try {
        await m17.appliquerMoyenneCours({ classeId: s.classeId, periodeIds: ids, nombreCours: Number(saisie.value), confirme });
        notifier('Réglage appliqué : moyenne de la période = (moyenne de cours + moyenne de composition) / 2.', 'succes');
        s.tableau = null; s.etape = null; afficher();
      } catch (e) {
        if (e.code === 'CONFIG_AVEC_NOTES' && !confirme && window.confirm(`${e.message}\n\nContinuer quand même ?`)) return appliquer(true);
        if (e.code !== 'CONFIG_AVEC_NOTES') afficherErreur(depuisException(e, 'M17'));
        return undefined;
      }
      return undefined;
    };
    return el(
      'details', { class: 'carte' },
      el('summary', {}, 'Option « moyenne de cours » (certains établissements)'),
      el('p', {}, 'Moyenne du trimestre ou du semestre = (moyenne de cours + moyenne de composition) ÷ 2. Elle s\'applique à toutes les matières de la classe.'),
      option.actif && el('p', { class: 'etiquette' }, `Déjà activée (${option.nombreCours} note${option.nombreCours > 1 ? 's' : ''} de cours par matière).`),
      champ('Nombre de notes de cours par matière (interrogations, devoirs…)', saisie, 'r-cours'),
      el('label', { class: 'case' }, toutes, ' Appliquer à toutes les périodes (sinon : seulement la période choisie)'),
      el('div', { class: 'actions' }, el('button', { class: 'bouton', type: 'button', onclick: () => appliquer(false) }, 'Appliquer à cette classe')),
    );
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return remplacer(conteneur, el('h1', {}, 'Résultats de composition'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
    const annee = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    const classes = annee ? await listerClasses({ anneeId: annee.id }) : [];
    if (!classes.length) return remplacer(conteneur, el('h1', {}, 'Résultats de composition'), el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe."));
    let choixClasses = classes;
    let anneeDeLaClasse = annee.id;
    if (!classes.some((c) => c.id === s.classeId)) {
      const autre = s.horsAnnee && s.horsAnnee.classeId === s.classeId ? await ouNull(lire({ store: 'classes', id: s.classeId }), 'ENREGISTREMENT_ABSENT') : null;
      if (autre) { choixClasses = [...classes, autre]; anneeDeLaClasse = autre.anneeId; }
      else { s.classeId = classes[0].id; s.tableau = null; s.etape = null; s.general = null; s.horsAnnee = null; }
    }
    if (!s.reglees.has(s.classeId)) { s.reglees.add(s.classeId); await appliquerReglagesNiveau({ classeId: s.classeId }); }
    const periodes = await listerPeriodes({ anneeId: anneeDeLaClasse, classeId: s.classeId });
    if (!periodes.length) return remplacer(conteneur, el('h1', {}, 'Résultats de composition'), el('p', { class: 'avertissement' }, "Les périodes de cette classe n'ont pas pu être préparées : vérifiez que l'année scolaire et la classe existent."));
    if (!periodes.some((p) => p.id === s.periodeId)) { s.periodeId = periodes[0].id; s.tableau = null; s.etape = null; }

    const choixClasse = el('select', { id: 'r-classe' }, choixClasses.map((c) => el('option', { value: c.id, selected: c.id === s.classeId }, c.nom)));
    choixClasse.addEventListener('change', () => { s.classeId = choixClasse.value; s.tableau = null; s.etape = null; s.general = null; s.ouvert = null; afficher(); });
    const choixPeriode = el('select', { id: 'r-periode' }, periodes.map((p) => el('option', { value: p.id, selected: p.id === s.periodeId }, p.nom)));
    choixPeriode.addEventListener('change', () => { s.periodeId = choixPeriode.value; s.tableau = null; s.etape = null; s.ouvert = null; afficher(); });

    const typesCoches = await lireTypesEvaluation({ classeId: s.classeId });
    const rangType = (n) => { const i = ORDRE_TYPES.indexOf(simple(n)); return i === -1 ? ORDRE_TYPES.length : i; };
    const nomsTypes = [...new Set([...TYPES_EVALUATION.filter((x) => typesCoches[x.cle]).map((x) => x.nom), ...(s.tableau?.types ?? [])])].sort((a, b) => rangType(a) - rangType(b));
    const nomPeriodeChoisie = periodes.find((p) => p.id === s.periodeId)?.nom;
    const choixType = el('select', { id: 'r-type', 'aria-label': 'Afficher les résultats de' }, [...nomsTypes.map((n) => el('option', { value: n, selected: n === s.typeNom }, n)), el('option', { value: '', selected: !s.typeNom }, m17.nomCourtPeriode(nomPeriodeChoisie))]);
    choixType.addEventListener('change', async () => { s.typeNom = choixType.value || null; s.ouvert = null; if (s.etape) await charger(); afficher(); });
    const etape = (cle) => async () => { s.ouvert = null; await charger(); if (s.tableau) s.etape = cle; else s.etape = null; afficher(); };
    const bouton = (texte, cle, principal) => el('button', { class: `bouton${principal ? ' bouton-principal' : ''}`, type: 'button', onclick: etape(cle) }, texte);

    remplacer(
      conteneur,
      el('h1', {}, 'Résultats de composition'),
      await panneauHistorique(),
      bandeauDemonstration(choixClasses.find((c) => c.id === s.classeId)),
      el('div', { class: 'formulaire' }, champ('Classe', choixClasse, 'r-classe'), champ('Composition (période)', choixPeriode, 'r-periode')),
      el('div', { class: 'actions' },
        bouton('1. Total', 'total', s.etape === 'total'), bouton('2. Moyenne', 'moyenne', s.etape === 'moyenne'), bouton('3. Classement', 'classement', s.etape === 'classement'),
        el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m17.genererBulletins({ classeId: s.classeId, periodeId: s.periodeId }), 'Bulletins générés (classés du 1er au dernier).') }, '4. Générer les bulletins')),
      nomsTypes.length > 1 && champ(`Afficher les statistiques (total, moyenne, classement) de : une évaluation (Composition, Cours…) ou de tout le ${m17.nomCourtPeriode(nomPeriodeChoisie)}`, choixType, 'r-type'),
      s.etape === 'total' && el('p', { class: 'vide' }, 'Total des points = pour chaque matière, moyenne de la matière × coefficient, puis somme.'),
      s.etape === 'moyenne' && el('p', { class: 'vide' }, 'Moyenne = total des points ÷ somme des coefficients.'),
      blocClassement(), tableau(),
      await panneauGeneral(), await panneauCours(periodes),
    );
  }

  await afficher();
}
