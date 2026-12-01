import type { ReactNode } from 'react';
import { fmtAmt, num } from '../../utils/format';
import { TAX_CODES } from '../../constants/fields';
import type { DocLine } from '../../api/documents';
import type { SapPurchaseOrderItem } from '../../api/sap';

/* The MIRO "Purchasing Document References" grid, column for column as S/4HANA shows it:
   Assigned · Invoice Item · Short Text · Purchasing Document/Item · Amount · Quantity ·
   Tax Code · Tax Date · Tax Rate.

   It replaces the general DETAIL table on the PO Reference tab, which showed our own mapping
   columns (Item (SAP), Unit → SAP, Status) — those belong to a document posted WITHOUT a purchase
   order. With a PO behind the invoice, SAP takes the items from the PO itself when the number is
   entered, so nothing here is "Not found": this grid is the preview of what SAP will assign. */

// SAP prints the rate next to the code; it follows from the code, so it is derived rather than
// stored. 7% codes, 10% codes, everything else 0 (exempt, zero-rated, or no tax at all).
function rateOf(code: string): number {
  const c = (code || '').trim().toUpperCase();
  if (/^[VDUN]1$/.test(c) || c === 'V4') return 7;
  if (/^[VDUN]2$/.test(c)) return 10;
  return 0;
}

