import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import axios from 'axios';
import { BACKEND_URL, formatCurrency, CURRENCY_LABELS } from '../config';
import CurrencySelector from '../components/CurrencySelector';
import { ScanLine, Paperclip, Edit, AlertTriangle, Car } from 'lucide-react';
import ReceiptScanConsentModal from '../components/ReceiptScanConsentModal';
import { useAuth } from '../context/AuthContext';
import useIsMobile from '../hooks/useIsMobile';
import { pickDroppedReceipts, dragHasFiles, clipboardFiles } from '../utils/receiptDrop';
import { applyReceiptExtraction } from '../utils/receiptPrefill';
import DuplicateExpenseWarningModal from '../components/DuplicateExpenseWarningModal';
import { checkExpenseDuplicates, toDuplicateCandidate, duplicateFieldsChanged } from '../utils/expenseDuplicates';

function taxCodeLabel(cat, entityType) {
  if (!cat) return '';
  if (entityType === 'corporation') {
    return cat.gifi_code ? ` — GIFI ${cat.gifi_code}` : '';
  }
  return cat.t2125_line ? ` — T2125 ligne ${cat.t2125_line}` : '';
}

function computeTaxesPaid(amountGross, province) {
  const a = parseFloat(amountGross) || 0;
  if (a <= 0) return { gst: 0, qst: 0, hst: 0 };
  const r2 = v => Math.round(v * 100) / 100;
  if (province === 'QC') {
    return { gst: r2(a * 5 / 114.975), qst: r2(a * 9.975 / 114.975), hst: 0 };
  }
  if (province === 'ON') {
    return { gst: 0, qst: 0, hst: r2(a * 13 / 113) };
  }
  if (['NB', 'NS', 'PE', 'NL'].includes(province)) {
    return { gst: 0, qst: 0, hst: r2(a * 15 / 115) };
  }
  return { gst: r2(a * 5 / 105), qst: 0, hst: 0 };
}

