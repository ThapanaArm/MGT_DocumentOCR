import { useEffect, useState } from 'react';
import { getPayload } from '../../api/documents';
import type { DocLine } from '../../api/documents';
import { fmtAmt } from '../../utils/format';

/* MGT (AP, 2026-11-16): what each SAP document of this bundle will carry, one TAB per document —
   a shipping bundle becomes one document per supplier invoice (PRD 5100000595 FLS Freight
   LOG101185LCH, 5100000596 FLS Local Handling LOG101202LCH, 5100000597 Felix Insurance with the PO
   as Reference). Built from the screen straight away; "ตรวจกับ SAP" swaps in the exact documents
   the send would make (amounts at the PO estimate, the TEST "-T" suffix), read from the payload. */

export interface SapDocTab {
  key: string;
  vendor: string;
  costs: string[];
  amount: number | string;
  currency?: string;
  reference: string;
  vendorAssignment: string;
  lineAssignment: string;
  text: string;
  note?: string;
  /** Positions in doc.lines of the rows this document is made of (screen tabs only). */
  lineIdx?: number[];
  /** The Reference was typed by hand (extra.sapRef). */
  manualRef?: boolean;
}

type Payload = Record<string, any>;
const listOf = (v: unknown): Payload[] =>
  Array.isArray(v) ? (v as Payload[]) : Array.isArray((v as any)?.results) ? (v as any).results : [];

export const SAP_DELIVERY_COST_LABELS: Record<string, string> = {
  ZFRE: 'Freight', ZLH1: 'Local Handling', ZINS: 'Insurance', ZFE2: 'Fee', ZIM1: 'Import Tax', ZOVS: 'Overseas',
  ZED1: 'Excise Duty', ZOTH: 'Other',
};

/** The documents as the screen sees them: cost lines grouped by supplier and supplier invoice. */
export function screenTabs(args: {
  lines: DocLine[];
  mainVendor: string;
  po: string;
  invoiceNo: string;
  text: string;
}): SapDocTab[] {
  const { lines, mainVendor, po, invoiceNo, text } = args;
  const groups = new Map<string, { vendor: string; inv: string; manual: string; costs: string[]; amount: number; idx: number[] }>();
  lines.forEach((l, li) => {
    const ext = String(l.extCode ?? '').trim().toUpperCase();
    if (['VAT', 'WHT'].includes(ext) || /^\s*(VAT|WITHHOLDING)/i.test(String(l.desc ?? ''))) return;
    const amount = Number(l.amount) || 0;
    if (!amount) return;
    const x = (l.extra ?? {}) as Record<string, any>;
    const vendor = String(x.vendorCode ?? '').trim() || mainVendor;
    // One document per supplier invoice, and per row of the form when no invoice is named —
    // FREIGHT and LOCAL HANDLING are never one document (same rule as the backend).
    const inv = String(x.invoiceNo ?? '').trim();
    // Customs / insurance rows take the PO as Reference: one document per supplier, never one per
    // receipt (same rule as the backend's DocsPerInvoice, AP 2026-11-18).
    const byPoRow = /INSURANCE|ประกัน|IMPORT|DUTY|CUSTOMS|FEE|ภาษี|อากร|ศุลกากร|ค่าธรรมเนียม/i.test(String(l.desc ?? ''))
      || ['ZINS', 'ZIM1', 'ZFE2'].includes(String(x.deliveryCondType ?? '').trim().toUpperCase());
    const key = `${vendor}|${byPoRow ? 'PO' : inv ? 'INV:' + inv.toUpperCase() : 'ROW:' + String(l.desc ?? '').trim().toUpperCase()}`;
    const g = groups.get(key) ?? { vendor, inv, manual: '', costs: [], amount: 0, idx: [] };
    g.costs.push(String(l.desc ?? '').trim());
    g.amount = Math.round((g.amount + amount) * 100) / 100;
    g.idx.push(li);
    if (!g.manual) g.manual = String(x.sapRef ?? '').trim();
    groups.set(key, g);
  });
  return [...groups.values()].map((g, i) => {
    const insurance = g.costs.length > 0 && g.costs.every((c) => /INSURANCE|ประกัน/i.test(c));
    // The customs document takes the PO too (PRD 5100000747: Reference / Assignment 2130000720).
    const customs = g.costs.length > 0
      && g.costs.every((c) => /IMPORT|DUTY|CUSTOMS|FEE|ภาษี|อากร|ศุลกากร|ค่าธรรมเนียม/i.test(c));
    const byPo = insurance || customs;
    // The supplier invoice the lines name (LOG101185LCH) — not the receipt / tax invoice number
    // (RE2512206) the header carries; that one is only shown when no line names an invoice.
    // A Reference typed in this tab (extra.sapRef on its rows) wins, as it does in the backend.
    const reference = g.manual || (byPo ? po : g.inv || invoiceNo || po);
    return {
      key: `s${i}`,
      vendor: g.vendor,
      costs: g.costs,
      amount: g.amount,
      reference,
      vendorAssignment: byPo ? po : reference,
      lineAssignment: po,
      text,
      lineIdx: g.idx,
      manualRef: !!g.manual,
      note: g.manual ? 'Reference แก้เอง — ลบให้ว่างเพื่อกลับไปใช้ค่าที่ระบบหาให้'
        : insurance ? 'ใบประกัน: Reference / Assignment = เลข PO'
        : customs ? 'ใบกรมศุลฯ: Reference / Assignment = เลข PO, VAT นำเข้าเป็นบรรทัด Input tax'
        : !g.inv ? 'ยังไม่มีเลขใบแจ้งหนี้ของรายการ (คอลัมน์ Supplier Inv. No. ในตาราง DETAIL) — Reference นี้เป็นเลขของเอกสาร' : undefined,
    };
  });
}

