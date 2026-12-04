// core/registre.js — Liste des modules installés.
// Quand un module est validé, AJOUTEZ UNE LIGNE ici (et rien d'autre dans le noyau).
// Chaque module listé doit exporter une fonction installer({ enregistrerVue, MENU }).

export const MODULES = [
  '../modules/m01-architecture.js',
  '../modules/m02-etablissements.js',
  '../modules/m03-annees-classes.js',
  '../modules/m04-eleves.js',
  '../modules/m05-matieres-baremes.js',
  '../modules/m06-evaluations-periodes.js',
  '../modules/m07-saisie.js',
  '../modules/m08-calcul.js',
  '../modules/m09-classement.js',
  '../modules/m12-archives.js',
  '../modules/m10-bulletins.js',
  '../modules/m11-export-excel.js',
  '../modules/m13-tableau-bord.js',
  '../modules/m17-resultats.js',
  '../modules/m14-sauvegarde.js',
  '../modules/m15-horsligne-sync.js',
  '../modules/m16-licence.js',
];

// Portail d'accès (Module 16) : appelé AVANT tout le reste. S'il ne peut pas être chargé, l'application ne démarre pas.
export const PORTAIL = '../modules/m16-licence.js';
