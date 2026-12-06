// Helpers PURS du glisser-déposer de reçus (page Dépenses).
// Isolés ici pour être testables sans DOM ni montage du gros composant ExpensesPage.

export const RECEIPT_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf',
];

export const MAX_RECEIPTS_PER_BATCH = 20;

/** Un fichier déposé est-il un reçu acceptable ? (MIME, sinon extension : certains navigateurs /
 *  systèmes de fichiers ne renseignent pas le type.) */
export function isReceiptFile(file) {
  if (!file) return false;
  if (RECEIPT_MIMES.includes(file.type)) return true;
  // Un dossier déposé arrive sans type ET sans extension → exclu par la regex.
  return /\.(jpe?g|png|webp|gif|pdf)$/i.test(file.name || '');
}

/**
 * Trie les fichiers d'un dépôt.
 * @returns {{files: File[], error: string|null}} `error` non nul ⇒ ne rien scanner.
 */
export function pickDroppedReceipts(fileList) {
  const all = Array.from(fileList || []);
  const files = all.filter(isReceiptFile);
  if (files.length === 0) {
    return { files: [], error: 'Formats acceptés : JPG, PNG, WEBP, GIF ou PDF.' };
  }
  if (files.length > MAX_RECEIPTS_PER_BATCH) {
    return { files: [], error: `Max ${MAX_RECEIPTS_PER_BATCH} fichiers par lot` };
  }
  return { files, error: null };
}

/** Le glisser en cours transporte-t-il des FICHIERS (et non une sélection de texte / un élément) ? */
export function dragHasFiles(dataTransfer) {
  return Array.from(dataTransfer?.types || []).includes('Files');
}

const EXT_MIMES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', pdf: 'application/pdf',
};

/** Nom lisible pour une capture collée : les navigateurs la nomment tous « image.png ». */
function pastedName(file, now) {
  const name = file.name || '';
  if (name && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name;
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
    + `-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `capture-${stamp}.${ext}`;
}

/**
 * Fichiers d'un collage (Ctrl+V / ⌘V) : capture d'écran, image copiée, fichier copié.
 * Retourne [] pour un collage de texte → l'appelant laisse alors le navigateur faire.
 * `clipboardData.files` d'abord ; repli sur `items` (anciens Safari/Firefox ne remplissent que lui).
 */
export function clipboardFiles(clipboardData, now = new Date()) {
  if (!clipboardData) return [];
  let raw = Array.from(clipboardData.files || []);
  if (raw.length === 0) {
    raw = Array.from(clipboardData.items || [])
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter(Boolean);
  }
  return raw.map((file) => {
    // Certains gestionnaires de fichiers (Linux) livrent un type vide : on le déduit de l'extension,
    // sinon l'envoi du formulaire (qui valide le MIME) refuserait un PDF pourtant valide.
    const type = file.type || EXT_MIMES[(/\.(\w+)$/.exec(file.name || '') || [])[1]?.toLowerCase()] || '';
    const name = pastedName({ name: file.name, type }, now);
    if ((name === file.name && type === file.type) || typeof File === 'undefined') return file;
    return new File([file], name, { type, lastModified: file.lastModified });
  });
}
