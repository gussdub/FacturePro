import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { BACKEND_URL } from '../config';
import { computeReportPeriod, currentQuarterValue } from '../utils/reportPeriod';

const currentYear = new Date().getFullYear();
const YEARS = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3];

const MONTHS = [
  { value: '01', label: 'Janvier' }, { value: '02', label: 'Février' },
  { value: '03', label: 'Mars' },    { value: '04', label: 'Avril' },
  { value: '05', label: 'Mai' },     { value: '06', label: 'Juin' },
  { value: '07', label: 'Juillet' }, { value: '08', label: 'Août' },
  { value: '09', label: 'Septembre' },{ value: '10', label: 'Octobre' },
  { value: '11', label: 'Novembre' },{ value: '12', label: 'Décembre' },
];

const CIVIL_QUARTERS = [
  { value: 'Q1', label: 'T1 (jan-mar)' }, { value: 'Q2', label: 'T2 (avr-jun)' },
  { value: 'Q3', label: 'T3 (jul-sep)' }, { value: 'Q4', label: 'T4 (oct-déc)' },
];

const selectStyle = { padding: 8, borderRadius: 6, border: '1px solid #d1d5db' };

// Hook : exercices (courant + 3 précédents) et leurs trimestres, calculés par le
// serveur selon la fin d'exercice de l'entreprise (Paramètres → Entreprise).
export function useFiscalPeriods(count = 4) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    axios.get(`${BACKEND_URL}/api/reports/fiscal-periods`, { params: { count } })
      .then(r => { if (alive) setData(r.data); })
      .catch(() => { if (alive) setData({ is_calendar_year: true, years: [] }); });
    return () => { alive = false; };
  }, [count]);
  return data;
}

// Sélecteur de période des rapports. `modes` : sous-ensemble ordonné de
// month | fiscal_quarter | quarter | fiscal_year | year | custom.
// Avec une fin d'exercice au 31 décembre, l'exercice == l'année civile : les
// modes civils en double sont masqués et les libellés restent « Trimestre » / « Année ».
export default function ReportPeriodPicker({ modes, onChange }) {
  const fiscal = useFiscalPeriods();
  const isCalendar = !fiscal || fiscal.is_calendar_year || !(fiscal.years || []).length;

  const visibleModes = modes.filter(m => {
    if (isCalendar) return m !== 'fiscal_quarter' && m !== 'fiscal_year';
    return true;
  });
  const LABELS = {
    month: 'Mois',
    fiscal_quarter: "Trimestre d'exercice",
    quarter: isCalendar ? 'Trimestre' : 'Trimestre civil',
    fiscal_year: 'Exercice',
    year: isCalendar ? 'Année' : 'Année civile',
    custom: 'Période personnalisée',
  };

  const [mode, setMode] = useState(null);
  const [year, setYear] = useState(String(currentYear));
  const [fiscalIdx, setFiscalIdx] = useState(0);
  const [quarter, setQuarter] = useState('Q1');
  const [month, setMonth] = useState(String(new Date().getMonth() + 1).padStart(2, '0'));
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  // Mode par défaut : le 1er visible, une fois l'exercice connu ; trimestre
  // par défaut = celui qui contient aujourd'hui.
  useEffect(() => {
    if (!fiscal || mode) return;
    const first = visibleModes[0];
    setMode(first);
    setQuarter(currentQuarterValue(first, fiscal));
  }, [fiscal]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!mode) return;
    onChange(computeReportPeriod({
      mode, fiscal, fiscalIdx, year, quarter, month, customStart, customEnd,
    }));
  }, [mode, fiscal, fiscalIdx, year, quarter, month, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!fiscal || !mode) return <div style={{ marginBottom: 12, color: '#6b7280' }}>Chargement des périodes…</div>;

  const fiscalYears = fiscal.years || [];
  const fy = fiscalYears[fiscalIdx];
  const usesFiscalYear = mode === 'fiscal_quarter' || mode === 'fiscal_year';
  const usesCivilYear = mode === 'quarter' || mode === 'year' || mode === 'month';

  const switchMode = (m) => {
    setMode(m);
    setQuarter(currentQuarterValue(m, fiscal));
  };

  return (
    <>
      <div style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
        {visibleModes.map(m => (
          <label key={m}>
            <input type="radio" checked={mode === m} onChange={() => switchMode(m)} /> {LABELS[m]}
          </label>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        {usesFiscalYear && (
          <select value={fiscalIdx} onChange={e => setFiscalIdx(Number(e.target.value))} style={selectStyle}
            data-testid="fiscal-year-select">
            {fiscalYears.map((y, i) => <option key={y.year} value={i}>{y.label}</option>)}
          </select>
        )}
        {mode === 'fiscal_quarter' && fy && (
          <select value={quarter} onChange={e => setQuarter(e.target.value)} style={selectStyle}
            data-testid="fiscal-quarter-select">
            {fy.quarters.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
          </select>
        )}
        {usesCivilYear && (
          <select value={year} onChange={e => setYear(e.target.value)} style={selectStyle}>
            {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        )}
        {mode === 'quarter' && (
          <select value={quarter} onChange={e => setQuarter(e.target.value)} style={selectStyle}>
            {CIVIL_QUARTERS.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
          </select>
        )}
        {mode === 'month' && (
          <select value={month} onChange={e => setMonth(e.target.value)} style={selectStyle}>
            {MONTHS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        )}
        {mode === 'custom' && (
          <>
            <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} style={selectStyle} />
            <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)} style={selectStyle} />
          </>
        )}
      </div>
    </>
  );
}
