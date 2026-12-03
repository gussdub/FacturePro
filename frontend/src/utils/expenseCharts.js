// Modèle de données des graphiques de dépenses du tableau de bord.
//
// Palette catégorielle validée (scripts/validate_palette.js du skill dataviz) :
// ordre FIXE — c'est l'ordre qui garantit la séparation pour les daltoniens
// (pire paire adjacente ΔE 11,8 ; vision normale ΔE 20,5). Ne pas réordonner,
// ne pas en générer de nouvelles : au-delà, on regroupe dans « Autres ».
// Le rouge de marque #D9072B occupe le 8e créneau (validé à cette position).
export const SERIES_COLORS = [
  '#257de0', // bleu
  '#f47230', // orange
  '#00b894', // turquoise
  '#f2a600', // jaune
  '#ee7fac', // magenta
  '#008a17', // vert
  '#6a4ce2', // violet
  '#D9072B', // rouge FacturePro
];
// « Autres » : gris neutre volontaire (n'est pas une catégorie, il ne doit pas
// en avoir l'air).
export const OTHER_COLOR = '#8a8a93';
export const OTHER_KEY = '__autres__';
// Libellé distinct de la catégorie ARC « Autre » pour éviter toute confusion.
export const OTHER_LABEL = 'Petites catégories';

export const PERIODS = [
  { id: 'all', label: 'Tout' },
  { id: '12m', label: '12 derniers mois' },
  { id: 'ytd', label: 'Année en cours' },
];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const pad2 = (n) => String(n).padStart(2, '0');

// Premier mois (AAAA-MM, inclus) de la période ; null = pas de borne.
export function periodStartMonth(periodId, today = new Date()) {
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  if (periodId === 'ytd') return `${y}-01`;
  if (periodId === '12m') {
    // 12 mois en incluant le mois courant.
    const d = new Date(y, m - 1 - 11, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }
  return null;
}

const MONTHS_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export function formatMonthLabel(key, { short = false } = {}) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
  if (!match) return String(key || '');
  const idx = Number(match[2]) - 1;
  if (idx < 0 || idx > 11) return String(key);
  return short ? `${MONTHS_FR[idx]} ${match[1].slice(2)}` : `${MONTHS_FR[idx]} ${match[1]}`;
}

/**
 * Construit le modèle des deux graphiques à partir de la réponse de
 * GET /api/dashboard/expense-analytics.
 *
 * - Couleurs et regroupement « Autres » sont fixés sur le classement GLOBAL
 *   (toutes périodes) : changer de période ou masquer une catégorie ne
 *   repeint jamais les autres (la couleur suit la catégorie, pas son rang).
 * - Les valeurs, les % et le tri de la légende suivent la période choisie.
 * - Les clés de séries sont synthétiques (s0, s1…) : recharts interprète les
 *   points d'un dataKey comme un chemin, un nom de catégorie libre n'est pas sûr.
 */
