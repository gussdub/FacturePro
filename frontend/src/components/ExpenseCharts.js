// Graphiques de dépenses du tableau de bord : répartition par catégorie
// (anneau) + dépenses mensuelles (barres empilées), une seule légende
// interactive qui gouverne les deux (cliquer = masquer / réafficher).
import React, { useMemo, useState } from 'react';
import { PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Eye, EyeOff, Table2, BarChart3 } from 'lucide-react';
import { formatCurrency } from '../config';
import { buildExpenseChartModel, PERIODS } from '../utils/expenseCharts';

const BRAND = '#D9072B';
const INK = '#09090b';
const MUTED = '#71717a';
const BORDER = '#e4e4e7';

const fmtPct = (p) => `${p.toLocaleString('fr-CA', { maximumFractionDigits: p < 10 ? 1 : 0 })} %`;
const fmtAxis = (v) => {
  if (Math.abs(v) >= 1000) return `${(v / 1000).toLocaleString('fr-CA', { maximumFractionDigits: 1 })} k$`;
  return `${v.toLocaleString('fr-CA')} $`;
};

const tooltipBox = {
  background: '#ffffff', border: `1px solid ${BORDER}`, borderRadius: '6px', padding: '10px 12px',
  fontSize: '12px', color: INK, boxShadow: '0 4px 16px rgba(0,0,0,0.08)', minWidth: '180px', maxWidth: '280px',
};
const LineKey = ({ color }) => (
  <span aria-hidden="true" style={{ display: 'inline-block', width: '10px', height: '3px', borderRadius: '2px', background: color, flexShrink: 0 }} />
);

