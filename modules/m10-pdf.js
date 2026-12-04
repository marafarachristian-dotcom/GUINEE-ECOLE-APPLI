// modules/m10-pdf.js — MODULE 10 : générateur PDF et mise en page du bulletin.
// Fichier PUR : aucun import, aucun accès à la base, à Internet ou au navigateur. Il transforme des « fiches »
// (objets simples préparés par m10-bulletins.js) en octets PDF. Police Helvetica (standard du PDF, rien à installer).
// Logo facultatif : JPEG déjà décodé en octets { octets, largeur, hauteur } (m10-bulletins.js convertit le logo).

const W = 595;
const H = 842;
const LARG = ('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 '
  + '278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 '
  + '278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584')
  .split(' ').map(Number);
const CP1252 = { 'œ': 0x9c, 'Œ': 0x8c, '€': 0x80, '’': 0x92, '‘': 0x91, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97, '…': 0x85, '•': 0x95 };

/** Texte Unicode → chaîne d'octets cp1252, échappée pour un texte PDF. Caractère inconnu → « ? ». */
function enc(s) {
  let o = '';
  for (const ch of String(s).normalize('NFC')) {
    const c = ch.codePointAt(0);
    const b = CP1252[ch] !== undefined ? CP1252[ch] : (c < 256 && !(c >= 0x80 && c <= 0x9f) ? c : 63);
    const t = String.fromCharCode(b);
    o += t === '(' || t === ')' || t === '\\' ? `\\${t}` : t;
  }
  return o;
}

export function mesurer(s, size, gras) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.normalize('NFD').charCodeAt(0);
    w += c >= 32 && c <= 126 ? LARG[c - 32] : (ch === 'œ' || ch === 'æ' ? 889 : ch === '’' ? 222 : 556);
  }
  return (w * size / 1000) * (gras ? 1.07 : 1);
}

/** Coupe un texte en lignes qui tiennent dans maxW. */
export function couper(s, size, gras, maxW) {
  const lignes = [];
  String(s || '').split('\n').forEach((para) => {
    let cur = '';
    para.split(/\s+/).filter(Boolean).forEach((mot) => {
      const test = cur ? `${cur} ${mot}` : mot;
      if (mesurer(test, size, gras) <= maxW || !cur) cur = test; else { lignes.push(cur); cur = mot; }
    });
    lignes.push(cur);
  });
  return lignes;
}

const f = (n) => String(+n.toFixed(2));

class Page {
  constructor() { this.o = []; }

  rect(x, y, w, h, mode, rgb, rgbTrait) {
    const p = [];
    if (rgb) p.push(`${rgb.join(' ')} rg`);
    if (rgbTrait) p.push(`${rgbTrait.join(' ')} RG`);
    p.push(`${f(x)} ${f(H - y - h)} ${f(w)} ${f(h)} re ${mode}`);
    this.o.push(`q ${p.join(' ')} Q`);
  }

  line(x1, y1, x2, y2, rgb = [0.6, 0.6, 0.6], lw = 0.5) {
    this.o.push(`q ${lw} w ${rgb.join(' ')} RG ${f(x1)} ${f(H - y1)} m ${f(x2)} ${f(H - y2)} l S Q`);
  }

  image(x, y, w, h) { this.o.push(`q ${f(w)} 0 0 ${f(h)} ${f(x)} ${f(H - y - h)} cm /Im1 Do Q`); }

  /** y = ligne de base, mesurée depuis le haut. font : 1 normal, 2 gras, 3 italique. */
  text(s, x, y, { size = 10, font = 1, align = 'l', color = [0, 0, 0] } = {}) {
    const tw = mesurer(s, size, font === 2);
    const xx = align === 'c' ? x - tw / 2 : align === 'r' ? x - tw : x;
    this.o.push(`q ${color.join(' ')} rg BT /F${font} ${size} Tf ${f(xx)} ${f(H - y)} Td (${enc(s)}) Tj ET Q`);
  }
}

