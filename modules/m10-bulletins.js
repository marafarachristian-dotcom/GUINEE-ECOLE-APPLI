// modules/m10-bulletins.js — MODULE 10 : bulletins PDF.
// Les bulletins sont produits UNIQUEMENT à partir des archives du Module 12 (lireArchive) : rien n'est recalculé.
// Un bulletin reflète donc exactement la version archivée ; son pied de page indique la version et l'empreinte.
// Le module n'écrit dans aucun registre. Le PDF est fabriqué sur l'appareil (m10-pdf.js), sans Internet.

import { lire, erreur, TITRES, enregistrerFichier, maintenant } from './m01-architecture.js';
import { etablissementCourant, utilisateurCourant, exigerPermission, ACTIONS } from './m02-etablissements.js';
import { lireArchive, verifierIntegrite } from './m12-archives.js';
import { genererBulletinsPdf } from './m10-pdf.js';
import { vueBulletins } from '../views/m10-bulletins.view.js';

const MODULE = 'M10';

const propre = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');

async function lireOuNull(store, id) {
  try {
    return await lire({ store, id });
  } catch (e) {
    if (e.code === 'ENREGISTREMENT_ABSENT') return null;
    throw e;
  }
}

/** Convertit le logo de l'établissement (image quelconque) en JPEG pour le PDF. Renvoie null s'il n'y en a pas ou si l'appareil ne sait pas le faire. */
async function logoEnJpeg(blob) {
  if (!blob || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null;
  try {
    const image = await createImageBitmap(blob);
    const echelle = Math.min(1, 200 / Math.max(image.width, image.height));
    const canevas = document.createElement('canvas');
    canevas.width = Math.max(1, Math.round(image.width * echelle));
    canevas.height = Math.max(1, Math.round(image.height * echelle));
    const ctx = canevas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canevas.width, canevas.height);
    ctx.drawImage(image, 0, 0, canevas.width, canevas.height);
    const jpeg = await new Promise((ok) => canevas.toBlob(ok, 'image/jpeg', 0.85));
    return jpeg ? { octets: new Uint8Array(await jpeg.arrayBuffer()), largeur: canevas.width, hauteur: canevas.height } : null;
  } catch {
    return null;
  }
}

/** Fiche d'un élève (objet simple) à partir de l'archive : tout ce que le dessin du bulletin utilise. */
export function construireFiche({ archive, resultat, ecole, anneeLibelle, editeLe }) {
  const ligne = archive.classement.find((l) => l.eleveId === resultat.eleveId) ?? null;
  const calculee = resultat.statut === 'calculee' && typeof resultat.moyenneGenerale === 'number';
  const s = archive.stats;
  return {
    ecole, anneeLibelle, periodeNom: archive.periodeNom, classeNom: archive.classeNom, effectif: archive.effectif, editeLe,
    eleve: { nom: resultat.eleve?.nom ?? '', prenom: resultat.eleve?.prenom ?? '', matricule: resultat.eleve?.matricule ?? '' },
    statut: resultat.statut, moyenneGenerale: calculee ? resultat.moyenneGenerale : null, base: resultat.base ?? 20, decimales: resultat.decimales ?? 2,
    matieres: (resultat.matieres ?? []).map((m) => ({
      nom: m.nom, coefficient: m.coefficient, maximum: m.maximum, statut: m.statut, moyenne: m.moyenne ?? null, moyenneSurBase: m.moyenneSurBase ?? null,
    })),
    totalCoefficients: calculee ? resultat.sommeCoefficients : '',
    totalPoints: calculee ? (resultat.matieres ?? []).filter((m) => m.statut === 'calculee').reduce((t, m) => t + m.moyenneSurBase * m.coefficient, 0) : null,
    rang: ligne && ligne.rang !== null ? { libelle: ligne.libelleRang, exAequo: !!ligne.exAequo, effectif: ligne.effectif } : null,
    stats: s && s.moyenneClasse !== null && s.moyenneClasse !== undefined
      ? { moyenneClasse: s.moyenneClasse, meilleure: s.meilleure, plusFaible: s.plusFaible, tauxReussite: s.effectif > 0 ? (s.reussis / s.effectif) * 100 : null }
      : null,
    motifs: (resultat.motifs ?? []).map((m) => m.message).filter(Boolean),
    trace: { archiveId: archive.id, numeroVersion: archive.numeroVersion, archiveLe: archive.archiveLe, empreinte: archive.empreinte, motif: archive.motif },
  };
}

async function preparer(classeId) {
  if (!classeId) throw erreur('CLASSE_OBLIGATOIRE', 'choisissez une classe.', { titre: TITRES.SAISIE, module: MODULE, details: { champsConcernes: ['classe'] } });
  const etab = await etablissementCourant();
  const classe = await lire({ store: 'classes', id: classeId });
  if (classe.etablissementId !== etab.id) throw erreur('AUTRE_ETABLISSEMENT', 'cette classe appartient à un autre établissement.', { titre: TITRES.ACCES, module: MODULE });
  const u = await utilisateurCourant();
  await exigerPermission({ utilisateurId: u ? u.id : undefined, action: ACTIONS.LIRE });
  return { etab, classe };
}

