import { niceTicks, buildExpenseChartModel, periodStartMonth, formatMonthLabel, SERIES_COLORS, OTHER_COLOR, OTHER_KEY } from './expenseCharts';

const cats = (n) => Array.from({ length: n }, (_, i) => ({ name: `C${i + 1}`, value: (n - i) * 100 }));

const DATA = {
  by_category: [
    { name: 'Abonnements', value: 600 },
    { name: 'Autre', value: 300 },
    { name: 'Repas', value: 100 },
  ],
  by_month: [
    { month: '2025-11', Abonnements: 200, Autre: 0, Repas: 0, total: 200 },
    { month: '2026-01', Abonnements: 300, Autre: 100, Repas: 0, total: 400 },
    { month: '2026-06', Abonnements: 100, Autre: 200, Repas: 100, total: 400 },
  ],
  total: 1000,
};
const TODAY = new Date(2026, 11, 2); // 2 déc. 2026

describe('palette', () => {
  test('8 couleurs distinctes, aucune grise, rouge de marque inclus', () => {
    expect(new Set(SERIES_COLORS.map((c) => c.toLowerCase())).size).toBe(8);
    expect(SERIES_COLORS).toContain('#D9072B');
    expect(SERIES_COLORS).not.toContain(OTHER_COLOR);
  });
});

describe('buildExpenseChartModel', () => {
  test('≤ 8 catégories : une couleur par catégorie, dans l’ordre fixe', () => {
    const m = buildExpenseChartModel({ by_category: cats(8), by_month: [] });
    expect(m.series.map((s) => s.color)).toEqual(SERIES_COLORS);
    expect(m.series.some((s) => s.isOther)).toBe(false);
  });

  test('> 8 catégories : top 7 + « Autres » gris qui somme le reste', () => {
    const m = buildExpenseChartModel({ by_category: cats(11), by_month: [] });
    expect(m.series).toHaveLength(8);
    const other = m.series[7];
    expect(other.id).toBe(OTHER_KEY);
    expect(other.color).toBe(OTHER_COLOR);
    expect(other.members).toEqual(['C8', 'C9', 'C10', 'C11']);
    expect(other.value).toBe(400 + 300 + 200 + 100);
    expect(m.visibleTotal).toBe(m.grandTotal);
  });

  test('légende triée par montant, % sur le total affiché', () => {
    const m = buildExpenseChartModel(DATA);
    expect(m.legend.map((s) => s.name)).toEqual(['Abonnements', 'Autre', 'Repas']);
    expect(m.legend[0].pct).toBeCloseTo(60);
    expect(m.visibleTotal).toBe(1000);
  });

  test('masquer une catégorie : retirée des deux graphiques, % recalculés, couleurs inchangées', () => {
    const before = buildExpenseChartModel(DATA);
    const m = buildExpenseChartModel(DATA, { hidden: ['Abonnements'] });
    expect(m.visibleTotal).toBe(400);
    expect(m.donut.map((s) => s.name)).toEqual(['Autre', 'Repas']);
    expect(m.legend.find((s) => s.name === 'Autre').pct).toBeCloseTo(75);
    expect(m.legend.find((s) => s.name === 'Abonnements').hidden).toBe(true);
    expect(m.monthly.find((r) => r.month === '2026-01').total).toBe(100);
    expect(m.visibleSeries.map((s) => s.name)).toEqual(['Autre', 'Repas']);
    const colorOf = (mm) => Object.fromEntries(mm.series.map((s) => [s.name, s.color]));
    expect(colorOf(m)).toEqual(colorOf(before));
  });

  test('période : valeurs recalculées depuis les mois, couleurs du classement global', () => {
    const all = buildExpenseChartModel(DATA, { today: TODAY });
    const ytd = buildExpenseChartModel(DATA, { periodId: 'ytd', today: TODAY });
    expect(ytd.monthly).toHaveLength(12); // janv. → déc. 2026, mois vides compris
    expect(ytd.monthly[0].month).toBe('2026-01');
    expect(ytd.monthly[11]).toMatchObject({ month: '2026-12', total: 0 });
    expect(ytd.legend.map((s) => [s.name, s.value])).toEqual([['Abonnements', 400], ['Autre', 300], ['Repas', 100]]);
    expect(ytd.visibleTotal).toBe(800);
    expect(ytd.series.map((s) => s.color)).toEqual(all.series.map((s) => s.color));
  });

  test('clés de séries synthétiques (un nom avec un point ne casse pas recharts)', () => {
    const m = buildExpenseChartModel({
      by_category: [{ name: 'Frais (ex. taxis)', value: 10 }],
      by_month: [{ month: '2026-02', 'Frais (ex. taxis)': 10, total: 10 }],
    });
    expect(m.series[0].key).toBe('s0');
    expect(m.monthly[0].s0).toBe(10);
  });

  test('moyenne et sommet mensuels : les mois sans dépense comptent', () => {
    const m = buildExpenseChartModel(DATA);
    // 2025-11 → 2026-06 = 8 mois, 1 000 $ au total.
    expect(m.monthly).toHaveLength(8);
    expect(m.average).toBe(125);
    expect(m.peak.month).toBe('2026-01');
  });

  test('dépense datée dans le futur exclue des 12 derniers mois', () => {
    const data = { ...DATA, by_month: [...DATA.by_month, { month: '2027-01', Abonnements: 9999, total: 9999 }] };
    const m = buildExpenseChartModel(data, { periodId: '12m', today: TODAY });
    expect(m.monthly[m.monthly.length - 1].month).toBe('2026-12');
    expect(m.peak.month).not.toBe('2027-01');
  });

  test('montant net négatif : pas de part, pas de segment négatif, échelle sur les positifs', () => {
    const data = {
      by_category: [{ name: 'A', value: 500 }, { name: 'Remb', value: -200 }],
      by_month: [{ month: '2026-03', A: 500, Remb: -200, total: 300 }],
    };
    const m = buildExpenseChartModel(data);
    expect(m.legend.find((x) => x.name === 'A').pct).toBeCloseTo(100);
    expect(m.legend.find((x) => x.name === 'Remb').pct).toBe(0);
    expect(m.donut.map((x) => x.name)).toEqual(['A']);
    expect(m.visibleTotal).toBe(300);
    expect(m.monthly[0].s1).toBe(0);
    expect(m.monthly[0].s1__net).toBe(-200);
    expect(m.yTicks[m.yTicks.length - 1]).toBeGreaterThanOrEqual(500);
  });

  test('catégorie nommée « total » ou « month » : ne lit pas les champs réservés', () => {
    const data = {
      by_category: [{ name: 'A', value: 100 }, { name: 'total', value: 0 }],
      by_month: [{ month: '2026-03', A: 100, total: 100 }],
    };
    const m = buildExpenseChartModel(data, { periodId: 'ytd', today: TODAY });
    expect(m.visibleTotal).toBe(100);
  });

  test('période filtrée : catégories sans dépense retirées de la légende (sauf masquées)', () => {
    const data = { ...DATA, by_month: [{ month: '2026-02', Abonnements: 50, total: 50 }] };
    const m = buildExpenseChartModel(data, { periodId: 'ytd', today: TODAY });
    expect(m.legend.map((x) => x.name)).toEqual(['Abonnements']);
    const h = buildExpenseChartModel(data, { periodId: 'ytd', today: TODAY, hidden: ['Repas'] });
    expect(h.legend.map((x) => x.name)).toEqual(['Abonnements', 'Repas']);
  });

  test('« Petites catégories » : détail par mois pour l’infobulle', () => {
    const byCat = cats(9);
    const row = { month: '2026-03' };
    byCat.forEach((c) => { row[c.name] = 10; });
    const m = buildExpenseChartModel({ by_category: byCat, by_month: [row] });
    expect(m.monthly[0].s_other).toBe(20);
    expect(m.monthly[0].s_other__members.map((r) => r.name)).toEqual(['C8', 'C9']);
  });

  test('données vides ou absentes', () => {
    const m = buildExpenseChartModel(null);
    expect(m.series).toEqual([]);
    expect(m.monthly).toEqual([]);
    expect(m.visibleTotal).toBe(0);
    expect(m.peak).toBeNull();
  });
});

