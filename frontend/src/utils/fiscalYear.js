// Fin d'exercice financier (Paramètres → Entreprise).
// Les BORNES d'exercice utilisées par les rapports viennent du serveur
// (GET /api/reports/fiscal-periods) ; ce module ne sert qu'au formulaire.

export const FR_MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

// Jours max d'un mois de fin d'exercice. Février admet 29 : le serveur borne
// au 28 les années non bissextiles.
export function maxFiscalDay(month) {
  return new Date(2024, month, 0).getDate(); // 2024 = bissextile
}

// Change le mois en gardant un jour valide (ex. 31 déc. → nov. = 30 nov.).
// Une fin de mois reste une fin de mois : 31 déc. → 30 nov., 30 nov. → 31 déc.
export function isEndOfMonth(month, day) {
  return Number(day) >= maxFiscalDay(Number(month));
}

export function withFiscalMonth(newMonth, prevMonth, day) {
  const m = Number(newMonth);
  const d = Number(day) || 31;
  const keepEnd = isEndOfMonth(prevMonth, d);
  return {
    fiscal_year_end_month: m,
    fiscal_year_end_day: keepEnd ? maxFiscalDay(m) : Math.min(d, maxFiscalDay(m)),
  };
}

const fmtDay = (d) => (d === 1 ? '1er' : String(d));

// « du 1er décembre au 30 novembre » — description lisible de l'exercice.
export function describeFiscalYear(month, day) {
  const m = Number(month);
  const d = Number(day);
  // Le 28 février est pris au pied de la lettre (le serveur ne le décale pas au 29) :
  // les années bissextiles, le 29 février ouvre l'exercice suivant.
  if (m === 2 && d === 28) {
    return 'du 1er mars au 28 février (les années bissextiles, du 29 février au 28 février)';
  }
  if (isEndOfMonth(m, d)) {
    const startMonth = m % 12; // index du mois suivant
    const endLabel = m === 2 ? 'dernier jour de février' : `${fmtDay(d)} ${FR_MONTHS[m - 1]}`;
    return `du 1er ${FR_MONTHS[startMonth]} au ${endLabel}`;
  }
  return `du ${fmtDay(d + 1)} ${FR_MONTHS[m - 1]} au ${fmtDay(d)} ${FR_MONTHS[m - 1]} de l'année suivante`;
}
