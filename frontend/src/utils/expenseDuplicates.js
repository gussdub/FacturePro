import axios from 'axios';
import { BACKEND_URL } from '../config';

// Avertissement de dépense en double : le serveur compare la dépense à enregistrer aux
// dépenses existantes (même justificatif, ou même montant + date + fournisseur) et entre les
// éléments d'un même lot. C'est un AVERTISSEMENT : en cas d'erreur réseau ou serveur, on
// retourne {} pour ne jamais empêcher l'enregistrement.

export const toDuplicateCandidate = (key, data, excludeId = null) => ({
  key,
  amount: data.amount,
  currency: data.currency || 'CAD',
  expense_date: data.expense_date,
  description: data.description || '',
  vendor: data.vendor || '',
  receipt_file_id: data.receipt_file_id || null,
  receipt_url: data.receipt_url || '',
  exclude_id: excludeId,
});

export async function checkExpenseDuplicates(items) {
  if (!items || items.length === 0) return {};
  try {
    const res = await axios.post(`${BACKEND_URL}/api/expenses/check-duplicates`, { items });
    return (res.data && res.data.results) || {};
  } catch {
    return {};
  }
}

export const duplicateReasonLabel = (m) => {
  if (m.reason === 'same_receipt') {
    return m.in_batch != null ? 'même justificatif qu’un autre reçu de ce lot' : 'même justificatif';
  }
  return m.in_batch != null ? 'même montant, date et fournisseur qu’un autre reçu de ce lot'
                            : 'même montant, date et fournisseur';
};

// Vrai si une modification touche un champ qui peut créer un doublon. Évite de ré-avertir
// à chaque retouche (notes, catégorie) d'une dépense déjà acceptée comme « en double ».
export const duplicateFieldsChanged = (original, data) => {
  if (!original) return true;
  const day = (v) => String(v || '').slice(0, 10);
  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  return num(original.amount) !== num(data.amount)
    || (original.currency || 'CAD') !== (data.currency || 'CAD')
    || day(original.expense_date) !== day(data.expense_date)
    || (original.receipt_file_id || null) !== (data.receipt_file_id || null)
    || (original.receipt_url || '') !== (data.receipt_url || '');
};