/** Assemble les pages en un fichier PDF (octets). */
export function serialiser(pages, titre, logo = null) {
  const objs = [];
  const base = 8; // 1 catalogue, 2 pages, 3-5 polices, 6 infos, 7 image (réservé), pages à partir de 8
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${base + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique'].forEach((n, i) => {
    objs[3 + i] = `<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`;
  });
  objs[6] = `<< /Title (${enc(titre)}) /Producer (GUINEE ECOLE M10) >>`;
  if (logo) {
    let bin = '';
    for (let i = 0; i < logo.octets.length; i++) bin += String.fromCharCode(logo.octets[i]);
    objs[7] = `<< /Type /XObject /Subtype /Image /Width ${logo.largeur} /Height ${logo.hauteur} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bin.length} >>\nstream\n${bin}\nendstream`;
  } else {
    objs[7] = '<< >>';
  }
  pages.forEach((p, i) => {
    const flux = p.o.join('\n');
    objs[base + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> /XObject << /Im1 7 0 R >> >> /Contents ${base + i * 2 + 1} 0 R >>`;
    objs[base + i * 2 + 1] = `<< /Length ${flux.length} >>\nstream\n${flux}\nendstream`;
  });
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const off = [];
  for (let i = 1; i < objs.length; i++) { off[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(off[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const u = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) u[i] = out.charCodeAt(i) & 255;
  return u;
}

// ------------------------------------------------------------------ mise en page du bulletin

const VERT = [0, 0.584, 0.322];
const JAUNE = [0.988, 0.82, 0.086];
const ROUGE = [0.808, 0.067, 0.149];
const FOND = [0.93, 0.96, 0.94];
const SOMBRE = [0.08, 0.32, 0.2];
const GRIS = [0.35, 0.35, 0.35];

export const nf = (n, decimales = 2) => (n === null || n === undefined || Number.isNaN(n) ? '—' : Number(n).toFixed(decimales).replace('.', ','));

/** Mention selon la moyenne, ramenée sur 20 quel que soit le barème. */
export function mention(moyenne, base = 20) {
  if (moyenne === null || moyenne === undefined) return '—';
  const m = (moyenne * 20) / (base || 20);
  return m >= 16 ? 'Très bien' : m >= 14 ? 'Bien' : m >= 12 ? 'Assez bien' : m >= 10 ? 'Passable' : m >= 8 ? 'Insuffisant' : 'Faible';
}

const dateFR = (d) => new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
const rangTexte = (r) => (r ? `${r.libelle}${r.exAequo ? ' ex æquo' : ''} / ${r.effectif}` : 'Non classé');

/**
 * Dessine un bulletin. fiche : {
 *   ecole:{nom,adresse,directeur}, anneeLibelle, periodeNom, classeNom, effectif,
 *   eleve:{nom,prenom,matricule}, statut, moyenneGenerale, base, decimales,
 *   matieres:[{nom,coefficient,maximum,statut,moyenne,moyenneSurBase}], totalCoefficients, totalPoints,
 *   rang:{libelle,exAequo,effectif}|null, stats:{moyenneClasse,meilleure,plusFaible,tauxReussite}|null, motifs:[texte],
 *   trace:{archiveId,numeroVersion,archiveLe,empreinte,motif}
 * }
 */
export function dessinerBulletin(pg, fiche, avecLogo) {
  const E = fiche.ecole;
  const X = 36;
  const LW = W - 72;
  const dec = fiche.decimales ?? 2;
  const base = fiche.base ?? 20;

  pg.rect(0, 0, W / 3, 6, 'f', ROUGE); pg.rect(W / 3, 0, W / 3, 6, 'f', JAUNE); pg.rect((2 * W) / 3, 0, W / 3 + 1, 6, 'f', VERT);

  const gx = avecLogo ? X + 52 : X;
  if (avecLogo) pg.image(X, 16, 44, 44);
  pg.text('RÉPUBLIQUE DE GUINÉE', gx, 30, { size: 9, font: 2 });
  pg.text('Travail – Justice – Solidarité', gx, 42, { size: 8, font: 3, color: GRIS });
  pg.text('Ministère de l’Éducation nationale', gx, 54, { size: 8, color: GRIS });
  couper(E.nom || '', 11, true, 230).slice(0, 2).forEach((l, i) => pg.text(l, W - X, 30 + i * 13, { size: 11, font: 2, align: 'r' }));
  if (E.adresse) pg.text(couper(E.adresse, 8, false, 230)[0], W - X, 58, { size: 8, align: 'r', color: GRIS });

  pg.text(fiche.annuel ? 'BULLETIN ANNUEL' : 'BULLETIN DE NOTES', W / 2, 98, { size: 18, font: 2, align: 'c', color: SOMBRE });
  pg.text(`${fiche.periodeNom}   —   Année scolaire ${fiche.anneeLibelle}`, W / 2, 115, { size: 10, align: 'c' });

  pg.rect(X, 128, LW, 52, 'B', FOND, VERT);
  pg.text('Nom et prénoms :', X + 10, 148, { size: 9, color: GRIS });
  pg.text(couper(`${(fiche.eleve.nom || '').toUpperCase()} ${fiche.eleve.prenom || ''}`.trim(), 11, true, 190)[0] || '', X + 100, 148, { size: 11, font: 2 });
  pg.text('Matricule :', X + 10, 166, { size: 9, color: GRIS });
  pg.text(fiche.eleve.matricule || '—', X + 100, 166, { size: 10 });
  pg.text('Classe :', X + 320, 148, { size: 9, color: GRIS });
  pg.text(couper(fiche.classeNom, 10, true, 110)[0] || '', X + 365, 148, { size: 10, font: 2 });
  pg.text('Effectif :', X + 320, 166, { size: 9, color: GRIS });
  pg.text(String(fiche.effectif), X + 365, 166, { size: 10 });

  // Tableau des matières
  const cols = [190, 45, 65, 65, 158];
  const xs = [X];
  for (let i = 1; i < cols.length; i++) xs[i] = xs[i - 1] + cols[i - 1];
  const top = 196;
  const bas = 520;
  const n = fiche.matieres.length;
  const rh = Math.max(11, Math.min(20, (bas - top) / (n + 2)));
  const fs = rh >= 16 ? 9.5 : rh >= 14 ? 8.5 : rh >= 12 ? 7.5 : 6.8;
  const ligneBase = (y) => y + rh / 2 + fs * 0.35;

  pg.rect(X, top, LW, rh, 'f', SOMBRE);
  [`Matière`, 'Coef.', `Moy. /${base}`, 'Points', 'Appréciation'].forEach((h, i) => {
    const gauche = i === 0 || i === 4;
    pg.text(h, gauche ? xs[i] + 6 : xs[i] + cols[i] / 2, ligneBase(top), { size: fs, font: 2, color: [1, 1, 1], align: gauche ? 'l' : 'c' });
  });
  let y = top + rh;
  fiche.matieres.forEach((m, i) => {
    if (i % 2) pg.rect(X, y, LW, rh, 'f', FOND);
    const calculee = m.statut === 'calculee' && m.moyenneSurBase !== null && m.moyenneSurBase !== undefined;
    const dispensee = m.statut === 'dispensee';
    pg.text(couper(m.nom || '', fs, false, cols[0] - 10)[0] || '', xs[0] + 6, ligneBase(y), { size: fs });
    pg.text(dispensee ? '—' : String(m.coefficient), xs[1] + cols[1] / 2, ligneBase(y), { size: fs, align: 'c' });
    pg.text(calculee ? nf(m.moyenneSurBase, dec) : dispensee ? 'dispensé(e)' : 'incomplète', xs[2] + cols[2] / 2, ligneBase(y), {
      size: fs, font: calculee ? 2 : 3, align: 'c', color: calculee && (m.moyenneSurBase * 20) / base < 10 ? ROUGE : (calculee ? [0, 0, 0] : GRIS),
    });
    pg.text(calculee ? nf(m.moyenneSurBase * m.coefficient, dec) : '—', xs[3] + cols[3] / 2, ligneBase(y), { size: fs, align: 'c' });
    pg.text(calculee ? mention(m.moyenneSurBase, base) : '—', xs[4] + 6, ligneBase(y), { size: fs, color: GRIS });
    y += rh;
  });
  pg.rect(X, y, LW, rh, 'B', [0.85, 0.92, 0.88], VERT);
  pg.text('TOTAL', xs[0] + 6, ligneBase(y), { size: fs, font: 2 });
  pg.text(String(fiche.totalCoefficients ?? ''), xs[1] + cols[1] / 2, ligneBase(y), { size: fs, font: 2, align: 'c' });
  pg.text(fiche.totalPoints === null ? '—' : nf(fiche.totalPoints, dec), xs[3] + cols[3] / 2, ligneBase(y), { size: fs, font: 2, align: 'c' });
  pg.rect(X, top, LW, y + rh - top, 'S', null, VERT);

  // Synthèse
  const sy = y + rh + 14;
  const bw = (LW - 16) / 3;
  const bh = 54;
  const boite = (i, titre, valeur, couleur) => {
    const bx = X + i * (bw + 8);
    pg.rect(bx, sy, bw, bh, 'B', [1, 1, 1], VERT);
    pg.text(titre, bx + bw / 2, sy + 14, { size: 8, align: 'c', color: GRIS });
    pg.text(valeur, bx + bw / 2, sy + 38, { size: valeur.length > 12 ? 12 : 17, font: 2, align: 'c', color: couleur });
  };
  const mg = fiche.moyenneGenerale;
  boite(0, `MOYENNE GÉNÉRALE /${base}`, nf(mg, dec), mg !== null && (mg * 20) / base < 10 ? ROUGE : SOMBRE);
  boite(1, 'RANG', rangTexte(fiche.rang), SOMBRE);
  if (fiche.annuel) boite(2, 'DÉCISION', fiche.decisionCourte ?? '—', fiche.decisionCourte === 'NON ADMIS(E)' ? ROUGE : SOMBRE);
  else boite(2, 'MENTION', mention(mg, base), SOMBRE);

  // Statistiques de la classe
  const cy = sy + bh + 8;
  pg.rect(X, cy, LW, 24, 'f', FOND);
  const s = fiche.stats;
  pg.text(s
    ? `Classe — moyenne : ${nf(s.moyenneClasse, dec)}     plus forte : ${nf(s.meilleure, dec)}     plus faible : ${nf(s.plusFaible, dec)}     réussite : ${s.tauxReussite === null ? '—' : `${nf(s.tauxReussite, 0)} %`}`
    : 'Statistiques de classe non disponibles.', W / 2, cy + 15.5, { size: 8.5, align: 'c' });

  // Observations
  const oy = cy + 34;
  pg.rect(X, oy, LW, 66, 'S', null, VERT);
  pg.text('Observations du conseil de classe', X + 8, oy + 13, { size: 8.5, font: 2, color: SOMBRE });
  const obs = mg === null
    ? `Moyenne générale non calculée : ${(fiche.motifs && fiche.motifs[0]) || 'notes manquantes.'}`
    : (fiche.annuel ? (fiche.observationAnnuelle || '') : `Résultats ${mention(mg, base).toLowerCase()}.`);
  couper(obs, 9, false, LW - 16).slice(0, 4).forEach((l, i) => pg.text(l, X + 8, oy + 28 + i * 11, { size: 9 }));

  // Signatures
  const gy = oy + 66 + 22;
  pg.text(`Édité le ${dateFR(fiche.editeLe)}`, W - X, gy, { size: 9, align: 'r' });
  pg.text('Le parent / tuteur', X + 70, gy + 22, { size: 9, font: 2, align: 'c' });
  pg.text('Le Directeur', W - X - 90, gy + 22, { size: 9, font: 2, align: 'c' });
  if (E.directeur) pg.text(E.directeur, W - X - 90, gy + 58, { size: 8.5, align: 'c', color: GRIS });

  // Pied de page : traçabilité (le bulletin reflète exactement l'archive citée)
  const t = fiche.trace;
  pg.line(X, 806, W - X, 806);
  if (fiche.annuel) { pg.text(`Bulletin annuel calculé le ${dateFR(fiche.editeLe)} à partir des moyennes des périodes terminées.`, X, 818, { size: 7, color: GRIS }); return; }
  pg.text(`Archive ${t.numeroVersion > 1 ? `version ${t.numeroVersion}` : 'version 1'}  ·  archivée le ${dateFR(t.archiveLe)}  ·  empreinte ${String(t.empreinte).slice(-12)}`, X, 818, { size: 7, color: GRIS });
  if (t.numeroVersion > 1 && t.motif) pg.text(`Version corrigée — motif : ${t.motif}`.slice(0, 120), X, 828, { size: 7, font: 3, color: ROUGE });
}

/** Fiches → octets PDF (une page par fiche). */
export function genererBulletinsPdf({ fiches, titre, logo = null }) {
  const pages = fiches.map((fiche) => { const p = new Page(); dessinerBulletin(p, fiche, !!logo); return p; });
  return { octets: serialiser(pages, titre, logo), pages: pages.length };
}
