<<<<<<< HEAD
import { useCallback, useRef, useState, type SetStateAction } from 'react';
=======
import { useCallback, useEffect, useRef, useState } from 'react';
>>>>>>> develop-mgt
import { useAppState } from '../../../state/AppState';
import { mapDocument, type DocModel, type MapEntry, type MapResult } from '../../../api/documents';
import { num } from '../../../utils/format';
import { fillTaxBaseAndRate, taxRateForRow } from '../../../utils/invoiceRecal';
import { WHT_CODE_RATE } from '../../../constants/fields';

/* =====================================================================
   useDocumentEditor — the provider-agnostic core of the document editor.

   Owns the working document + mapping result and every edit that is the same
   no matter where the document is ultimately posted (SAP or Zoho): header and
   line edits, the GL / Tax / WHT item tables, a manual match override, and the
   re-map call. Both the SAP and Zoho document flows build on this hook so the
   shared editing behaviour lives in exactly one place.

   NOT here (they belong to the provider flow or the page shell, and consume the
   returned state/handlers): document loading, re-OCR, chat, split, master-edit,
   and anything that talks to SAP or Zoho.
   ===================================================================== */
export function useDocumentEditor(user: string) {
  const { guard, showToast } = useAppState();

  const [doc, setDocState] = useState<DocModel | null>(null);
  // The SAP numbers (sapDocNos, deferredJvs) come only from GET /api/documents/:id. The mapping and
  // save endpoints answer with the document WITHOUT them, so every re-map used to wipe the Deferred
  // VAT JV numbers off the "Sent to SAP" box. They are carried over while it is the same document;
  // a response that does carry them (the reload after posting) still replaces them.
  const setDoc = useCallback((next: SetStateAction<DocModel | null>) => {
    setDocState((prev) => {
      const n = typeof next === 'function' ? (next as (p: DocModel | null) => DocModel | null)(prev) : next;
      if (!n || !prev || n.docId !== prev.docId) return n;
      return {
        ...n,
        supplierInvoiceCompanyCode: n.supplierInvoiceCompanyCode ?? prev.supplierInvoiceCompanyCode,
        sapDocNos: n.sapDocNos ?? prev.sapDocNos,
        deferredJvs: n.deferredJvs ?? prev.deferredJvs,
      };
    });
  }, []);
  const [map, setMap] = useState<MapResult | null>(null);
  const [failed, setFailed] = useState(false);
  // true = the document was edited after the last mapping run. The last result stays on screen
  // (it used to be wiped with setMap(null), which collapsed the Mapping cards and made the page
  // jump up on every keystroke / Add Row); the page shows a "re-run mapping" banner and blocks
  // Step 3 until runMap() succeeds again, so a stale result can never be sent.
  const [mapStale, setMapStale] = useState(false);
  useEffect(() => { if (!map) setMapStale(false); }, [map]);
  const manual = useRef<{ header: Record<string, string>; lines: Record<string, string> }>({
    header: {},
    lines: {},
  });

  const runMap = useCallback(
    async (silent: boolean, forDoc?: DocModel, opts?: { scroll?: boolean }) => {
      const d = forDoc || doc;
      if (!d) return;
      const res = await guard(() =>
        mapDocument(d.docId, {
          header: d.header,
          lines: d.lines,
          manual: manual.current,
          user,
        }),
      );
      if (res) {
        setDoc(current => current?.docId === res.document.docId ? {
          ...res.document,
          sapDocNos: res.document.sapDocNos ?? current.sapDocNos,
          sapInvoices: res.document.sapInvoices ?? current.sapInvoices,
        } : res.document);
        setMap(res);
        setMapStale(false);
        if (!silent) {
          showToast(
            res.pass
              ? 'Data matched and saved successfully'
              : 'Still incomplete: ' + res.errors.length + ' item(s) — please review and select data',
            res.pass ? 'success' : 'info',
          );
          if (opts?.scroll !== false) {
            document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' }); window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        }
      }
      return res;
    },
    [doc, guard, showToast, user],
  );

  // ---- editing handlers ----
  // fixMapLines keeps the last result's per-line rows aligned with doc.lines when a line is
  // removed (cards/tables index map.lines[i] by document line). An added line needs nothing: it has
  // no row yet and the cards/tables already show it as "Pending Mapping".
  const patchDoc = (fn: (d: DocModel) => DocModel, fixMapLines?: (lines: MapEntry[]) => MapEntry[]) => {
    setDoc((prev) => (prev ? fn(prev) : prev));
    if (fixMapLines) setMap((m) => (m ? { ...m, lines: fixMapLines(m.lines || []) } : m));
    setMapStale(true);
  };
  const editHeader = (k: string, v: string) =>
    patchDoc((d) => ({ ...d, header: { ...d.header, [k]: v } }));
  const editLine = (i: number, k: string, v: string) =>
    patchDoc((d) => {
      const lines = d.lines.slice();
      const l = { ...lines[i], [k]: v };
      if (k === 'qty' || k === 'price') l.amount = (num(l.qty) * num(l.price)).toFixed(2);
      lines[i] = l;
      return { ...d, lines };
    });
  const editLineExtra = (i: number, k: string, v: string) =>
    setDoc((d) => {
      if (!d) return d;
      const lines = d.lines.slice();
      lines[i] = { ...lines[i], extra: { ...(lines[i].extra || {}), [k]: v } };
      return { ...d, lines };
    });
  const addLine = () =>
    patchDoc((d) => ({
      ...d,
      lines: [
        ...d.lines,
        { itemNo: (d.lines.length + 1) * 10, extCode: '', desc: '', qty: 0, uom: 'EA', price: 0, amount: 0, materialCode: '' },
      ],
    }));
  const delLine = (i: number) =>
    patchDoc(
      (d) => ({ ...d, lines: d.lines.filter((_l, j) => j !== i) }),
      (lines) => lines.filter((_l, j) => j !== i),
    );

  const editGlItem = (i: number, k: string, v: string) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.glItems || []).slice();
      items[i] = { ...items[i], [k]: v };
      return { ...d, header: { ...d.header, glItems: items } };
    });
  // Rows added here are marked manual: the backend sends them as G/L Account Items as keyed
  // (Prepayment, Deferred input tax ...), next to the PO / delivery-cost lines it builds itself.
  const addGlItem = (preset?: Record<string, any>) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.glItems || []).slice();
      items.push({ glAccount: '', drCr: '', amount: 0, taxCode: '', assignment: '', itemText: '', costCenter: '', manual: true, ...(preset || {}) });
      return { ...d, header: { ...d.header, glItems: items } };
    });
  const delGlItem = (i: number) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.glItems || []).filter((_g: unknown, j: number) => j !== i);
      return { ...d, header: { ...d.header, glItems: items } };
    });

  const editTaxItem = (i: number, k: string, v: string) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.taxItems || []).slice();
      const previous = items[i];
      const row = { ...previous, [k]: v };
      if (d.module === 'AP') {
        if (k === 'baseAmount') row.baseAmountAuto = false;
        if (k === 'taxCode' && previous && taxRateForRow(previous) !== undefined && taxRateForRow(row) === undefined) {
          if (previous.baseAmountAuto === true) row.baseAmount = '';
          row.baseAmountAuto = false;
          row.taxRate = '';
        }
      }
      items[i] = d.module === 'AP' && (k === 'taxCode' || k === 'docCurrencyAmt') ? fillTaxBaseAndRate(row) : row;
      return { ...d, header: { ...d.header, taxItems: items } };
    });
  const addTaxItem = () =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.taxItems || []).slice();
      items.push({ drCr: 'S', docCurrencyAmt: 0, taxCode: '', validFrom: '', taxRate: '' });
      return { ...d, header: { ...d.header, taxItems: items } };
    });
  const delTaxItem = (i: number) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.taxItems || []).filter((_t: unknown, j: number) => j !== i);
      return { ...d, header: { ...d.header, taxItems: items } };
    });

  const editWhtItem = (i: number, k: string, v: string) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.whtItems || []).slice();
      const row = { ...items[i], [k]: v };
      // The W/Tax Code carries its own rate (01 = 1%, 04 = 2%, 05..10 = 3%), so picking a code
      // is enough to work the base back out of the amount that was withheld. Only done when the
      // user changes the code — the base stays typed-over-able afterwards.
      if (k === 'whtCode') {
        const rate = WHT_CODE_RATE[v];
        const amt = Number(row.amtFc) || 0;
        // WHT_CODE_RATE is a whole percent (3 = 3%), so divide by 100 before dividing the amount.
        if (rate && amt > 0) row.baseFc = Math.round((amt / (rate / 100)) * 100) / 100;
      }
      items[i] = row;
      return { ...d, header: { ...d.header, whtItems: items } };
    });
  const addWhtItem = () =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.whtItems || []).slice();
      items.push({ wtType: '', whtCode: '', recipientType: '', baseFc: Number(d.header.subTotal) || 0, amtFc: 0 });
      return { ...d, header: { ...d.header, whtItems: items } };
    });
  const delWhtItem = (i: number) =>
    setDoc((d) => {
      if (!d) return d;
      const items = (d.header.whtItems || []).filter((_w: unknown, j: number) => j !== i);
      return { ...d, header: { ...d.header, whtItems: items } };
    });

  // A line's manual material pick is keyed by its item number ("item:10"), not its row index, so
  // deleting a line above it can't move the pick onto another line (the backend reads both keys).
  const manualLineKey = (i: number, d: DocModel | null = doc) => {
    const itemNo = d?.lines?.[i]?.itemNo;
    return itemNo != null && String(itemNo) !== '' ? `item:${itemNo}` : String(i);
  };
  // `label` (optional): the name to show for a code that has no Master Mapping row -- an MGT
  // Material picked for this document only (the engine reads it as "label:<key>").
  const setManualLine = (i: number, v: string, label?: string) => {
    const key = manualLineKey(i);
    manual.current.lines[key] = v;
    if (label) manual.current.lines[`label:${key}`] = label;
    else delete manual.current.lines[`label:${key}`];
    runMap(true);
  };

  return {
    doc,
    setDoc,
    map,
    setMap,
    mapStale,
    failed,
    setFailed,
    manual,
    runMap,
    patchDoc,
    editHeader,
    editLine,
    editLineExtra,
    addLine,
    delLine,
    editGlItem,
    addGlItem,
    delGlItem,
    editTaxItem,
    addTaxItem,
    delTaxItem,
    editWhtItem,
    addWhtItem,
    delWhtItem,
    setManualLine,
    manualLineKey,
  };
}