function payloadTabs(docs: Payload[]): SapDocTab[] {
  return docs.map((p, i) => {
    const po = listOf(p.to_SuplrInvcItemPurOrdRef);
    const gl = listOf(p.to_SupplierInvoiceItemGLAcct);
    const conds = [...new Set(po.map((x) => String(x.SuplrInvcDeliveryCostCndnType ?? '').trim()).filter(Boolean))];
    const lineAsg = String(po[0]?.AssignmentReference ?? gl[0]?.AssignmentReference ?? p._lineAssignment ?? '');
    const estimates = po.map((x) => String(x._mgtEstimate ?? '')).filter(Boolean);
    return {
      key: `p${i}`,
      vendor: String(p.InvoicingParty ?? ''),
      costs: conds.length ? conds.map((c) => SAP_DELIVERY_COST_LABELS[c] ?? c) : po.length ? ['Goods'] : [],
      amount: p.InvoiceGrossAmount,
      currency: String(p.DocumentCurrency ?? ''),
      reference: String(p.SupplierInvoiceIDByInvcgParty ?? ''),
      vendorAssignment: String(p.AssignmentReference ?? ''),
      lineAssignment: lineAsg,
      text: String(p.SupplierPostingLineItemText ?? p.DocumentHeaderText ?? ''),
      note: estimates.length ? `ยอดตามประมาณการใน PO: ${estimates.join(', ')}` : undefined,
    };
  });
}

