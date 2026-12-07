// Rendu de la page Dépenses : coller un reçu (Ctrl+V / ⌘V).
// Ce qui compte : (1) formulaire ouvert → la capture est LUE (scan IA) et pré-remplit les champs
// vides, après consentement OCR ; refus ou échec de lecture → simplement jointe ;
// (2) page seule → confirmation avant scan (jamais de scan direct) ; (3) collage de texte ignoré.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('axios', () => ({
  __esModule: true,
  default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
}));
// eslint-disable-next-line global-require
const axios = require('axios').default;

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));
jest.mock('../config', () => ({
  BACKEND_URL: 'http://test',
  formatCurrency: (n) => `${n} $`,
  CURRENCY_LABELS: {},
  CURRENCY_SYMBOLS: {},
}));
jest.mock('../components/ExpenseCharts', () => () => null);

const ExpensesPage = require('./ExpensesPage').default;

let container; let root;
let consent = null;   // receipt_ocr_consent_at renvoyé par /api/auth/me
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

beforeEach(async () => {
  axios.get.mockImplementation((url) => Promise.resolve({
    data: url.endsWith('/api/expense-categories') ? { categories: [], groups: [] }
      : url.endsWith('/api/exchange-rates') ? { rates: { CAD: 1 } }
      : url.endsWith('/api/auth/me') ? { receipt_ocr_consent_at: consent }
      : url.endsWith('/api/settings/company') ? {}
      : [],
  }));
  axios.post.mockReset();
  axios.post.mockResolvedValue({ data: { file_id: 'f1' } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<ExpensesPage />); });
  await flush();
});
afterEach(() => { act(() => root.unmount()); container.remove(); consent = null; });

// Remonte la page avec le consentement OCR déjà donné.
const remountWithConsent = async () => {
  act(() => root.unmount());
  consent = '2026-12-01T00:00:00Z';
  root = createRoot(container);
  await act(async () => { root.render(<ExpensesPage />); });
  await flush();
};
const openForm = async () => {
  await act(async () => { container.querySelector('[data-testid="add-expense-btn"]').click(); });
};
const scanReply = {
  data: {
    file_id: 's1',
    extraction: {
      vendor: 'Bureau en Gros', expense_date: '2026-12-03', total_amount: 114.98,
      category_code: 'office_supplies', gst_paid_cad: 5, qst_paid_cad: 9.98, hst_paid_cad: 0,
      currency_detected: 'CAD',
    },
  },
};

const paste = async (files, { target = window, types = ['Files'] } = {}) => {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  ev.clipboardData = { files, items: [], types };
  await act(async () => { target.dispatchEvent(ev); });
  await flush();
  return ev;
};
const png = () => new File(['x'], 'image.png', { type: 'image/png' });

it('page seule : demande confirmation avant de scanner la capture collée', async () => {
  const ev = await paste([png()]);
  expect(ev.defaultPrevented).toBe(true);
  expect(container.textContent).toMatch(/Scanner 1 reçu/);
  expect(axios.post).not.toHaveBeenCalled();
});

it('formulaire ouvert, consentement donné : lit le reçu et remplit montant, taxes, date', async () => {
  await remountWithConsent();
  global.URL.createObjectURL = jest.fn(() => 'blob:x');
  axios.post.mockResolvedValueOnce(scanReply);
  await openForm();
  await paste([png()]);
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[0][0]).toBe('http://test/api/expenses/scan-receipt');
  expect(container.querySelector('[data-testid="expense-amount-input"]').value).toBe('114.98');
  expect(container.querySelector('form input[type="date"]').value).toBe('2026-12-03');
  expect(container.querySelector('[data-testid="receipt-scan-attached"]')).not.toBeNull();
  expect(container.textContent).toMatch(/extraites automatiquement/);
});