const ExpensesPage = () => {
  const { hasPermission } = useAuth();
  const [showLogbook, setShowLogbook] = useState(false);
  const isMobile = useIsMobile();
  const [logbookTab, setLogbookTab] = useState('trips'); // 'trips' | 'favorites' | 'logbook'
  const [expenses, setExpenses] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importData, setImportData] = useState(null);
  const [importRows, setImportRows] = useState([]);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const fileInputRef = useRef(null);
  const receiptInputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  // Erreur du reçu AFFICHÉE DANS le formulaire : la bannière `error` de la page est cachée sous son voile.
  const [receiptError, setReceiptError] = useState('');
  const receiptUploadLockRef = useRef(false); // verrou synchrone anti double collage
  // Lecture automatique d'un reçu collé dans le formulaire (scan IA → pré-remplissage).
  const [formScanning, setFormScanning] = useState(false);
  const pendingFormScanRef = useRef(null);   // reçu collé en attente du consentement OCR
  const formGenRef = useRef(0);              // change à chaque fermeture/réinitialisation du formulaire
  const defaultDateRef = useRef(new Date().toISOString().split('T')[0]); // date posée à l'ouverture
  const [dragActive, setDragActive] = useState(false);
  const [previewReceipt, setPreviewReceipt] = useState(null);
  const [viewingReceipt, setViewingReceipt] = useState(null); // {url,type} — reçu affiché en modale (mobile-safe)
  const [formData, setFormData] = useState({
    employee_id: '', description: '', amount: '', category: '', expense_date: new Date().toISOString().split('T')[0], notes: '', receipt_url: '',
    currency: 'CAD', exchange_rate_to_cad: 1.0, amount_cad_manual: '',
    category_code: '', category_custom_label: '',
    gst_paid_cad: 0, qst_paid_cad: 0, hst_paid_cad: 0, taxes_auto_computed: false,
  });
  const formDataRef = useRef(formData);   // miroir synchrone (lu après un await)
  formDataRef.current = formData;
  const [categoryCatalog, setCategoryCatalog] = useState({ categories: [], groups: {} });
  const [entityType, setEntityType] = useState('sole_proprietor');
  const [exchangeRates, setExchangeRates] = useState(null); // { CAD:1, USD:0.73, ... } | null (unités étrangères par 1 CAD)
  const [companyProvince, setCompanyProvince] = useState('QC');
  // % d'usage d'affaires du véhicule (T2125 feature #10). > 0 = méthode « frais réels au prorata »,
  // INCOMPATIBLE avec le carnet de route (méthode « allocation par km »). Sert à avertir l'utilisateur
  // du double-prorata 9281 quand il ouvre le carnet (spec §13). null tant que les réglages ne sont pas chargés.
  const [vehicleBusinessPct, setVehicleBusinessPct] = useState(null);
  const scanInputRef = useRef(null);
  // Cache des taux historiques par date (figés) — évite les fetch redondants
  const historicalRatesRef = useRef({});
  const [scanError, setScanError] = useState(null);
  const [receiptScan, setReceiptScan] = useState(null); // { fileId, extraction, blobUrl } | null
  const [batchScan, setBatchScan] = useState(null); // { rows: [...] } | null
  // Lot courant, lu par les actions de la modale de doublons : elles s'exécutent après d'autres
  // rendus (taux historique appliqué entre-temps) et ne doivent pas créer d'après une copie périmée.
  const batchScanRef = useRef(null);
  batchScanRef.current = batchScan;
  const [batchCreating, setBatchCreating] = useState(false);
  const [needsConsent, setNeedsConsent] = useState(false);
  const [consentAt, setConsentAt] = useState(null);
  // Glisser-déposer de reçus (ordinateur). dragDepth = compteur : dragleave se déclenche aussi en
  // passant sur un enfant, un simple booléen ferait clignoter le voile.
  const [dragDepth, setDragDepth] = useState(0);
  const [pendingDrop, setPendingDrop] = useState(null); // File[] en attente de confirmation
  // Verrous SYNCHRONES (refs) : un état React n'est pas encore à jour entre deux clics rapprochés,
  // et les deux gestionnaires partagent la même closure → sans ref, la garde est contournée et le
  // lot part deux fois (quota facturé en double).
  const consentInFlightRef = useRef(false);
  const batchInFlightRef = useRef(false);
  const pendingDropRef = useRef(null);
  const [consentSubmitting, setConsentSubmitting] = useState(false);
  // Toujours passer par ce setter : garde le miroir synchrone aligné sur l'état.
  const setPendingDropSafe = (files) => { pendingDropRef.current = files; setPendingDrop(files); };
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [editingOriginal, setEditingOriginal] = useState(null); // dépense avant modification
  // Avertissement de doublon : { entries, onConfirm, onSkipDuplicates? } | null
  const [dupWarning, setDupWarning] = useState(null);
  const [dupSubmitting, setDupSubmitting] = useState(false);
  const [dupChecking, setDupChecking] = useState(false);
  const [filters, setFilters] = useState({
    q: '', category_code: '', date_from: '', date_to: '', amount_min: '', amount_max: ''
  });

  const filteredExpenses = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const min = filters.amount_min === '' ? null : parseFloat(filters.amount_min);
    const max = filters.amount_max === '' ? null : parseFloat(filters.amount_max);
    return expenses.filter(exp => {
      if (q) {
        const hay = `${exp.description || ''} ${exp.vendor || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filters.category_code && exp.category_code !== filters.category_code) return false;
      if (filters.date_from && exp.expense_date < filters.date_from) return false;
      if (filters.date_to && exp.expense_date > filters.date_to) return false;
      const amt = parseFloat(exp.amount);
      if (min !== null && !isNaN(min) && amt < min) return false;
      if (max !== null && !isNaN(max) && amt > max) return false;
      return true;
    }).sort((a, b) => (b.expense_date || '').localeCompare(a.expense_date || ''));
  }, [expenses, filters]);

  useEffect(() => { fetchData(); }, []);

  useEffect(() => {
    axios.get(`${BACKEND_URL}/api/expense-categories`)
      .then(resp => setCategoryCatalog(resp.data))
      .catch(err => console.error('Failed to fetch expense categories:', err));
  }, []);

  useEffect(() => {
    axios.get(`${BACKEND_URL}/api/exchange-rates`)
      .then(resp => setExchangeRates(resp.data.rates || {}))
      .catch(() => setExchangeRates({ CAD: 1.0, USD: 0.73, EUR: 0.67, GBP: 0.57 }));
  }, []);

  useEffect(() => {
    axios.get(`${BACKEND_URL}/api/settings/company`)
      .then(resp => {
        setCompanyProvince(resp.data.province || 'QC');
        setVehicleBusinessPct(Number(resp.data.vehicle_business_percentage) || 0);
        setEntityType(resp.data?.entity_type || 'sole_proprietor');
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    axios.get(`${BACKEND_URL}/api/auth/me`).then(r => {
      setConsentAt(r.data?.receipt_ocr_consent_at || null);
    }).catch(() => {});
  }, []);

  // ─── Glisser-déposer de reçus (ordinateur ; aucun événement drag sur mobile tactile) ───
  // ⚠️ CE HOOK DOIT RESTER AU-DESSUS du `if (loading) return ...` : un hook appelé après un retour
  // anticipé viole les règles des hooks (« Rendered more hooks than during the previous render »
  // au 2e rendu → page blanche). Le build CI ne l'attrape PAS ici (package.json sans eslintConfig).
  // Filet au niveau de la fenêtre : (1) sans preventDefault, lâcher un fichier À CÔTÉ de la zone
  // fait NAVIGUER le navigateur vers ce fichier → l'app est quittée et le travail en cours perdu ;
  // (2) un drag qui se termine hors de la page laisserait sinon le voile collé (dragDepth > 0).
  useEffect(() => {
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const onWinDragOver = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const onWinDrop = (e) => { if (hasFiles(e)) e.preventDefault(); setDragDepth(0); };
    const onWinDragEnd = () => setDragDepth(0);
    window.addEventListener('dragover', onWinDragOver);
    window.addEventListener('drop', onWinDrop);
    window.addEventListener('dragend', onWinDragEnd);
    return () => {
      window.removeEventListener('dragover', onWinDragOver);
      window.removeEventListener('drop', onWinDrop);
      window.removeEventListener('dragend', onWinDragEnd);
    };
  }, []);

  // ─── Coller un reçu (Ctrl+V / ⌘V) : capture d'écran, image ou fichier copié ───
  // Même contrainte que ci-dessus : hook AU-DESSUS du `if (loading) return`. Le traitement vit
  // dans `pasteHandlerRef` (réassigné à chaque rendu) pour lire l'état courant sans réabonner.
  const pasteHandlerRef = useRef(null);
  useEffect(() => {
    const onPaste = (e) => pasteHandlerRef.current?.(e);
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const fetchData = async () => {
    try {
      const [expensesRes, employeesRes] = await Promise.all([
        axios.get(`${BACKEND_URL}/api/expenses`),
        axios.get(`${BACKEND_URL}/api/employees`)
      ]);
      setExpenses(expensesRes.data); setEmployees(employeesRes.data);
    } catch { setError('Erreur lors du chargement'); }
    finally { setLoading(false); }
  };

  const resetForm = () => {
    defaultDateRef.current = new Date().toISOString().split('T')[0];
    setFormData({ employee_id: '', description: '', amount: '', category: '', expense_date: defaultDateRef.current, notes: '', receipt_url: '', currency: 'CAD', exchange_rate_to_cad: 1.0, amount_cad_manual: '', category_code: '', category_custom_label: '', gst_paid_cad: 0, qst_paid_cad: 0, hst_paid_cad: 0, taxes_auto_computed: false });
    setPreviewReceipt(null);
    setReceiptError('');
    formGenRef.current += 1;                 // un scan encore en vol ne doit plus toucher ce formulaire
    receiptUploadLockRef.current = false;
    pendingFormScanRef.current = null;
    setFormScanning(false);
    setEditingExpenseId(null);
    setEditingOriginal(null);
  };

  const handleEdit = (exp) => {
    setEditingExpenseId(exp.id);
    setEditingOriginal(exp);
    setFormData({
      employee_id: exp.employee_id || '',
      description: exp.description || '',
      category: exp.category || '',
      notes: exp.notes || '',
      receipt_url: exp.receipt_url || '',
      currency: exp.currency || 'CAD',
      exchange_rate_to_cad: exp.exchange_rate_to_cad || 1.0,
      // Toujours vide à l'ouverture : sinon une valeur manuelle périmée réécrirait amount_cad quand
      // l'utilisateur corrige juste le montant en devise (revue 2026-08-21). Il re-saisit au besoin.
      amount_cad_manual: '',
      category_custom_label: exp.category_custom_label || '',
      taxes_auto_computed: exp.taxes_auto_computed || false,
      vendor: exp.vendor || '',
      expense_date: exp.expense_date || new Date().toISOString().slice(0, 10),
      amount: exp.amount ?? '',
      gst_paid_cad: exp.gst_paid_cad ?? 0,
      qst_paid_cad: exp.qst_paid_cad ?? 0,
      hst_paid_cad: exp.hst_paid_cad ?? 0,
      category_code: exp.category_code || 'other',
      receipt_file_id: exp.receipt_file_id || null,
    });
    setShowForm(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault(); setError(''); setSuccess('');
    if (dupChecking) return;
    // Avertissement de doublon AVANT d'enregistrer (non bloquant). En modification, seulement si
    // un champ qui peut créer un doublon a changé (montant, devise, date, justificatif).
    const payload = { ...formData, amount: parseFloat(formData.amount) };
    if (!editingExpenseId || duplicateFieldsChanged(editingOriginal, payload)) {
      setDupChecking(true);
      const results = await checkExpenseDuplicates(
        [toDuplicateCandidate('form', payload, editingExpenseId)]);
      setDupChecking(false);
      if (results.form && results.form.length > 0) {
        setDupWarning({
          entries: [{ key: 'form', label: null, matches: results.form }],
          onConfirm: async () => {
            setDupSubmitting(true);
            await saveExpense();
            setDupSubmitting(false);
            setDupWarning(null);
          },
        });
        return;
      }
    }
    await saveExpense();
  };

  const saveExpense = async () => {
    try {
      if (editingExpenseId) {
        await axios.put(`${BACKEND_URL}/api/expenses/${editingExpenseId}`, { ...formData, amount: parseFloat(formData.amount) });
      } else {
        await axios.post(`${BACKEND_URL}/api/expenses`, { ...formData, amount: parseFloat(formData.amount) });
      }
      // Clear scan state after successful save (file is now linked to the expense — do NOT delete it)
      if (receiptScan) {
        if (receiptScan.blobUrl) URL.revokeObjectURL(receiptScan.blobUrl);
        setReceiptScan(null);
      }
      setSuccess(editingExpenseId ? 'Depense modifiee avec succes' : 'Depense creee avec succes');
      setShowForm(false);
      setEditingExpenseId(null);
      setEditingOriginal(null);
      resetForm();
      fetchData();
    } catch { setError(editingExpenseId ? 'Erreur lors de la modification' : 'Erreur lors de la creation'); }
  };

  const updateStatus = async (id, status) => {
    try {
      await axios.put(`${BACKEND_URL}/api/expenses/${id}/status`, { status });
      setSuccess(`Depense ${status === 'approved' ? 'approuvee' : 'rejetee'}`);
      fetchData();
    } catch { setError('Erreur'); }
  };

  const handleDelete = async (id) => {
    if (window.confirm('Supprimer cette depense ?')) {
      try { await axios.delete(`${BACKEND_URL}/api/expenses/${id}`); setSuccess('Depense supprimee'); fetchData(); }
      catch { setError('Erreur suppression'); }
    }
  };

  const viewReceipt = async (fileId) => {
    try {
      const r = await axios.get(`${BACKEND_URL}/api/receipts/${fileId}`,
                                  { responseType: 'blob' });
      // Affichage en MODALE in-app (mobile-safe). `window.open()` appelé APRÈS un `await` est
      // bloqué par Safari iOS (plus dans le geste utilisateur) → sur iPhone la fenêtre ne
      // s'ouvrait jamais. La modale affiche l'image/PDF directement, sans popup.
      const url = URL.createObjectURL(r.data);
      setViewingReceipt({ url, type: r.data.type || '' });
    } catch (err) {
      setScanError("Reçu introuvable.");
    }
  };
  const closeReceipt = () => setViewingReceipt(prev => {
    if (prev?.url) URL.revokeObjectURL(prev.url);
    return null;
  });

  const getEmployeeName = (id) => {
    if (!id) return null;
    return employees.find(e => e.id === id)?.name || null;
  };

  const statusColors = {
    pending: { bg: '#fef3c7', color: '#92400e', label: 'En attente' },
    approved: { bg: '#dcfce7', color: '#166534', label: 'Approuvee' },
    rejected: { bg: '#fef2f2', color: '#b91c1c', label: 'Rejetee' }
  };

  // ─── Receipt Upload ───
  const handleReceiptUpload = useCallback(async (file) => {
    if (!file) return;
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
    if (!allowed.includes(file.type)) {
      setReceiptError('Type de fichier non supporte. Utilisez JPG, PNG, GIF, WebP ou PDF.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setReceiptError('Fichier trop volumineux (max 5 Mo)');
      return;
    }
    setUploading(true); setReceiptError('');
    const gen = formGenRef.current;
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await axios.post(`${BACKEND_URL}/api/upload`, form, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (formGenRef.current !== gen) return false;   // formulaire fermé entre-temps
      const receiptUrl = `/api/files/${res.data.file_id}`;
      setFormData(prev => ({ ...prev, receipt_url: receiptUrl }));
      setPreviewReceipt({ name: file.name, type: file.type, url: receiptUrl });
      return true;
    } catch (err) {
      setReceiptError(err.response?.data?.detail || 'Erreur upload du recu');
      return false;
    } finally {
      setUploading(false);
    }
  }, []);

  const handleDrag = useCallback((e) => {
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') setDragActive(true);
    else if (e.type === 'dragleave') setDragActive(false);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault(); e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleReceiptUpload(e.dataTransfer.files[0]);
    }
  }, [handleReceiptUpload]);

  const handleReceiptFileSelect = (e) => {
    if (e.target.files && e.target.files[0]) {
      handleReceiptUpload(e.target.files[0]);
    }
    if (receiptInputRef.current) receiptInputRef.current.value = '';
  };

  const removeReceipt = () => {
    setReceiptError('');
    setFormData(prev => ({ ...prev, receipt_url: '' }));
    setPreviewReceipt(null);
  };

  const removeReceiptFromForm = async () => {
    if (!receiptScan?.fileId) return;
    try {
      await axios.delete(`${BACKEND_URL}/api/files/${receiptScan.fileId}`);
    } catch { /* best-effort */ }
    if (receiptScan.blobUrl) URL.revokeObjectURL(receiptScan.blobUrl);
    setReceiptScan(null);
    setFormData((prev) => ({ ...prev, receipt_file_id: null }));
  };

  // ─── CSV Import Logic ───
  const handleFileSelect = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setError(''); setSuccess('');
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await axios.post(`${BACKEND_URL}/api/expenses/import-csv`, form, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setImportData(res.data);
      setImportRows(res.data.preview.map(r => ({ ...r, _include: true })));
      setShowImport(true);
    } catch (err) {
      setError(err.response?.data?.detail || 'Erreur lecture CSV');
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const toggleRow = (i) => {
    setImportRows(prev => prev.map((r, idx) => idx === i ? { ...r, _include: !r._include } : r));
  };

  const updateImportRow = (i, field, value) => {
    setImportRows(prev => prev.map((r, idx) => idx === i ? { ...r, [field]: value } : r));
  };

  const handleImportConfirm = async () => {
    const rows = importRows.filter(r => r._include).map(({ _include, ...rest }) => rest);
    if (rows.length === 0) { setError('Aucune ligne selectionnee'); return; }
    setImporting(true);
    try {
      const res = await axios.post(`${BACKEND_URL}/api/expenses/import-confirm`, { rows });
      setSuccess(res.data.message);
      setShowImport(false); setImportData(null); setImportRows([]);
      fetchData();
    } catch (err) {
      setError(err.response?.data?.detail || 'Erreur import');
    } finally { setImporting(false); }
  };

  const FIELD_LABELS = {
    description: 'Description', amount: 'Montant', expense_date: 'Date', category: 'Categorie', notes: 'Notes'
  };

  const inputStyle = { width: '100%', padding: '10px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' };
  const labelStyle = { display: 'block', marginBottom: '6px', fontWeight: '600', fontSize: '13px', color: '#374151' };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '10px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: '600', fontSize: '14px' };
  const btnSecondary = { background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', padding: '10px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: '500', fontSize: '14px' };

  const groupedCategories = (categoryCatalog.categories || []).reduce((acc, cat) => {
    if (!acc[cat.group]) acc[cat.group] = [];
    acc[cat.group].push(cat);
    return acc;
  }, {});

  const selectedCategory = (categoryCatalog.categories || []).find(
    c => c.code === formData.category_code
  );

  if (loading) return <div style={{ textAlign: 'center', padding: '64px' }}><p style={{ color: '#6b7280' }}>Chargement des depenses...</p></div>;

  const compressImage = async (file) => {
    if (file.size <= 1024 * 1024) return file;
    const srcUrl = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error("Image illisible"));
      i.src = srcUrl;
    }).finally(() => URL.revokeObjectURL(srcUrl));
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
  };

  const handleScanClick = () => {
    setScanError(null);
    if (consentAt) {
      scanInputRef.current?.click();
    } else {
      setNeedsConsent(true);
    }
  };

  const acceptConsent = async () => {
    if (consentInFlightRef.current) return;   // 2e clic ignoré AVANT tout await (anti double-scan)
    consentInFlightRef.current = true;
    setConsentSubmitting(true);
    try {
      const r = await axios.post(`${BACKEND_URL}/api/auth/me/receipt-ocr-consent`);
      setConsentAt(r.data?.receipt_ocr_consent_at);
      setNeedsConsent(false);
      // Reçu collé dans le formulaire : on enchaîne sur sa lecture automatique.
      const formFile = pendingFormScanRef.current;
      pendingFormScanRef.current = null;
      if (formFile) { scanPastedIntoForm(formFile); return; }
      // Consommation ATOMIQUE des fichiers déposés (la ref, pas l'état : closure potentiellement périmée)
      const files = pendingDropRef.current;
      setPendingDropSafe(null);
      if (files) {
        startBatchScan(files);              // enchaîne sur les fichiers déposés
      } else {
        setTimeout(() => scanInputRef.current?.click(), 0);   // flux bouton : ouvrir le file picker
      }
    } catch {
      setScanError("Erreur d'enregistrement du consentement.");
      setNeedsConsent(false);
      // Reçu collé dans le formulaire : on le joint quand même, sans lecture.
      const formFile = pendingFormScanRef.current;
      pendingFormScanRef.current = null;
      if (formFile) {
        setReceiptError("Consentement non enregistré : le reçu est joint sans lecture automatique.");
        handlePastedFormReceipt(formFile);
      }
      setPendingDropSafe(null);
    } finally {
      consentInFlightRef.current = false;
      setConsentSubmitting(false);
    }
  };

  const _scanErrorMessage = (err) => {
    const status = err.response?.status;
    const detail = err.response?.data?.detail;
    if (status === 413) return "Fichier trop volumineux (max 5 MB).";
    if (status === 422) return detail || "Format non supporté.";
    if (status === 429) return "Limite mensuelle atteinte (400 scans).";
    if (status === 502) return detail || "Service temporairement indisponible.";
    return `Erreur d'extraction${status ? ` (${status})` : ""}${detail ? " : " + detail : ""}. Réessaye.`;
  };

  // Taux "unités étrangères par 1 CAD" (ex: USD ~0.73). total_cad = montant / taux.
  const _rateFor = (currency) => {
    if (!currency || currency === 'CAD') return 1.0;
    return (exchangeRates && exchangeRates[currency]) || 1.0;
  };

  const _prefillEditsFromExtraction = (ex) => {
    const currency = ex.currency_detected || 'CAD';
    return {
      vendor: ex.vendor || '',
      description: ex.vendor || '',
      expense_date: ex.expense_date || new Date().toISOString().slice(0, 10),
      amount: ex.total_amount ?? ex.total_cad ?? '',
      category_code: ex.category_code || 'other',
      gst_paid_cad: ex.gst_paid_cad ?? 0,
      qst_paid_cad: ex.qst_paid_cad ?? 0,
      hst_paid_cad: ex.hst_paid_cad ?? 0,
      currency,
      exchange_rate_to_cad: _rateFor(currency),
    };
  };

  const _ensureHistoricalRate = async (date) => {
    if (!date) return null;
    if (historicalRatesRef.current[date]) return historicalRatesRef.current[date];
    try {
      const res = await axios.get(`${BACKEND_URL}/api/exchange-rates?date=${date}`);
      const rates = res.data.rates || {};
      historicalRatesRef.current[date] = rates;
      return rates;
    } catch {
      return null;
    }
  };

  // Récupère le taux à la date de la facture et patch la ligne (async, en arrière-plan)
  const _applyHistoricalRate = async (rowId, date, currency) => {
    if (!date || !currency || currency === 'CAD') return;
    const rates = await _ensureHistoricalRate(date);
    if (!rates || !rates[currency]) return;
    const rate = rates[currency];
    setBatchScan(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map(r => r.id === rowId
          ? { ...r, rates, edits: { ...r.edits, exchange_rate_to_cad: rate } }
          : r),
      };
    });
  };

  const _scanOneFile = async (file) => {
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    const uploaded = isPdf ? file : await compressImage(file);
    if (uploaded.size > 5 * 1024 * 1024) {
      const msg = isPdf ? "PDF trop volumineux (max 5 MB)." : "Photo trop volumineuse même après compression.";
      const e = new Error(msg);
      e._msg = msg;
      throw e;
    }
    const fd = new FormData();
    fd.append("file", uploaded, file.name);
    const r = await axios.post(`${BACKEND_URL}/api/expenses/scan-receipt`,
      fd, { headers: { "Content-Type": "multipart/form-data" } });
    return { file_id: r.data.file_id, extraction: r.data.extraction };
  };

  const _uuid = () => (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `row-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const _updateRow = (rowId, patch) => {
    setBatchScan(prev => {
      if (!prev) return prev;
      return { ...prev, rows: prev.rows.map(r => r.id === rowId ? { ...r, ...patch } : r) };
    });
  };

  /** Garde partagée par le sélecteur de fichiers ET le glisser-déposer. */
  const _batchScanBlocked = (files) => {
    if (files.length === 0) return true;
    if (batchScan) {
      // Batch review deja ouvert — evite d'ecraser les rows en cours (orphelin des file_id deja uploades)
      setScanError('Termine ou annule le lot en cours avant d\'en lancer un nouveau.');
      return true;
    }
    if (files.length > 20) {
      setScanError('Max 20 fichiers par lot');
      return true;
    }
    return false;
  };

  const handleReceiptBatchScan = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    await startBatchScan(files);
  };

  /** Lance le scan d'un lot de fichiers (sélecteur ou glisser-déposer). */
  const startBatchScan = async (files) => {
    setScanError(null);
    // Verrou synchrone : `batchScan` lu depuis une closure périmée peut valoir null alors qu'un lot
    // vient d'être lancé → sans ce ref, le même lot pourrait partir 2× (quota facturé en double).
    if (batchInFlightRef.current) {
      setScanError('Termine ou annule le lot en cours avant d\'en lancer un nouveau.');
      return;
    }
    if (_batchScanBlocked(files)) return;
    batchInFlightRef.current = true;
    // Init rows in scanning state
    const rows = files.map(f => ({
      id: _uuid(),
      filename: f.name,
      status: 'scanning',
      file_id: null,
      extraction: null,
      error: null,
      selected: true,
      edits: {},
      _file: f,
    }));
    setBatchScan({ rows });
    // Launch scans in parallel
    await Promise.allSettled(rows.map(async (row) => {
      try {
        const { file_id, extraction } = await _scanOneFile(row._file);
        const edits = _prefillEditsFromExtraction(extraction);
        _updateRow(row.id, {
          status: 'done',
          file_id,
          extraction,
          edits,
          error: null,
        });
        // Taux à la date de la facture (async, patch la ligne quand prêt)
        _applyHistoricalRate(row.id, edits.expense_date, edits.currency);
      } catch (err) {
        const msg = err._msg || _scanErrorMessage(err);
        _updateRow(row.id, { status: 'error', error: msg });
      }
    }));
  };

  // Ne réagir qu'à un glisser de FICHIERS (pas à une sélection de texte / un élément de la page).
  const _dragHasFiles = (e) => dragHasFiles(e.dataTransfer);

  // Dépôt neutralisé dès qu'un dialogue a la main : sinon un glisser au-dessus du formulaire de
  // dépense, de l'import CSV, du carnet, de la revue de lot ou d'une modale de scan déclencherait
  // un scan inattendu — ou écraserait silencieusement une liste déjà en attente de confirmation.
  const dropDisabled = Boolean(
    batchScan || needsConsent || pendingDrop || showForm || showImport || showLogbook
  );

  const onPageDragEnter = (e) => {
    if (!_dragHasFiles(e) || dropDisabled) return;
    e.preventDefault();
    setDragDepth(d => d + 1);
  };
  const onPageDragOver = (e) => {
    if (!_dragHasFiles(e)) return;
    e.preventDefault();               // indispensable : sans ça le navigateur ouvre le fichier
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const onPageDragLeave = (e) => {
    if (!_dragHasFiles(e)) return;
    setDragDepth(d => Math.max(0, d - 1));
  };
  const onPageDrop = (e) => {
    if (!_dragHasFiles(e)) return;
    e.preventDefault();
    setDragDepth(0);
    if (dropDisabled) return;         // un dialogue a la main → on ignore le dépôt
    setScanError(null);
    const { files, error } = pickDroppedReceipts(e.dataTransfer.files);
    if (error) {
      setScanError(error);
      return;
    }
    if (_batchScanBlocked(files)) return;
    setPendingDropSafe(files);        // confirmation avant de consommer le quota de scans
  };

  // Collage : formulaire ouvert avec un emplacement de reçu libre → le reçu y est joint ;
  // aucun dialogue ouvert → même chemin que le glisser-déposer (confirmation avant de scanner).
  // On ne fait JAMAIS preventDefault quand on n'utilise pas le fichier : le collage natif suit.
  pasteHandlerRef.current = (e) => {
    const data = e.clipboardData;
    const pasted = clipboardFiles(data);
    if (pasted.length === 0) return;                  // collage de texte ordinaire
    // Excel / Word / Outlook mettent AUSSI une image à côté du texte copié : dans un champ, c'est le
    // texte que l'utilisateur veut coller.
    const t = e.target;
    const editable = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
    if (editable && Array.from(data?.types || []).includes('text/plain')) return;
    if (showForm) {
      // Dialogue au-dessus du formulaire (doublon, visionneuse) : sa sauvegarde a déjà figé formData.
      if (dupWarning || dupChecking || viewingReceipt || needsConsent) return;
      e.preventDefault();
      if (formData.receipt_file_id || receiptScan || previewReceipt || formData.receipt_url
          || uploading || formScanning || receiptUploadLockRef.current) {
        setReceiptError('Un reçu est déjà joint : retire-le avant d\'en coller un autre.');
        return;
      }
      const { files, error } = pickDroppedReceipts(pasted);
      if (error) { setReceiptError(error); return; }
      if (files.length > 1) { setReceiptError('Colle un seul reçu à la fois dans le formulaire.'); return; }
      if (consentAt) {
        scanPastedIntoForm(files[0]);
      } else {
        pendingFormScanRef.current = files[0];   // consentement OCR d'abord (une seule fois)
        setNeedsConsent(true);
      }
      return;
    }
    if (dropDisabled || viewingReceipt) return;
    e.preventDefault();
    setScanError(null);
    const { files, error } = pickDroppedReceipts(pasted);
    if (error) { setScanError(error); return; }
    if (_batchScanBlocked(files)) return;
    setPendingDropSafe(files);
  };

  // Reçu collé dans le formulaire : lecture automatique (1 scan du quota) puis pré-remplissage des
  // champs encore vides. Échec de lecture → le reçu est quand même joint, sans pré-remplissage.
  const scanPastedIntoForm = async (file) => {
    const gen = formGenRef.current;
    receiptUploadLockRef.current = true;
    setReceiptError('');
    setFormScanning(true);
    try {
      let result;
      try {
        result = await _scanOneFile(file);
      } catch (err) {
        if (formGenRef.current !== gen) return;
        const status = err.response?.status;
        const reason = err._msg ? err._msg.replace(/\.$/, '')
          : status === 429 ? 'quota mensuel de scans atteint'
          : status === 413 ? 'fichier trop volumineux'
          : status === 422 ? 'reçu illisible'
          : 'service de lecture indisponible';
        receiptUploadLockRef.current = false;
        setFormScanning(false);
        const attached = await handlePastedFormReceipt(file);
        if (attached && formGenRef.current === gen) {
          setReceiptError(`Lecture automatique impossible (${reason}). Le reçu est joint ; remplis les champs.`);
        }
        return;
      }
      const { file_id, extraction } = result;
      if (formGenRef.current !== gen) {
        // Formulaire fermé pendant la lecture : le fichier ne sera rattaché à rien.
        try { await axios.delete(`${BACKEND_URL}/api/files/${file_id}`); } catch { /* best-effort */ }
        return;
      }
      const ex = extraction || {};
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
      setReceiptScan({ fileId: file_id, extraction: ex, blobUrl: URL.createObjectURL(file), isPdf });
      const prefillOpts = {
        defaultDate: defaultDateRef.current,
        rateFor: _rateFor,
        editing: Boolean(editingExpenseId),
      };
      // `filled` calculé sur l'état courant (miroir) ; la mise à jour elle-même part de `prev`.
      const { filled } = applyReceiptExtraction(formDataRef.current, ex, prefillOpts);
      setFormData(prev => ({
        ...applyReceiptExtraction(prev, ex, prefillOpts).form,
        receipt_file_id: file_id,
      }));
      // Devise étrangère posée PAR la lecture : taux à la date du reçu (comme le lot), appliqué
      // seulement si le formulaire porte toujours cette devise et cette date quand il arrive.
      // Un taux choisi par l'utilisateur n'est jamais remplacé.
      const cur = ex.currency_detected;
      const date = ex.expense_date;
      if (filled.includes('currency') && cur && cur !== 'CAD' && date) {
        const rates = await _ensureHistoricalRate(date);
        if (formGenRef.current === gen && rates && rates[cur]) {
          setFormData(prev => (prev.currency === cur && prev.expense_date === date
            ? { ...prev, exchange_rate_to_cad: rates[cur] } : prev));
        }
      }
    } finally {
      if (formGenRef.current === gen) {
        receiptUploadLockRef.current = false;
        setFormScanning(false);
      }
    }
  };

  // Une capture d'écran Retina dépasse vite 5 Mo en PNG : on la recompresse (JPEG) avant envoi.
  const handlePastedFormReceipt = async (file) => {
    receiptUploadLockRef.current = true;
    try {
      let toSend = file;
      if (file.type.startsWith('image/') && file.size > 5 * 1024 * 1024) {
        try {
          const blob = await compressImage(file);
          // toBlob peut rendre null (canvas trop grand) : on garde alors l'original.
          if (blob) toSend = new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' });
        } catch { /* handleReceiptUpload signalera la taille */ }
      }
      return await handleReceiptUpload(toSend);
    } finally {
      receiptUploadLockRef.current = false;
    }
  };

  const confirmPendingDrop = () => {
    const files = pendingDrop;
    if (!files) return;
    if (consentAt) {
      setPendingDropSafe(null);
      startBatchScan(files);
    } else {
      setNeedsConsent(true);          // pendingDrop conservé : acceptConsent enchaînera le scan
    }
  };

  const retryRow = async (rowId) => {
    const row = batchScan?.rows.find(r => r.id === rowId);
    if (!row) return;
    _updateRow(rowId, { status: 'scanning', error: null });
    try {
      const { file_id, extraction } = await _scanOneFile(row._file);
      const edits = _prefillEditsFromExtraction(extraction);
      _updateRow(rowId, {
        status: 'done',
        file_id,
        extraction,
        edits,
        error: null,
      });
      _applyHistoricalRate(rowId, edits.expense_date, edits.currency);
    } catch (err) {
      const msg = err._msg || _scanErrorMessage(err);
      _updateRow(rowId, { status: 'error', error: msg });
    }
  };

  const rejectRow = async (rowId) => {
    const row = batchScan?.rows.find(r => r.id === rowId);
    if (!row) return;
    if (row.file_id) {
      try { await axios.delete(`${BACKEND_URL}/api/files/${row.file_id}`); } catch { /* best-effort */ }
    }
    setBatchScan(prev => {
      if (!prev) return prev;
      const rows = prev.rows.filter(r => r.id !== rowId);
      return rows.length === 0 ? null : { ...prev, rows };
    });
  };

  const updateRowEdit = (rowId, field, value) => {
    let recomputeDate = null;
    let recomputeCurrency = null;
    setBatchScan(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map(r => {
          if (r.id !== rowId) return r;
          const edits = { ...r.edits, [field]: value };
          // Changer la devise : utilise les taux historiques déjà chargés (row.rates)
          // sinon les taux du jour, en attendant le re-fetch pour la date.
          if (field === 'currency') {
            const rowRates = r.rates || exchangeRates;
            edits.exchange_rate_to_cad = (value === 'CAD')
              ? 1.0
              : ((rowRates && rowRates[value]) || _rateFor(value));
            recomputeCurrency = value;
            recomputeDate = edits.expense_date;
          }
          // Changer la date : re-fetch le taux historique à la nouvelle date
          if (field === 'expense_date') {
            recomputeDate = value;
            recomputeCurrency = edits.currency;
          }
          return { ...r, edits };
        }),
      };
    });
    // Re-fetch async du taux historique si date/devise a changé
    if (recomputeDate && recomputeCurrency && recomputeCurrency !== 'CAD') {
      _applyHistoricalRate(rowId, recomputeDate, recomputeCurrency);
    }
  };

  const toggleRowSelected = (rowId) => {
    setBatchScan(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map(r => r.id === rowId ? { ...r, selected: !r.selected } : r),
      };
    });
  };

  const cancelBatchScan = async () => {
    if (!batchScan) return;
    // Clean up all uploaded file_ids
    const toDelete = batchScan.rows.filter(r => r.file_id).map(r => r.file_id);
    await Promise.allSettled(toDelete.map(fid =>
      axios.delete(`${BACKEND_URL}/api/files/${fid}`)));
    setBatchScan(null);
    batchInFlightRef.current = false;   // lot refermé → un nouveau dépôt est de nouveau possible
  };

  // Payload de création d'une ligne de lot (partagé entre la vérification de doublons et la création).
  const batchRowPayload = (row) => {
    const edits = row.edits || {};
    const description = (edits.description && edits.description.trim())
      || (edits.vendor && edits.vendor.trim())
      || 'Reçu scanné';
    return {
      employee_id: '',
      description,
      vendor: edits.vendor || '',
      expense_date: edits.expense_date,
      amount: parseFloat(edits.amount),
      category_code: edits.category_code || 'other',
      category_custom_label: '',
      notes: '',
      receipt_url: '',
      currency: edits.currency || 'CAD',
      exchange_rate_to_cad: parseFloat(edits.exchange_rate_to_cad) || _rateFor(edits.currency || 'CAD'),
      gst_paid_cad: parseFloat(edits.gst_paid_cad) || 0,
      qst_paid_cad: parseFloat(edits.qst_paid_cad) || 0,
      hst_paid_cad: parseFloat(edits.hst_paid_cad) || 0,
      taxes_auto_computed: false,
      receipt_file_id: row.file_id,
    };
  };

  // Vérifie les doublons du lot (base + entre reçus du lot) avant de créer. Non bloquant.
  const createBatch = async () => {
    if (!batchScan || batchCreating) return;
    const toCreate = batchScan.rows.filter(r => r.status === 'done' && r.selected);
    if (toCreate.length === 0) return;
    setBatchCreating(true);
    // « Reçu scanné » est un libellé de repli, pas un fournisseur : ne pas le comparer comme nom.
    const results = await checkExpenseDuplicates(toCreate.map(r => {
      const p = batchRowPayload(r);
      return toDuplicateCandidate(r.id, p.description === 'Reçu scanné' ? { ...p, description: '' } : p);
    }));
    const flagged = toCreate.filter(r => results[r.id] && results[r.id].length > 0);
    if (flagged.length === 0) {
      await doCreateBatch(null);
      return;
    }
    setBatchCreating(false);
    const flaggedIds = new Set(flagged.map(r => r.id));
    setDupWarning({
      entries: flagged.map(r => {
        const p = batchRowPayload(r);
        return {
          key: r.id,
          label: `${p.description} — ${formatCurrency(Number(p.amount) || 0, p.currency)}${p.expense_date ? ` · ${p.expense_date}` : ''}`,
          // « Doublon dans ce lot » : la référence est une clé de ligne, pas une dépense existante.
          matches: results[r.id],
        };
      }),
      onConfirm: async () => {
        setDupSubmitting(true);
        await doCreateBatch(null);
        setDupSubmitting(false);
        setDupWarning(null);
      },
      onSkipDuplicates: async () => {
        setDupSubmitting(true);
        await doCreateBatch(flaggedIds);
        setDupSubmitting(false);
        setDupWarning(null);
      },
    });
  };

  // skipIds : lignes signalées en double que l'utilisateur a choisi de ne pas créer
  // (traitées comme désélectionnées : leur fichier est supprimé comme les autres non retenues).
  const doCreateBatch = async (skipIds) => {
    const batchScan = batchScanRef.current;
    if (!batchScan) return;
    const isSkipped = (r) => skipIds && skipIds.has(r.id);
    const toCreate = batchScan.rows.filter(r => r.status === 'done' && r.selected && !isSkipped(r));
    setBatchCreating(true);
    // Files to delete: unselected (status=done) rows that won't be turned into expenses
    const unselected = batchScan.rows.filter(r => r.status === 'done' && (!r.selected || isSkipped(r)) && r.file_id);
    // Create expenses
    const results = await Promise.allSettled(toCreate.map(async (row) => {
      const payload = batchRowPayload(row);
      try {
        await axios.post(`${BACKEND_URL}/api/expenses`, payload);
        return { rowId: row.id, ok: true };
      } catch (err) {
        return {
          rowId: row.id,
          ok: false,
          error: err.response?.data?.detail || 'Erreur création dépense',
        };
      }
    }));
    // Cleanup unselected uploaded files
    await Promise.allSettled(unselected.map(r =>
      axios.delete(`${BACKEND_URL}/api/files/${r.file_id}`)));
    const failed = results
      .map(r => r.status === 'fulfilled' ? r.value : { ok: false, error: 'Erreur inconnue' })
      .filter(r => !r.ok);
    const successCount = toCreate.length - failed.length;
    if (failed.length === 0) {
      setBatchScan(null);
      batchInFlightRef.current = false;  // lot refermé → un nouveau dépôt est de nouveau possible
      setSuccess(successCount > 0
        ? `${successCount} dépense${successCount > 1 ? 's' : ''} créée${successCount > 1 ? 's' : ''}`
        : 'Aucune dépense créée (doublons écartés)');
      fetchData();
    } else {
      // Keep only failed rows, mark them error
      const failedIds = new Set(failed.map(f => f.rowId));
      setBatchScan(prev => {
        if (!prev) return prev;
        const rows = prev.rows
          .filter(r => failedIds.has(r.id))
          .map(r => {
            const info = failed.find(f => f.rowId === r.id);
            return { ...r, status: 'error', error: info?.error || 'Erreur' };
          });
        return { ...prev, rows };
      });
      if (successCount > 0) {
        setSuccess(`${successCount} dépense${successCount > 1 ? 's' : ''} créée${successCount > 1 ? 's' : ''}, ${failed.length} en erreur`);
        fetchData();
      } else {
        setError(`Échec de la création (${failed.length})`);
      }
    }
    setBatchCreating(false);
  };

  return (
    <div data-testid="expenses-page"
         onDragEnter={onPageDragEnter} onDragOver={onPageDragOver}
         onDragLeave={onPageDragLeave} onDrop={onPageDrop}>
      {/* Voile de dépôt (ordinateur). pointerEvents:none → c'est bien la page qui reçoit le drop. */}
      {dragDepth > 0 && !dropDisabled && (
        <div data-testid="receipt-dropzone-overlay"
             style={{ position: 'fixed', top: 0, right: 0, bottom: 0, left: isMobile ? 0 : '280px',
                      zIndex: 80, pointerEvents: 'none',
                      background: 'rgba(0,160,140,0.10)', border: '3px dashed #00A08C',
                      display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#fff', borderRadius: 16, padding: '24px 32px',
                        boxShadow: '0 10px 30px rgba(0,0,0,0.15)', textAlign: 'center' }}>
            <div style={{ fontSize: 40, marginBottom: 8 }}>🧾</div>
            <div style={{ fontWeight: 800, fontSize: 18, color: '#1f2937' }}>
              Déposez vos reçus ici
            </div>
            <div style={{ color: '#6b7280', fontSize: 13, marginTop: 4 }}>
              JPG, PNG, WEBP, GIF ou PDF — jusqu'à 20 à la fois
            </div>
          </div>
        </div>
      )}
      {/* Header */}
      <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'center', gap: isMobile ? '16px' : '0', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '28px', fontWeight: '800', color: '#1f2937', margin: 0 }}>Depenses</h1>
          <p style={{ color: '#6b7280', margin: '4px 0 0', fontSize: '14px' }}>Gerez vos depenses et importez des CSV</p>
        </div>
        <div style={{ display: isMobile ? 'grid' : 'flex', gridTemplateColumns: isMobile ? '1fr 1fr' : undefined, gap: '10px' }}>
          <input ref={fileInputRef} type="file" accept=".csv,.txt" onChange={handleFileSelect} style={{ display: 'none' }} />
          <button data-testid="import-csv-btn" onClick={() => fileInputRef.current?.click()} style={btnSecondary}>
            Importer CSV
          </button>
          <button
            type="button"
            onClick={handleScanClick}
            style={{
              background: "#fff", color: "#00A08C", border: "1.5px solid #00A08C",
              padding: "8px 16px", borderRadius: 8, cursor: "pointer", fontSize: 14,
              fontWeight: 600, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
            }}
            title="Scanner un reçu avec extraction automatique — tu peux aussi glisser-déposer tes reçus sur la page ou coller une capture d'écran (Ctrl+V / ⌘V)">
            <ScanLine size={16} /> Scanner reçu
          </button>
          <input
            ref={scanInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
            style={{ display: "none" }}
            onChange={handleReceiptBatchScan}
          />
          {hasPermission("expenses:read") && (
            <button
              type="button"
              data-testid="open-logbook-btn"
              onClick={() => setShowLogbook(true)}
              style={{
                background: "#fff", color: "#00A08C", border: "1.5px solid #00A08C",
                padding: "8px 16px", borderRadius: 8, cursor: "pointer", fontSize: 14,
                fontWeight: 600, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
              }}
              title="Carnet de route (kilométrage)">
              <Car size={16} /> Carnet de route
            </button>
          )}
          <button onClick={() => { resetForm(); setShowForm(true); }} data-testid="add-expense-btn" style={btnPrimary}>
            + Nouvelle Depense
          </button>
        </div>
      </div>

      {error && <div data-testid="expense-error" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '12px 16px', borderRadius: '8px', marginBottom: '16px', fontSize: '14px', cursor: 'pointer' }} onClick={() => setError('')}>{error}</div>}
      {success && <div data-testid="expense-success" style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', padding: '12px 16px', borderRadius: '8px', marginBottom: '16px', fontSize: '14px', cursor: 'pointer' }} onClick={() => setSuccess('')}>{success}</div>}

      {/* Filter bar */}
      {expenses.length > 0 && (
        <div data-testid="expenses-filter-bar" style={{
          background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px',
          padding: '12px 16px', marginBottom: '16px'
        }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
            <input type="text" placeholder="Nom ou vendeur..." value={filters.q}
              onChange={e => setFilters(f => ({...f, q: e.target.value}))}
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', minWidth: '180px', flex: '1 1 180px' }} />
            <select value={filters.category_code}
              onChange={e => setFilters(f => ({...f, category_code: e.target.value}))}
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', minWidth: '160px' }}>
              <option value="">Toutes catégories</option>
              {(categoryCatalog.categories || []).map(c => (
                <option key={c.code} value={c.code}>{c.label_fr}</option>
              ))}
            </select>
            <input type="date" value={filters.date_from}
              onChange={e => setFilters(f => ({...f, date_from: e.target.value}))}
              title="Date de début"
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px' }} />
            <input type="date" value={filters.date_to}
              onChange={e => setFilters(f => ({...f, date_to: e.target.value}))}
              title="Date de fin"
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px' }} />
            <input type="number" step="0.01" placeholder="Min $" value={filters.amount_min}
              onChange={e => setFilters(f => ({...f, amount_min: e.target.value}))}
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', width: '90px' }} />
            <input type="number" step="0.01" placeholder="Max $" value={filters.amount_max}
              onChange={e => setFilters(f => ({...f, amount_max: e.target.value}))}
              style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', width: '90px' }} />
            <button type="button" onClick={() => setFilters({ q: '', category_code: '', date_from: '', date_to: '', amount_min: '', amount_max: '' })}
              style={{ padding: '6px 12px', background: '#fff', color: '#475569', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: '600' }}>
              Effacer
            </button>
          </div>
          <div style={{ marginTop: '8px', fontSize: '12px', color: '#64748b' }}>
            {filteredExpenses.length} sur {expenses.length} dépense{expenses.length > 1 ? 's' : ''}
          </div>
        </div>
      )}

      {/* List */}
      {expenses.length === 0 ? (
        <div style={{ background: '#fff', border: '2px dashed #d1d5db', borderRadius: '12px', padding: '48px', textAlign: 'center' }}>
          <h3 style={{ fontSize: '20px', fontWeight: '700', color: '#374151', margin: '0 0 8px' }}>Aucune depense enregistree</h3>
          <p style={{ color: '#6b7280', margin: '0 0 16px' }}>Ajoutez une depense manuellement ou importez un CSV</p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
            <button onClick={() => fileInputRef.current?.click()} style={btnSecondary}>Importer CSV</button>
            <button onClick={() => { resetForm(); setShowForm(true); }} style={btnPrimary}>Ajouter une depense</button>
          </div>
        </div>
      ) : filteredExpenses.length === 0 ? (
        <div data-testid="expenses-filtered-empty" style={{ background: '#fff', border: '2px dashed #d1d5db', borderRadius: '12px', padding: '48px', textAlign: 'center' }}>
          <h3 style={{ fontSize: '18px', fontWeight: '700', color: '#374151', margin: '0 0 8px' }}>Aucune dépense ne correspond aux filtres</h3>
          <p style={{ color: '#6b7280', margin: '0 0 16px' }}>Ajustez ou effacez les filtres pour voir plus de résultats.</p>
          <button type="button" onClick={() => setFilters({ q: '', category_code: '', date_from: '', date_to: '', amount_min: '', amount_max: '' })} style={btnSecondary}>Effacer les filtres</button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {filteredExpenses.map(exp => {
            const st = statusColors[exp.status] || statusColors.pending;
            const empName = getEmployeeName(exp.employee_id);
            return (
              <div key={exp.id} data-testid={`expense-card-${exp.id}`} style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '20px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
                  <div style={{ flex: '1', minWidth: '200px' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: '700', color: '#1f2937', margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {exp.description}
                      {exp.autopost_error && (
                        <span
                          data-testid={`expense-autopost-error-${exp.id}`}
                          onClick={() => {
                            window.history.pushState({}, '', '/ledger');
                            window.dispatchEvent(new PopStateEvent('popstate'));
                          }}
                          title="Échec de la comptabilisation automatique — ouvrir l'onglet Auto-posting du grand livre"
                          style={{
                            display: 'inline-flex', alignItems: 'center', gap: '4px',
                            background: '#FEE2E2', color: '#991B1B', border: '1px solid #FCA5A5',
                            padding: '3px 10px', borderRadius: '20px', fontSize: '11px',
                            fontWeight: '600', cursor: 'pointer'
                          }}>
                          <AlertTriangle size={12} /> Erreur compta
                        </span>
                      )}
                    </h3>
                    <p style={{ color: '#6b7280', margin: '2px 0', fontSize: '14px' }}>
                      {empName ? `Employe: ${empName}` : (
                        <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>Depense generale</span>
                      )}
                    </p>
                    {/* Afficher la partie date STOCKÉE (AAAA-MM-JJ) telle quelle. `new Date("2026-06-08")`
                        l'interpréterait comme minuit UTC → affichée en heure locale (Est), elle reculait
                        d'un jour (2026-06-07). On évite tout décalage de fuseau. */}
                    <p style={{ color: '#9ca3af', margin: '2px 0', fontSize: '13px' }}>Date: {exp.expense_date ? String(exp.expense_date).slice(0, 10) : '—'}</p>
                    {exp.category && <p style={{ color: '#9ca3af', margin: '2px 0', fontSize: '12px' }}>Categorie: {exp.category}</p>}
                    {exp.personal_use_amount_cad > 0 && (
                      <p style={{ color: '#00675A', margin: '2px 0', fontSize: '12px' }}>
                        Portion affaires : {(exp.amount_cad - exp.personal_use_amount_cad).toFixed(2)} $
                        {exp.business_use_pct != null ? ` (${exp.business_use_pct} %)` : ''} · perso : {exp.personal_use_amount_cad.toFixed(2)} $
                      </p>
                    )}
                    {exp.receipt_url && (
                      // [Sécurité P0] Le reçu n'est plus servi par l'endpoint public /api/files ;
                      // on l'affiche via la voie authentifiée viewReceipt() (/api/receipts/{id}).
                      <button
                        type="button"
                        data-testid={`receipt-link-${exp.id}`}
                        onClick={(e) => { e.stopPropagation(); viewReceipt((exp.receipt_url || '').split('/').pop()); }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '13px', color: '#008F7A', fontWeight: '600', textDecoration: 'none', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
                        Voir le recu
                      </button>
                    )}
                    {!exp.receipt_url && exp.receipt_file_id && (
                      <button
                        type="button"
                        data-testid={`view-receipt-${exp.id}`}
                        onClick={(e) => { e.stopPropagation(); viewReceipt(exp.receipt_file_id); }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '13px', color: '#008F7A', fontWeight: '600', textDecoration: 'none', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
                        Voir le reçu
                      </button>
                    )}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '22px', fontWeight: '800', color: '#008F7A', marginBottom: '4px' }}>{formatCurrency(exp.amount, exp.currency)}</div>
                    {exp.currency && exp.currency !== 'CAD' && exp.amount_cad && (
                      <div style={{ fontSize: '12px', color: exp.cad_amount_source === 'bank' ? '#047857' : '#a1a1aa', marginBottom: '6px' }}>
                        = {formatCurrency(exp.amount_cad, 'CAD')}
                        {exp.cad_amount_source === 'bank'
                          ? <span title="Montant réel débité par la banque (rapprochement)"> ✓ réel</span>
                          : <span> (estimé)</span>}
                      </div>
                    )}
                    <span style={{ background: st.bg, color: st.color, padding: '3px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: '600' }}>{st.label}</span>
                    <div style={{ display: 'flex', gap: '6px', marginTop: '10px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        data-testid={`edit-expense-${exp.id}`}
                        onClick={() => handleEdit(exp)}
                        title="Éditer"
                        style={{ background: '#dbeafe', color: '#1e40af', border: 'none',
                                 padding: '6px 10px', borderRadius: '6px', cursor: 'pointer',
                                 fontSize: '12px', fontWeight: '600',
                                 display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Edit size={14} />
                        Éditer
                      </button>
                      {exp.status === 'pending' && (
                        <>
                          <button data-testid={`approve-${exp.id}`} onClick={() => updateStatus(exp.id, 'approved')} style={{ background: '#dcfce7', color: '#166534', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' }}>Approuver</button>
                          <button data-testid={`reject-${exp.id}`} onClick={() => updateStatus(exp.id, 'rejected')} style={{ background: '#fef2f2', color: '#dc2626', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' }}>Rejeter</button>
                        </>
                      )}
                      <button data-testid={`delete-expense-${exp.id}`} onClick={() => handleDelete(exp.id)} style={{ background: '#fef2f2', color: '#dc2626', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' }}>Suppr.</button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ═══ New Expense Form ═══ */}
      {showForm && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#fff', borderRadius: '16px', width: '95%', maxWidth: '560px', maxHeight: '92vh', overflow: 'auto', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '24px 28px', borderBottom: '1px solid #e5e7eb' }}>
              <h3 style={{ margin: 0, fontSize: '20px', fontWeight: '700' }}>{editingExpenseId ? 'Modifier la dépense' : 'Nouvelle Depense'}</h3>
            </div>
            <form onSubmit={handleSubmit} style={{ padding: '24px 28px' }}>
              {receiptScan && (
                <div style={{ background: '#dbeafe', color: '#1e40af', padding: 10,
                               borderRadius: 6, marginBottom: 12, display: 'flex',
                               alignItems: 'center', gap: 12 }}>
                  {receiptScan.isPdf ? (
                    <div onClick={() => window.open(receiptScan.blobUrl, '_blank')}
                         style={{ width: 60, height: 80, borderRadius: 4,
                                  border: '1px solid #93c5fd', cursor: 'pointer',
                                  background: '#fff', display: 'flex',
                                  flexDirection: 'column', alignItems: 'center',
                                  justifyContent: 'center', gap: 4,
                                  fontSize: 10, color: '#1e40af', fontWeight: 600 }}>
                      <div style={{ fontSize: 24 }}>📄</div>
                      <div>PDF</div>
                    </div>
                  ) : (
                    <img src={receiptScan.blobUrl} alt="recu"
                         style={{ maxHeight: 80, maxWidth: 80, borderRadius: 4,
                                  border: '1px solid #93c5fd', cursor: 'pointer',
                                  objectFit: 'cover' }}
                         onClick={() => window.open(receiptScan.blobUrl, '_blank')} />
                  )}
                  <div style={{ flex: 1, fontSize: 13 }}>
                    ✨ Données extraites automatiquement — vérifie avant d'enregistrer.
                  </div>
                  <button type="button" onClick={removeReceiptFromForm}
                          style={{ background: 'transparent', color: '#dc2626',
                                   border: '1px solid #fca5a5', padding: '4px 10px',
                                   borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>
                    Retirer la photo
                  </button>
                </div>
              )}
              {receiptScan && (!receiptScan.extraction.vendor || !(receiptScan.extraction.total_amount ?? receiptScan.extraction.total_cad)) && (
                <div style={{ background: '#fef3c7', color: '#92400e', padding: 8,
                               borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
                  ⚠ Extraction partielle — remplis les champs manquants.
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <label style={labelStyle}>Employe <span style={{ color: '#9ca3af', fontWeight: '400' }}>(optionnel)</span></label>
                  <select data-testid="expense-employee-select" value={formData.employee_id}
                    onChange={e => setFormData(prev => ({ ...prev, employee_id: e.target.value }))} style={inputStyle}>
                    <option value="">-- Depense generale --</option>
                    {employees.map(emp => <option key={emp.id} value={emp.id}>{emp.name}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Montant *</label>
                  <input type="number" step="0.01" data-testid="expense-amount-input" value={formData.amount}
                    onChange={e => setFormData(prev => ({ ...prev, amount: e.target.value }))} required style={inputStyle} />
                </div>
              </div>
              {/* Currency selector */}
              <div style={{ marginBottom: '16px' }}>
                <label style={labelStyle}>Devise</label>
                <CurrencySelector
                  currency={formData.currency}
                  amount={parseFloat(formData.amount) || 0}
                  onChange={(cur, rate) => setFormData(prev => ({ ...prev, currency: cur, exchange_rate_to_cad: rate }))}
                />
              </div>
              {/* [FX] Montant CAD réel selon le relevé — devise étrangère seulement */}
              {formData.currency && formData.currency !== 'CAD' && (
                <div style={{ marginBottom: '16px' }}>
                  <label style={labelStyle}>Montant réel en CAD (selon relevé) — optionnel</label>
                  <input
                    type="number" step="0.01" min="0" data-testid="expense-cad-manual-input"
                    value={formData.amount_cad_manual || ''}
                    onChange={e => setFormData(prev => ({ ...prev, amount_cad_manual: e.target.value }))}
                    placeholder="ex. 33.59"
                    style={inputStyle}
                  />
                  <span style={{ display: 'block', fontSize: 12, color: '#6b7280', marginTop: 4 }}>
                    La conversion ci-dessus est une <strong>estimation</strong> au taux du marché. Ta
                    banque applique sa propre marge de change — saisis ici le montant CAD <strong>exact
                    débité</strong> (appli/relevé bancaire) pour qu'il fasse foi. Sinon, il sera corrigé
                    automatiquement lors du rapprochement bancaire.
                  </span>
                </div>
              )}
              <div style={{ marginBottom: '16px' }}>
                <label style={labelStyle}>Description *</label>
                <input type="text" data-testid="expense-description-input" value={formData.description}
                  onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                  required placeholder="Description de la depense" style={inputStyle} />
              </div>
              <div style={{ marginBottom: 14 }}>
                <label htmlFor="expense-category-select" style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 4 }}>
                  Categorie ARC
                </label>
                <select
                  id="expense-category-select"
                  value={formData.category_code}
                  onChange={e => setFormData(prev => ({ ...prev, category_code: e.target.value }))}
                  style={{
                    width: '100%', padding: '12px',
                    border: '1.5px solid #d1d5db', borderRadius: 8,
                    fontSize: 14, background: 'white', boxSizing: 'border-box',
                  }}
                >
                  <option value="">— Choisir une categorie —</option>
                  {Object.entries(groupedCategories)
                    .filter(([groupKey]) => groupKey !== 'other')
                    .map(([groupKey, cats]) => (
                      <optgroup key={groupKey} label={categoryCatalog.groups[groupKey] || groupKey}>
                        {cats.map(cat => (
                          <option key={cat.code} value={cat.code}>
                            {cat.label_fr}
                            {cat.deductible_percentage < 100 ? ` ${cat.deductible_percentage}%` : ''}
                            {taxCodeLabel(cat, entityType)}
                          </option>
                        ))}
                      </optgroup>
                    ))
                  }
                  <optgroup label={categoryCatalog.groups && categoryCatalog.groups.other ? categoryCatalog.groups.other : 'Autre'}>
                    <option value="other">Autre categorie…</option>
                  </optgroup>
                </select>

                {formData.category_code === 'other' && (
                  <input
                    type="text"
                    placeholder="Preciser la categorie (ex: Cotisations syndicales)"
                    value={formData.category_custom_label}
                    onChange={e => setFormData(prev => ({ ...prev, category_custom_label: e.target.value }))}
                    style={{
                      width: '100%', padding: '12px', marginTop: 8,
                      border: '1.5px dashed #f59e0b', borderRadius: 8,
                      fontSize: 14, background: '#fffbeb', boxSizing: 'border-box',
                    }}
                  />
                )}

                {selectedCategory && selectedCategory.deductible_percentage < 100 && !isNaN(parseFloat(formData.amount)) && (
                  <div
                    role="status"
                    aria-live="polite"
                    style={{
                      marginTop: 8, padding: '8px 12px',
                      background: '#fef3c7', borderRadius: 6,
                      fontSize: 12.5, color: '#92400e',
                    }}>
                    {selectedCategory.deductible_percentage}% seulement deductible — montant deductible : <strong>
                      {(parseFloat(formData.amount) * selectedCategory.deductible_percentage / 100).toFixed(2)} $
                    </strong> sur {parseFloat(formData.amount).toFixed(2)} $
                  </div>
                )}
              </div>
              <div style={{ marginTop: 18, marginBottom: 16, padding: 16, background: '#f9fafb', borderRadius: 8, border: '1px solid #e5e7eb' }}>
                <h4 style={{ margin: '0 0 6px', fontSize: 14, color: '#1f2937' }}>Taxes payées (CTI/RTI)</h4>
                <p style={{ marginTop: 0, marginBottom: 12, fontSize: 12, color: '#6b7280' }}>
                  Le montant est saisi TTC (taxes incluses). Les taxes récupérables sont
                  automatiquement sorties du coût déductible dans le P&L, T2125 et GIFI —
                  et incluses dans ton rapport TPS/TVQ.
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, 1fr)', gap: 10 }}>
                  <div>
                    <label htmlFor="gst-paid-input" style={{ display: 'block', fontSize: 12, fontWeight: 500, color: '#374151' }}>TPS payée</label>
                    <input
                      id="gst-paid-input"
                      type="number" step="0.01" min="0"
                      value={formData.gst_paid_cad}
                      onChange={(e) => setFormData(prev => ({
                        ...prev,
                        gst_paid_cad: parseFloat(e.target.value) || 0,
                        taxes_auto_computed: false,
                      }))}
                      style={{ width: '100%', padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }}
                    />
                  </div>
                  <div>
                    <label htmlFor="qst-paid-input" style={{ display: 'block', fontSize: 12, fontWeight: 500, color: '#374151' }}>TVQ payée</label>
                    <input
                      id="qst-paid-input"
                      type="number" step="0.01" min="0"
                      value={formData.qst_paid_cad}
                      onChange={(e) => setFormData(prev => ({
                        ...prev,
                        qst_paid_cad: parseFloat(e.target.value) || 0,
                        taxes_auto_computed: false,
                      }))}
                      style={{ width: '100%', padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }}
                    />
                  </div>
                  <div>
                    <label htmlFor="hst-paid-input" style={{ display: 'block', fontSize: 12, fontWeight: 500, color: '#374151' }}>TVH payée</label>
                    <input
                      id="hst-paid-input"
                      type="number" step="0.01" min="0"
                      value={formData.hst_paid_cad}
                      onChange={(e) => setFormData(prev => ({
                        ...prev,
                        hst_paid_cad: parseFloat(e.target.value) || 0,
                        taxes_auto_computed: false,
                      }))}
                      style={{ width: '100%', padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const t = computeTaxesPaid(formData.amount, companyProvince);
                    setFormData(prev => ({
                      ...prev,
                      gst_paid_cad: t.gst,
                      qst_paid_cad: t.qst,
                      hst_paid_cad: t.hst,
                      taxes_auto_computed: true,
                    }));
                  }}
                  disabled={formData.currency !== 'CAD'}
                  style={{
                    marginTop: 10, padding: '8px 14px',
                    background: formData.currency === 'CAD' ? '#00A08C' : '#d1d5db',
                    color: 'white', border: 0, borderRadius: 6,
                    fontSize: 13, cursor: formData.currency === 'CAD' ? 'pointer' : 'not-allowed',
                  }}
                >
                  🧮 Calculer auto (province {companyProvince})
                </button>
                {formData.currency !== 'CAD' && (
                  <p role="status" aria-live="polite" style={{ marginTop: 6, fontSize: 11.5, color: '#92400e' }}>
                    ⚠ Calcul auto disponible seulement pour les dépenses en CAD.
                  </p>
                )}
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={labelStyle}>Date</label>
                <input type="date" value={formData.expense_date}
                  onChange={e => setFormData(prev => ({ ...prev, expense_date: e.target.value }))} style={inputStyle} />
              </div>

              {/* Receipt Drag & Drop */}
              <div style={{ marginBottom: '16px' }}>
                <label style={labelStyle}>Recu <span style={{ color: '#9ca3af', fontWeight: '400' }}>(optionnel — glisser-deposer, coller ou cliquer)</span></label>
                {receiptError && (
                  <div role="alert" data-testid="receipt-error"
                       style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca',
                                borderRadius: '8px', padding: '8px 12px', fontSize: '13px', marginBottom: '8px' }}>
                    {receiptError}
                  </div>
                )}
                <input ref={receiptInputRef} type="file" accept="image/*,application/pdf" onChange={handleReceiptFileSelect} style={{ display: 'none' }} />
                {formData.receipt_file_id ? (
                  <div data-testid="receipt-scan-attached" style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    background: '#eff6ff', border: '1px solid #93c5fd', borderRadius: '10px', padding: '12px 16px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <Paperclip size={18} color="#1e40af" />
                      <span style={{ fontSize: '14px', fontWeight: '600', color: '#1e40af' }}>
                        Reçu scanné joint
                      </span>
                      {receiptScan?.blobUrl && (
                        <a href={receiptScan.blobUrl} target="_blank" rel="noopener noreferrer"
                           style={{ fontSize: '13px', color: '#1e40af', textDecoration: 'underline' }}>
                          Voir en grand
                        </a>
                      )}
                    </div>
                    <button type="button" onClick={removeReceiptFromForm} data-testid="remove-scan-btn"
                            style={{ background: '#fef2f2', color: '#dc2626', border: 'none',
                                     padding: '4px 10px', borderRadius: '6px', cursor: 'pointer',
                                     fontSize: '12px', fontWeight: '600' }}>
                      Retirer
                    </button>
                  </div>
                ) : (!previewReceipt && !formData.receipt_url) ? (
                  <div
                    data-testid="receipt-dropzone"
                    onDragEnter={handleDrag}
                    onDragLeave={handleDrag}
                    onDragOver={handleDrag}
                    onDrop={handleDrop}
                    onClick={() => receiptInputRef.current?.click()}
                    style={{
                      border: `2px dashed ${dragActive ? '#00A08C' : '#d1d5db'}`,
                      borderRadius: '12px',
                      padding: '28px 20px',
                      textAlign: 'center',
                      cursor: 'pointer',
                      background: dragActive ? '#f0fdfa' : '#fafafa',
                      transition: 'all 0.2s ease'
                    }}
                  >
                    {(uploading || formScanning) ? (
                      <div data-testid="receipt-busy" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                        <div style={{ width: '28px', height: '28px', border: '3px solid #00A08C', borderTop: '3px solid transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                        <span style={{ fontSize: '13px', color: '#6b7280' }}>{formScanning ? 'Lecture du reçu en cours… (montant, taxes, date, catégorie)' : 'Telechargement en cours...'}</span>
                      </div>
                    ) : (
                      <>
                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto 8px' }}>
                          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                        </svg>
                        <p style={{ margin: '0 0 4px', fontSize: '14px', fontWeight: '600', color: '#374151' }}>
                          Glissez votre recu ici
                        </p>
                        <p style={{ margin: 0, fontSize: '12px', color: '#9ca3af' }}>
                          ou cliquez pour selectionner, ou collez une capture (Ctrl+V / ⌘V) pour remplir la dépense automatiquement (1 scan) — JPG, PNG, PDF, max 5 Mo
                        </p>
                      </>
                    )}
                  </div>
                ) : (
                  <div data-testid="receipt-preview" style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px 16px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
                      </svg>
                      <span style={{ fontSize: '14px', fontWeight: '600', color: '#065f46' }}>
                        {previewReceipt?.name || 'Recu attache'}
                      </span>
                    </div>
                    <button type="button" onClick={removeReceipt} data-testid="remove-receipt-btn" style={{
                      background: '#fef2f2', color: '#dc2626', border: 'none', padding: '4px 10px',
                      borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600'
                    }}>Retirer</button>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', borderTop: '1px solid #e5e7eb', paddingTop: '20px' }}>
                <button type="button" onClick={async () => { if (receiptScan) { await removeReceiptFromForm(); } setShowForm(false); setEditingExpenseId(null); resetForm(); }} style={btnSecondary}>Annuler</button>
                <button type="submit" data-testid="save-expense-btn" disabled={uploading || formScanning || dupChecking}
                  style={{ ...btnPrimary, opacity: (uploading || formScanning || dupChecking) ? 0.6 : 1 }}>{dupChecking ? 'Vérification…' : (editingExpenseId ? 'Enregistrer les modifications' : 'Creer la depense')}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ═══ CSV Import Modal ═══ */}
      {showImport && importData && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#fff', borderRadius: '16px', width: '95%', maxWidth: '950px', maxHeight: '92vh', overflow: 'auto', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '24px 28px', borderBottom: '1px solid #e5e7eb' }}>
              <h3 style={{ margin: 0, fontSize: '20px', fontWeight: '700', color: '#1f2937' }}>Import CSV — Apercu</h3>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6b7280' }}>
                {importData.total_rows} ligne(s) detectee(s) — Mapping automatique des colonnes
              </p>
            </div>

            <div style={{ padding: '24px 28px' }}>
              {/* Mapping info */}
              <div style={{ background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: '10px', padding: '14px 16px', marginBottom: '20px' }}>
                <p style={{ margin: '0 0 8px', fontWeight: '600', fontSize: '14px', color: '#0f766e' }}>Colonnes detectees :</p>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                  {Object.entries(importData.mapping).map(([field, info]) => (
                    <span key={field} style={{ background: '#fff', border: '1px solid #99f6e4', padding: '4px 10px', borderRadius: '6px', fontSize: '12px' }}>
                      <strong>{FIELD_LABELS[field] || field}</strong> &larr; {info.column_name}
                    </span>
                  ))}
                </div>
                {Object.keys(importData.mapping).length < 2 && (
                  <p style={{ margin: '8px 0 0', color: '#b91c1c', fontSize: '13px' }}>
                    Peu de colonnes detectees. Verifiez que vos en-tetes CSV sont descriptifs.
                  </p>
                )}
              </div>

              {/* Preview table */}
              <div style={{ overflow: 'auto', marginBottom: '20px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#008F7A', color: '#fff' }}>
                      <th style={{ padding: '10px 8px', textAlign: 'center', width: '40px' }}>Incl.</th>
                      <th style={{ padding: '10px 8px', textAlign: 'left' }}>Description</th>
                      <th style={{ padding: '10px 8px', textAlign: 'right' }}>Montant</th>
                      <th style={{ padding: '10px 8px', textAlign: 'center' }}>Date</th>
                      <th style={{ padding: '10px 8px', textAlign: 'left' }}>Categorie</th>
                      <th style={{ padding: '10px 8px', textAlign: 'left' }}>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importRows.map((row, i) => (
                      <tr key={i} style={{ background: row._include ? (i % 2 === 0 ? '#fff' : '#f9fafb') : '#fef2f2', borderBottom: '1px solid #e5e7eb' }}>
                        <td style={{ padding: '8px', textAlign: 'center' }}>
                          <input type="checkbox" checked={row._include} onChange={() => toggleRow(i)} data-testid={`import-row-check-${i}`} />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input type="text" value={row.description || ''} data-testid={`import-row-desc-${i}`}
                            onChange={e => updateImportRow(i, 'description', e.target.value)}
                            style={{ ...inputStyle, padding: '6px 8px', fontSize: '12px' }} />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input type="number" step="0.01" value={row.amount || 0} data-testid={`import-row-amount-${i}`}
                            onChange={e => updateImportRow(i, 'amount', parseFloat(e.target.value) || 0)}
                            style={{ ...inputStyle, padding: '6px 8px', fontSize: '12px', textAlign: 'right', width: '100px' }} />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input type="text" value={row.expense_date || ''} data-testid={`import-row-date-${i}`}
                            onChange={e => updateImportRow(i, 'expense_date', e.target.value)}
                            style={{ ...inputStyle, padding: '6px 8px', fontSize: '12px', width: '110px', textAlign: 'center' }} />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input type="text" value={row.category || ''} data-testid={`import-row-cat-${i}`}
                            onChange={e => updateImportRow(i, 'category', e.target.value)}
                            style={{ ...inputStyle, padding: '6px 8px', fontSize: '12px' }} />
                        </td>
                        <td style={{ padding: '8px' }}>
                          <input type="text" value={row.notes || ''} data-testid={`import-row-notes-${i}`}
                            onChange={e => updateImportRow(i, 'notes', e.target.value)}
                            style={{ ...inputStyle, padding: '6px 8px', fontSize: '12px' }} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {importData.total_rows > 10 && (
                <p style={{ color: '#6b7280', fontSize: '12px', marginBottom: '16px' }}>
                  Apercu des 10 premieres lignes sur {importData.total_rows} au total. Toutes les lignes seront importees.
                </p>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #e5e7eb', paddingTop: '20px' }}>
                <span style={{ fontSize: '14px', color: '#374151' }}>
                  <strong>{importRows.filter(r => r._include).length}</strong> ligne(s) selectionnee(s)
                </span>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <button onClick={() => { setShowImport(false); setImportData(null); setImportRows([]); }} style={btnSecondary}>Annuler</button>
                  <button data-testid="confirm-import-btn" onClick={handleImportConfirm} disabled={importing}
                    style={{ ...btnPrimary, opacity: importing ? 0.6 : 1 }}>
                    {importing ? 'Importation...' : `Importer ${importRows.filter(r => r._include).length} depense(s)`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {scanError && (
        <div style={{ position: "fixed", bottom: 24, left: "50%",
                       transform: "translateX(-50%)", background: "#fee2e2",
                       color: "#991b1b", padding: 12, borderRadius: 6, zIndex: 1300,
                       boxShadow: "0 4px 12px rgba(0,0,0,0.1)" }}>
          {scanError}
          <button onClick={() => setScanError(null)}
                  style={{ marginLeft: 8, background: "transparent",
                           border: "none", cursor: "pointer", color: "#991b1b",
                           fontWeight: 700 }}>×</button>
        </div>
      )}

      {dupWarning && (
        <DuplicateExpenseWarningModal
          entries={dupWarning.entries}
          submitting={dupSubmitting}
          onConfirm={dupWarning.onConfirm}
          onSkipDuplicates={dupWarning.onSkipDuplicates}
          onCancel={() => { if (!dupSubmitting) setDupWarning(null); }} />
      )}

      {needsConsent && (
        <ReceiptScanConsentModal
          onAccept={acceptConsent}
          submitting={consentSubmitting}
          onCancel={() => {
            if (consentInFlightRef.current) return;   // « J'accepte » en cours : il décide
            setNeedsConsent(false);
            setPendingDropSafe(null);
            // Lecture refusée : le reçu collé dans le formulaire est simplement joint.
            const formFile = pendingFormScanRef.current;
            pendingFormScanRef.current = null;
            if (formFile) handlePastedFormReceipt(formFile);
          }} />
      )}

      {/* Confirmation avant de lancer un lot déposé : un scan consomme le quota mensuel. */}
      {pendingDrop && !needsConsent && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 90,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div data-testid="drop-confirm-modal"
               style={{ background: '#fff', borderRadius: 16, padding: 24, maxWidth: 460, width: '100%' }}>
            <h3 style={{ margin: '0 0 8px', color: '#1f2937' }}>
              Scanner {pendingDrop.length} reçu{pendingDrop.length > 1 ? 's' : ''} ?
            </h3>
            <p style={{ color: '#6b7280', fontSize: 14, lineHeight: 1.6, margin: '0 0 12px' }}>
              L'extraction automatique consomme {pendingDrop.length} scan
              {pendingDrop.length > 1 ? 's' : ''} de ton quota mensuel. Tu pourras vérifier et
              corriger chaque dépense avant de la créer.
            </p>
            <ul style={{ color: '#6b7280', fontSize: 13, margin: '0 0 16px 18px', padding: 0,
                         maxHeight: 120, overflow: 'auto' }}>
              {pendingDrop.map((f, i) => <li key={i}>{f.name}</li>)}
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={() => setPendingDropSafe(null)}
                      style={{ background: '#f3f4f6', color: '#374151', border: 'none',
                               padding: '10px 16px', borderRadius: 8, cursor: 'pointer' }}>
                Annuler
              </button>
              <button onClick={confirmPendingDrop} data-testid="drop-confirm-btn"
                      style={{ background: '#00A08C', color: '#fff', border: 'none',
                               padding: '10px 16px', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}>
                Scanner
              </button>
            </div>
          </div>
        </div>
      )}

      {batchScan && (
        <BatchReviewTable
          batchScan={batchScan}
          categoryCatalog={categoryCatalog}
          onToggleSelected={toggleRowSelected}
          onUpdateEdit={updateRowEdit}
          onRetry={retryRow}
          onReject={rejectRow}
          onCancel={cancelBatchScan}
          onCreate={createBatch}
          creating={batchCreating}
        />
      )}

      {showLogbook && (
        <div
          data-testid="logbook-modal"
          style={{
            // Panneau sur la ZONE DE CONTENU seulement (décalé de la largeur de la barre
            // latérale, 280px — cf. Layout.js) : la navigation reste visible, le carnet est
            // intégré à l'app au lieu de recouvrir tout l'écran.
            position: 'fixed', top: 0, right: 0, bottom: 0, left: isMobile ? 0 : '280px', zIndex: 30,
            background: '#fff', overflow: 'auto', padding: '24px',
          }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '22px', fontWeight: 800, color: '#1f2937', margin: 0 }}>
              <Car size={22} /> Carnet de route
            </h2>
            <button
              type="button"
              data-testid="logbook-close-btn"
              onClick={() => { setShowLogbook(false); fetchData(); }}
              style={{ background: 'transparent', border: 'none', color: '#6b7280', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>
              Fermer
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, borderBottom: '1px solid #e5e7eb', marginBottom: '16px' }}>
            {[['trips', 'Trajets'], ['favorites', 'Favoris'], ['vehicles', 'Véhicules'], ['logbook', 'Carnet']].map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-testid={`logbook-tab-${key}`}
                onClick={() => setLogbookTab(key)}
                style={{
                  padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer',
                  fontSize: 14,
                  color: logbookTab === key ? '#00A08C' : '#6b7280',
                  fontWeight: logbookTab === key ? 700 : 500,
                  borderBottom: logbookTab === key ? '2px solid #00A08C' : '2px solid transparent',
                  marginBottom: '-1px',
                }}>
                {label}
              </button>
            ))}
          </div>
          {vehicleBusinessPct > 0 && (
            <div
              data-testid="logbook-vehicle-pct-warning"
              role="alert"
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 10,
                background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8,
                padding: '12px 14px', marginBottom: '16px', color: '#991b1b', fontSize: 13, lineHeight: 1.5,
              }}>
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1, color: '#dc2626' }} />
              <div>
                <strong>Méthodes incompatibles — déduction véhicule comptée deux fois.</strong>{' '}
                Le pourcentage d'usage d'affaires du véhicule est réglé à <strong>{vehicleBusinessPct}&nbsp;%</strong> dans
                Réglages (méthode « frais réels au prorata », ligne 9281 du T2125). Le carnet de route utilise plutôt la
                méthode « allocation par&nbsp;km » : la dépense qu'il génère <strong>est déjà</strong> la déduction finale
                (km × taux ARC). Cumuler les deux fait proratiser cette allocation une seconde fois par le T2125 et
                <strong> sous-déclare</strong> votre déduction. Mettez <strong>vehicle_business_percentage&nbsp;=&nbsp;0</strong> dans
                Réglages si vous tenez un carnet de route.
              </div>
            </div>
          )}
          {logbookTab === 'trips' && <MileageTripsTab />}
          {logbookTab === 'favorites' && <MileageFavoritesTab />}
          {logbookTab === 'vehicles' && <MileageVehiclesTab />}
          {logbookTab === 'logbook' && <MileageLogbookTab />}
        </div>
      )}

      {viewingReceipt && (
        <div onClick={closeReceipt}
             style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex',
                      alignItems: 'center', justifyContent: 'center', zIndex: 1400, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()}
               style={{ background: '#fff', borderRadius: 10, width: '100%', maxWidth: 900,
                        maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '10px 14px', borderBottom: '1px solid #e5e7eb' }}>
              <strong style={{ fontSize: 15 }}>Reçu</strong>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <a href={viewingReceipt.url} target="_blank" rel="noopener noreferrer"
                   style={{ fontSize: 13, color: '#00A08C', fontWeight: 600 }}>Ouvrir en plein écran</a>
                <button onClick={closeReceipt}
                        style={{ background: 'transparent', border: 'none', cursor: 'pointer',
                                 fontSize: 24, color: '#6b7280', lineHeight: 1 }}>×</button>
              </div>
            </div>
            <div style={{ flex: 1, overflow: 'auto', background: '#f3f4f6', display: 'flex',
                          alignItems: 'center', justifyContent: 'center', minHeight: 200 }}>
              {viewingReceipt.type.startsWith('image/') ? (
                <img src={viewingReceipt.url} alt="Reçu"
                     style={{ maxWidth: '100%', maxHeight: '86vh', objectFit: 'contain' }} />
              ) : (
                <iframe title="Reçu" src={viewingReceipt.url}
                        style={{ width: '100%', height: '82vh', border: 'none' }} />
              )}
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
};

// ─── Carnet de route — onglets (squelette, remplis aux Tasks 15-17) ───
function MileageTripsTab() {
  const isMobile = useIsMobile();
  const { token } = useAuth();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [trips, setTrips] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [places, setPlaces] = useState([]);
  const [rates, setRates] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    trip_date: now.toISOString().slice(0, 10),
    origin: '', destination: '', purpose: '',
    one_way_km: '', round_trip: false, favorite_id: '', vehicle_id: '',
  });
  const [vehicles, setVehicles] = useState([]);

  // token disponible via useAuth ; axios.defaults porte déjà le header Authorization
  // (AuthContext), mais on le passe explicitement pour rester robuste.
  const authCfg = { headers: { Authorization: `Bearer ${token}` } };

  const load = async () => {
    try {
      const [t, f, r, pl, vh] = await Promise.all([
        axios.get(`${BACKEND_URL}/api/mileage/trips?year=${year}&month=${month}`, authCfg),
        axios.get(`${BACKEND_URL}/api/mileage/favorites`, authCfg),
        axios.get(`${BACKEND_URL}/api/mileage/rates`, authCfg),
        axios.get(`${BACKEND_URL}/api/mileage/places`, authCfg),
        axios.get(`${BACKEND_URL}/api/mileage/vehicles`, authCfg),
      ]);
      setTrips(t.data); setFavorites(f.data); setRates(r.data); setPlaces(pl.data || []); setVehicles(vh.data || []);
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur de chargement du carnet de route');
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [year, month]);

  const applyFavorite = (fid) => {
    const fav = favorites.find((x) => x.id === fid);
    if (!fav) { setForm((s) => ({ ...s, favorite_id: '' })); return; }
    setForm((s) => ({
      ...s, favorite_id: fid, origin: fav.origin, destination: fav.destination,
      purpose: fav.purpose || '', one_way_km: fav.one_way_km,
      round_trip: fav.round_trip_default,
    }));
  };

  // Lieux enregistrés (domicile, bureau, clients fréquents) : remplissage 1-clic de
  // Départ/Arrivée. L'adresse est COPIÉE dans le champ ; le trajet ne référence pas le lieu.
  const savePlaceFrom = async (field) => {
    const address = (field === 'origin' ? form.origin : form.destination).trim();
    if (!address) { setError("Saisis d'abord une adresse dans le champ avant de l'enregistrer."); return; }
    const name = window.prompt('Nom du lieu (ex. Domicile, Bureau, Client X) :', '');
    if (name === null) return;                       // annulé
    if (!name.trim()) { setError('Le nom du lieu est requis.'); return; }
    try {
      await axios.post(`${BACKEND_URL}/api/mileage/places`, { name: name.trim(), address }, authCfg);
      const pl = await axios.get(`${BACKEND_URL}/api/mileage/places`, authCfg);
      setPlaces(pl.data || []); setError('');
    } catch (e) {
      setError(e.response?.data?.detail || "Erreur d'enregistrement du lieu");
    }
  };

  const deletePlace = async (id, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm('Supprimer ce lieu enregistré ?')) return;
    try {
      await axios.delete(`${BACKEND_URL}/api/mileage/places/${id}`, authCfg);
      setPlaces((ps) => ps.filter((p) => p.id !== id));
    } catch (err) {
      setError(err.response?.data?.detail || 'Erreur de suppression du lieu');
    }
  };

  const placeChips = (field) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' }}>
      {places.map((p) => (
        <span key={p.id} title={p.address}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#E7F4F1',
                       color: '#00675A', borderRadius: 999, padding: '2px 4px 2px 8px', fontSize: 12 }}>
          <button type="button" data-testid={`mileage-place-fill-${field}`}
                  onClick={() => setForm((s) => ({ ...s, [field]: p.address }))}
                  style={{ background: 'none', border: 'none', color: '#00675A', cursor: 'pointer', padding: 0, fontSize: 12 }}>
            📍 {p.name}
          </button>
          <button type="button" onClick={(e) => deletePlace(p.id, e)} title="Supprimer ce lieu"
                  style={{ background: 'none', border: 'none', color: '#9aa5a1', cursor: 'pointer', padding: '0 2px', fontSize: 13, lineHeight: 1 }}>×</button>
        </span>
      ))}
      <button type="button" onClick={() => savePlaceFrom(field)}
              style={{ background: 'none', border: '1px dashed #cbd5d1', color: '#46554f', borderRadius: 999,
                       padding: '2px 8px', fontSize: 12, cursor: 'pointer' }}>
        + enregistrer
      </button>
    </div>
  );

  const liveDistance = () => {
    const km = parseFloat(form.one_way_km) || 0;
    return form.round_trip ? km * 2 : km;
  };
  // Estimation indicative uniquement (le backend fait foi, avec split au seuil
  // 5000 km cumulés). Utilise le taux PLEIN de l'ANNÉE DU TRAJET ; renvoie null si
  // la table des taux est indisponible ou si CETTE année n'a pas de taux publié
  // (aucun montant deviné — conforme au contrat « année absente → bloquée »).
  // On gate sur l'année du trajet (rates.rates[yr]), comme tripYearRateMissing et
  // comme le vrai gardien backend (_mileage_build_expense_for_trips) — surtout PAS
  // sur current_year_missing, qui teste l'ANNÉE CIVILE COURANTE (datetime.now().year
  // côté get_mileage_rates) et non l'année saisie : sinon un trajet visant une année
  // AVEC taux afficherait à tort « indisponible » quand l'année courante en manque.
  const liveAllocation = () => {
    if (!rates) return null;
    const yr = String(form.trip_date).slice(0, 4);
    const rate = rates.rates && rates.rates[yr];
    if (!rate) return null;
    return (liveDistance() * rate.full).toFixed(2);
  };

  const canSave = () => form.purpose.trim() && parseFloat(form.one_way_km) > 0;
  // L'année du trajet doit avoir un taux publié pour générer la dépense (sinon
  // allocation bloquée backend). On désactive le bouton « générer » quand le taux
  // de l'année saisie manque, pour éviter un 400 prévisible.
  const tripYearRateMissing = () => {
    if (!rates) return false;
    const yr = String(form.trip_date).slice(0, 4);
    return !(rates.rates && rates.rates[yr]);
  };

  const save = async (generate) => {
    if (!canSave() || busy) return;
    setBusy(true); setError('');
    try {
      const created = await axios.post(`${BACKEND_URL}/api/mileage/trips`, {
        ...form, one_way_km: parseFloat(form.one_way_km),
      }, authCfg);
      if (generate) {
        await axios.post(
          `${BACKEND_URL}/api/mileage/trips/${created.data.trip.id}/generate-expense`, {}, authCfg);
      }
      setForm((s) => ({ ...s, origin: '', destination: '', purpose: '', one_way_km: '', favorite_id: '' }));
      await load();
    } catch (e) {
      setError(e.response?.data?.detail || "Erreur lors de l'enregistrement du trajet");
    } finally {
      setBusy(false);
    }
  };

  const generateForTrip = async (tripId) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await axios.post(`${BACKEND_URL}/api/mileage/trips/${tripId}/generate-expense`, {}, authCfg);
      await load();
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors de la génération de la dépense');
    } finally {
      setBusy(false);
    }
  };

  const generateForMonth = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await axios.post(`${BACKEND_URL}/api/mileage/generate-expense`, { year: Number(year), month: Number(month) }, authCfg);
      await load();
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors de la génération de la dépense du mois');
    } finally {
      setBusy(false);
    }
  };

  const input = { padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 14, boxSizing: 'border-box', width: '100%' };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: 14 };
  const btnSecondary = { background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 500, fontSize: 14 };
  const th = { padding: '8px', textAlign: 'left', fontSize: 12, fontWeight: 700, color: '#374151', borderBottom: '2px solid #e5e7eb' };
  const td = { padding: '8px', fontSize: 13, borderBottom: '1px solid #e5e7eb', verticalAlign: 'middle' };
  const disabledStyle = (disabled) => (disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {});

  return (
    <div data-testid="mileage-trips-tab">
      {error && (
        <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 12px', borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'center' }}>
        <label style={{ fontSize: 13, color: '#374151' }}>Année</label>
        <input type="number" data-testid="mileage-trips-year" value={year} onChange={(e) => setYear(e.target.value)} style={{ ...input, width: 100 }} />
        <label style={{ fontSize: 13, color: '#374151' }}>Mois</label>
        <select data-testid="mileage-trips-month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ ...input, width: 80 }}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
      </div>

      {rates && rates.current_year_missing && (
        <div role="alert" data-testid="mileage-rate-missing-warning" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', padding: '10px 12px', borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
          Le taux ARC de l'année courante ({rates.current_year}) n'est pas encore configuré : l'allocation reste bloquée tant qu'il n'est pas confirmé. La saisie du trajet reste possible.
        </div>
      )}

      <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16, marginBottom: 24, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
        <select data-testid="mileage-favorite-select" value={form.favorite_id} onChange={(e) => applyFavorite(e.target.value)} style={{ ...input, gridColumn: '1 / -1' }}>
          <option value="">Depuis un favori…</option>
          {favorites.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        {vehicles.length > 1 && (
          <select data-testid="mileage-vehicle-select" value={form.vehicle_id} onChange={(e) => setForm({ ...form, vehicle_id: e.target.value })} style={{ ...input, gridColumn: '1 / -1' }}>
            <option value="">Véhicule : par défaut</option>
            {vehicles.map((v) => <option key={v.id} value={v.id}>🚗 {v.name}{v.is_default ? ' (défaut)' : ''}</option>)}
          </select>
        )}
        <input type="date" data-testid="mileage-trip-date" value={form.trip_date} onChange={(e) => setForm({ ...form, trip_date: e.target.value })} style={input} />
        <div>
          <input placeholder="Départ" data-testid="mileage-trip-origin" value={form.origin} onChange={(e) => setForm({ ...form, origin: e.target.value })} style={input} />
          {placeChips('origin')}
        </div>
        <div>
          <input placeholder="Arrivée" data-testid="mileage-trip-destination" value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} style={input} />
          {placeChips('destination')}
        </div>
        <input placeholder="Motif *" data-testid="mileage-trip-purpose" value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} style={input} />
        <input type="number" placeholder="Km (aller simple)" data-testid="mileage-trip-km" value={form.one_way_km} onChange={(e) => setForm({ ...form, one_way_km: e.target.value })} style={input} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#374151' }}>
          <input type="checkbox" data-testid="mileage-trip-roundtrip" checked={form.round_trip} onChange={(e) => setForm({ ...form, round_trip: e.target.checked })} />
          Aller-retour ({liveDistance()} km)
        </label>
        <div style={{ gridColumn: '1 / -1', fontSize: 13, color: '#6b7280' }} data-testid="mileage-live-allocation">
          {liveAllocation() !== null
            ? `Allocation estimée : ${liveDistance()} km × taux ${form.trip_date.slice(0, 4)} = ${liveAllocation()} $ (indicatif — le calcul final applique le split à 5000 km)`
            : "Allocation indisponible — taux de l'année à confirmer."}
        </div>
        <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8 }}>
          <button data-testid="mileage-save-only" onClick={() => save(false)} style={{ ...btnSecondary, ...disabledStyle(!canSave() || busy) }} disabled={!canSave() || busy}>
            Enregistrer seulement
          </button>
          <button data-testid="mileage-save-generate" onClick={() => save(true)} style={{ ...btnPrimary, ...disabledStyle(!canSave() || busy || tripYearRateMissing()) }} disabled={!canSave() || busy || tripYearRateMissing()}>
            Enregistrer et générer la dépense
          </button>
        </div>
        {!canSave() && !busy && (
          <p data-testid="mileage-save-hint" style={{ gridColumn: '1 / -1', fontSize: 12, color: '#b45309', margin: '6px 0 0' }}>
            ⚠ Pour enregistrer, il manque : {[
              !form.purpose.trim() ? "le motif (obligatoire — exigé par l'ARC)" : null,
              !(parseFloat(form.one_way_km) > 0) ? 'les km (aller simple)' : null,
            ].filter(Boolean).join(' et ')}.
          </p>
        )}
        {canSave() && !busy && tripYearRateMissing() && (
          <p style={{ gridColumn: '1 / -1', fontSize: 12, color: '#b45309', margin: '6px 0 0' }}>
            ⚠ Le taux ARC {String(form.trip_date).slice(0, 4)} n'est pas encore configuré : « Enregistrer seulement » fonctionne, mais pas la génération de la dépense.
          </p>
        )}
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid="mileage-trips-table">
        <thead>
          <tr>
            <th style={th}>Date</th><th style={th}>Départ</th><th style={th}>Arrivée</th>
            <th style={th}>Motif</th><th style={th}>Km</th><th style={th}>Allocation</th><th style={th}></th>
          </tr>
        </thead>
        <tbody>
          {trips.length === 0 && (
            <tr><td style={{ ...td, color: '#9ca3af' }} colSpan={7}>Aucun trajet pour cette période.</td></tr>
          )}
          {trips.map((row) => (
            <tr key={row.trip.id} data-testid={`mileage-trip-row-${row.trip.id}`}>
              <td style={td}>{row.trip.trip_date}</td>
              <td style={td}>{row.trip.origin}</td>
              <td style={td}>{row.trip.destination}</td>
              <td style={td}>{row.trip.purpose}</td>
              <td style={td}>{row.trip.distance_km}</td>
              <td style={td}>{row.allocation ? `${row.allocation.amount_cad.toFixed(2)} $` : '—'}</td>
              <td style={td}>
                {row.trip.expense_id
                  ? <span title="Une dépense (Frais de véhicule) a été créée pour ce trajet — visible dans la liste des Dépenses" style={{ color: '#16a34a', fontSize: 12, fontWeight: 600 }}>✓ Dépense générée</span>
                  : <button style={{ background: 'transparent', border: 'none', color: '#00A08C', cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: 0, ...disabledStyle(busy) }} disabled={busy} onClick={() => generateForTrip(row.trip.id)}>
                      Générer la dépense
                    </button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ marginTop: 16 }}>
        <button data-testid="mileage-generate-month" style={{ ...btnSecondary, ...disabledStyle(busy) }} disabled={busy} onClick={generateForMonth}>
          Générer la dépense du mois
        </button>
      </div>
    </div>
  );
}
function MileageVehiclesTab() {
  const isMobile = useIsMobile();
  const { token } = useAuth();
  const authCfg = { headers: { Authorization: `Bearer ${token}` } };
  const [vehicles, setVehicles] = useState([]);
  const [form, setForm] = useState({ name: '', make_model: '', plate: '' });
  const [editId, setEditId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const input = { padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 14, boxSizing: 'border-box', width: '100%' };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: 14 };
  const btnSecondary = { background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontWeight: 500, fontSize: 13 };
  const th = { textAlign: 'left', padding: '8px', borderBottom: '2px solid #e5e7eb', fontSize: 12, color: '#6b7280', textTransform: 'uppercase' };
  const td = { padding: '8px', borderBottom: '1px solid #f1f5f9', fontSize: 14 };
  const disabledStyle = (d) => (d ? { opacity: 0.5, cursor: 'not-allowed' } : {});

  const load = async () => {
    try {
      const r = await axios.get(`${BACKEND_URL}/api/mileage/vehicles`, authCfg);
      setVehicles(r.data || []);
    } catch (e) { setError('Erreur de chargement des véhicules'); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const resetForm = () => { setForm({ name: '', make_model: '', plate: '' }); setEditId(null); };

  const submit = async () => {
    if (!form.name.trim()) { setError('Le nom du véhicule est obligatoire'); return; }
    setBusy(true); setError('');
    try {
      const payload = { name: form.name.trim(), make_model: form.make_model.trim(), plate: form.plate.trim() };
      if (editId) await axios.put(`${BACKEND_URL}/api/mileage/vehicles/${editId}`, payload, authCfg);
      else await axios.post(`${BACKEND_URL}/api/mileage/vehicles`, payload, authCfg);
      resetForm(); await load();
    } catch (e) { setError(e.response?.data?.detail || "Erreur d'enregistrement"); }
    finally { setBusy(false); }
  };

  const startEdit = (v) => { setEditId(v.id); setForm({ name: v.name || '', make_model: v.make_model || '', plate: v.plate || '' }); };

  const setDefault = async (id) => {
    setBusy(true); setError('');
    try { await axios.post(`${BACKEND_URL}/api/mileage/vehicles/${id}/set-default`, {}, authCfg); await load(); }
    catch (e) { setError(e.response?.data?.detail || 'Erreur'); }
    finally { setBusy(false); }
  };

  const remove = async (id) => {
    if (!window.confirm('Supprimer ce véhicule ?')) return;
    setBusy(true); setError('');
    try { await axios.delete(`${BACKEND_URL}/api/mileage/vehicles/${id}`, authCfg); await load(); }
    catch (e) { setError(e.response?.data?.detail || 'Erreur de suppression'); }
    finally { setBusy(false); }
  };

  return (
    <div data-testid="mileage-vehicles-tab">
      {error && <div style={{ background: '#fee2e2', color: '#991b1b', padding: 10, borderRadius: 6, marginBottom: 12 }}>{error}</div>}
      <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16, marginBottom: 20, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr 1fr auto', gap: 10, alignItems: isMobile ? 'stretch' : 'end' }}>
        <label style={{ fontSize: 13 }}>Nom *
          <input placeholder="Ex. Honda perso" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={input} /></label>
        <label style={{ fontSize: 13 }}>Marque / modèle
          <input placeholder="Ex. Honda Civic 2022" value={form.make_model} onChange={(e) => setForm({ ...form, make_model: e.target.value })} style={input} /></label>
        <label style={{ fontSize: 13 }}>Plaque
          <input placeholder="Ex. ABC 123" value={form.plate} onChange={(e) => setForm({ ...form, plate: e.target.value })} style={input} /></label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button data-testid="vehicle-save" onClick={submit} disabled={busy || !form.name.trim()} style={{ ...btnPrimary, ...disabledStyle(busy || !form.name.trim()) }}>
            {editId ? 'Enregistrer' : 'Ajouter'}
          </button>
          {editId && <button onClick={resetForm} style={btnSecondary}>Annuler</button>}
        </div>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid="mileage-vehicles-table">
        <thead><tr>
          <th style={th}>Véhicule</th><th style={th}>Marque / modèle</th><th style={th}>Plaque</th><th style={th}>Défaut</th><th style={th}></th>
        </tr></thead>
        <tbody>
          {vehicles.length === 0 && <tr><td style={td} colSpan={5}>Aucun véhicule.</td></tr>}
          {vehicles.map((v) => (
            <tr key={v.id}>
              <td style={td}>{v.name}</td>
              <td style={td}>{v.make_model || '—'}</td>
              <td style={td}>{v.plate || '—'}</td>
              <td style={td}>{v.is_default
                ? <span style={{ color: '#00675A', fontWeight: 700 }}>✓ Défaut</span>
                : <button onClick={() => setDefault(v.id)} disabled={busy} style={{ ...btnSecondary, ...disabledStyle(busy) }}>Définir défaut</button>}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                <button onClick={() => startEdit(v)} style={{ ...btnSecondary, marginRight: 8 }}>Éditer</button>
                <button onClick={() => remove(v.id)} disabled={busy} style={{ ...btnSecondary, color: '#b91c1c', ...disabledStyle(busy) }}>Suppr.</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: '#6b7280', marginTop: 12 }}>
        Le véhicule « Défaut » sert pour un nouveau trajet si tu n'en choisis pas un autre. Supprimer un véhicule déjà utilisé par des trajets le rend inactif — l'historique du carnet est conservé.
      </p>
    </div>
  );
}

function MileageFavoritesTab() {
  const isMobile = useIsMobile();
  const { token, hasPermission } = useAuth();
  const canWrite = hasPermission("expenses:write");
  const authCfg = { headers: { Authorization: `Bearer ${token}` } };
  const emptyForm = {
    label: '', origin: '', destination: '', purpose: '',
    one_way_km: '', round_trip_default: false,
  };
  const [favorites, setFavorites] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [editId, setEditId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const r = await axios.get(`${BACKEND_URL}/api/mileage/favorites`, authCfg);
      setFavorites(r.data);
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur de chargement des favoris');
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const canSubmit = () => form.label.trim() !== '' && parseFloat(form.one_way_km) > 0;

  const submit = async () => {
    if (!canSubmit()) return;
    setBusy(true); setError('');
    const payload = {
      label: form.label.trim(),
      origin: form.origin.trim(),
      destination: form.destination.trim(),
      purpose: form.purpose.trim() || null,
      one_way_km: parseFloat(form.one_way_km),
      round_trip_default: form.round_trip_default,
    };
    try {
      if (editId) {
        await axios.put(`${BACKEND_URL}/api/mileage/favorites/${editId}`, payload, authCfg);
      } else {
        await axios.post(`${BACKEND_URL}/api/mileage/favorites`, payload, authCfg);
      }
      setForm(emptyForm);
      setEditId(null);
      await load();
    } catch (e) {
      setError(e.response?.data?.detail || "Erreur lors de l'enregistrement du favori");
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (f) => {
    setEditId(f.id);
    setForm({
      label: f.label || '',
      origin: f.origin || '',
      destination: f.destination || '',
      purpose: f.purpose || '',
      one_way_km: f.one_way_km,
      round_trip_default: !!f.round_trip_default,
    });
  };

  const cancelEdit = () => { setEditId(null); setForm(emptyForm); };

  const remove = async (id) => {
    setBusy(true); setError('');
    try {
      await axios.delete(`${BACKEND_URL}/api/mileage/favorites/${id}`, authCfg);
      if (editId === id) cancelEdit();
      await load();
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors de la suppression du favori');
    } finally {
      setBusy(false);
    }
  };

  const input = { padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 14, boxSizing: 'border-box', width: '100%' };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: 14 };
  const btnSecondary = { background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 500, fontSize: 14 };
  const th = { padding: '8px', textAlign: 'left', fontSize: 12, fontWeight: 700, color: '#374151', borderBottom: '2px solid #e5e7eb' };
  const td = { padding: '8px', fontSize: 13, borderBottom: '1px solid #e5e7eb', verticalAlign: 'middle' };
  const disabledStyle = (disabled) => (disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {});

  return (
    <div data-testid="mileage-favorites-tab">
      {error && (
        <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 12px', borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
          {error}
        </div>
      )}

      <p style={{ fontSize: 13, color: '#6b7280', marginBottom: 16 }}>
        Les favoris sont des trajets récurrents pré-remplis (domicile → client, etc.). Sélectionnez-les depuis l'onglet Trajets pour saisir un déplacement en un clic.
      </p>

      {canWrite && (
        <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16, marginBottom: 24, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
          <input placeholder="Nom (ex: Domicile → Client ABC) *" data-testid="mileage-favorite-label" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} style={{ ...input, gridColumn: '1 / -1' }} />
          <input placeholder="Départ" data-testid="mileage-favorite-origin" value={form.origin} onChange={(e) => setForm({ ...form, origin: e.target.value })} style={input} />
          <input placeholder="Arrivée" data-testid="mileage-favorite-destination" value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} style={input} />
          <input placeholder="Motif par défaut" data-testid="mileage-favorite-purpose" value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} style={input} />
          <input type="number" placeholder="Km (aller simple) *" data-testid="mileage-favorite-km" value={form.one_way_km} onChange={(e) => setForm({ ...form, one_way_km: e.target.value })} style={input} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#374151', gridColumn: '1 / -1' }}>
            <input type="checkbox" data-testid="mileage-favorite-roundtrip" checked={form.round_trip_default} onChange={(e) => setForm({ ...form, round_trip_default: e.target.checked })} />
            Aller-retour par défaut
          </label>
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8 }}>
            <button data-testid="mileage-favorite-submit" onClick={submit} style={{ ...btnPrimary, ...disabledStyle(!canSubmit() || busy) }} disabled={!canSubmit() || busy}>
              {editId ? 'Enregistrer les modifications' : 'Nouveau favori'}
            </button>
            {editId && (
              <button data-testid="mileage-favorite-cancel" onClick={cancelEdit} style={{ ...btnSecondary, ...disabledStyle(busy) }} disabled={busy}>
                Annuler
              </button>
            )}
          </div>
        </div>
      )}

      <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid="mileage-favorites-table">
        <thead>
          <tr>
            <th style={th}>Nom</th><th style={th}>Route</th><th style={th}>Km</th>
            <th style={th}>Motif</th><th style={th}>A/R</th>{canWrite && <th style={th}></th>}
          </tr>
        </thead>
        <tbody>
          {favorites.length === 0 && (
            <tr><td style={{ ...td, color: '#9ca3af' }} colSpan={canWrite ? 6 : 5}>Aucun favori enregistré.</td></tr>
          )}
          {favorites.map((f) => (
            <tr key={f.id} data-testid={`mileage-favorite-row-${f.id}`}>
              <td style={td}>{f.label}</td>
              <td style={td}>{f.origin || '—'} → {f.destination || '—'}</td>
              <td style={td}>{f.one_way_km}</td>
              <td style={td}>{f.purpose || '—'}</td>
              <td style={td}>{f.round_trip_default ? 'Oui' : 'Non'}</td>
              {canWrite && (
                <td style={{ ...td, display: 'flex', gap: 12 }}>
                  <button data-testid={`mileage-favorite-edit-${f.id}`} style={{ background: 'transparent', border: 'none', color: '#00A08C', cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: 0, ...disabledStyle(busy) }} disabled={busy} onClick={() => startEdit(f)}>
                    Modifier
                  </button>
                  <button data-testid={`mileage-favorite-delete-${f.id}`} style={{ background: 'transparent', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: 0, ...disabledStyle(busy) }} disabled={busy} onClick={() => remove(f.id)}>
                    Supprimer
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function MileageLogbookTab() {
  const { token } = useAuth();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [vehicles, setVehicles] = useState([]);
  const [vehicleId, setVehicleId] = useState(''); // '' = véhicule par défaut (résolu backend)
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const authCfg = { headers: { Authorization: `Bearer ${token}` } };

  const load = async () => {
    setError('');
    try {
      const qs = vehicleId ? `?year=${year}&vehicle_id=${vehicleId}` : `?year=${year}`;
      const [lb, veh] = await Promise.all([
        axios.get(`${BACKEND_URL}/api/mileage/logbook${qs}`, authCfg),
        axios.get(`${BACKEND_URL}/api/mileage/vehicles`, authCfg),
      ]);
      setData(lb.data);
      setVehicles(veh.data);
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur de chargement du carnet');
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [year, vehicleId]);

  const downloadPdf = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const qs = vehicleId ? `?year=${year}&vehicle_id=${vehicleId}` : `?year=${year}`;
      const resp = await axios.get(`${BACKEND_URL}/api/mileage/logbook/pdf${qs}`, {
        headers: { Authorization: `Bearer ${token}` }, responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([resp.data], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `carnet-route-${year}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors du téléchargement du carnet PDF');
    } finally {
      setBusy(false);
    }
  };

  const input = { padding: '8px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 14, boxSizing: 'border-box' };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: 14 };
  const th = { padding: '8px', textAlign: 'left', fontSize: 12, fontWeight: 700, color: '#374151', borderBottom: '2px solid #e5e7eb' };
  const td = { padding: '8px', fontSize: 13, borderBottom: '1px solid #e5e7eb', verticalAlign: 'middle' };
  const disabledStyle = (disabled) => (disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {});

  const vehicleLabel = (v) => [v.name, v.make_model, v.plate].filter(Boolean).join(' — ');

  return (
    <div data-testid="mileage-logbook-tab">
      {error && (
        <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 12px', borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ fontSize: 13, color: '#374151' }}>Année</label>
        <input type="number" data-testid="mileage-logbook-year" value={year} onChange={(e) => setYear(e.target.value)} style={{ ...input, width: 100 }} />
        <label style={{ fontSize: 13, color: '#374151' }}>Véhicule</label>
        <select data-testid="mileage-logbook-vehicle" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} style={{ ...input, minWidth: 160 }}>
          <option value="">Véhicule par défaut</option>
          {vehicles.map((v) => <option key={v.id} value={v.id}>{vehicleLabel(v)}</option>)}
        </select>
        <button data-testid="mileage-logbook-download" onClick={downloadPdf} style={{ ...btnPrimary, ...disabledStyle(busy) }} disabled={busy}>
          Télécharger le carnet PDF
        </button>
      </div>

      {data?.vehicle && (
        <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 12 }} data-testid="mileage-logbook-vehicle-label">
          Carnet mono-véhicule : <strong style={{ color: '#374151' }}>{vehicleLabel(data.vehicle)}</strong>. Le cumul kilométrique et le split à 5 000 km sont tenus par véhicule (exigence ARC).
        </div>
      )}

      {data?.current_year_missing && (
        <div role="alert" data-testid="mileage-logbook-rate-missing" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', padding: '10px 12px', borderRadius: 6, marginBottom: 12, fontSize: 13 }}>
          Taux ARC {data.year} à confirmer — l'allocation en dollars est en attente de mise à jour du taux ARC. Les kilomètres et le cumul restent exacts.
        </div>
      )}

      {data && (
        <>
          <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid="mileage-logbook-table">
            <thead>
              <tr>
                <th style={th}>Date</th><th style={th}>Départ</th><th style={th}>Arrivée</th>
                <th style={th}>Motif</th><th style={th}>Km</th><th style={th}>Cumul</th><th style={th}>Allocation</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 && (
                <tr><td style={{ ...td, color: '#9ca3af' }} colSpan={7}>Aucun trajet pour cette année.</td></tr>
              )}
              {data.rows.map((r, i) => (
                <tr key={i} data-testid={`mileage-logbook-row-${i}`}>
                  <td style={td}>{r.trip_date}</td>
                  <td style={td}>{r.origin}</td>
                  <td style={td}>{r.destination}</td>
                  <td style={td}>{r.purpose}</td>
                  <td style={td}>{r.distance_km}</td>
                  <td style={td}>{r.running_total_km}</td>
                  <td style={td}>{r.allocation_cad !== null && r.allocation_cad !== undefined ? `${r.allocation_cad.toFixed(2)} $` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 16, fontWeight: 600, fontSize: 14, color: '#374151' }} data-testid="mileage-logbook-totals">
            Total : {data.total_km} km — {data.total_allocation_cad !== null && data.total_allocation_cad !== undefined
              ? `${data.total_allocation_cad.toFixed(2)} $`
              : 'allocation en attente (taux ARC à confirmer)'}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Batch Review Table (feature: batch scan) ───
const BatchReviewTable = ({
  batchScan, categoryCatalog, onToggleSelected, onUpdateEdit,
  onRetry, onReject, onCancel, onCreate, creating,
}) => {
  const rows = batchScan.rows || [];
  const scanningCount = rows.filter(r => r.status === 'scanning').length;
  const doneCount = rows.filter(r => r.status === 'done').length;
  const errorCount = rows.filter(r => r.status === 'error').length;
  const selectedDoneCount = rows.filter(r => r.status === 'done' && r.selected).length;
  const total = rows.length;

  const cell = { padding: '6px 8px', borderBottom: '1px solid #e5e7eb', fontSize: 13, verticalAlign: 'middle' };
  const th = { padding: '8px', textAlign: 'left', fontSize: 12, fontWeight: 700, color: '#374151', background: '#f9fafb', borderBottom: '1px solid #e5e7eb' };
  const inputMini = { width: '100%', padding: '6px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 13, boxSizing: 'border-box' };
  const btnSecondary = { background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', padding: '8px 14px', borderRadius: 6, cursor: 'pointer', fontWeight: 500, fontSize: 13 };
  const btnPrimary = { background: 'linear-gradient(135deg, #00A08C, #008F7A)', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: 14 };
  const btnDanger = { background: '#fff', color: '#b91c1c', border: '1px solid #fecaca', padding: '4px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 12 };

  const truncate = (s, n) => (s && s.length > n) ? s.slice(0, n - 1) + '…' : (s || '');

  const statusBadge = (row) => {
    if (row.status === 'scanning') return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: 4, fontSize: 12 }}>
        <span style={{ display: 'inline-block', width: 10, height: 10, border: '2px solid #92400e', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
        Analyse...
      </span>
    );
    if (row.status === 'done') return (
      <span style={{ background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: 4, fontSize: 12 }}>Prêt</span>
    );
    return (
      <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: 4, fontSize: 12 }} title={row.error || ''}>Erreur</span>
    );
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1250 }}>
      <div style={{ background: '#fff', borderRadius: 10, maxWidth: 1200, width: '95%', maxHeight: '92vh', display: 'flex', flexDirection: 'column', padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#1f2937' }}>
              Revue de {total} reçu{total > 1 ? 's' : ''}
            </h2>
            <p style={{ margin: '4px 0 0', color: '#6b7280', fontSize: 13 }}>
              {scanningCount} en cours, {doneCount} prêt{doneCount > 1 ? 's' : ''}, {errorCount} erreur{errorCount > 1 ? 's' : ''}
            </p>
          </div>
          <button type="button" onClick={onCancel} disabled={creating}
                  style={{ background: 'transparent', border: 'none', fontSize: 24, color: '#6b7280', cursor: 'pointer', lineHeight: 1 }}>×</button>
        </div>

        {scanningCount > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ height: 6, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{
                width: `${Math.round(((total - scanningCount) / total) * 100)}%`,
                height: '100%',
                background: 'linear-gradient(90deg, #00A08C, #008F7A)',
                transition: 'width 0.3s',
              }} />
            </div>
          </div>
        )}

        <div style={{ flex: 1, overflow: 'auto', border: '1px solid #e5e7eb', borderRadius: 6 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 40 }}></th>
                <th style={{ ...th, width: 160 }}>Fichier</th>
                <th style={th}>Vendeur</th>
                <th style={th}>Description</th>
                <th style={{ ...th, width: 130 }}>Date</th>
                <th style={{ ...th, width: 100 }}>Montant</th>
                <th style={{ ...th, width: 80 }}>Devise</th>
                <th style={{ ...th, width: 180 }}>Catégorie</th>
                <th style={{ ...th, width: 90 }}>Statut</th>
                <th style={{ ...th, width: 110 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const isDone = row.status === 'done';
                const isScanning = row.status === 'scanning';
                const isError = row.status === 'error';
                return (
                  <tr key={row.id} style={{ background: isScanning ? '#fafafa' : (isError ? '#fef2f2' : '#fff') }}>
                    <td style={cell}>
                      <input type="checkbox"
                             checked={!!row.selected}
                             disabled={!isDone}
                             onChange={() => onToggleSelected(row.id)} />
                    </td>
                    <td style={{ ...cell, fontSize: 12, color: '#4b5563' }} title={row.filename}>
                      {truncate(row.filename, 25)}
                    </td>
                    <td style={cell}>
                      <input type="text"
                             value={row.edits?.vendor || ''}
                             disabled={!isDone}
                             onChange={e => onUpdateEdit(row.id, 'vendor', e.target.value)}
                             style={inputMini} />
                    </td>
                    <td style={cell}>
                      <input type="text"
                             value={row.edits?.description || ''}
                             disabled={!isDone}
                             onChange={e => onUpdateEdit(row.id, 'description', e.target.value)}
                             style={inputMini} />
                    </td>
                    <td style={cell}>
                      <input type="date"
                             value={row.edits?.expense_date || ''}
                             disabled={!isDone}
                             onChange={e => onUpdateEdit(row.id, 'expense_date', e.target.value)}
                             style={inputMini} />
                    </td>
                    <td style={cell}>
                      <input type="number" step="0.01"
                             value={row.edits?.amount ?? ''}
                             disabled={!isDone}
                             onChange={e => onUpdateEdit(row.id, 'amount', e.target.value)}
                             style={inputMini} />
                      {isDone && row.edits?.currency && row.edits.currency !== 'CAD'
                        && row.edits?.amount && row.edits?.exchange_rate_to_cad > 0 && (
                        <div style={{ fontSize: 10, color: '#64748b', marginTop: 2 }}>
                          = {(parseFloat(row.edits.amount) / row.edits.exchange_rate_to_cad).toFixed(2)} CAD
                        </div>
                      )}
                    </td>
                    <td style={cell}>
                      <select value={row.edits?.currency || 'CAD'}
                              disabled={!isDone}
                              onChange={e => onUpdateEdit(row.id, 'currency', e.target.value)}
                              style={inputMini}>
                        {Object.keys(CURRENCY_LABELS).map(code => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                        {row.edits?.currency && !CURRENCY_LABELS[row.edits.currency] && (
                          <option value={row.edits.currency}>{row.edits.currency}</option>
                        )}
                      </select>
                    </td>
                    <td style={cell}>
                      <select value={row.edits?.category_code || 'other'}
                              disabled={!isDone}
                              onChange={e => onUpdateEdit(row.id, 'category_code', e.target.value)}
                              style={inputMini}>
                        {(categoryCatalog.categories || []).map(c => (
                          <option key={c.code} value={c.code}>{c.label_fr}</option>
                        ))}
                      </select>
                    </td>
                    <td style={cell}>{statusBadge(row)}</td>
                    <td style={cell}>
                      {isError && (
                        <button type="button" onClick={() => onRetry(row.id)} style={btnDanger}>
                          Réessayer
                        </button>
                      )}
                      {isDone && (
                        <button type="button" onClick={() => onReject(row.id)} style={btnDanger}>
                          Retirer
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onCancel} disabled={creating} style={btnSecondary}>
            Annuler
          </button>
          <button type="button"
                  onClick={onCreate}
                  disabled={creating || selectedDoneCount === 0}
                  style={{
                    ...btnPrimary,
                    opacity: (creating || selectedDoneCount === 0) ? 0.5 : 1,
                    cursor: (creating || selectedDoneCount === 0) ? 'not-allowed' : 'pointer',
                  }}>
            {creating ? 'Création…' : `Créer ${selectedDoneCount} dépense${selectedDoneCount > 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ExpensesPage;
