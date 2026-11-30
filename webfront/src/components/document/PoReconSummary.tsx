import type { PoReconSummary as PoReconData } from '../../api/documents';
import { intFmt } from '../../utils/format';

/* PO reconciliation summary — at the top of an AP document.

   After an AP invoice is posted the page snapshots the purchase order against SAP: one shipping row
   per delivery-cost condition per PO item (ocr.ShippingReconciliation). The count used to flash by in
   a toast ("51 shipping row(s)"); this keeps it on the page as one tile per condition with the SAP
   supplier invoice it sits on and that invoice's status:
       Local 5105604931 [Parked]  ·  Fee 5105604900 [Posted]  ·  Excise Duty 5105604900 [Posted]
   Shipping invoices go to SAP PARKED and AP posts them there, so the status is what tells the user
   which invoice is still waiting for them. Only rows SAP holds an invoice for are listed. */

// Local and Fee first — the two the shipping agent bills — then the rest in a fixed order.
const ORDER = ['ZLH1', 'ZFE2', 'ZED1', 'ZIM1', 'ZINS', 'ZOVS', 'ZFRE', 'ZOTH'];
const rank = (c: string) => {
  const i = ORDER.indexOf(c.toUpperCase());
  return i < 0 ? ORDER.length : i;
};
// The short names the team uses; anything else falls back to SAP's own condition name.
const SHORT: Record<string, string> = { ZLH1: 'Local', ZFE2: 'Fee', ZED1: 'Excise Duty' };

const ok = { color: 'var(--ok, #1f9d55)' } as const;
const warn = { color: 'var(--warn, #b7791f)' } as const;
// Translucent greys read on both the light and the dark theme.
const tile = {
  border: '1px solid var(--border, rgba(128,128,128,.3))',
  background: 'rgba(128,128,128,.07)',
  borderRadius: 10,
  padding: '12px 16px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 4,
} as const;
const chip = {
  display: 'inline-block',
  fontSize: 12,
  fontWeight: 700,
  borderRadius: 999,
  padding: '2px 10px',
} as const;

const bad = { color: 'var(--danger, #e5484d)' } as const;

/** SAP's SupplierInvoiceStatus: "A" = Parked (waiting for AP), "5" = Posted, "2" = deleted draft. The live
 *  read also sends "DELETED" (no longer in SAP) and "REVERSED" (cancelled after posting). Anything else is
 *  shown as SAP sent it. */
export function statusOf(code: string | null): { text: string; parked: boolean; gone: boolean; style: React.CSSProperties } {
  const c = (code ?? '').trim().toUpperCase();
  if (c === 'A') {
    return { text: 'Parked — Post in SAP', parked: true, gone: false, style: { ...chip, ...warn, background: 'rgba(183,121,31,.16)' } };
  }
  if (c === '5') {
    return { text: 'Posted', parked: false, gone: false, style: { ...chip, ...ok, background: 'rgba(31,157,85,.15)' } };
  }
  if (c === '2' || c === 'DELETED') {
    return { text: 'Deleted in SAP — Reopen and send again', parked: false, gone: true, style: { ...chip, ...bad, background: 'rgba(229,72,77,.14)' } };
  }
  if (c === 'REVERSED') {
    return { text: 'Cancelled in SAP — Reopen and send again', parked: false, gone: true, style: { ...chip, ...bad, background: 'rgba(229,72,77,.14)' } };
  }
  return { text: c ? `Status ${c}` : 'Status unknown', parked: false, gone: false, style: { ...chip, background: 'rgba(128,128,128,.18)' } };
}

/** The Parked / Posted tag for one SAP supplier invoice, shared with the "Sent to SAP" box. */
export function InvoiceStatusChip({ code }: { code: string | null }) {
  const st = statusOf(code);
  return <span style={st.style}>{st.text}</span>;
}

interface Props {
  po: string;
  data: PoReconData | null;
  loading: boolean;
  error: string;
  /** A posted document shows the card even before any snapshot exists (then it says so). */
  posted: boolean;
  /** Reads the card again (SAP is asked for each invoice's status while it loads). */
  onRefresh: () => void;
}