export default function SapDocTabs({ docId, fromScreen, onReference, notReady, onActiveVendor }: {
  docId: number;
  fromScreen: SapDocTab[];
  /** Writes a typed Reference onto the rows of one document (extra.sapRef); '' clears it. */
  onReference?: (lineIdx: number[], value: string) => void;
  /** Why "ตรวจกับ SAP" cannot run yet (e.g. Step 2 not done) — the button is disabled and this is shown. */
  notReady?: string;
  /** The supplier of the tab being looked at (the screen's code), so G/L Account Items follow it. */
  onActiveVendor?: (vendor: string) => void;
}) {
  const [fromSap, setFromSap] = useState<SapDocTab[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState('');
  const [active, setActive] = useState(0);
  // What the Reference box shows while it is being typed in: emptying it clears the hand-typed
  // Reference, and without this the box would jump straight back to the derived one mid-edit.
  const [refDraft, setRefDraft] = useState<string | null>(null);
  const tabs = fromSap ?? fromScreen;
  const cur = tabs[Math.min(active, Math.max(tabs.length - 1, 0))];
  // Two documents of one supplier with the same Reference: SAP refuses the second (M8/804), and
  // it means the rows have no supplier invoice number yet (AP, 2026-11-16).
  // The TEST tag is dropped but its part letter kept: "-T843" and "-T843B" are two References.
  const refKey = (t: SapDocTab) => `${t.vendor}|${t.reference.replace(/-T\d+(?=[A-Z]?$)/, '').toUpperCase()}`;
  const dupKeys = new Set(tabs.map(refKey).filter((k, i, a) => a.indexOf(k) !== i));

  const check = async () => {
    setLoading(true);
    setFailed('');
    try {
      const r = (await getPayload(docId)) as { payload: Payload | Payload[]; errors?: unknown };
      const docs = Array.isArray(r.payload) ? r.payload : r.payload ? [r.payload] : [];
      setFromSap(payloadTabs(docs));
      setErrors(Array.isArray(r.errors) ? (r.errors as unknown[]).map(String) : []);
      setActive(0);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  // The screen tab a shown tab stands for: itself, or — after "ตรวจกับ SAP" — the screen tab at the
  // same position when the two lists line up (same count). The supplier is not compared: the
  // payload carries the TEST code the vendor map sends (4000021) and the screen the document's own
  // (4000675), so the two never matched and the box stayed read-only (#843). Both lists follow the
  // order of the rows; a list SAP split further (one document per tax code) does not line up and
  // the edit is made on the screen's tabs instead.
  const screenFor = (i: number): SapDocTab | undefined => {
    if (!fromSap) return fromScreen[i];
    return fromScreen.length === fromSap.length ? fromScreen[i] : undefined;
  };
  const curIdx = Math.min(active, Math.max(tabs.length - 1, 0));
  const editable = !!onReference && !!screenFor(curIdx)?.lineIdx?.length;
  const setReference = (value: string) => {
    const target = screenFor(curIdx);
    if (!onReference || !target?.lineIdx?.length) return;
    onReference(target.lineIdx, value);
    // Back to the screen's values, which now carry the edit; "ตรวจกับ SAP" shows SAP's again.
    if (fromSap) setFromSap(null);
  };
  // G/L Account Items follow the tab: switching to the insurer's document shows (and adds) its rows.
  const activeVendor = (screenFor(curIdx) ?? tabs[curIdx])?.vendor ?? '';
  useEffect(() => { onActiveVendor?.(activeVendor); }, [activeVendor]); // eslint-disable-line react-hooks/exhaustive-deps

  // TEST adds "-T{docId}" when it sends; the box edits the Reference itself.
  const refShown = (t: SapDocTab) => (fromSap ? t.reference.replace(/-T\d+[A-Z]?$/, '') : t.reference);

  const box = (label: string, value: string) => (
    <div className="f" key={label}>
      <label>{label}</label>
      <input type="text" value={value} readOnly style={{ background: 'var(--bg-subtle, #f5f5f5)' }} />
    </div>
  );

  return (
    <div style={{ marginTop: 12 }}>
      <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="hint">
          เอกสารที่จะสร้างใน SAP ({tabs.length} ใบ){fromSap ? ' — จาก SAP' : ' — จากหน้าจอ'}
        </span>
        <button className="btn sm" onClick={check} disabled={loading || !!notReady} type="button"
          title={notReady || 'สร้างเอกสารแบบที่จะส่งเข้า SAP จริง แล้วแสดงให้ตรวจก่อนส่ง'}>
          <i className="fa-solid fa-magnifying-glass" /> {loading ? 'กำลังตรวจ…' : 'ตรวจกับ SAP'}
        </button>
        {notReady && <span className="hint" style={{ color: 'var(--warn, #b26a00)' }}><i className="fa-solid fa-circle-info" /> {notReady}</span>}
        {fromSap && (
          <button className="btn sm" type="button" onClick={() => { setFromSap(null); setActive(0); }}>
            กลับไปค่าจากหน้าจอ
          </button>
        )}
      </div>
      {failed && <div className="hint" style={{ color: 'var(--danger, #c00000)' }}>ตรวจไม่ได้: {failed}</div>}
      {tabs.length > 0 && (
        <>
          <div className="row" style={{ gap: 4, marginTop: 8, borderBottom: '1px solid var(--line, #e5e5e5)', flexWrap: 'wrap' }}>
            {tabs.map((t, i) => (
              <button
                key={t.key}
                type="button"
                className="btn sm"
                onClick={() => { setActive(i); setRefDraft(null); }}
                style={{
                  borderRadius: '8px 8px 0 0',
                  borderBottom: i === active ? '2px solid var(--brand)' : '2px solid transparent',
                  fontWeight: i === active ? 600 : 400,
                }}
                title={t.costs.join(', ')}
              >
                {i + 1}. {t.vendor || '—'} · {t.costs.join(' + ') || '—'}{dupKeys.has(refKey(t)) ? ' ⚠' : ''}
              </button>
            ))}
          </div>
          {cur && (
            <div className="grid" style={{ marginTop: 8 }}>
              {box('ผู้ขาย', cur.vendor)}
              {box('ยอด', `${fmtAmt(cur.amount)}${cur.currency ? ' ' + cur.currency : ''}`)}
              {editable ? (
                <div className="f" key="ref">
                  <label>Reference → SAP (แก้ได้)</label>
                  <input
                    type="text"
                    maxLength={16}
                    value={refDraft ?? refShown(cur)}
                    onFocus={() => setRefDraft(refShown(cur))}
                    onBlur={() => setRefDraft(null)}
                    onChange={(e) => {
                      setRefDraft(e.target.value);
                      setReference(e.target.value.trim());
                    }}
                    style={cur.manualRef ? { borderColor: 'var(--warn, #c08000)' } : undefined}
                  />
                </div>
              ) : (
                <div className="f" key="ref">
                  <label>Reference → SAP</label>
                  <input type="text" value={cur.reference} readOnly style={{ background: 'var(--bg-subtle, #f5f5f5)' }} />
                  {fromSap && onReference && (
                    <span className="hint">แก้ได้ที่ค่าจากหน้าจอ — กด "กลับไปค่าจากหน้าจอ"</span>
                  )}
                </div>
              )}
              {box('Assignment — บรรทัดผู้ขาย', cur.vendorAssignment)}
              {box('Assignment — บรรทัดค่าใช้จ่าย', cur.lineAssignment)}
              {box('Text — ทุกบรรทัด', cur.text)}
            </div>
          )}
          {cur?.note && <div className="hint" style={{ marginTop: 4 }}>{cur.note}</div>}
          {cur && dupKeys.has(refKey(cur)) && (
            <div className="hint" style={{ marginTop: 4, color: 'var(--danger, #c00000)' }}>
              Reference ซ้ำกับอีกใบของผู้ขายเดียวกัน — กรอกเลขใบแจ้งหนี้ของแต่ละแถวในคอลัมน์ Supplier Inv. No. (ตาราง DETAIL)
              เช่น Freight = LOG101185LCH, Local Handling = LOG101202LCH แล้วกด Save และตรวจอีกครั้ง
            </div>
          )}
        </>
      )}
      {fromSap && errors.length > 0 && (
        <ul className="hint" style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--danger, #c00000)' }}>
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
    </div>
  );
}