export function buildExpenseChartModel(data, { periodId = 'all', hidden = [], today = new Date(), maxSlots = SERIES_COLORS.length } = {}) {
  const byCategory = Array.isArray(data?.by_category) ? data.by_category : [];
  const byMonth = Array.isArray(data?.by_month) ? data.by_month : [];
  const hiddenSet = new Set(hidden);

  // 1. Séries stables (classement global).
  const ranked = byCategory
    .filter((c) => c && c.name != null)
    .map((c) => ({ name: String(c.name), value: Number(c.value) || 0 }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'fr'));

  const needsFold = ranked.length > maxSlots;
  const ownSlots = needsFold ? maxSlots - 1 : ranked.length;
  const series = ranked.slice(0, ownSlots).map((c, i) => ({
    key: `s${i}`,
    id: c.name,
    name: c.name,
    color: SERIES_COLORS[i],
    members: [c.name],
  }));
  if (needsFold) {
    series.push({
      key: 's_other',
      id: OTHER_KEY,
      name: OTHER_LABEL,
      color: OTHER_COLOR,
      members: ranked.slice(ownSlots).map((c) => c.name),
      isOther: true,
    });
  }
  const seriesOf = {};
  series.forEach((s) => s.members.forEach((m) => { seriesOf[m] = s; }));

  // 2. Mois de la période.
  const start = periodStartMonth(periodId, today);
  const months = byMonth
    .filter((m) => m && typeof m.month === 'string' && (!start || m.month >= start))
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));

  // 3. Montants par catégorie sur la période. « Tout » reprend by_category,
  //    qui inclut aussi les dépenses sans date (absentes de by_month).
  const catTotals = {};
  if (!start) {
    ranked.forEach((c) => { catTotals[c.name] = c.value; });
  } else {
    months.forEach((m) => {
      ranked.forEach((c) => {
        catTotals[c.name] = (catTotals[c.name] || 0) + (Number(m[c.name]) || 0);
      });
    });
  }

  const memberRows = (s) => s.members
    .map((name) => ({ name, value: round2(catTotals[name] || 0) }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => b.value - a.value);

  const withValues = series.map((s) => {
    const value = round2(s.members.reduce((acc, name) => acc + (catTotals[name] || 0), 0));
    return { ...s, value, hidden: hiddenSet.has(s.id), memberRows: s.isOther ? memberRows(s) : undefined };
  });

  const visible = withValues.filter((s) => !s.hidden);
  const visibleTotal = round2(visible.reduce((acc, s) => acc + s.value, 0));
  const grandTotal = round2(withValues.reduce((acc, s) => acc + s.value, 0));
  const pctOf = (v, total) => (total > 0 ? (v / total) * 100 : 0);

  // Légende : triée par montant décroissant sur la période ; les masquées
  // gardent leur % du total visible à 0 mais restent listées.
  const legend = withValues
    .map((s) => ({ ...s, pct: s.hidden ? 0 : pctOf(s.value, visibleTotal) }))
    // Le regroupement reste toujours en dernier, quel que soit son montant.
    .sort((a, b) => (a.isOther ? 1 : 0) - (b.isOther ? 1 : 0) || b.value - a.value || a.name.localeCompare(b.name, 'fr'));

  // Anneau : catégories visibles non nulles, dans l'ordre de la légende.
  const donut = legend.filter((s) => !s.hidden && s.value > 0);

  // Barres empilées : la plus grosse catégorie (créneau 1) à la base.
  const monthly = months.map((m) => {
    const row = { month: m.month, label: formatMonthLabel(m.month, { short: true }), fullLabel: formatMonthLabel(m.month) };
    let total = 0;
    series.forEach((s) => {
      const v = round2(s.members.reduce((acc, name) => acc + (Number(m[name]) || 0), 0));
      row[s.key] = hiddenSet.has(s.id) ? 0 : v;
      if (!hiddenSet.has(s.id)) total += v;
      if (s.isOther) {
        row[`${s.key}__members`] = s.members
          .map((name) => ({ name, value: round2(Number(m[name]) || 0) }))
          .filter((r) => r.value !== 0)
          .sort((a, b) => b.value - a.value);
      }
    });
    row.total = round2(total);
    return row;
  });

  const monthsWithSpend = monthly.filter((r) => r.total > 0);
  const average = monthly.length ? round2(monthly.reduce((acc, r) => acc + r.total, 0) / monthly.length) : 0;
  const peak = monthsWithSpend.reduce((best, r) => (!best || r.total > best.total ? r : best), null);

  const maxTotal = monthly.reduce((mx, r) => Math.max(mx, r.total), 0);

  return {
    series: withValues,
    yTicks: niceTicks(maxTotal),
    legend,
    donut,
    monthly,
    visibleSeries: series.filter((s) => !hiddenSet.has(s.id)),
    visibleTotal,
    grandTotal,
    average,
    peak,
    pctOf,
  };
}

// Graduations « rondes » de l'axe des montants (pas de 1, 2, 2,5 ou 5 × 10^n).
export function niceTicks(max, target = 4) {
  if (!(max > 0)) return [0];
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((st) => st >= raw);
  const ticks = [];
  for (let v = 0; v < max + step; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}
