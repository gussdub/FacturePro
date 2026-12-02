// Avertissement de dépense en double : modale non bloquante + utilitaires de vérification.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import DuplicateExpenseWarningModal from './DuplicateExpenseWarningModal';
import {
  checkExpenseDuplicates, duplicateFieldsChanged, toDuplicateCandidate,
} from '../utils/expenseDuplicates';

jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));
const axios = require('axios').default;

let container, root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  axios.post.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const MATCH = { id: 'e1', description: 'Bureau en Gros', amount: 45.99, currency: 'CAD',
                expense_date: '2026-11-20', reason: 'same_receipt' };

test('affiche la dépense existante et laisse continuer', () => {
  const onConfirm = jest.fn();
  const onCancel = jest.fn();
  act(() => root.render(
    <DuplicateExpenseWarningModal entries={[{ key: 'form', label: null, matches: [MATCH] }]}
                                  onConfirm={onConfirm} onCancel={onCancel} />));
  expect(container.textContent).toContain('Dépense possiblement en double');
  expect(container.textContent).toContain('Voulez-vous vraiment continuer');
  expect(container.textContent).toContain('Bureau en Gros');
  expect(container.textContent).toContain('même justificatif');
  // Pas d'option « sans les doublons » hors d'un lot.
  expect(container.querySelector('[data-testid="duplicate-skip-btn"]')).toBeNull();
  act(() => container.querySelector('[data-testid="duplicate-confirm-btn"]').click());
  expect(onConfirm).toHaveBeenCalledTimes(1);
  act(() => container.querySelector('[data-testid="duplicate-cancel-btn"]').click());
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('lot : doublon interne + bouton « Créer sans les doublons »', () => {
  const onSkip = jest.fn();
  act(() => root.render(
    <DuplicateExpenseWarningModal
      entries={[{ key: 'r2', label: 'Tim Hortons — 12,50 $',
                  matches: [{ reason: 'same_amount_date', in_batch: 'r1', id: null }] },
                { key: 'r3', label: 'Costco', matches: [MATCH] }]}
      onConfirm={() => {}} onCancel={() => {}} onSkipDuplicates={onSkip} />));
  expect(container.textContent).toContain('Dépenses possiblement en double');
  expect(container.textContent).toContain('Doublon dans ce lot');
  act(() => container.querySelector('[data-testid="duplicate-skip-btn"]').click());
  expect(onSkip).toHaveBeenCalledTimes(1);
});

test('une erreur de vérification ne bloque jamais l’enregistrement', async () => {
  axios.post.mockRejectedValueOnce(new Error('réseau'));
  await expect(checkExpenseDuplicates([toDuplicateCandidate('form', { amount: 5 })]))
    .resolves.toEqual({});
  expect(await checkExpenseDuplicates([])).toEqual({});
});

test('retourne les résultats du serveur', async () => {
  axios.post.mockResolvedValueOnce({ data: { results: { form: [MATCH] } } });
  const res = await checkExpenseDuplicates([toDuplicateCandidate('form', { amount: 45.99 }, 'x')]);
  expect(res.form[0].id).toBe('e1');
  expect(axios.post.mock.calls[0][1].items[0].exclude_id).toBe('x');
});

test('modification : ré-avertir seulement si un champ sensible change', () => {
  const orig = { amount: 45.99, currency: 'CAD', expense_date: '2026-11-20T00:00:00Z',
                 receipt_file_id: 'f1', receipt_url: '' };
  expect(duplicateFieldsChanged(orig, { ...orig, expense_date: '2026-11-20', notes: 'x' })).toBe(false);
  expect(duplicateFieldsChanged(orig, { ...orig, amount: '45.990' })).toBe(false);
  expect(duplicateFieldsChanged(orig, { ...orig, amount: 46 })).toBe(true);
  expect(duplicateFieldsChanged(orig, { ...orig, receipt_file_id: 'f2' })).toBe(true);
  expect(duplicateFieldsChanged(orig, { ...orig, expense_date: '2026-11-21' })).toBe(true);
  expect(duplicateFieldsChanged(null, orig)).toBe(true);
});
