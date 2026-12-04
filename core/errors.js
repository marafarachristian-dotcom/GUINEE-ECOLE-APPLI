// core/errors.js — Format standard des erreurs (contrat, section 7).
// Toute erreur de l'application est une ErreurApp. Les modules ne lèvent jamais
// d'erreur « brute » et ne renvoient jamais false/null pour signaler un problème.

export const TITRES = Object.freeze({
  SAISIE: 'ERREUR DE SAISIE',
  INCOMPLET: 'SAISIE INCOMPLÈTE',
  CONFIG: 'CONFIGURATION INCOHÉRENTE',
  PROTEGE: 'DONNÉES PROTÉGÉES',
  ACCES: 'ACCÈS REFUSÉ',
  SAUVEGARDE: 'SAUVEGARDE',
  SYSTEME: 'ERREUR SYSTÈME',
  LICENCE: 'LICENCE',
});

export class ErreurApp extends Error {
  constructor({ code, titre = TITRES.SYSTEME, message, details = {}, module = 'M1', niveau = 'erreur' }) {
    super(message);
    this.name = 'ErreurApp';
    this.code = code;
    this.titre = titre;
    this.details = details;
    this.module = module;
    this.niveau = niveau; // 'erreur' | 'avertissement' | 'information'
  }

  /** Texte affiché à l'utilisateur : « TITRE : message » */
  get texteAffiche() {
    return `${this.titre} : ${this.message}`;
  }
}

/** Raccourci pour créer une ErreurApp. */
export function erreur(code, message, options = {}) {
  return new ErreurApp({ code, message, ...options });
}

/**
 * Transforme n'importe quelle exception en ErreurApp compréhensible.
 * Les erreurs IndexedDB courantes sont traduites en français.
 */
export function depuisException(e, module = 'M1', codeParDefaut = 'ERREUR_SYSTEME') {
  if (e instanceof ErreurApp) return e;
  const nom = e && e.name;
  if (nom === 'QuotaExceededError') {
    return erreur(
      'STOCKAGE_PLEIN',
      "l'espace de stockage de l'appareil est plein. Exportez une sauvegarde puis libérez de l'espace avant de continuer.",
      { titre: TITRES.SAUVEGARDE, module, details: { origine: nom } },
    );
  }
  if (nom === 'VersionError') {
    return erreur(
      'DB_VERSION',
      "les données de cet appareil viennent d'une version plus récente de l'application. Mettez l'application à jour.",
      { module, details: { origine: nom } },
    );
  }
  return erreur(
    codeParDefaut,
    "une erreur inattendue s'est produite. Vos données déjà enregistrées ne sont pas affectées. Rechargez la page et réessayez.",
    { module, details: { origine: nom || 'inconnue', technique: e && e.message ? String(e.message) : '' } },
  );
}
