// Glisser-déposer de l'étape 1 : survol visuel, fichier accepté, type refusé avec message.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import BankImportWizard from './BankImportWizard';

jest.mock('axios', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
const axios = require('axios').default;

let container, root;
beforeEach(async () => {
  axios.get.mockResolvedValue({ data: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<BankImportWizard onCancel={() => {}} onDone={() => {}} />); });
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const zone = () => container.querySelector('input[type=file]').parentElement;
const fire = (el, type, files) => {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  ev.dataTransfer = { types: ['Files'], files: files || [], dropEffect: 'move' };
  el.dispatchEvent(ev);
  return ev;
};
const csv = () => new File(['date,desc,montant\n2026-01-01,a,1\n'], 'releve.csv', { type: 'text/csv' });

test('le survol met la zone en évidence, la sortie la rétablit', async () => {
  await act(async () => { fire(zone(), 'dragenter'); });
  expect(container.textContent).toContain('Dépose ton relevé ici');
  const over = fire(zone(), 'dragover');
  expect(over.defaultPrevented).toBe(true);
  // Après bouillonnement jusqu'à window : le dépôt reste PERMIS (sinon le navigateur ne
  // déclencherait jamais « drop » sur la zone).
  expect(over.dataTransfer.dropEffect).toBe('copy');
  await act(async () => { fire(zone(), 'dragleave'); });
  expect(container.textContent).not.toContain('Dépose ton relevé ici');
});

test('un CSV déposé est retenu', async () => {
  await act(async () => { fire(zone(), 'drop', [csv()]); });
  expect(container.textContent).toContain('releve.csv');
});

test('un type refusé affiche un message clair et ne retient rien', async () => {
  await act(async () => { fire(zone(), 'drop', [new File(['x'], 'photo.png', { type: 'image/png' })]); });
  expect(container.textContent).toContain('Format non accepté');
  expect(container.textContent).not.toContain('photo.png');
});

test('le plafond de taille s\'applique aussi au dépôt', async () => {
  const big = csv();
  Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
  await act(async () => { fire(zone(), 'drop', [big]); });
  expect(container.textContent).toContain('trop volumineux (max 5 MB)');
});

test('un fichier lâché hors de la zone n\'est pas ouvert par le navigateur', async () => {
  const over = fire(document.body, 'dragover');
  expect(over.defaultPrevented).toBe(true);
  expect(over.dataTransfer.dropEffect).toBe('none');
  const ev = fire(container.querySelector('h2'), 'drop', [csv()]);
  expect(ev.defaultPrevented).toBe(true);
  expect(container.textContent).not.toContain('releve.csv');
});

test('un dépôt refusé dit que le fichier précédent est conservé', async () => {
  await act(async () => { fire(zone(), 'drop', [csv()]); });
  await act(async () => { fire(zone(), 'drop', [new File(['x'], 'vieux.xls', { type: 'application/vnd.ms-excel' })]); });
  expect(container.textContent).toContain('Le fichier précédent (releve.csv) est conservé');
});

test('la dernière sélection gagne même si une lecture plus ancienne finit après', async () => {
  let release;
  const slow = new File(['%PDF-1.4'], 'lent.pdf', { type: 'application/pdf' });
  slow.slice = () => ({ arrayBuffer: () => new Promise(r => { release = r; }) });
  await act(async () => { fire(zone(), 'drop', [slow]); });
  await act(async () => { fire(zone(), 'drop', [csv()]); });
  await act(async () => { release(new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer); });
  expect(container.textContent).toContain('releve.csv');
  expect(container.textContent).not.toContain('lent.pdf');
});
