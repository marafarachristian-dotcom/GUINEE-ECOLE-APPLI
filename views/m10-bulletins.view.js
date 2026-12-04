// views/m10-bulletins.view.js — Écran « Bulletins ».
// N'appelle que l'API de M10, la lecture des archives (M12), les Modules 2 et 3 (lecture) et la façade du Module 1.

import { el, notifier, afficherErreur, depuisException } from '../modules/m01-architecture.js';
import * as m10 from '../modules/m10-bulletins.js';
import { listerArchives, versionsArchive } from '../modules/m12-archives.js';
import { etablissementCourant } from '../modules/m02-etablissements.js';
import { anneeCourante, listerAnnees, listerClasses } from '../modules/m03-annees-classes.js';

const remplacer = (conteneur, ...noeuds) => conteneur.replaceChildren(...noeuds.filter((n) => n !== null && n !== undefined && n !== false && n !== ''));
const champ = (libelle, controle, id) => el('div', { class: 'champ' }, el('label', { for: id }, libelle), controle);
const ouNull = (promesse, ...codes) => promesse.catch((e) => { if (codes.includes(e.code)) return null; throw e; });
const dateHeure = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export async function vueBulletins(conteneur) {
  let anneeId = null;
  let classeId = null;
  let periodeId = null;
  let numeroVersion = null;
  let eleveId = '';
  let tri = 'ordre';

  async function afficher() {
    let annees;
    try {
      annees = await listerAnnees({ etablissementId: (await etablissementCourant()).id });
    } catch (e) {
      if (e.code === 'ETABLISSEMENT_NON_CHOISI') {
        remplacer(conteneur, el('h1', {}, 'Bulletins'), el('p', { class: 'avertissement' }, "Choisissez ou créez d'abord votre établissement (menu « Établissements »)."));
        return;
      }
      afficherErreur(depuisException(e, 'M10'));
      return;
    }
    const courante = await ouNull(anneeCourante(), 'ANNEE_NON_CHOISIE', 'ETABLISSEMENT_NON_CHOISI');
    if (!anneeId || !annees.some((a) => a.id === anneeId)) anneeId = courante?.id ?? annees[0]?.id ?? null;
    const classes = anneeId ? await listerClasses({ anneeId }) : [];
    if (!classes.some((c) => c.id === classeId)) classeId = classes[0]?.id ?? null;

    let archivees = [];
    let versions = [];
    let erreurChargement = null;
    if (classeId) {
      try {
        archivees = await listerArchives({ classeId });
        if (!archivees.some((a) => a.periodeId === periodeId)) { periodeId = archivees[0]?.periodeId ?? null; numeroVersion = null; }
        if (periodeId) {
          versions = await versionsArchive({ classeId, periodeId });
          if (!versions.some((v) => v.numeroVersion === numeroVersion)) numeroVersion = versions[versions.length - 1]?.numeroVersion ?? null;
        }
      } catch (e) {
        erreurChargement = depuisException(e, 'M10');
      }
    }
    const archive = versions.find((v) => v.numeroVersion === numeroVersion) ?? null;
    if (archive && eleveId && !archive.resultats.some((r) => r.eleveId === eleveId)) eleveId = '';

    const selAnnee = el('select', { id: 'm10-annee' }, annees.map((a) => el('option', { value: a.id, selected: a.id === anneeId }, a.libelle)));
    selAnnee.addEventListener('change', () => { anneeId = selAnnee.value; classeId = null; periodeId = null; eleveId = ''; afficher(); });
    const selClasse = el('select', { id: 'm10-classe' }, classes.map((c) => el('option', { value: c.id, selected: c.id === classeId }, c.nom)));
    selClasse.addEventListener('change', () => { classeId = selClasse.value; periodeId = null; eleveId = ''; afficher(); });
    const selPeriode = el('select', { id: 'm10-periode' }, archivees.map((a) => el('option', { value: a.periodeId, selected: a.periodeId === periodeId }, a.periodeNom)));
    selPeriode.addEventListener('change', () => { periodeId = selPeriode.value; numeroVersion = null; eleveId = ''; afficher(); });
    const selVersion = el('select', { id: 'm10-version' }, versions.map((v) => el('option', { value: String(v.numeroVersion), selected: v.numeroVersion === numeroVersion }, `Version ${v.numeroVersion} — ${dateHeure(v.archiveLe)}`)));
    selVersion.addEventListener('change', () => { numeroVersion = Number(selVersion.value); afficher(); });
    const selEleve = el('select', { id: 'm10-eleve' },
      el('option', { value: '', selected: eleveId === '' }, 'Toute la classe'),
      (archive?.resultats ?? []).map((r) => el('option', { value: r.eleveId, selected: r.eleveId === eleveId }, `${r.eleve?.nom ?? ''} ${r.eleve?.prenom ?? ''}`.trim())));
    selEleve.addEventListener('change', () => { eleveId = selEleve.value; });
    const selTri = el('select', { id: 'm10-tri' }, [['ordre', 'Ordre de la liste de classe'], ['alphabetique', 'Ordre alphabétique'], ['rang', 'Par rang']]
      .map(([v, l]) => el('option', { value: v, selected: v === tri }, l)));
    selTri.addEventListener('change', () => { tri = selTri.value; });

    const bouton = el('button', { class: 'bouton bouton-principal', type: 'button', id: 'm10-produire', disabled: !archive }, 'Produire les bulletins (PDF)');
    bouton.addEventListener('click', async () => {
      try {
        bouton.disabled = true;
        const r = await m10.produireBulletins({ classeId, periodeId, numeroVersion, eleveId: eleveId || undefined, tri });
        await m10.telechargerBulletins(r);
        notifier(`${r.pages} bulletin${r.pages > 1 ? 's' : ''} produit${r.pages > 1 ? 's' : ''} (version ${r.numeroVersion} de l'archive).`, 'succes');
      } catch (e) {
        afficherErreur(depuisException(e, 'M10'));
      }
      bouton.disabled = !archive;
    });

    remplacer(
      conteneur,
      el('h1', {}, 'Bulletins'),
      el('p', { class: 'champ-aide' }, "Les bulletins sont produits à partir des résultats archivés (menu « Archives / Historique ») : ils sont identiques à l'archive, jamais recalculés."),
      el('div', { class: 'formulaire-ligne' }, champ('Année scolaire', selAnnee, 'm10-annee'), champ('Classe', selClasse, 'm10-classe'), champ('Période archivée', selPeriode, 'm10-periode'), champ('Version', selVersion, 'm10-version')),
      el('div', { class: 'formulaire-ligne' }, champ('Élève', selEleve, 'm10-eleve'), champ('Tri (classe entière)', selTri, 'm10-tri'), bouton),
      !classes.length && el('p', { class: 'avertissement' }, 'Aucune classe dans cette année scolaire.'),
      classeId && !archivees.length && !erreurChargement && el('p', { class: 'avertissement' }, "Aucune période n'est archivée pour cette classe. Archivez d'abord la période (menu « Archives / Historique »)."),
      erreurChargement && el('p', { class: 'avertissement' }, erreurChargement.texteAffiche || erreurChargement.message),
      archive && archive.numeroVersion > 1 && el('p', { class: 'champ-aide' }, `Version corrigée — motif : ${archive.motif}`),
    );
  }

  await afficher();
}
