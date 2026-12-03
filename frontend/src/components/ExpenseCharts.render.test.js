// Légende interactive : un clic masque la catégorie (total de l'anneau et
// tableau mensuel recalculés), « Tout réafficher » la rétablit.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }, defaults: { headers: { common: {} } } } }));
import ExpenseCharts from './ExpenseCharts';

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = global.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };

const DATA = {
  by_category: [{ name: 'Abonnements', value: 600 }, { name: 'Autre', value: 400 }],
  by_month: [{ month: '2026-01', Abonnements: 600, Autre: 400, total: 1000 }],
  total: 1000,
};

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const q = (id) => container.querySelector(`[data-testid="${id}"]`);
const norm = (s) => s.replace(/\s/g, ' ');

test('masquer / réafficher une catégorie depuis la légende', () => {
  act(() => root.render(<ExpenseCharts data={DATA} isMobile={false} />));
  expect(norm(q('expense-donut-total').textContent)).toContain('1 000,00');
  expect(container.querySelectorAll('[data-testid="expense-legend"] li')).toHaveLength(2);

  act(() => q('expense-legend-s0').click());
  expect(q('expense-legend-s0').getAttribute('aria-pressed')).toBe('false');
  expect(norm(q('expense-donut-total').textContent)).toContain('400,00');

  act(() => q('expense-table-toggle').click());
  const table = q('expense-monthly-table');
  expect(table.textContent).not.toContain('Abonnements');
  expect(table.textContent).toContain('Autre');

  act(() => q('expense-show-all').click());
  expect(norm(q('expense-donut-total').textContent)).toContain('1 000,00');
  expect(q('expense-monthly-table').textContent).toContain('Abonnements');
});

test('sélecteur de période', () => {
  act(() => root.render(<ExpenseCharts data={DATA} isMobile={false} />));
  expect(q('expense-period-all').getAttribute('aria-pressed')).toBe('true');
  act(() => q('expense-period-12m').click());
  expect(q('expense-period-12m').getAttribute('aria-pressed')).toBe('true');
});
