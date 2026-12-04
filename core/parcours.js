// core/parcours.js — Barre « Votre parcours » : montre les étapes dans l'ordre, ce qui est fait, et la prochaine à faire.
// Lecture seule (n'écrit rien). Se met à jour toute seule à chaque changement de données.

import { lister, lire } from './db.js';
import { ecouter } from './events.js';
import { el } from './ui.js';

async function lireParametre(cle, defaut = null) {
  try { return (await lire({ store: 'parametres', id: cle })).valeur; } catch { return defaut; }
}

const ETAPES = [
  { cle: 'etablissement', titre: 'Établissement', route: 'etablissements', aide: 'Créez votre école.' },
  { cle: 'annee', titre: 'Année scolaire', route: 'annees', aide: 'Créez l\'année (ex. 2026-2027) puis choisissez-la.' },
  { cle: 'classe', titre: 'Classe', route: 'classes', aide: 'Créez une classe (ex. CE1 A).' },
  { cle: 'eleves', titre: 'Élèves', route: 'eleves', aide: 'Ajoutez les noms et prénoms des élèves de la classe.' },
  { cle: 'matieres', titre: 'Matières', route: 'matieres', aide: 'Ajoutez les matières de la classe avec leur coefficient.' },
  { cle: 'notes', titre: 'Notes', route: 'notes', aide: 'Saisissez les notes de la composition.' },
  { cle: 'resultats', titre: 'Résultats', route: 'resultats', aide: 'Total, moyenne, classement et bulletins.' },
];

async function etat() {
  const e = { etablissement: 0, annee: 0, classe: 0, eleves: 0, matieres: 0, notes: 0, resultats: 0 };
  try {
    const etabId = await lireParametre('etablissementCourantId', null);
    if (!etabId) return e;
    const etab = await lire({ store: 'etablissements', id: etabId });
    if (etab.archive) return e;
    e.etablissement = 1;
    const anneeId = await lireParametre(`anneeCourante:${etabId}`, null);
    if (!anneeId) return e;
    const annee = await lire({ store: 'annees', id: anneeId });
    if (annee.archive) return e;
    e.annee = 1;
    const classes = (await lister({ store: 'classes', index: 'anneeId', valeur: anneeId })).filter((c) => !c.archive);
    e.classe = classes.length;
    for (const c of classes) {
      e.eleves += (await lister({ store: 'eleves', index: 'classeId', valeur: c.id })).length;
      e.matieres += (await lister({ store: 'matieres_classes', index: 'classeId', valeur: c.id })).length;
      const evals = await lister({ store: 'evaluations', index: 'classeId_periodeId', plage: { min: [c.id, ''], max: [c.id, '￿'] } });
      for (const ev of evals) e.notes += (await lister({ store: 'notes', index: 'evaluationId', valeur: ev.id })).length;
      e.resultats += (await lister({ store: 'resultats', index: 'classeId_periodeId', plage: { min: [c.id, ''], max: [c.id, '￿'] } })).length;
    }
  } catch { /* base pas prête ou donnée absente : on affiche ce qu'on sait */ }
  return e;
}

const fait = (cle, e) => (cle === 'etablissement' || cle === 'annee' ? e[cle] > 0 : e[cle] > 0);

async function dessiner(barre) {
  const e = await etat();
  const routeActive = location.hash.replace(/^#\/?/, '');
  const suivante = ETAPES.find((s) => !fait(s.cle, e));
  const pastilles = ETAPES.map((s, i) => {
    const ok = fait(s.cle, e);
    const estSuivante = s === suivante;
    return el(
      'a', {
        href: `#/${s.route}`,
        class: `etape${ok ? ' faite' : ''}${estSuivante ? ' suivante' : ''}${s.route === routeActive ? ' ici' : ''}`,
        title: s.aide,
      },
      `${ok ? '✓' : i + 1} ${s.titre}`,
    );
  });
  const retour = el('button', { class: 'bouton', type: 'button', onclick: () => history.back() }, '← Retour');
  barre.replaceChildren(
    el('div', { class: 'parcours-ligne' }, retour, el('strong', {}, 'Votre parcours :'), ...pastilles),
    suivante
      ? el('div', { class: 'parcours-suite' }, 'Prochaine étape : ', el('a', { href: `#/${suivante.route}` }, `${suivante.titre}`), ` — ${suivante.aide}`)
      : el('div', { class: 'parcours-suite' }, 'Tout est prêt : vous pouvez calculer les résultats et imprimer les bulletins.'),
  );
}

let minuteur = null;

export function installerParcours() {
  if (document.getElementById('parcours')) return;
  const barre = el('div', { id: 'parcours', 'aria-label': 'Votre parcours' });
  document.getElementById('contenu').before(barre);
  document.body.classList.add('avec-parcours');
  const rafraichir = () => { clearTimeout(minuteur); minuteur = setTimeout(() => dessiner(barre), 150); };
  ecouter('donnees:change', rafraichir);
  window.addEventListener('hashchange', rafraichir);
  rafraichir();
}