export default function PoReconSummary({ po, data, loading, error, posted, onRefresh }: Props) {
  // Rows without an SAP invoice number are left out (the endpoint already drops them).
  const shipping = (data?.shipping ?? [])
    .filter((r) => r.supplierInvoice)
    .sort(
      (a, b) =>
        rank(a.conditionType) - rank(b.conditionType)
        || a.conditionType.localeCompare(b.conditionType)
        || (a.supplierInvoice ?? '').localeCompare(b.supplierInvoice ?? ''),
    );
  // Rows still standing in SAP vs rows whose invoice was deleted / cancelled there since the snapshot.
  const rows = shipping.reduce((s, r) => s + (statusOf(r.supplierInvoiceStatus).gone ? 0 : r.rowCount), 0);
  const goneRows = shipping.reduce((s, r) => s + (statusOf(r.supplierInvoiceStatus).gone ? r.rowCount : 0), 0);
  const parkedInvoices = [...new Set(shipping.filter((r) => statusOf(r.supplierInvoiceStatus).parked).map((r) => r.supplierInvoice))];
  const goneInvoices = [...new Set(shipping.filter((r) => statusOf(r.supplierInvoiceStatus).gone).map((r) => r.supplierInvoice))];

  // Nothing saved yet and nothing to say: stay out of the way on a draft.
  if (rows + goneRows === 0 && !error && !loading && !posted) return null;

  return (
    <div className="card">
      <div className="card-h">
        <h2>PO {po} — Shipping in SAP</h2>
        <div className="sp" />
        {rows + goneRows > 0 && (
          <span
            style={{
              ...(goneInvoices.length > 0 ? bad : parkedInvoices.length > 0 ? warn : ok),
              fontWeight: 600,
              fontSize: 15,
            }}
          >
            <i className={`fa-solid ${parkedInvoices.length + goneInvoices.length > 0 ? 'fa-triangle-exclamation' : 'fa-circle-check'}`} />{' '}
            <b style={{ fontSize: 24, lineHeight: 1 }}>{intFmt(rows)}</b> rows in SAP
            {goneRows > 0 && <> · {intFmt(goneRows)} deleted</>}
          </span>
        )}
        <button className="btn" style={{ marginLeft: 12 }} onClick={onRefresh} disabled={loading}>
          <i className="fa-solid fa-rotate" /> {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>
      <div className="card-b">
        {goneInvoices.length > 0 && (
          <p style={{ margin: '0 0 12px', fontWeight: 600, ...bad }}>
            <i className="fa-solid fa-trash-can" /> Deleted in SAP — send again:{' '}
            {goneInvoices.map((n, i) => (
              <span key={n}>{i > 0 && ', '}<code>{n}</code></span>
            ))}
          </p>
        )}
        {parkedInvoices.length > 0 && (
          <p style={{ margin: '0 0 12px', fontWeight: 600, ...warn }}>
            <i className="fa-solid fa-hand-point-right" /> Parked in SAP — open and Post:{' '}
            {parkedInvoices.map((n, i) => (
              <span key={n}>{i > 0 && ', '}<code>{n}</code></span>
            ))}
          </p>
        )}
        {rows + goneRows > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
            {shipping.map((r, i) => {
              const st = statusOf(r.supplierInvoiceStatus);
              return (
                <div key={`${r.conditionType}-${r.supplierInvoice ?? ''}-${i}`} style={tile}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {SHORT[r.conditionType.toUpperCase()] ?? (r.conditionName || r.conditionType)}
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'ui-monospace, Consolas, monospace' }}>
                    {r.supplierInvoice}
                  </div>
                  <span style={st.style}>{st.text}</span>
                  <div className="hint">{intFmt(r.rowCount)} rows</div>
                </div>
              );
            })}
          </div>
        )}
        {loading && !data && <p className="hint" style={{ margin: 0 }}>Loading…</p>}
        {error && <p className="hint" style={{ margin: 0 }}>{error}</p>}
        {!loading && !error && rows + goneRows === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            No shipping invoice in SAP yet — this fills in after the invoice is sent to SAP.
          </p>
        )}
      </div>
    </div>
  );
}
