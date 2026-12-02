import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatCurrency } from '../config';
import { duplicateReasonLabel } from '../utils/expenseDuplicates';

// Avertissement NON bloquant : l'utilisateur peut toujours enregistrer.
// `entries` : [{ key, label, matches: [{ id, description, amount, currency, expense_date, reason, in_batch? }] }]
// `onSkipDuplicates` (optionnel, lot de reçus) : créer seulement les reçus non signalés.
export default function DuplicateExpenseWarningModal({
  entries, onConfirm, onCancel, onSkipDuplicates, submitting = false,
}) {
  const many = entries.length > 1;
  return (
    <div style={overlay} onClick={submitting ? undefined : onCancel}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="dup-title"
           data-testid="duplicate-warning-modal"
           onClick={(e) => e.stopPropagation()} style={modal}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <AlertTriangle size={22} color="#b45309" aria-hidden="true" />
          <h3 id="dup-title" style={{ margin: 0, fontSize: 18, color: '#1f2937' }}>
            {many ? 'Dépenses possiblement en double' : 'Dépense possiblement en double'}
          </h3>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.5, color: '#374151', margin: '0 0 12px' }}>
          {many
            ? 'Certains reçus ressemblent à des dépenses déjà enregistrées.'
            : 'Cette dépense ressemble à une dépense déjà enregistrée.'}
          {' '}Voulez-vous vraiment continuer ?
        </p>
        <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {entries.map((entry) => (
            <div key={entry.key} style={box}>
              {entry.label && (
                <div style={{ fontWeight: 600, fontSize: 13, color: '#1f2937', marginBottom: 6 }}>
                  {entry.label}
                </div>
              )}
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: '#374151', lineHeight: 1.5 }}>
                {entry.matches.map((m, i) => (
                  <li key={m.id || `b${i}`}>
                    {m.in_batch != null ? (
                      <span>Doublon dans ce lot</span>
                    ) : (
                      <span>
                        <strong>{m.description || 'Sans description'}</strong>
                        {' — '}
                        {formatCurrency(Number(m.amount) || 0, m.currency || 'CAD')}
                        {m.expense_date ? ` · ${String(m.expense_date).slice(0, 10)}` : ''}
                      </span>
                    )}
                    <span style={{ color: '#92400e' }}> ({duplicateReasonLabel(m)})</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 18 }}>
          <button type="button" onClick={onCancel} disabled={submitting} style={btnGray}
                  data-testid="duplicate-cancel-btn" autoFocus>
            Annuler
          </button>
          {onSkipDuplicates && (
            <button type="button" onClick={onSkipDuplicates} disabled={submitting} style={btnOutline}
                    data-testid="duplicate-skip-btn">
              Créer sans les doublons
            </button>
          )}
          <button type="button" onClick={onConfirm} disabled={submitting}
                  data-testid="duplicate-confirm-btn"
                  style={{ ...btnWarn, opacity: submitting ? 0.6 : 1, cursor: submitting ? 'wait' : 'pointer' }}>
            {submitting ? 'Enregistrement…' : 'Enregistrer quand même'}
          </button>
        </div>
      </div>
    </div>
  );
}

const overlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  // Au-dessus de l'écran de revue du lot de reçus (zIndex 1250).
                  zIndex: 1350, padding: 16 };
const modal = { background: '#fff', borderRadius: 12, padding: 24, width: '100%', maxWidth: 500,
                boxShadow: '0 20px 40px rgba(0,0,0,0.2)' };
const box = { background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '10px 12px' };
const btnGray = { background: '#e5e7eb', color: '#1f2937', border: 'none', padding: '10px 16px',
                  borderRadius: 6, cursor: 'pointer', fontWeight: 500, minHeight: 40 };
const btnOutline = { background: '#fff', color: '#00796B', border: '1px solid #00796B',
                     padding: '10px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 500, minHeight: 40 };
// Ambre foncé : blanc sur #b45309 ≈ 5,0:1 (WCAG AA pour un libellé de bouton).
const btnWarn = { background: '#b45309', color: '#fff', border: 'none', padding: '10px 16px',
                  borderRadius: 6, fontWeight: 600, minHeight: 40 };
