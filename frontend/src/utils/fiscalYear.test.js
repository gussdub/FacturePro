import { maxFiscalDay, withFiscalMonth, describeFiscalYear } from './fiscalYear';
import { computeReportPeriod, currentQuarterValue } from './reportPeriod';

describe('fin d\'exercice (formulaire)', () => {
  test('février admet 29, novembre 30', () => {
    expect(maxFiscalDay(2)).toBe(29);
    expect(maxFiscalDay(11)).toBe(30);
    expect(maxFiscalDay(12)).toBe(31);
  });

  test('31 déc. → novembre donne 30 nov. (jamais un 31 nov. refusé par le serveur)', () => {
    expect(withFiscalMonth(11, 12, 31)).toEqual({ fiscal_year_end_month: 11, fiscal_year_end_day: 30 });
  });

  test('une fin de mois reste une fin de mois', () => {
    expect(withFiscalMonth(12, 11, 30)).toEqual({ fiscal_year_end_month: 12, fiscal_year_end_day: 31 });
    expect(withFiscalMonth(3, 2, 29)).toEqual({ fiscal_year_end_month: 3, fiscal_year_end_day: 31 });
    // 28 février n'est pas une fin de mois (le 29 existe) : jour conservé.
    expect(withFiscalMonth(3, 2, 28)).toEqual({ fiscal_year_end_month: 3, fiscal_year_end_day: 28 });
  });

  test('un jour en milieu de mois est conservé', () => {
    expect(withFiscalMonth(6, 3, 15)).toEqual({ fiscal_year_end_month: 6, fiscal_year_end_day: 15 });
  });

  test('description lisible', () => {
    expect(describeFiscalYear(11, 30)).toBe('du 1er décembre au 30 novembre');
    expect(describeFiscalYear(12, 31)).toBe('du 1er janvier au 31 décembre');
    expect(describeFiscalYear(6, 15)).toBe("du 16 juin au 15 juin de l'année suivante");
  });
});

const FISCAL = {
  is_calendar_year: false,
  years: [{
    year: 2026, start: '2025-12-01', end: '2026-11-30',
    quarters: [
      { value: 'Q1', start: '2025-12-01', end: '2026-02-28' },
      { value: 'Q2', start: '2026-03-01', end: '2026-05-31' },
      { value: 'Q3', start: '2026-06-01', end: '2026-08-31' },
      { value: 'Q4', start: '2026-09-01', end: '2026-11-30' },
    ],
  }],
};

describe('période de rapport', () => {
  test('exercice et trimestre d\'exercice viennent du serveur', () => {
    expect(computeReportPeriod({ mode: 'fiscal_year', fiscal: FISCAL }))
      .toEqual({ start: '2025-12-01', end: '2026-11-30' });
    expect(computeReportPeriod({ mode: 'fiscal_quarter', fiscal: FISCAL, quarter: 'Q1' }))
      .toEqual({ start: '2025-12-01', end: '2026-02-28' });
  });

  test('modes civils inchangés', () => {
    expect(computeReportPeriod({ mode: 'quarter', year: '2026', quarter: 'Q4' }))
      .toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(computeReportPeriod({ mode: 'year', year: '2026' }))
      .toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(computeReportPeriod({ mode: 'month', year: '2028', month: '02' }))
      .toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });

  test('exercice inconnu → période vide (pas de rapport sur de fausses dates)', () => {
    expect(computeReportPeriod({ mode: 'fiscal_year', fiscal: null }))
      .toEqual({ start: '', end: '' });
  });

  test('trimestre par défaut = celui d\'aujourd\'hui', () => {
    expect(currentQuarterValue('fiscal_quarter', FISCAL, new Date(2026, 10, 30))).toBe('Q4');
    expect(currentQuarterValue('fiscal_quarter', FISCAL, new Date(2026, 0, 15))).toBe('Q1');
    expect(currentQuarterValue('quarter', FISCAL, new Date(2026, 10, 30))).toBe('Q4');
  });
});