/**
 * Fabrique les bulletins d'une classe (ou d'un seul élève) pour une période archivée.
 * options : { classeId, periodeId, numeroVersion? (défaut : la plus récente), eleveId?, tri? : 'ordre' | 'alphabetique' | 'rang' }
 * Renvoie { octets, nomFichier, pages, numeroVersion }.
 */
export async function produireBulletins({ classeId, periodeId, numeroVersion, eleveId, tri = 'ordre' } = {}) {
  const { etab } = await preparer(classeId);
  const archive = await lireArchive({ classeId, periodeId, numeroVersion });
  if (!archive) {
    throw erreur('ARCHIVE_ABSENTE', "cette période n'est pas encore archivée. Archivez-la d'abord (menu « Archives / Historique »), les bulletins sont produits à partir de l'archive.", { titre: TITRES.INCOMPLET, module: MODULE, details: { classeId, periodeId } });
  }
  if (!(await verifierIntegrite(archive))) {
    throw erreur('ARCHIVE_ALTEREE', "l'archive ne correspond plus à son empreinte d'intégrité : les bulletins ne sont pas produits. Restaurez une sauvegarde saine.", { titre: TITRES.PROTEGE, module: MODULE, details: { archiveId: archive.id } });
  }

  let resultats = archive.resultats.slice();
  if (eleveId) {
    resultats = resultats.filter((r) => r.eleveId === eleveId);
    if (!resultats.length) throw erreur('ELEVE_ABSENT_ARCHIVE', "cet élève ne figure pas dans l'archive de cette période.", { titre: TITRES.INCOMPLET, module: MODULE });
  } else {
    const nomComplet = (r) => `${r.eleve?.nom ?? ''} ${r.eleve?.prenom ?? ''}`;
    const rangDe = (r) => archive.classement.find((l) => l.eleveId === r.eleveId)?.rang ?? Infinity;
    resultats.sort(tri === 'rang' ? (a, b) => rangDe(a) - rangDe(b) || nomComplet(a).localeCompare(nomComplet(b), 'fr', { sensitivity: 'base' })
      : tri === 'alphabetique' ? (a, b) => nomComplet(a).localeCompare(nomComplet(b), 'fr', { sensitivity: 'base' })
        : (a, b) => (a.eleve?.ordre ?? 1e9) - (b.eleve?.ordre ?? 1e9) || nomComplet(a).localeCompare(nomComplet(b), 'fr', { sensitivity: 'base' }));
  }

  const annee = await lireOuNull('annees', archive.anneeId);
  const ecole = { nom: etab.nom, adresse: etab.adresse || '', directeur: etab.directeur || '' };
  const editeLe = maintenant();
  const fiches = resultats.map((resultat) => construireFiche({ archive, resultat, ecole, anneeLibelle: annee?.libelle ?? '', editeLe }));
  const logo = await logoEnJpeg(etab.logo);
  const { octets, pages } = genererBulletinsPdf({ fiches, titre: `Bulletins ${archive.classeNom} ${archive.periodeNom}`, logo });

  const base = `bulletin_${propre(archive.classeNom)}_${propre(archive.periodeNom)}_v${archive.numeroVersion}`;
  const nomFichier = eleveId ? `${base}_${propre(fiches[0].eleve.nom)}_${propre(fiches[0].eleve.prenom)}.pdf` : `${base}_classe.pdf`;
  return { octets, nomFichier, pages, numeroVersion: archive.numeroVersion };
}

/**
 * Bulletins ANNUELS (moyenne générale de l'année, rang final, décision de passage). Les fiches sont préparées par le Module 17
 * à partir des moyennes des périodes terminées ; ce module ne fait que dessiner le PDF.
 */
export async function produireBulletinsAnnuelsPdf({ classeId, fiches, classeNom }) {
  const { etab } = await preparer(classeId);
  if (!fiches || !fiches.length) throw erreur('AUCUN_ELEVE', "cette classe n'a pas d'élèves à éditer.", { titre: TITRES.INCOMPLET, module: MODULE });
  const logo = await logoEnJpeg(etab.logo);
  const { octets, pages } = genererBulletinsPdf({ fiches, titre: `Bulletins annuels ${classeNom}`, logo });
  return { octets, nomFichier: `bulletin_annuel_${propre(classeNom)}_classe.pdf`, pages, numeroVersion: 1 };
}

/** Propose le téléchargement du PDF produit par produireBulletins. */
export async function telechargerBulletins(resultat) {
  return enregistrerFichier({ nom: resultat.nomFichier, contenu: resultat.octets, type: 'application/pdf' });
}

/** Appelé par le noyau au démarrage : branche l'écran « Bulletins ». */
export async function installer({ enregistrerVue }) {
  enregistrerVue('bulletins', vueBulletins);
}
