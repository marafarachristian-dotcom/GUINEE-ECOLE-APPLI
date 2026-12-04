// core/audit.js — Journal des modifications.
// L'écriture automatique dans le journal est faite par db.js (ecrire, supprimerLogique).
// Ce fichier expose uniquement ce que les modules utilisent pour consigner ou consulter.

export { journaliser, historique } from './db.js';
