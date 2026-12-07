// Pré-remplissage du formulaire de dépense à partir de la lecture automatique d'un reçu
// (POST /api/expenses/scan-receipt → `extraction`).
//
// Règle : on ne remplit QUE ce que l'utilisateur n'a pas déjà saisi. Coller un reçu après avoir
// tapé le montant ne doit jamais écraser ce montant. La devise suit le montant : on ne la change
// que si l'on remplit aussi le montant (sinon un montant saisi en CAD serait réinterprété en USD).

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';
const isZero = (v) => !(parseFloat(v) > 0);
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

/**
 * @param {object} form        formData courant
 * @param {object} ex          extraction renvoyée par le serveur
 * @param {object} opts
 * @param {string} opts.defaultDate  date posée par défaut à l'ouverture (remplaçable)
 * @param {(cur: string) => number} opts.rateFor  taux « unités étrangères par 1 CAD »
 * @param {boolean} opts.editing  dépense existante : sa date et sa catégorie (même « Autre »)
 *                                ont été choisies, rien n'est « par défaut »
 * @returns {{ form: object, filled: string[] }}  nouveau formData + champs remplis
 */
export function applyReceiptExtraction(form, ex, { defaultDate, rateFor, editing = false } = {}) {
  const next = { ...form };
  const filled = [];
  if (!ex || typeof ex !== 'object') return { form: next, filled };

  const vendor = typeof ex.vendor === 'string' ? ex.vendor.trim() : '';
  if (vendor) {
    if (isBlank(form.description)) { next.description = vendor; filled.push('description'); }
    if (isBlank(form.vendor)) { next.vendor = vendor; filled.push('vendor'); }
  }

  if (ex.expense_date && /^\d{4}-\d{2}-\d{2}$/.test(ex.expense_date)
      && (isBlank(form.expense_date) || (!editing && form.expense_date === defaultDate))) {
    next.expense_date = ex.expense_date;
    filled.push('expense_date');
  }

  const amount = num(ex.total_amount) ?? num(ex.total_cad);
  if (amount !== null && amount > 0 && isBlank(form.amount)) {
    next.amount = String(amount);
    filled.push('amount');
    const currency = ex.currency_detected || 'CAD';
    if (currency !== form.currency) {
      next.currency = currency;
      next.exchange_rate_to_cad = currency === 'CAD' ? 1.0 : ((rateFor && rateFor(currency)) || 1.0);
      next.amount_cad_manual = '';
      filled.push('currency');
    }
  }

  if (ex.category_code && (isBlank(form.category_code) || (!editing && form.category_code === 'other'))
      && ex.category_code !== form.category_code) {
    next.category_code = ex.category_code;
    filled.push('category_code');
  }

  // Taxes : seulement si aucune n'a été saisie (un jeu partiel mélangé serait incohérent) ET si
  // elles se rapportent au montant du formulaire — sinon on réclamerait les taxes d'un autre total.
  const sameTotal = filled.includes('amount')
    || (amount !== null && Math.abs((parseFloat(form.amount) || 0) - amount) < 0.005);
  if (sameTotal && isZero(form.gst_paid_cad) && isZero(form.qst_paid_cad) && isZero(form.hst_paid_cad)) {
    const gst = num(ex.gst_paid_cad) || 0;
    const qst = num(ex.qst_paid_cad) || 0;
    const hst = num(ex.hst_paid_cad) || 0;
    if (gst > 0 || qst > 0 || hst > 0) {
      next.gst_paid_cad = gst;
      next.qst_paid_cad = qst;
      next.hst_paid_cad = hst;
      next.taxes_auto_computed = false;
      filled.push('taxes');
    }
  }

  return { form: next, filled };
}