// The PO item this line is assigned to. SAP's own number wins — it is the only one MIRO accepts,
// and it is numbered with gaps (10, 40, 50, 60 on PO 2230000020), so neither the number printed
// on the PO sheet nor the position in the list can stand in for it. Empty = not assigned yet.
export function assignedItemOf(line: DocLine): string {
  return String((line.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim();
}

// What the PURCHASE ORDER sheet printed in its own Item column, shown only as a hint while
// nothing is assigned — never sent to SAP.
function printedItemOf(line: DocLine): string {
  return String((line.extra as Record<string, unknown> | undefined)?.poItem ?? '').trim();
}

// A second line under a goods line is a note on it ("This price already includes 0.50USD
// discount"), not part of the short text SAP carries. 50 characters, like SAP's field.
function shortText(line: DocLine): string {
  return String(line.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
}

export default function PoReferenceTable({
  lines,
  poRef,
  taxDate,
  headerTaxCode,
  posted,
  onTaxCode,
  onAssignAll,
  hideAutoNotice,
  onAutoNumber,
  onUnassignAll,
  assigning,
  sapItemCount,
  sapItems,
  onAssignItem,
  onGrItem,
  matDoc,
  onDelLine,
  onCondType,
  showCondition,
  deliveryCostsOnly,
  poChoices,
  onLinePo,
}: {
  lines: DocLine[];
  poRef: string;
  taxDate: string;
  headerTaxCode: string;
  posted: boolean;
  /** Pull the purchase order from SAP and assign its items to these lines, as MIRO's "Assign all"
   *  does. Absent when the rows cannot be edited (the header's PO copy, or a posted document). */
  onAssignAll?: () => void;
  hideAutoNotice?: boolean;
  /** Fills unassigned lines with position x 10 (10, 20, 30 ...). A guess for a purchase order
      whose items have no gaps — see autoNumberPoItems in DocumentPage for why it is a button. */
  onAutoNumber?: () => void;
  onUnassignAll?: () => void;
  assigning?: boolean;
  /** How many items the last lookup returned, for the "n of m" line under the toolbar. */
  sapItemCount?: number;
  /** The purchase order's own items, once "Assign all" has read them. They fill the per-row
   *  dropdown so a line the automatic match did not recognise can still be tied to its PO item
   *  by hand — SAP numbers items with gaps (10, 40, 50, 60 on PO 2230000020), so the number
   *  cannot be typed from the paper document. */
  sapItems?: SapPurchaseOrderItem[];
  /** Set or clear one line's PO item. Absent = the grid cannot be edited. */
  onAssignItem?: (i: number, item: string) => void;
  /** The goods-receipt item each line settles, shown only when the document carries a material
   *  document (GR-based invoice verification). A material document numbers its items 1, 2, 3 …
   *  of its own, so these are NOT the PO's 10, 40, 50, 60 — they have to be read off the
   *  material document in SAP. Blank = the line's position is sent. */
  onGrItem?: (i: number, item: string) => void;
  /** The material document number, for the column heading. Empty = the column is hidden. */
  matDoc?: string;
  /** Drop a line the purchase order does not cover. A MIRO keyed against a PO can only bill
   *  items the PO holds, so a line with no counterpart there (the supplier shipped something
   *  that was never ordered, or the read picked up a note as a line) has to come off the
   *  invoice — or be added to the PO in SAP first. Absent = the grid cannot be edited. */
  onDelLine?: (i: number) => void;
  /** Absent when the rows come from the header's PO copy (header.poLines), which has nowhere to
   *  save an edit — the grid is then read-only, as it is for a posted document. */
  onTaxCode?: (i: number, code: string) => void;
  /** Writes the PO condition this charge settles (extra.deliveryCondType). A planned delivery
      cost is cleared by naming the condition it was accrued under, not by a G/L account. */
  onCondType?: (i: number, code: string) => void;
  /** Reference Document Category is "Planned delivery costs" (2) or "both" (3). */
  showCondition?: boolean;
  /** Category is "Planned delivery costs" (2) — costs only, no goods on this document.
   *
   *  Such an invoice is not assigned line by line: it settles the accrual by naming the PO's
   *  condition, and the purchase order holds no item that answers to "STORAGE CHARGE". So the
   *  assigned tick, the "n of m assigned" count and the goods-receipt item all go away, and
   *  "Assign all" is left to do the one thing that still matters here — read the purchase order
   *  for its currency, its rate and its conditions. */
  deliveryCostsOnly?: boolean;
  /** A shipping bundle for several purchase orders: the POs a row can belong to. Shows the PO
   *  column; each row's PO decides which PO's accrual its charge settles. */
  poChoices?: string[];
  /** Moves a row to another PO of the bundle (extra.poRef). Absent = read-only column. */
  onLinePo?: (i: number, po: string) => void;
}) {
  const total = lines.reduce((a, l) => a + num(l.amount), 0);
  const editable = !posted && !!onTaxCode;
  const assignedCount = lines.filter((l) => assignedItemOf(l).length > 0).length;
  /* A PO item can appear once per invoice document — SAP answers a second one with M8/321
     "Document contains same order item more than once" and takes nothing. Marked here rather
     than left for SAP to find. */
  const itemCounts = lines.reduce<Record<string, number>>((a, l) => {
    const it = assignedItemOf(l);
    if (it) a[it] = (a[it] ?? 0) + 1;
    return a;
  }, {});
  const isDupe = (l: DocLine) => (itemCounts[assignedItemOf(l)] ?? 0) > 1;
  /* The number was filled in by seedPoItems (position x 10), not read from SAP and not typed by
     anyone. Shown as "auto" rather than the assigned tick so a guessed number is never mistaken
     for a checked one — the whole class of bug behind M8/036 "PO item 00001 does not exist". */
  const isAuto = (l: DocLine) =>
    String((l.extra as Record<string, unknown> | undefined)?.sapPoItemAuto ?? '').trim().length > 0;
  const grItemOf = (l: DocLine) =>
    String((l.extra as Record<string, unknown> | undefined)?.sapGrItem ?? '').trim();
  const isGrAuto = (l: DocLine) =>
    String((l.extra as Record<string, unknown> | undefined)?.sapGrItemAuto ?? '').trim().length > 0;
  // The goods receipt belongs to the goods. A delivery cost clears its accrual through the PO's
  // condition and never names a material document line.
  const showGr = !!onGrItem && !posted && !!(matDoc ?? '').trim() && !deliveryCostsOnly;
  /* The condition types NTT DATA configured for MGT/GLC, from KUT-MM-PU-203 p.34. The PO
     carries one of these per charge and the invoice has to name the same one. */
  const CONDITIONS: [string, string][] = [
    ['ZFRE', 'Freight'],
    ['ZLH1', 'Local Handling'],
    ['ZED1', 'Excise Duty'],
    ['ZFE2', 'Fee'],
    ['ZINS', 'Insurance'],
    ['ZIM1', 'Import Tax'],
    ['ZOVS', 'Oversea Charge'],
    ['ZOTH', 'Other Charges'],
  ];
  // Once the PO has been read, only offer condition types SAP actually returned for it. Before
  // the lookup, keep the standard list available; the backend still validates against the PO.
  const poConditionTypes = new Set(
    (sapItems ?? []).flatMap((item) => item.conditions ?? []).map((condition) => condition.conditionType.trim().toUpperCase()),
  );
  // ...unless SAP returned none at all: that is a lookup that said nothing, not a PO without
  // conditions, and an empty list left the column with nothing but "— Select —".
  const conditionOptions = poConditionTypes.size > 0
    ? CONDITIONS.filter(([code]) => poConditionTypes.has(code))
    : CONDITIONS;
  const condOf = (l: DocLine) =>
    String((l.extra as Record<string, unknown> | undefined)?.deliveryCondType ?? '').trim();
  const showCond = !!showCondition && !!onCondType;
  const showPo = (poChoices?.length ?? 0) > 1;
  const linePo = (l: DocLine) =>
    /\d{10}/.exec(String((l.extra as Record<string, unknown> | undefined)?.poRef ?? ''))?.[0] ?? '';
  /* Several POs in view ("All"): the rows are grouped under one band per PO, in posting order,
     with that PO's row count and total, and rows that name no PO last — so each PO's charges can
     be checked against its own FORM total at a glance. */
  const grouped = showPo && new Set(lines.map(linePo)).size > 1;
  const colCount = (deliveryCostsOnly ? 0 : 2) + 2 + (showPo ? 1 : 0) + (showCond ? 1 : 0) + 5
    + (showGr ? 1 : 0) + (onDelLine ? 1 : 0);
  const renderBody = (row: (l: DocLine, i: number) => ReactNode): ReactNode[] => {
    if (!grouped) return lines.map(row);
    const indexed = lines.map((l, i) => ({ l, i }));
    return [...(poChoices ?? []), ''].flatMap((po) => {
      const rows = indexed.filter(({ l }) =>
        po ? linePo(l) === po : !(poChoices ?? []).includes(linePo(l)));
      if (!rows.length) return [];
      const sum = rows.reduce((a, { l }) => a + num(l.amount), 0);
      return [
        <tr key={`g-${po || 'none'}`}>
          <td
            colSpan={colCount}
            style={{
              background: po ? 'var(--bg-soft, #f3f6f9)' : 'rgba(192,0,0,.08)',
              fontWeight: 600,
              borderLeft: `4px solid ${po ? 'var(--primary, #0a6ed1)' : 'var(--danger, #c00000)'}`,
            }}
          >
            {po ? `PO ${po}` : 'ยังไม่ระบุ PO'}
            <span className="hint" style={{ fontWeight: 400, marginLeft: 10 }}>
              {rows.length} แถว · รวม {fmtAmt(sum)}
            </span>
          </td>
        </tr>,
        ...rows.map(({ l, i }) => row(l, i)),
      ];
    });
  };

  return (
    <>
      {onAssignAll && (
        <div
          className="row"
          style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 12 }}
        >
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <button className="btn sm" onClick={onAssignAll} disabled={assigning || !poRef}>
              <i className="fa-solid fa-link" /> {assigning ? 'Reading PO…' : 'Assign all'}
            </button>
            {onAutoNumber && !deliveryCostsOnly && (
              <button
                className="btn sm ghost"
                onClick={onAutoNumber}
                disabled={assigning || !poRef || assignedCount === lines.length}
                title="เติมเลขรายการที่ยังว่างเป็น 10, 20, 30 ... ตามลำดับบรรทัด — เป็นการเดา ต้องตรวจกับ PO ใน SAP ก่อนส่ง"
              >
                <i className="fa-solid fa-wand-magic-sparkles" /> เติมเลข 10, 20, 30…
              </button>
            )}
            <button
              className="btn sm ghost"
              onClick={onUnassignAll}
              disabled={assigning || assignedCount === 0}
            >
              Unassign all
            </button>
          </div>
          <span className="hint">
            {!poRef
              ? 'Enter the purchase order number first'
              : deliveryCostsOnly
                ? `อ่านใบสั่งซื้อเพื่อเอาสกุลเงิน อัตราแลกเปลี่ยน และ condition${
                    sapItemCount ? ` · PO มี ${sapItemCount} รายการ` : ''
                  }`
                : `${assignedCount} of ${lines.length} assigned${
                    sapItemCount ? ` · ${sapItemCount} items on the PO` : ''
                  }`}
          </span>
        </div>
      )}
    {!hideAutoNotice && lines.some(isAuto) && (
      <div
        className="card"
        style={{ padding: '8px 12px', marginBottom: 10, borderLeft: '3px solid var(--warn, #e08900)' }}
      >
        <span className="hint">
          ⚠️ บรรทัดที่ขึ้น <b>auto</b> คือเลขที่เติมตามลำดับบรรทัด (10, 20, 30…) <b>ยังไม่ได้ตรวจกับ PO</b>
          {' '}— ใบแจ้งหนี้ที่เรียกเก็บแค่บางรายการ หรือ PO ที่เลขกระโดด จะผิดเกือบทุกบรรทัด
          {' '}กด “วางตาราง PO” เพื่อให้จับคู่จากของจริงก่อนส่ง
        </span>
      </div>
    )}
    <div className="tw">
      <table>
        <thead>
          <tr>
            {/* Both columns are about goods. A delivery cost is settled by naming the PO's
                condition, not by pointing at a PO item — the purchase order holds nothing that
                answers to "STORAGE CHARGE", so every row read "Not assigned" for work that does
                not exist on this kind of document. */}
            {!deliveryCostsOnly && <th style={{ width: 80 }}>Assigned</th>}
            <th style={{ width: 100 }}>Invoice Item</th>
            <th>Short Text</th>
            {showPo && <th style={{ minWidth: 140 }}>PO</th>}
            {!deliveryCostsOnly && <th style={{ minWidth: 190 }}>Purchasing Document/Item</th>}
            {showCond && <th style={{ minWidth: 170 }}>Condition</th>}
            <th style={{ textAlign: 'right', minWidth: 110 }}>Amount</th>
            <th style={{ textAlign: 'right', minWidth: 110 }}>Quantity</th>
            <th style={{ minWidth: 150 }}>Tax Code</th>
            <th style={{ minWidth: 110 }}>Tax Date</th>
            <th style={{ textAlign: 'right', width: 90 }}>Tax Rate</th>
            {showGr && <th style={{ minWidth: 110 }}>GR Item</th>}
            {onDelLine && <th style={{ width: 44 }} />}
          </tr>
        </thead>
        <tbody>
          {lines.length ? (
            renderBody((l, i) => {
              const code = String(
                (l.extra as Record<string, unknown> | undefined)?.taxCode ?? headerTaxCode ?? '',
              ).trim();
              return (
                <tr key={i}>
                  {!deliveryCostsOnly && (
                  <td>
                    {isDupe(l) ? (
                      <span className="badge b-fail" title="PO item นี้ถูกใช้ซ้ำในเอกสารเดียวกัน">
                        ซ้ำ
                      </span>
                    ) : assignedItemOf(l) && isAuto(l) ? (
                      <span
                        className="badge b-warn"
                        title="เติมให้อัตโนมัติจากลำดับบรรทัด (×10) ยังไม่ได้ตรวจกับ PO ใน SAP — ถ้า PO มีเลขกระโดด เลขนี้จะผิด"
                      >
                        auto
                      </span>
                    ) : assignedItemOf(l) ? (
                      <i className="fa-solid fa-check" aria-label="Assigned" />
                    ) : (
                      <span className="badge b-warn">Not assigned</span>
                    )}
                  </td>
                  )}
                  <td>{(i + 1) * 10}</td>
                  <td>{shortText(l)}</td>
                  {showPo && (
                    <td>
                      {onLinePo && !posted ? (
                        <select
                          value={linePo(l)}
                          onChange={(e) => onLinePo(i, e.target.value)}
                          style={{ minWidth: 130, ...(linePo(l) ? {} : { borderColor: 'var(--danger, #c00000)' }) }}
                        >
                          <option value="">— เลือก PO —</option>
                          {poChoices!.map((po) => (
                            <option key={po} value={po}>{po}</option>
                          ))}
                        </select>
                      ) : (
                        linePo(l) || <span className="badge b-fail">ไม่ระบุ</span>
                      )}
                    </td>
                  )}
                  {!deliveryCostsOnly && (
                  <td>
                    {!poRef ? (
                      <span className="hint">—</span>
                    ) : onAssignItem && !posted && (sapItems?.length ?? 0) > 0 ? (
                      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                        <span className="hint">{poRef} /</span>
                        <select
                          value={assignedItemOf(l)}
                          onChange={(e) => onAssignItem(i, e.target.value)}
                          style={{ minWidth: 120 }}
                        >
                          <option value="">— not assigned —</option>
                          {(sapItems ?? []).map((it) => (
                            <option key={it.item} value={it.item}>
                              {it.item} · {(it.material || it.text).slice(0, 28)}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : onAssignItem && !posted ? (
                      // No item list yet — the lookup has not run, or SAP refused it (the
                      // communication arrangement for API_PURCHASEORDER_PROCESS_SRV answers 403
                      // "no start authorization"). The number can still be typed from the PO
                      // screen in SAP: it is 10, 40, 50, 60 there, never 1, 2, 3.
                      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                        <span className="hint">{poRef} /</span>
                        <input
                          value={assignedItemOf(l)}
                          onChange={(e) => onAssignItem(i, e.target.value.replace(/\D/g, ''))}
                          // Must not read as a filled-in value. A bare "10" here looked exactly
                          // like an assigned number, and a table sitting at 0 of 11 assigned
                          // looked complete. The printed PO sheet's own 1, 2, 3 is not shown
                          // either: typing it is what SAP answers with "PO item 00001 does not
                          // exist".
                          placeholder={`เช่น ${(i + 1) * 10}`}
                          inputMode="numeric"
                          style={{ width: 80 }}
                        />
                      </div>
                    ) : assignedItemOf(l) ? (
                      `${poRef} / ${assignedItemOf(l)}`
                    ) : (
                      <span className="hint">
                        {poRef} / ?{printedItemOf(l) ? ` (PO sheet: ${printedItemOf(l)})` : ''}
                      </span>
                    )}
                  </td>
                  )}
                  {showCond && (
                    <td>
                      {posted ? (
                        condOf(l) || <span className="hint">—</span>
                      ) : (
                        <select
                          value={condOf(l)}
                          onChange={(e) => onCondType!(i, e.target.value)}
                          style={{ minWidth: 160 }}
                        >
                          <option value="">— Select —</option>
                          {condOf(l) && !conditionOptions.some(([c]) => c === condOf(l)) && (
                            <option value={condOf(l)} disabled>
                              {condOf(l)} · not found on this PO
                            </option>
                          )}
                          {conditionOptions.map(([c, label]) => (
                            <option key={c} value={c}>
                              {c} · {label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  )}
                  <td style={{ textAlign: 'right' }}>{fmtAmt(l.amount)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {num(l.qty).toLocaleString('en-US')} {String(l.uom ?? '')}
                  </td>
                  <td>
                    {editable ? (
                      <select value={code} onChange={(e) => onTaxCode!(i, e.target.value)}>
                        <option value="">— Select —</option>
                        {TAX_CODES.map(([c, label]) => (
                          <option key={c} value={c}>{label}</option>
                        ))}
                      </select>
                    ) : (
                      code || <span className="hint">—</span>
                    )}
                  </td>
                  <td>{taxDate || <span className="hint">—</span>}</td>
                  <td style={{ textAlign: 'right' }}>{rateOf(code)}%</td>
                  {showGr && (
                    <td>
                      <input
                        value={grItemOf(l)}
                        onChange={(e) => onGrItem!(i, e.target.value.replace(/\D/g, ''))}
                        // "เช่น 1", never a bare "1": a grey number in an empty box reads as a
                        // value that is already there, which is how eleven empty boxes passed for
                        // filled ones.
                        placeholder={`เช่น ${i + 1}`}
                        inputMode="numeric"
                        style={{
                          width: 80,
                          ...(isGrAuto(l) ? { borderColor: 'var(--warn, #e08900)' } : {}),
                        }}
                        title={
                          isGrAuto(l)
                            ? `เติมให้อัตโนมัติตามลำดับบรรทัด ยังไม่ได้ตรวจกับใบรับของ ${matDoc} — ถ้าลำดับไม่ตรง SAP จะฟ้อง M8/429`
                            : `รายการที่เท่าไรในใบรับของ ${matDoc}`
                        }
                      />
                    </td>
                  )}
                  {onDelLine && (
                    <td style={{ textAlign: 'center' }}>
                      <button
                        className="btn sm ghost"
                        onClick={() => onDelLine(i)}
                        title="เอาบรรทัดนี้ออกจากใบแจ้งหนี้ (ไม่มีใน PO)"
                        aria-label="Remove line"
                      >
                        <i className="fa-solid fa-trash" />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan={(onDelLine ? 10 : 9) + (showGr ? 1 : 0) + (showPo ? 1 : 0)} className="hint" style={{ textAlign: 'center' }}>
                No data found. Enter a reference document, for example a purchase order.
              </td>
            </tr>
          )}
        </tbody>
        {lines.length > 0 && (
          <tfoot>
            <tr>
              {/* As many cells as there are columns before Amount: Assigned and Purchasing
                  Document/Item only on goods, Condition only when shown — a fixed 4 put the total
                  under Quantity on a delivery-cost document. */}
              <td colSpan={(deliveryCostsOnly ? 2 : 4) + (showCond ? 1 : 0) + (showPo ? 1 : 0)} style={{ textAlign: 'right' }}><b>Total</b></td>
              <td style={{ textAlign: 'right' }}><b>{fmtAmt(total)}</b></td>
              <td colSpan={(onDelLine ? 5 : 4) + (showGr ? 1 : 0)} />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
    </>
  );
}
