// core/platform.js — SEUL point d'accès aux fonctions de l'appareil :
// enregistrer/choisir un fichier, imprimer, partager, stockage persistant.
// Aucun autre fichier n'appelle directement window.print, navigator.share, etc.
// Pour la future application Play Store (Capacitor), seul CE fichier sera adapté.

import { erreur, TITRES } from './errors.js';

/** Propose le téléchargement d'un fichier. contenu = Blob, texte ou ArrayBuffer. */
export async function enregistrerFichier({ nom, contenu, type = 'application/octet-stream' }) {
  const blob = contenu instanceof Blob ? contenu : new Blob([contenu], { type });
  const url = URL.createObjectURL(blob);
  const lien = document.createElement('a');
  lien.href = url;
  lien.download = nom;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Fait choisir un fichier à l'utilisateur (galerie / fichiers du téléphone). Renvoie le File, ou null s'il annule.
 * Le champ est ajouté à la page le temps du choix : certains navigateurs de téléphone (iPhone, Android) l'exigent.
 * À appeler directement depuis un clic (sans attendre avant), sinon le navigateur bloque l'ouverture.
 */
export function choisirFichier({ accept = '' } = {}) {
  return new Promise((resolve) => {
    const champ = document.createElement('input');
    champ.type = 'file';
    champ.accept = accept;
    champ.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px';
    let fini = false;
    const terminer = (valeur) => { if (fini) return; fini = true; champ.remove(); resolve(valeur); };
    champ.addEventListener('change', () => terminer(champ.files && champ.files[0] ? champ.files[0] : null));
    champ.addEventListener('cancel', () => terminer(null));
    document.body.appendChild(champ);
    champ.click();
  });
}

/**
 * Réduit une image (photo de téléphone, souvent plusieurs Mo) pour qu'elle reste légère : côté le plus long = `cote` pixels.
 * Garde la transparence des PNG ; le reste devient JPEG. Si l'appareil ne sait pas la réduire, renvoie le fichier d'origine.
 */
export async function reduireImage(fichier, { cote = 600, qualite = 0.88 } = {}) {
  if (!fichier || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return fichier;
  try {
    const image = await createImageBitmap(fichier);
    const echelle = Math.min(1, cote / Math.max(image.width, image.height));
    const canevas = document.createElement('canvas');
    canevas.width = Math.max(1, Math.round(image.width * echelle));
    canevas.height = Math.max(1, Math.round(image.height * echelle));
    const ctx = canevas.getContext('2d');
    const png = fichier.type === 'image/png';
    if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canevas.width, canevas.height); }
    ctx.drawImage(image, 0, 0, canevas.width, canevas.height);
    const blob = await new Promise((ok) => canevas.toBlob(ok, png ? 'image/png' : 'image/jpeg', qualite));
    return blob && blob.size > 0 && (blob.size < fichier.size || fichier.size > 900 * 1024) ? blob : fichier;
  } catch {
    return fichier;
  }
}

export async function lireFichierTexte(fichier) {
  return fichier.text();
}

export async function lireFichierBinaire(fichier) {
  return fichier.arrayBuffer();
}

/** Ouvre la fenêtre d'impression du navigateur. */
export function imprimer() {
  window.print();
}

/** Partage un fichier si l'appareil le permet (téléphone). Renvoie false sinon. */
/** Copie un texte dans le presse-papiers (pour le coller dans Excel, Word ou une impression). Renvoie true si c'est fait. */
export async function copierTexte(texte) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(texte);
      return true;
    }
  } catch { /* méthode de secours */ }
  try {
    const zone = document.createElement('textarea');
    zone.value = texte;
    zone.setAttribute('readonly', '');
    zone.style.position = 'fixed';
    zone.style.opacity = '0';
    document.body.appendChild(zone);
    zone.select();
    const ok = document.execCommand('copy');
    zone.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function partagerFichier({ fichier, titre }) {
  if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
    await navigator.share({ files: [fichier], title: titre });
    return true;
  }
  return false;
}

/**
 * Demande au navigateur de ne pas effacer les données automatiquement.
 * Renvoie true si le stockage est « persistant ».
 */
export async function demanderStockagePersistant() {
  if (navigator.storage && navigator.storage.persist) {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  }
  return false;
}

/** Espace utilisé et disponible, en octets (null si le navigateur ne le dit pas). */
export async function estimationStockage() {
  if (navigator.storage && navigator.storage.estimate) {
    const { usage, quota } = await navigator.storage.estimate();
    return { utilise: usage ?? null, quota: quota ?? null };
  }
  return { utilise: null, quota: null };
}

export function estEnLigne() {
  return navigator.onLine;
}

export function exigerNavigateurCompatible() {
  if (typeof indexedDB === 'undefined') {
    throw erreur('NAVIGATEUR_INCOMPATIBLE', 'ce navigateur ne permet pas de conserver les données. Utilisez Chrome ou Edge à jour.', {
      titre: TITRES.SYSTEME,
    });
  }
}
