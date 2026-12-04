// views/m08-calcul.view.js — Écran « Calculs et classements » : calcul des moyennes (Module 8).
// Le Module 9 y ajoutera le classement. N'appelle que l'API du module (m08), la lecture des Modules 2, 3 et 6 et la façade du Module 1.

import { el, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m08 from '../modules/m08-calcul.js';
import { listerPeriodes } from '../modules/m06-evaluations-periodes.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.flat().filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nombre = (n, decimales = 2) => (typeof n === 'number' ? n.toFixed(decimales).replace('.', ',') : '—');

const SITUATIONS = { calculee: 'Calculée', incomplete: 'Incomplète', non_calculable: 'Non calculable' };
const SITUATIONS_MATIERE = {
  incomplete: 'Incomplète', non_calculable: 'Non calculable', non_configuree: 'Non configurée', sans_bareme: 'Sans barème', dispensee: 'Dispensé',
};

/** Contenu d'une cellule « matière » : moyenne sur son barème, ou la raison pour laquelle il n'y en a pas. */
function celluleMatiere(m) {
  if (!m) return el('td', {}, '—');
  if (m.statut === 'calculee') return el('td', { class: 'num' }, `${nombre(m.moyenne)}`);
  return el('td', { class: 'vide' }, SITUATIONS_MATIERE[m.statut] ?? m.statut);
}

export async function vueCalculs(conteneur) {
  const s = { classeId: null, periodeId: null, brouillon: false, resultat: null };

  async function agir(fonction, messageSucces) {
    try {
      const r = await fonction();
      if (messageSucces) notifier(messageSucces, 'succes');
      return r;
    } catch (e) {
      afficherErreur(depuisException(e, 'M8'));
      return undefined;
    }
  }

  function tableauPeriode(resultats) {
    if (!resultats.length) return el('p', { class: 'vide' }, "Cette classe n'a pas encore d'élèves (menu « Élèves »).");
    const matieres = resultats[0].matieres;
    const base = resultats[0].base;
    const d = resultats[0].decimales;
    return el(
      'div', { style: 'overflow-x:auto' },
      el(
        'table', { class: 'tableau' },
        el(
          'thead', {},
          el(
            'tr', {},
            el('th', {}, 'N°'), el('th', {}, 'Élève'),
            matieres.map((m) => el('th', {}, `${m.nom} (/${nombre(m.maximum ?? 0, 0)}, coef. ${nombre(m.coefficient, m.coefficient % 1 ? 1 : 0)})`)),
            el('th', {}, `Moyenne générale (/${nombre(base, 0)})`), el('th', {}, 'Situation'),
          ),
        ),
        el('tbody', {}, resultats.map((r, i) => el(
          'tr', {},
          el('td', {}, i + 1), el('td', {}, `${r.eleve.nom} ${r.eleve.prenom ?? ''}`.trim()),
          matieres.map((m) => celluleMatiere(r.matieres.find((x) => x.matiereId === m.matiereId))),
          el('td', { class: 'num' }, el('strong', {}, nombre(r.moyenneGenerale, d))),
          el('td', {}, SITUATIONS[r.statut] ?? r.statut, r.provisoire ? ' (provisoire)' : ''),
        ))),
      ),
    );
  }

  function blocMotifs(resultats) {
    const avecMotifs = resultats.filter((r) => r.motifs.length);
    if (!avecMotifs.length) return null;
    return el(
      'div', {},
      el('h2', {}, 'Ce qui empêche le calcul'),
      avecMotifs.map((r) => el(
        'details', { class: 'carte' },
        el('summary', {}, `${r.eleve.nom} ${r.eleve.prenom ?? ''}`.trim(), ' — ', r.motifs.length, r.motifs.length > 1 ? ' points à régler' : ' point à régler'),
        el('ul', {}, r.motifs.map((m) => el('li', {}, m.message))),
      )),
    );
  }

  function tableauAnnuel(annuel) {
    if (!annuel.eleves.length) return el('p', { class: 'vide' }, "Cette classe n'a pas encore d'élèves.");
    const matieres = annuel.eleves[0].matieres;
    return el(
      'div', {},
      el('p', { class: 'vide' }, `Moyenne annuelle = moyenne des périodes pondérées : ${annuel.periodes.map((p) => `${p.nom} ${nombre(p.ponderation, p.ponderation % 1 ? 2 : 0)} %`).join(' ; ')}.`),
      el(
        'div', { style: 'overflow-x:auto' },
        el(
          'table', { class: 'tableau' },
          el(
            'thead', {},
            el(
              'tr', {},
              el('th', {}, 'N°'), el('th', {}, 'Élève'), annuel.periodes.map((p) => el('th', {}, p.nom)),
              matieres.map((m) => el('th', {}, `${m.nom} (/${nombre(annuel.base, 0)})`)),
              el('th', {}, `Moyenne annuelle (/${nombre(annuel.base, 0)})`), el('th', {}, 'Situation'),
            ),
          ),
          el('tbody', {}, annuel.eleves.map((l, i) => el(
            'tr', {},
            el('td', {}, i + 1), el('td', {}, `${l.eleve.nom} ${l.eleve.prenom ?? ''}`.trim()),
            l.periodes.map((p) => el('td', { class: 'num' }, nombre(p.moyenneGenerale, annuel.decimales))),
            matieres.map((m) => {
              const x = l.matieres.find((y) => y.matiereId === m.matiereId);
              return x && x.statut === 'calculee' ? el('td', { class: 'num' }, nombre(x.moyenne, annuel.decimales)) : el('td', { class: 'vide' }, x ? (SITUATIONS_MATIERE[x.statut] ?? '—') : '—');
            }),
            el('td', { class: 'num' }, el('strong', {}, nombre(l.moyenneGenerale, annuel.decimales))),
            el('td', {}, SITUATIONS[l.statut] ?? l.statut),
          ))),
        ),
      ),
      annuel.eleves.some((l) => l.motifs.length) && el(
        'div', {},
        el('h2', {}, 'Ce qui empêche le calcul'),
        annuel.eleves.filter((l) => l.motifs.length).map((l) => el(
          'details', { class: 'carte' },
          el('summary', {}, `${l.eleve.nom} ${l.eleve.prenom ?? ''}`.trim()),
          el('ul', {}, l.motifs.map((m) => el('li', {}, m.message))),
        )),
      ),
    );
  }

  async function afficher() {
    const etab = await ouNull(etablissementCourant(), 'ETABLISSEMENT_NON_CHOISI');
    if (!etab) return remplacer(conteneur, el('h1', {}, 'Calculs et classements'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
    const annee = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE');
    const classes = annee ? await listerClasses({ anneeId: annee.id }) : [];
    if (!classes.length) {
      return remplacer(conteneur, el('h1', {}, 'Calculs et classements'), el('p', { class: 'avertissement' }, "Créez d'abord une année scolaire et une classe (menus « Années scolaires » et « Classes »)."));
    }
    if (!classes.some((c) => c.id === s.classeId)) { s.classeId = classes[0].id; s.resultat = null; }
    const periodes = await listerPeriodes({ anneeId: annee.id, classeId: s.classeId });
    if (!periodes.length) {
      return remplacer(conteneur, el('h1', {}, 'Calculs et classements'), el('p', { class: 'avertissement' }, "Créez d'abord les périodes de l'année (menu « Évaluations et barèmes », onglet « Périodes »)."));
    }
    if (s.periodeId !== 'annee' && !periodes.some((p) => p.id === s.periodeId)) { s.periodeId = periodes[0].id; s.resultat = null; }

    const choixClasse = el('select', { id: 'k-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === s.classeId }, c.nom)));
    choixClasse.addEventListener('change', () => { s.classeId = choixClasse.value; s.resultat = null; afficher(); });
    const choixPeriode = el('select', { id: 'k-periode' }, [...periodes.map((p) => el('option', { value: p.id, selected: p.id === s.periodeId }, p.nom)), el('option', { value: 'annee', selected: s.periodeId === 'annee' }, 'Année complète (moyenne annuelle)')]);
    choixPeriode.addEventListener('change', () => { s.periodeId = choixPeriode.value; s.resultat = null; afficher(); });
    const apercu = el('input', { id: 'k-brouillon', type: 'checkbox', checked: s.brouillon });
    apercu.addEventListener('change', () => { s.brouillon = apercu.checked; s.resultat = null; afficher(); });

    let corps;
    let banniere = null;
    if (s.periodeId === 'annee') {
      const annuel = await agir(() => m08.calculerAnnuel({ classeId: s.classeId }));
      corps = annuel ? tableauAnnuel(annuel) : null;
    } else if (s.brouillon) {
      s.resultat = s.resultat || (await agir(() => m08.calculerClasse({ classeId: s.classeId, periodeId: s.periodeId, brouillon: true })));
      banniere = el('p', { class: 'avertissement' }, "Aperçu provisoire : les notes non validées sont comprises et rien n'est enregistré.");
      corps = s.resultat ? [tableauPeriode(s.resultat.resultats), blocMotifs(s.resultat.resultats)] : null;
    } else {
      const lus = await agir(() => m08.lireResultats({ classeId: s.classeId, periodeId: s.periodeId }));
      if (lus) {
        const affiches = s.resultat && s.resultat.enregistre ? s.resultat.resultats : lus.resultats;
        banniere = lus.aJour || (s.resultat && s.resultat.enregistre)
          ? el('p', { class: 'etiquette' }, 'Résultats à jour')
          : el('p', { class: 'avertissement' }, lus.raison === 'resultats_absents' ? "Les résultats de cette période ne sont pas encore calculés. Touchez « Calculer les résultats »." : "Des notes ou des réglages ont changé depuis le dernier calcul. Touchez « Calculer les résultats » pour les mettre à jour.");
        corps = [affiches.length ? tableauPeriode(affiches) : null, blocMotifs(affiches)];
      }
    }

    remplacer(
      conteneur,
      el('h1', {}, 'Calculs et classements'),
      el('div', { class: 'formulaire' }, champ('Classe', choixClasse, 'k-classe'), champ('Période', choixPeriode, 'k-periode'),
        s.periodeId !== 'annee' && el('label', { class: 'case' }, apercu, ' Aperçu provisoire (compter aussi les notes non validées)')),
      s.periodeId !== 'annee' && !s.brouillon && el('div', { class: 'actions' }, el('button', {
        class: 'bouton bouton-principal', type: 'button',
        onclick: async () => {
          const r = await agir(() => m08.calculerClasse({ classeId: s.classeId, periodeId: s.periodeId }));
          if (r) {
            s.resultat = r;
            notifier(`${r.resume.calcules} moyenne${r.resume.calcules > 1 ? 's' : ''} calculée${r.resume.calcules > 1 ? 's' : ''} sur ${r.resume.effectif} élève${r.resume.effectif > 1 ? 's' : ''}${r.resume.incomplets ? ` ; ${r.resume.incomplets} incomplet${r.resume.incomplets > 1 ? 's' : ''}` : ''}.`, 'succes');
          }
          afficher();
        },
      }, 'Calculer les résultats')),
      banniere, corps,
    );
  }

  await afficher();
}
