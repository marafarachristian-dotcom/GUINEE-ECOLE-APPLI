// pwa.js — Installation de l'application (PWA). Script classique, chargé AVANT tout le reste.
// Il fonctionne même si l'écran de licence est affiché : le Service Worker est enregistré dès l'ouverture,
// ce qui est indispensable pour que Chrome / Edge proposent « Installer l'application ».
(function () {
  'use strict';

  // 1) Service Worker dès l'ouverture (chemin relatif : fonctionne dans un sous-dossier GitHub Pages)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function (e) {
        console.error('Service Worker non enregistré', e);
      });
    });
  }

  // 2) Bouton « Installer »
  var evenementInstallation = null;
  var dejaInstallee = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (dejaInstallee) return;

  function creerBouton() {
    if (document.getElementById('bouton-installer')) return document.getElementById('bouton-installer');
    var b = document.createElement('button');
    b.id = 'bouton-installer';
    b.type = 'button';
    b.className = 'bouton-installer';
    b.textContent = 'Installer l\u2019application';
    var entete = document.getElementById('entete');
    if (entete) entete.appendChild(b); else document.body.appendChild(b);
    return b;
  }

  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    evenementInstallation = ev;
    var b = creerBouton();
    b.hidden = false;
    b.onclick = function () {
      if (!evenementInstallation) return;
      evenementInstallation.prompt();
      evenementInstallation.userChoice.finally(function () {
        evenementInstallation = null;
        b.hidden = true;
      });
    };
  });

  window.addEventListener('appinstalled', function () {
    var b = document.getElementById('bouton-installer');
    if (b) b.hidden = true;
  });

  // 3) iPhone / iPad (Safari n'a pas de bouton automatique) : explication affichée une seule fois par session
  var ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (ios) {
    document.addEventListener('DOMContentLoaded', function () {
      var b = creerBouton();
      b.hidden = false;
      b.onclick = function () {
        alert('Pour installer : appuyez sur le bouton Partager (carré avec une flèche) en bas de Safari, puis « Sur l\u2019écran d\u2019accueil ».');
      };
    });
  }
})();
