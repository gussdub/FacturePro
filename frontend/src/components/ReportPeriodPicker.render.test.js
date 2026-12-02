// Sélecteur de période des rapports : modes d'exercice affichés seulement quand la
// fin d'exercice n'est pas le 31 décembre ; bornes reprises du serveur.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import ReportPeriodPicker from './ReportPeriodPicker';

jest.mock('axios', () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));
const axios = require('axios').default;

const FY = (calendar) => ({
  is_calendar_year: calendar,
  years: [{
    year: 2026, label: 'Exercice 2026 (2025-12-01 au 2026-11-30)',
    start: '2025-12-01', end: '2026-11-30',
    quarters: [
      { value: 'Q1', label: 'T1 (déc. – févr.)', start: '2025-12-01', end: '2026-02-28' },
      { value: 'Q2', label: 'T2 (mars – mai)', start: '2026-03-01', end: '2026-05-31' },
      { value: 'Q3', label: 'T3 (juin – août)', start: '2026-06-01', end: '2026-08-31' },
      { value: 'Q4', label: 'T4 (sept. – nov.)', start: '2026-09-01', end: '2026-11-30' },
    ],
  }],
});

let container, root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const MODES = ['fiscal_quarter', 'quarter', 'fiscal_year', 'custom'];

test('exercice déc.–nov. : modes d’exercice proposés, période d’exercice transmise', async () => {
  axios.get.mockResolvedValue({ data: FY(false) });
  const onChange = jest.fn();
  await act(async () => { root.render(<ReportPeriodPicker modes={MODES} onChange={onChange} />); });

  expect(container.textContent).toContain("Trimestre d'exercice");
  expect(container.textContent).toContain('Trimestre civil');
  expect(container.querySelector('[data-testid="fiscal-quarter-select"]')).not.toBeNull();

  const last = onChange.mock.calls[onChange.mock.calls.length - 1][0];
  const q = FY(false).years[0].quarters.find(x => x.start === last.start);
  expect(q).toBeDefined();
  expect(last.end).toBe(q.end);

  // Passage en « Exercice » complet.
  const radio = [...container.querySelectorAll('label')].find(l => l.textContent.trim() === 'Exercice').querySelector('input');
  await act(async () => { radio.click(); });
  expect(onChange.mock.calls[onChange.mock.calls.length - 1][0]).toEqual({ start: '2025-12-01', end: '2026-11-30' });
});

test('année civile : modes d’exercice masqués, libellé « Trimestre »', async () => {
  axios.get.mockResolvedValue({ data: FY(true) });
  await act(async () => { root.render(<ReportPeriodPicker modes={MODES} onChange={() => {}} />); });
  expect(container.textContent).not.toContain("Trimestre d'exercice");
  expect(container.textContent).toContain('Trimestre');
  expect(container.querySelector('[data-testid="fiscal-quarter-select"]')).toBeNull();
});

test('échec du chargement : repli sur les modes civils', async () => {
  axios.get.mockRejectedValue(new Error('réseau'));
  await act(async () => { root.render(<ReportPeriodPicker modes={MODES} onChange={() => {}} />); });
  expect(container.textContent).not.toContain("Trimestre d'exercice");
  expect(container.textContent).toContain('Période personnalisée');
});