it('formulaire : montant déjà saisi → la lecture ne l\'écrase pas', async () => {
  await remountWithConsent();
  global.URL.createObjectURL = jest.fn(() => 'blob:x');
  axios.post.mockResolvedValueOnce(scanReply);
  await openForm();
  const amount = container.querySelector('[data-testid="expense-amount-input"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    setter.call(amount, '50');
    amount.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await paste([png()]);
  expect(container.querySelector('[data-testid="expense-amount-input"]').value).toBe('50');
});

it('formulaire : lecture en échec → le reçu est joint quand même, avec un message', async () => {
  await remountWithConsent();
  axios.post.mockImplementation((url) => (url.endsWith('/scan-receipt')
    ? Promise.reject({ response: { status: 429 } })
    : Promise.resolve({ data: { file_id: 'f1' } })));
  await openForm();
  await paste([png()]);
  expect(axios.post.mock.calls.map((c) => c[0])).toEqual(
    ['http://test/api/expenses/scan-receipt', 'http://test/api/upload']);
  expect(container.querySelector('[data-testid="receipt-preview"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="receipt-error"]').textContent).toMatch(/Lecture automatique impossible/);
});

it('formulaire sans consentement : demande le consentement ; refus → joint sans lecture', async () => {
  await openForm();
  await paste([png()]);
  expect(axios.post).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="consent-accept-btn"]')).not.toBeNull();
  const cancel = Array.from(container.querySelector('[data-testid="consent-accept-btn"]').parentElement
    .querySelectorAll('button')).find((b) => b.textContent === 'Annuler');
  await act(async () => { cancel.click(); });
  await flush();
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[0][0]).toBe('http://test/api/upload');
  expect(axios.post.mock.calls[0][1].get('file').name).toMatch(/^capture-\d{4}-\d{2}-\d{2}-\d{6}\.png$/);
  expect(container.querySelector('[data-testid="receipt-preview"]')).not.toBeNull();
  expect(container.textContent).not.toMatch(/Scanner 1 reçu/);
});

it('collage de texte : rien n\'est intercepté', async () => {
  const ev = await paste([]);
  expect(ev.defaultPrevented).toBe(false);
  expect(axios.post).not.toHaveBeenCalled();
});

it('fichier non pertinent collé : message, aucun envoi', async () => {
  await paste([new File(['a'], 'notes.txt', { type: 'text/plain' })]);
  expect(container.textContent).toMatch(/Formats acceptés/);
  expect(axios.post).not.toHaveBeenCalled();
});

it('formulaire : texte copié d\'Excel (texte + image) collé dans un champ → collage natif', async () => {
  await act(async () => { container.querySelector('[data-testid="add-expense-btn"]').click(); });
  const input = container.querySelector('input[type="number"], input');
  const ev = await paste([png()], { target: input, types: ['text/plain', 'text/html', 'Files'] });
  expect(ev.defaultPrevented).toBe(false);
  expect(axios.post).not.toHaveBeenCalled();
});

it('formulaire : 2e collage alors qu\'un reçu est joint → message visible dans le formulaire', async () => {
  await remountWithConsent();
  global.URL.createObjectURL = jest.fn(() => 'blob:x');
  axios.post.mockResolvedValueOnce(scanReply);
  await openForm();
  await paste([png()]);
  await paste([png()]);
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-testid="receipt-error"]').textContent).toMatch(/déjà joint/);
});

it('formulaire : fichier non pertinent → message dans le formulaire, aucun envoi', async () => {
  await act(async () => { container.querySelector('[data-testid="add-expense-btn"]').click(); });
  await paste([new File(['a'], 'notes.txt', { type: 'text/plain' })]);
  expect(container.querySelector('[data-testid="receipt-error"]').textContent).toMatch(/Formats acceptés/);
  expect(axios.post).not.toHaveBeenCalled();
});

it('formulaire sans consentement : accepter enchaîne sur la lecture du reçu collé', async () => {
  global.URL.createObjectURL = jest.fn(() => 'blob:x');
  axios.post.mockImplementation((url) => Promise.resolve(url.endsWith('/receipt-ocr-consent')
    ? { data: { receipt_ocr_consent_at: '2026-12-07T00:00:00Z' } } : scanReply));
  await openForm();
  await paste([png()]);
  await act(async () => { container.querySelector('[data-testid="consent-accept-btn"]').click(); });
  await flush();
  expect(axios.post.mock.calls.map((c) => c[0])).toEqual(
    ['http://test/api/auth/me/receipt-ocr-consent', 'http://test/api/expenses/scan-receipt']);
  expect(container.querySelector('[data-testid="expense-amount-input"]').value).toBe('114.98');
});
