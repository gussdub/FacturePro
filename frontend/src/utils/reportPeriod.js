// Bornes {start, end} (AAAA-MM-JJ) d'une période de rapport.
// Les périodes d'EXERCICE viennent telles quelles du serveur
// (GET /api/reports/fiscal-periods) : aucun calcul d'exercice ici.

const CIVIL_QUARTER_BOUNDS = {
  Q1: ['01-01', '03-31'], Q2: ['04-01', '06-30'],
  Q3: ['07-01', '09-30'], Q4: ['10-01', '12-31'],
};

export function todayLocalIso(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function computeReportPeriod({ mode, fiscal, fiscalIdx = 0, year, quarter, month, customStart, customEnd }) {
  const fy = ((fiscal && fiscal.years) || [])[fiscalIdx];
  if (mode === 'fiscal_year') {
    return fy ? { start: fy.start, end: fy.end } : { start: '', end: '' };
  }
  if (mode === 'fiscal_quarter') {
    const q = fy && fy.quarters.find(x => x.value === quarter);
    return q ? { start: q.start, end: q.end } : { start: '', end: '' };
  }
  if (mode === 'quarter') {
    const b = CIVIL_QUARTER_BOUNDS[quarter] || CIVIL_QUARTER_BOUNDS.Q1;
    return { start: `${year}-${b[0]}`, end: `${year}-${b[1]}` };
  }
  if (mode === 'month') {
    const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();
    return { start: `${year}-${month}-01`, end: `${year}-${month}-${String(lastDay).padStart(2, '0')}` };
  }
  if (mode === 'year') {
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  return { start: customStart || '', end: customEnd || '' };
}

// Trimestre par défaut : celui qui contient aujourd'hui.
export function currentQuarterValue(mode, fiscal, now = new Date()) {
  const today = todayLocalIso(now);
  if (mode === 'fiscal_quarter') {
    const fy = ((fiscal && fiscal.years) || [])[0];
    const q = fy && fy.quarters.find(x => x.start <= today && today <= x.end);
    return q ? q.value : 'Q1';
  }
  return `Q${Math.floor(now.getMonth() / 3) + 1}`;
}
