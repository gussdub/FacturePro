import { applyReceiptExtraction } from './receiptPrefill';

const TODAY = '2026-12-07';
const blank = {
  description: '', amount: '', expense_date: TODAY, currency: 'CAD', exchange_rate_to_cad: 1,
  category_code: '', gst_paid_cad: 0, qst_paid_cad: 0, hst_paid_cad: 0, taxes_auto_computed: true,
};
const ex = {
  vendor: 'Bureau en Gros', expense_date: '2026-12-03', total_amount: 114.98,
  category_code: 'office_supplies', gst_paid_cad: 5, qst_paid_cad: 9.98, hst_paid_cad: 0,
  currency_detected: 'CAD',
};
const opts = { defaultDate: TODAY, rateFor: (c) => (c === 'USD' ? 0.72 : 1) };

it('formulaire vide : remplit montant, taxes, date, catégorie et description', () => {
  const { form, filled } = applyReceiptExtraction(blank, ex, opts);
  expect(form).toMatchObject({
    description: 'Bureau en Gros', vendor: 'Bureau en Gros', amount: '114.98',
    expense_date: '2026-12-03', category_code: 'office_supplies',
    gst_paid_cad: 5, qst_paid_cad: 9.98, hst_paid_cad: 0, taxes_auto_computed: false,
  });
  expect(filled).toEqual(expect.arrayContaining(['amount', 'taxes', 'expense_date', 'category_code']));
});

it('ne remplace jamais ce que l\'utilisateur a déjà saisi', () => {
  const typed = { ...blank, description: 'Papeterie', amount: '100', expense_date: '2026-11-30',
    category_code: 'advertising', gst_paid_cad: 4 };
  const { form, filled } = applyReceiptExtraction(typed, ex, opts);
  expect(form).toMatchObject({ description: 'Papeterie', amount: '100', expense_date: '2026-11-30',
    category_code: 'advertising', gst_paid_cad: 4, qst_paid_cad: 0 });
  expect(filled).toEqual(['vendor']);
});

it('devise étrangère : suit le montant seulement', () => {
  const usd = { ...ex, currency_detected: 'USD', total_amount: 20 };
  expect(applyReceiptExtraction(blank, usd, opts).form)
    .toMatchObject({ currency: 'USD', exchange_rate_to_cad: 0.72, amount: '20' });
  // Montant déjà saisi en CAD : la devise ne bascule pas en USD.
  expect(applyReceiptExtraction({ ...blank, amount: '30' }, usd, opts).form)
    .toMatchObject({ currency: 'CAD', amount: '30' });
});

it('catégorie « Autre » est remplaçable ; extraction vide ou invalide sans effet', () => {
  expect(applyReceiptExtraction({ ...blank, category_code: 'other' }, ex, opts).form.category_code)
    .toBe('office_supplies');
  expect(applyReceiptExtraction(blank, null, opts).filled).toEqual([]);
  const bad = { expense_date: '03/12/2026', total_amount: 'abc', vendor: '  ' };
  expect(applyReceiptExtraction(blank, bad, opts).form).toMatchObject(
    { expense_date: TODAY, amount: '', description: '' });
});

it('repli sur total_cad quand total_amount est absent', () => {
  expect(applyReceiptExtraction(blank, { total_cad: 12.5 }, opts).form.amount).toBe('12.5');
});

it('montant saisi différent du reçu : les taxes du reçu ne sont pas reprises', () => {
  const { form } = applyReceiptExtraction({ ...blank, amount: '50' }, ex, opts);
  expect(form).toMatchObject({ gst_paid_cad: 0, qst_paid_cad: 0 });
  // Même total : les taxes s'appliquent.
  expect(applyReceiptExtraction({ ...blank, amount: '114.98' }, ex, opts).form.gst_paid_cad).toBe(5);
});

it('modification : la date du jour et la catégorie « Autre » sont conservées', () => {
  const { form } = applyReceiptExtraction({ ...blank, category_code: 'other', amount: '1' }, ex,
    { ...opts, editing: true });
  expect(form).toMatchObject({ expense_date: TODAY, category_code: 'other' });
});