function DonutTooltip({ active, payload, total }) {
  if (!active || !payload || !payload.length) return null;
  const s = payload[0].payload;
  const pct = total > 0 && s.value > 0 ? (s.value / total) * 100 : 0;
  return (
    <div style={tooltipBox}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: MUTED, marginBottom: '4px' }}>
        <LineKey color={s.color} /> <span>{s.name}</span>
      </div>
      <div style={{ fontSize: '15px', fontWeight: 700 }}>{formatCurrency(s.value)}</div>
      <div style={{ color: MUTED }}>{fmtPct(pct)} des dépenses affichées</div>
      {s.isOther && s.memberRows && s.memberRows.length > 0 && (
        <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: `1px solid ${BORDER}` }}>
          {s.memberRows.map((r) => (
            <div key={r.name} style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
              <span style={{ color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
              <span style={{ fontWeight: 600 }}>{formatCurrency(r.value)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MonthTooltip({ active, payload, series }) {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0].payload;
  const rows = series
    .map((s) => ({ s, value: row[`${s.key}__net`] || 0 }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => b.value - a.value);
  return (
    <div style={tooltipBox}>
      <div style={{ color: MUTED, marginBottom: '2px', textTransform: 'capitalize' }}>{row.fullLabel}</div>
      <div style={{ fontSize: '15px', fontWeight: 700, marginBottom: '6px' }}>{formatCurrency(row.total)}</div>
      {rows.map(({ s, value }) => (
        <div key={s.key} style={{ display: 'grid', gridTemplateColumns: '10px 1fr auto auto', alignItems: 'center', columnGap: '6px', rowGap: '1px', margin: '2px 0' }}>
          <LineKey color={s.color} />
          <span style={{ color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
          <span style={{ fontWeight: 600 }}>{formatCurrency(value)}</span>
          <span style={{ color: MUTED, minWidth: '38px', textAlign: 'right' }}>{value > 0 && row.total > 0 ? fmtPct((value / row.total) * 100) : ''}</span>
          {s.isOther && (row[`${s.key}__members`] || []).map((r) => (
            <div key={r.name} style={{ gridColumn: '2 / 4', display: 'flex', justifyContent: 'space-between', gap: '8px', color: MUTED, fontSize: '11px', paddingLeft: '8px' }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
              <span>{formatCurrency(r.value)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const card = { background: '#ffffff', border: `1px solid ${BORDER}`, borderRadius: '6px', padding: '20px', minWidth: 0 };
const h3 = { margin: 0, fontSize: '14px', fontWeight: '700', color: INK };

export default function ExpenseCharts({ data, isMobile }) {
  const [periodId, setPeriodId] = useState('all');
  const [hidden, setHidden] = useState([]);
  const [showTable, setShowTable] = useState(false);
  const [activeKey, setActiveKey] = useState(null);

  const model = useMemo(() => buildExpenseChartModel(data, { periodId, hidden }), [data, periodId, hidden]);

  const toggle = (id) => setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));
  const periodLabel = PERIODS.find((p) => p.id === periodId)?.label || '';
  const hasData = model.grandTotal !== 0;

  const pillBtn = (selected) => ({
    border: `1px solid ${selected ? BRAND : BORDER}`, background: selected ? '#fdecef' : '#ffffff',
    color: selected ? BRAND : '#52525b', fontWeight: selected ? 700 : 500,
    fontSize: '12px', padding: '6px 12px', borderRadius: '999px', cursor: 'pointer',
  });

  return (
    <section data-testid="expense-analytics" aria-label="Analyse des dépenses" style={{ marginBottom: '28px' }}>
      {/* Filtres : une rangée, au-dessus des deux graphiques qu'ils gouvernent */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '12px' }}>
        <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: INK }}>Analyse des dépenses</h2>
        <div role="group" aria-label="Période" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {PERIODS.map((p) => (
            <button key={p.id} type="button" data-testid={`expense-period-${p.id}`} aria-pressed={periodId === p.id}
              onClick={() => setPeriodId(p.id)} style={pillBtn(periodId === p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 1fr) minmax(0, 1.5fr)', gap: '16px' }}>
        {/* Répartition par catégorie */}
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px', gap: '8px' }}>
            <h3 style={h3}>Dépenses par catégorie</h3>
            <span style={{ fontSize: '12px', color: MUTED }}>{periodLabel}</span>
          </div>
          {!hasData ? (
            <p style={{ color: MUTED, fontSize: '13px', textAlign: 'center', padding: '40px 0' }}>Aucune dépense sur cette période.</p>
          ) : (
            <>
              <div style={{ position: 'relative', height: 220 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={model.donut} cx="50%" cy="50%" innerRadius={62} outerRadius={96} paddingAngle={model.donut.length > 1 ? 1 : 0}
                      dataKey="value" nameKey="name" stroke="#ffffff" strokeWidth={2} isAnimationActive={false}
                      onMouseEnter={(d) => setActiveKey(d?.payload?.key || d?.key || null)} onMouseLeave={() => setActiveKey(null)}>
                      {model.donut.map((s) => (
                        <Cell key={s.key} fill={s.color} fillOpacity={activeKey && activeKey !== s.key ? 0.35 : 1} />
                      ))}
                    </Pie>
                    <Tooltip content={<DonutTooltip total={model.donut.reduce((a, d) => a + d.value, 0)} />} />
                  </PieChart>
                </ResponsiveContainer>
                <div aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                  <span style={{ fontSize: '11px', color: MUTED, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {hidden.length ? 'Affiché' : 'Total'}
                  </span>
                  <span data-testid="expense-donut-total" style={{ fontSize: '17px', fontWeight: 700, color: INK }}>{formatCurrency(model.visibleTotal)}</span>
                </div>
              </div>

              {/* Légende = tableau : catégorie, montant, %. Cliquer masque/réaffiche dans les DEUX graphiques. */}
              <ul data-testid="expense-legend" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0 }}>
                {model.legend.map((s) => (
                  <li key={s.key}>
                    <button type="button" data-testid={`expense-legend-${s.key}`} aria-pressed={!s.hidden}
                      title={s.hidden ? 'Réafficher cette catégorie' : 'Masquer cette catégorie'}
                      onClick={() => toggle(s.id)}
                      onMouseEnter={() => setActiveKey(s.key)} onMouseLeave={() => setActiveKey(null)}
                      onFocus={() => setActiveKey(s.key)} onBlur={() => setActiveKey(null)}
                      style={{
                        width: '100%', display: 'grid', gridTemplateColumns: '12px minmax(0, 1fr) auto 46px 16px', alignItems: 'center', gap: '8px',
                        padding: '6px 6px', border: 'none', borderRadius: '4px', cursor: 'pointer', textAlign: 'left',
                        background: activeKey === s.key ? '#f4f4f5' : 'transparent', fontSize: '12px', color: s.hidden ? '#a1a1aa' : INK,
                      }}>
                      <span aria-hidden="true" style={{ width: '12px', height: '12px', borderRadius: '3px', background: s.hidden ? 'transparent' : s.color, border: `2px solid ${s.color}`, boxSizing: 'border-box' }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: s.hidden ? 'line-through' : 'none' }}
                        title={s.isOther ? s.members.join(', ') : s.name}>
                        {s.name}{s.isOther ? ` (${s.members.length})` : ''}
                      </span>
                      <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(s.value)}</span>
                      <span style={{ color: MUTED, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{s.hidden ? '—' : fmtPct(s.pct)}</span>
                      {s.hidden ? <EyeOff size={14} color="#a1a1aa" aria-hidden="true" /> : <Eye size={14} color="#d4d4d8" aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', fontSize: '11px', color: MUTED, gap: '8px' }}>
                <span>Cliquez une catégorie pour la masquer dans les deux graphiques.</span>
                {hidden.length > 0 && (
                  <button type="button" data-testid="expense-show-all" onClick={() => setHidden([])}
                    style={{ border: 'none', background: 'none', color: BRAND, fontWeight: 600, cursor: 'pointer', fontSize: '11px', padding: 0, whiteSpace: 'nowrap' }}>
                    Tout réafficher
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* Dépenses mensuelles */}
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', marginBottom: '10px' }}>
            <div>
              <h3 style={h3}>Dépenses mensuelles</h3>
              {model.monthly.length > 0 && (
                <div data-testid="expense-monthly-summary" style={{ fontSize: '12px', color: MUTED, marginTop: '4px' }}>
                  Moyenne {formatCurrency(model.average)} / mois
                  {model.peak && <> · Sommet : <span style={{ textTransform: 'none' }}>{model.peak.fullLabel}</span> ({formatCurrency(model.peak.total)})</>}
                </div>
              )}
            </div>
            <button type="button" data-testid="expense-table-toggle" onClick={() => setShowTable((v) => !v)} aria-pressed={showTable}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', border: `1px solid ${BORDER}`, background: '#ffffff', color: '#52525b', fontSize: '12px', padding: '5px 10px', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              {showTable ? <BarChart3 size={14} aria-hidden="true" /> : <Table2 size={14} aria-hidden="true" />}
              {showTable ? 'Graphique' : 'Tableau'}
            </button>
          </div>

          {model.monthly.length === 0 ? (
            <p style={{ color: MUTED, fontSize: '13px', textAlign: 'center', padding: '40px 0' }}>Aucune dépense datée sur cette période.</p>
          ) : showTable ? (
            <div style={{ overflowX: 'auto', maxHeight: 320 }}>
              <table data-testid="expense-monthly-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ background: '#fafafa', color: MUTED, textAlign: 'right' }}>
                    <th scope="col" style={{ textAlign: 'left', padding: '6px 8px', position: 'sticky', left: 0, background: '#fafafa' }}>Mois</th>
                    {model.visibleSeries.map((s) => (
                      <th key={s.key} scope="col" style={{ padding: '6px 8px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}><LineKey color={s.color} />{s.name}</span>
                      </th>
                    ))}
                    <th scope="col" style={{ padding: '6px 8px', color: INK }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {model.monthly.map((r) => (
                    <tr key={r.month} style={{ borderTop: `1px solid #f4f4f5`, textAlign: 'right' }}>
                      <th scope="row" style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 500, whiteSpace: 'nowrap', position: 'sticky', left: 0, background: '#ffffff' }}>{r.fullLabel}</th>
                      {model.visibleSeries.map((s) => (
                        <td key={s.key} style={{ padding: '6px 8px', color: r[`${s.key}__net`] ? INK : '#d4d4d8' }}>{r[`${s.key}__net`] ? formatCurrency(r[`${s.key}__net`]) : '—'}</td>
                      ))}
                      <td style={{ padding: '6px 8px', fontWeight: 700 }}>{formatCurrency(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={model.monthly} margin={{ top: 5, right: 4, left: 0, bottom: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="#f4f4f5" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: MUTED }} tickLine={false} axisLine={{ stroke: BORDER }} interval="preserveStartEnd" minTickGap={8} />
                <YAxis tick={{ fontSize: 11, fill: MUTED }} tickFormatter={fmtAxis} ticks={model.yTicks} domain={[0, model.yTicks[model.yTicks.length - 1]]} tickLine={false} axisLine={false} width={56} />
                <Tooltip cursor={{ fill: 'rgba(9,9,11,0.04)' }} content={<MonthTooltip series={model.visibleSeries} />} />
                {model.visibleSeries.map((s) => (
                  <Bar key={s.key} dataKey={s.key} name={s.name} stackId="m" fill={s.color} stroke="#ffffff" strokeWidth={1}
                    fillOpacity={activeKey && activeKey !== s.key ? 0.3 : 1} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </section>
  );
}
