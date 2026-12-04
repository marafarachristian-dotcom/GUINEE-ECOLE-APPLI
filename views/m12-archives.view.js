// views/m12-archives.view.js — Écran « Archives / Historique ».
// N'appelle que l'API du module (m12), la lecture des Modules 2 et 3 et la façade du Module 1.

import { el, notifier, afficherErreur, depuisException, confirmer } from '../modules/m01-architecture.js';
import * as m12 from '../modules/m12-archives.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerAnnees, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const nombre = (v) => (v === null || v === undefined ? '—' : String(v).replace('.', ','));
const dateHeure = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export async function vueArchives(conteneur) {
  let anneeId = null;
  let classeId = null;
  let periodeId = null;
  let detail = null; // { classeId, periodeId }
  let motif = '';

  async function agir(action, message) {
    try {
      await action();
      if (message) notifier(message, 'succes');
    } catch (e) {
      afficherErreur(depuisException(e, 'M12'));
    }
    await afficher();
  }

  async function archiver() {
    const lancer = (confirme) => m12.archiverPeriode({ classeId, periodeId, motif, confirme });
    try {
      await lancer(false);
    } catch (e) {
      if (e.code !== 'RESULTATS_INCOMPLETS') {
        if (e.code === 'AUCUN_CHANGEMENT') notifier(e.message, 'information');
        else afficherErreur(depuisException(e, 'M12'));
        return afficher();
      }
      if (!(await confirmer({ titre: 'Archiver des résultats incomplets ?', message: e.message, libelleOui: 'Archiver quand même', danger: true }))) return afficher();
      try {
        await lancer(true);
      } catch (e2) {
        afficherErreur(depuisException(e2, 'M12'));
        return afficher();
      }
    }
    motif = '';
    notifier('Résultats archivés.', 'succes');
    detail = { classeId, periodeId };
    return afficher();
  }

  async function panneauDetail() {
    if (!detail) return null;
    const versions = await m12.versionsArchive(detail);
    if (!versions.length) return null;
    const derniere = versions[versions.length - 1];
    const lignes = versions.map((v, i) => {
      const diffs = i > 0 ? m12.comparerVersions(versions[i - 1], v) : [];
      return el('li', {},
        el('strong', {}, `Version ${v.numeroVersion}`), ` — ${dateHeure(v.archiveLe)}`,
        v.motif ? ` — motif : ${v.motif}` : '',
        diffs.length ? ` — ${diffs.length} élève${diffs.length > 1 ? 's' : ''} modifié${diffs.length > 1 ? 's' : ''} par rapport à la version ${versions[i - 1].numeroVersion}` : '',
        ' ', el('button', { class: 'bouton', type: 'button', onclick: () => agir(() => m12.exporterArchive({ ...detail, numeroVersion: v.numeroVersion })) }, 'Exporter (JSON)'));
    });
    return el('section', { class: 'carte', id: 'm12-detail' },
      el('h2', {}, `${derniere.classeNom} — ${derniere.periodeNom}`),
      el('p', { class: 'champ-aide' }, 'Une archive ne peut jamais être modifiée : une correction crée une nouvelle version, et les anciennes restent consultables.'),
      el('ul', {}, lignes),
      el('h3', {}, `Classement archivé (version ${derniere.numeroVersion})`),
      el('div', { class: 'tableau-defilant' }, el('table', { class: 'tableau' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Rang'), el('th', {}, 'Élève'), el('th', {}, 'Moyenne'))),
        el('tbody', {}, derniere.classement.map((l) => el('tr', {},
          el('td', {}, l.rang === null ? 'Non classé' : `${l.libelleRang}${l.exAequo ? ' ex æquo' : ''}`),
          el('td', {}, `${l.nom} ${l.prenom}`.trim()),
          el('td', { class: 'num' }, nombre(l.moyenne))))))));
  }

  async function afficher() {
    let annees;
    try {
      annees = await listerAnnees({ etablissementId: (await etablissementCourant()).id });
    } catch (e) {
      if (e.code === 'ETABLISSEMENT_NON_CHOISI') {
        remplacer(conteneur, el('h1', {}, 'Archives / Historique'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
        return;
      }
      afficherErreur(depuisException(e, 'M12'));
      return;
    }
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE', 'ETABLISSEMENT_NON_CHOISI');
    if (!anneeId || !annees.some((a) => a.id === anneeId)) anneeId = courante?.id ?? annees[0]?.id ?? null;
    const classes = anneeId ? await listerClasses({ anneeId }) : [];
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;

    let periodes = [];
    let archives = [];
    let erreurChargement = null;
    if (classeId) {
      try {
        periodes = await m12.periodesArchivables({ classeId });
        if (!periodes.some((p) => p.periodeId === periodeId)) periodeId = periodes[0]?.periodeId ?? null;
        archives = await m12.listerArchives({ classeId });
      } catch (e) {
        erreurChargement = depuisException(e, 'M12');
      }
    }
    const dejaArchivee = archives.some((a) => a.periodeId === periodeId);

    const selAnnee = el('select', { id: 'm12-annee' }, annees.map((a) => el('option', { value: a.id, selected: a.id === anneeId }, a.libelle)));
    selAnnee.addEventListener('change', () => { anneeId = selAnnee.value; classeId = null; periodeId = null; detail = null; afficher(); });
    const selClasse = el('select', { id: 'm12-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    selClasse.addEventListener('change', () => { classeId = selClasse.value; periodeId = null; detail = null; afficher(); });
    const selPeriode = el('select', { id: 'm12-periode' }, periodes.map((p) => el('option', { value: p.periodeId, selected: p.periodeId === periodeId }, p.libelle)));
    selPeriode.addEventListener('change', () => { periodeId = selPeriode.value; afficher(); });
    const champMotif = el('input', { type: 'text', id: 'm12-motif', value: motif, placeholder: dejaArchivee ? 'Motif de la correction (obligatoire)' : 'Motif (facultatif)' });
    champMotif.addEventListener('input', () => { motif = champMotif.value; });

    const bouton = el('button', { class: 'bouton bouton-principal', type: 'button', id: 'm12-archiver', disabled: !periodeId },
      dejaArchivee ? 'Créer une nouvelle version' : 'Archiver cette période');
    bouton.addEventListener('click', archiver);
    const verifier = el('button', { class: 'bouton', type: 'button', id: 'm12-verifier', disabled: !archives.length }, "Vérifier l'intégrité");
    verifier.addEventListener('click', async () => {
      try {
        const r = await m12.verifierArchivesClasse({ classeId });
        notifier(r.ok ? `${r.total} archive${r.total > 1 ? 's' : ''} intacte${r.total > 1 ? 's' : ''}.` : `Archives altérées : ${r.alterees.join(', ')}`, r.ok ? 'succes' : 'erreur');
      } catch (e) {
        afficherErreur(depuisException(e, 'M12'));
      }
    });

    remplacer(
      conteneur,
      el('h1', {}, 'Archives / Historique'),
      el('div', { class: 'formulaire-ligne' }, champ('Année scolaire', selAnnee, 'm12-annee'), champ('Classe', selClasse, 'm12-classe'), champ('Période', selPeriode, 'm12-periode'), champ('Motif', champMotif, 'm12-motif'), bouton, verifier),
      !classes.length && el('p', { class: 'avertissement' }, 'Aucune classe dans cette année scolaire.'),
      classeId && !periodes.length && !erreurChargement && el('p', { class: 'avertissement' }, "Aucun résultat n'est encore calculé pour cette classe : calculez les moyennes (menu « Calculs et classements ») avant d'archiver."),
      erreurChargement && el('p', { class: 'avertissement' }, erreurChargement.texteAffiche || erreurChargement.message),
      archives.length > 0 && el('div', { class: 'tableau-defilant' }, el('table', { class: 'tableau', id: 'm12-tableau' },
        el('thead', {}, el('tr', {}, ['Période', 'Version', 'Archivée le', 'Élèves', 'Moyenne de la classe', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, archives.map((a) => el('tr', {},
          el('td', {}, a.periodeNom), el('td', {}, `v${a.numeroVersion}${a.nbVersions > 1 ? ` (${a.nbVersions} versions)` : ''}`), el('td', {}, dateHeure(a.archiveLe)),
          el('td', { class: 'num' }, String(a.effectif)), el('td', { class: 'num' }, nombre(a.stats?.moyenneClasse)),
          el('td', {}, el('button', { class: 'bouton', type: 'button', onclick: () => { detail = { classeId: a.classeId, periodeId: a.periodeId }; afficher(); } }, 'Voir'))))))),
      classeId && !archives.length && periodes.length > 0 && el('p', {}, "Aucune période n'est encore archivée pour cette classe."),
      await panneauDetail().catch(() => null),
    );
  }

  await afficher();
}
