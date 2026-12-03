// Helpers PURS du glisser-déposer de l'assistant d'import bancaire (étape 1).
// Isolés ici pour être testables sans DOM. Le contrôle de type ne fait que filtrer un dépôt
// accidentel : la détection PDF (magic-bytes) et les plafonds de taille restent dans
// BankImportWizard.handleFile, chemin COMMUN au bouton « Choisir le fichier » et au dépôt.

export { dragHasFiles } from './receiptDrop';

export const BANK_STATEMENT_MIMES = [
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel', // Windows étiquette souvent les .csv ainsi
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/pdf',
];

export const BANK_STATEMENT_TYPE_ERROR =
  'Format non accepté. Dépose un relevé CSV, Excel (.xlsx) ou PDF.';

/** Le fichier déposé ressemble-t-il à un relevé importable ? L'extension prime : le MIME
 *  `application/vnd.ms-excel` couvre aussi l'ancien .xls, que le serveur ne lit pas. */
export function isBankStatementFile(file) {
  if (!file) return false;
  const name = file.name || '';
  if (/\.(csv|xlsx|pdf)$/i.test(name)) return true;
  if (/\.[a-z0-9]+$/i.test(name)) return false; // extension connue mais refusée (.xls, .ofx…)
  return BANK_STATEMENT_MIMES.includes(file.type);
}

/**
 * Choisit le fichier d'un dépôt.
 * @returns {{file: File|null, error: string|null}} `error` non nul ⇒ ne rien changer.
 */
export function pickDroppedStatement(fileList) {
  const all = Array.from(fileList || []);
  if (all.length === 0) return { file: null, error: BANK_STATEMENT_TYPE_ERROR };
  if (all.length > 1) {
    return { file: null, error: 'Un seul relevé à la fois : dépose un seul fichier.' };
  }
  if (!isBankStatementFile(all[0])) return { file: null, error: BANK_STATEMENT_TYPE_ERROR };
  // Un DOSSIER déposé arrive comme une entrée de taille 0 (et sans type) : même nommé
  // « Releves.csv », il serait sinon retenu puis rejeté plus tard par un message obscur.
  if (all[0].size === 0) {
    return { file: null, error: 'Fichier vide ou dossier : dépose le fichier du relevé lui-même.' };
  }
  return { file: all[0], error: null };
}
