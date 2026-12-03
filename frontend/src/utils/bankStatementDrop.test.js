import {
  isBankStatementFile, pickDroppedStatement, BANK_STATEMENT_TYPE_ERROR,
} from './bankStatementDrop';

const f = (name, type = '') => ({ name, type });

describe('isBankStatementFile', () => {
  it('accepte CSV, XLSX et PDF', () => {
    expect(isBankStatementFile(f('releve.csv', 'text/csv'))).toBe(true);
    expect(isBankStatementFile(f('releve.CSV', 'application/vnd.ms-excel'))).toBe(true);
    expect(isBankStatementFile(f('releve.xlsx', ''))).toBe(true);
    expect(isBankStatementFile(f('Releve.PDF', 'application/pdf'))).toBe(true);
  });

  it('refuse les autres formats, dont l\'ancien .xls', () => {
    expect(isBankStatementFile(f('vieux.xls', 'application/vnd.ms-excel'))).toBe(false);
    expect(isBankStatementFile(f('releve.ofx', ''))).toBe(false);
    expect(isBankStatementFile(f('photo.jpg', 'image/jpeg'))).toBe(false);
    expect(isBankStatementFile(f('notes.txt', 'text/plain'))).toBe(false);
    expect(isBankStatementFile(null)).toBe(false);
  });

  it('sans extension, se fie au MIME ; un dossier (ni type ni extension) est refusé', () => {
    expect(isBankStatementFile(f('releve', 'text/csv'))).toBe(true);
    expect(isBankStatementFile(f('Dossier', ''))).toBe(false);
  });
});

describe('pickDroppedStatement', () => {
  it('retourne le fichier unique valide', () => {
    const file = f('releve.csv', 'text/csv');
    expect(pickDroppedStatement([file])).toEqual({ file, error: null });
  });

  it('refuse un type non accepté avec un message clair', () => {
    expect(pickDroppedStatement([f('a.png', 'image/png')]))
      .toEqual({ file: null, error: BANK_STATEMENT_TYPE_ERROR });
  });

  it('refuse plusieurs fichiers', () => {
    const r = pickDroppedStatement([f('a.csv', 'text/csv'), f('b.csv', 'text/csv')]);
    expect(r.file).toBeNull();
    expect(r.error).toMatch(/seul/);
  });

  it('refuse un dossier ou un fichier vide (taille 0)', () => {
    const r = pickDroppedStatement([{ name: 'Releves.csv', type: '', size: 0 }]);
    expect(r.file).toBeNull();
    expect(r.error).toMatch(/dossier/);
  });

  it('refuse un dépôt vide', () => {
    expect(pickDroppedStatement([]).file).toBeNull();
    expect(pickDroppedStatement(null).error).toBe(BANK_STATEMENT_TYPE_ERROR);
  });
});
