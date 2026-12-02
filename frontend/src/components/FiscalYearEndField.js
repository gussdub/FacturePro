import React from 'react';
import { FR_MONTHS, maxFiscalDay, withFiscalMonth, describeFiscalYear } from '../utils/fiscalYear';

// Paramètres → Entreprise : fin d'exercice financier (mois + jour).
// Sauvegardé par l'enregistrement automatique de SettingsPage.
export default function FiscalYearEndField({ settings, setSettings, inputStyle }) {
  const month = Number(settings.fiscal_year_end_month) || 12;
  const day = Math.min(Number(settings.fiscal_year_end_day) || 31, maxFiscalDay(month));
  const days = Array.from({ length: maxFiscalDay(month) }, (_, i) => i + 1);

  return (
    <div style={{ marginBottom: 16 }} data-testid="fiscal-year-end-field">
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 4 }}>
        Fin d&#8217;exercice financier
        <span
          title="Les rapports (état des résultats, TPS/TVQ, GIFI), le grand livre et le bilan suivent cet exercice."
          style={{ cursor: 'help', color: '#6b7280', fontSize: 14 }}
        >
          ⓘ
        </span>
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <select
          aria-label="Jour de fin d'exercice"
          data-testid="fiscal-year-end-day"
          value={day}
          onChange={(e) => setSettings(prev => ({ ...prev, fiscal_year_end_day: Number(e.target.value) }))}
          style={{ ...inputStyle, width: 100, background: 'white' }}
        >
          {days.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
        <select
          aria-label="Mois de fin d'exercice"
          data-testid="fiscal-year-end-month"
          value={month}
          onChange={(e) => setSettings(prev => ({ ...prev, ...withFiscalMonth(e.target.value, month, day) }))}
          style={{ ...inputStyle, background: 'white' }}
        >
          {FR_MONTHS.map((label, i) => <option key={label} value={i + 1}>{label}</option>)}
        </select>
      </div>
      <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6 }}>
        Exercice {describeFiscalYear(month, day)}. Change-le seulement en accord avec ton comptable :
        les écritures de clôture déjà passées ne sont pas déplacées.
      </div>
    </div>
  );
}