test('le regroupement reste en dernier dans la légende', () => {
  const data = { by_category: [...cats(7), { name: 'P1', value: 5000 }, { name: 'P2', value: 5000 }], by_month: [] };
  const m = buildExpenseChartModel({ by_category: cats(10), by_month: [] });
  expect(m.legend[m.legend.length - 1].isOther).toBe(true);
  expect(buildExpenseChartModel(data).legend.slice(-1)[0].isOther).toBe(true);
});

test('graduations rondes', () => {
  expect(niceTicks(4540)).toEqual([0, 2000, 4000, 6000]);
  expect(niceTicks(2412)).toEqual([0, 1000, 2000, 3000]);
  expect(niceTicks(0)).toEqual([0]);
});

describe('helpers de période', () => {
  test('12 derniers mois inclut le mois courant', () => {
    expect(periodStartMonth('12m', TODAY)).toBe('2026-01');
    expect(periodStartMonth('12m', new Date(2026, 0, 15))).toBe('2025-02');
    expect(periodStartMonth('ytd', TODAY)).toBe('2026-01');
    expect(periodStartMonth('all', TODAY)).toBeNull();
  });
  test('libellés de mois en français', () => {
    expect(formatMonthLabel('2025-12')).toBe('déc. 2025');
    expect(formatMonthLabel('2026-05', { short: true })).toBe('mai 26');
    expect(formatMonthLabel('bad')).toBe('bad');
  });
});
