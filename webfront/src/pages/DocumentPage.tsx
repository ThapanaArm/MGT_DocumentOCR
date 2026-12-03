import { useEffect, useRef, useState } from 'react';
import { useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { useAppState } from '../state/AppState';
import CategoryOptions from '../components/CategoryOptions';
import { useMeta } from '../state/MetaContext';
import type { Me } from '../api/me';
import {
  chatFix,
  getChat,
  getDocument,
  getPayload,
  previewDraftPayload,
  getRawText,
  learnMaterial,
  postToSapQueued,
  reconcilePurchaseOrder,
  getPurchaseOrderReconciliationSummary,
  getSapInvoiceStatus,
  reopenDeletedApInvoice,
  fillJournalEntryTexts,
  postDeferredVatJv,
  reocrDocument,
  saveDocumentDraft,
  setDocCategory,
  type ChatMessage,
  type DocModel,
  type PoReconSummary as PoReconData,
  type SapInvoiceStatusRow,
} from '../api/documents';
import type { DocLine } from '../api/documents';
import {
  AP_TOTALS_H,
  AP_TRADE_GROUPS,
  headerDefFor,
  PODP_TOTALS_H,
  SO_TOTALS_H,
  WHT_CODE_RATE,
  agencyNameEn,
  AGENCY_TAX_ID,
  isDutyRow,
  GL_FREIGHT_HANDLING,
  GL_INPUT_TAX,
  GL_DEFERRED_INPUT_TAX,
  GL_DUTY,
  GL_PO_GOODS,
  GL_WITHHOLDING_TAX,
  dutyLabelEn,
} from '../constants/fields';
import { SEND_DISABLED_AP } from '../constants/flags';
import { dt, fileRetention, fmt, fmtAmt, fmtCost, intFmt, moduleLabel, num, statusBadge } from '../utils/format';
import PoReconSummary, { InvoiceStatusChip, statusOf } from '../components/document/PoReconSummary';
import ShippingCheck, { missingRecalAmount, shippingCheckRows, vendorInvoiceTotals } from '../components/document/ShippingCheck';
import { findDupes } from '../utils/dupes';
import { isVatTaxRow, linkedGlTaxCodes, syncGlTaxCodes } from '../utils/glTaxCodes';
import { applyInvoiceChanges, invalidInvoiceChange, invoiceChanges, invoiceRecalTotals, missingInvoiceFields, recalculateInvoice } from '../utils/invoiceRecal';
import type { InvoiceChange } from '../utils/invoiceRecal';
import Steps from '../components/Steps';
import Modal, { ModalHeader } from '../components/Modal';
import OcrProviderSelect, { AP_READ_ENGINE_IDS, READ_ENGINE_IDS } from '../components/OcrProviderSelect';
import FieldGrid from '../components/document/FieldGrid';
import TabbedGroups from '../components/document/TabbedGroups';
import SupplierInvoicePayment from '../components/document/SupplierInvoicePayment';
import { normalizePaymentTermCode, paymentTermDescription, paymentTermOptions } from '../utils/supplierInvoicePayment';
import DetailTable from '../components/document/DetailTable';
import PoReferenceTable from '../components/document/PoReferenceTable';
import GlItemsTable from '../components/document/GlItemsTable';
import DocumentBoxes, { hasDocumentFrames } from '../components/document/DocumentBoxes';
import GoodsReceiptPicker from '../components/document/GoodsReceiptPicker';
import { DEPLOYMENT_COMPANY } from '../constants/deployment';
import TaxDataTable from '../components/document/TaxDataTable';
import WhtTable from '../components/document/WhtTable';
import IncomingInvoiceCard from '../components/document/IncomingInvoiceCard';
import MappingCards from '../components/document/MappingCards';
import ChatFixCard from '../components/document/ChatFixCard';
import SoMappingIssues from '../components/document/SoMappingIssues';
import LineExtraModal from '../components/document/LineExtraModal';
import MasterEditModal, {
  type MasterEditState,
} from '../components/master/MasterEditModal';
import SapDocTabs, { screenTabs } from '../components/document/SapDocTabs';
import { api as apiClient, fetchBlobUrl,
  ApiError,
} from '../api/client';
import { createMaster, updateMaster } from '../api/masters';
import type { SapBusinessPartner, SapLastPrice, SapMaterial, SapMaterialDetail, SapPartnerFunctionLink, SapSalesEmployee, SapSalesEmployeeSuggestion } from '../api/sap';
import { getSapLastPrice, getSapMaterialDetail, getSapPurchaseOrder, getSapSalesEmployees, getSapLastSalesEmployee } from '../api/sap';
import type { SapPurchaseOrderHead, SapPurchaseOrderItem } from '../api/sap';
import type {
  ZohoAccount,
  ZohoShipToInfo,
  ZohoDeal,
  ZohoDealItem,
} from '../api/zoho';
import { getZohoAccountSoldTo } from '../api/zoho';
import { compareCandidates, type CompareField, type CompareResult } from '../api/compare';
import type { CustomerMatchProposal } from '../components/document/MappingCards';
import { resolveDocTarget } from '../utils/salesTarget';
import { useDocumentEditor } from '../components/document/shell/useDocumentEditor';
import SapSalesOrderStep, {
  type SalesOrderStepHandle,
} from '../components/document/steps/SapSalesOrderStep';
import ZohoSalesOrderStep from '../components/document/steps/ZohoSalesOrderStep';
import SoSplitBoard from '../components/document/SoSplitBoard';
import { useSoShipToOptions } from '../components/document/useSoShipToOptions';

// Deprecated. The backend no longer reads any "user" value sent by the client — it stamps the
// identity from the validated Entra ID token instead, so whatever is passed here is discarded.
// Left in place only so the existing call signatures keep compiling; remove it together with the
// `user` parameters in api/documents.ts.
const USER = '(ignored by the server)';
// SAP-like withholding-tax prefill: on a Supplier Invoice / liability-recording
// document (module AP/II), if OCR captured a WHT amount but no WHT rows exist yet,
// seed one row the way SAP's Create Supplier Invoice / Journal Entry WHT tab does —
// base defaults to the document amount excluding VAT. A goods invoice (whtAmount 0)
// gets no row, exactly like SAP for a non-WHT vendor.
// SAP withholding-tax defaults. MGT withholds at payment, so the type defaults to the first
// payment-posting type; recipient type 53 is the ภ.ง.ด.53 form used for company suppliers, which
// is what a shipping bundle always is. Both are dropdowns the user can change per row.
const DEFAULT_WHT_TYPE = 'OA';
const DEFAULT_RECIPIENT_TYPE = '53';

// Pick the AP Withholding Tax Code from the row the read produced. The description is written as
// "Withholding Tax <rate>% <issuer> <doc no>", so the wording decides first and the rate breaks
// the tie (1% -> transport, 2% -> advertising, 3% -> service, which is how the shipping bundles
// this system reads are made up). Anything unrecognised is left blank for the user to pick.
function guessWhtCode(desc: string): string {
  const d = desc.toLowerCase();
  if (/transport|freight|ขนส่ง|ค่าระวาง/.test(d)) return '01';
  if (/interest|ดอกเบี้ย/.test(d)) return '02';
  if (/insur|ประกันภัย/.test(d)) return '03';
  if (/advertis|โฆษณา/.test(d)) return '04';
  if (/hire of work|จ้างทำของ/.test(d)) return '05';
  if (/software|ซอฟต์แวร์/.test(d)) return '06';
  if (/repair|maintenance|ซ่อม/.test(d)) return '07';
  if (/commission|นายหน้า/.test(d)) return '08';
  if (/licen[cs]e|ใบอนุญาต/.test(d)) return '10';
  if (/service|บริการ/.test(d)) return '09';
  const m = desc.match(/(\d+(?:\.\d+)?)\s*%/);
  const rate = m ? Number(m[1]) : 0;
  if (rate === 1) return '01';
  if (rate === 2) return '04';
  if (rate === 3) return '09';
  return '';
}

// Rows saved before the Type / Recipient Type dropdowns existed hold free text ("WHT Type for
// Payment Posting") or nothing at all, which no <select> can show. Map them onto the real SAP
// codes once, on open, so an old document does not look blank.
function normalizeWhtItems(d: DocModel): DocModel {
  const items = d.header.whtItems as Array<Record<string, any>> | undefined;
  if (!items || !items.length) return d;
  let changed = false;
  const next = items.map((w) => {
    const row = { ...w };
    const t = String(row.wtType ?? '');
    if (/invoice/i.test(t) && !/^T[IJK]$/.test(t)) { row.wtType = 'TI'; changed = true; }
    else if (/payment/i.test(t) && !/^O[ABC]$/.test(t)) { row.wtType = 'OA'; changed = true; }
    if (!row.recipientType) { row.recipientType = DEFAULT_RECIPIENT_TYPE; changed = true; }
    if (!row.whtCode) {
      const guess = guessWhtCode(String(row.itemText ?? row.desc ?? ''));
      if (guess) { row.whtCode = guess; changed = true; }
    }
    return row;
  });
  return changed ? { ...d, header: { ...d.header, whtItems: next } } : d;
}

function seedWhtItems(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  if (d.header.whtItems && d.header.whtItems.length) return normalizeWhtItems(d);
  // Prefer the withholding-tax rows the read appended (extCode "WHT") over the header total:
  // on a shipping bundle the header figure came off a different page and disagreed with them.
  const fromLines = (d.lines || [])
    .filter((l) => String(l.extCode || '').toUpperCase() === 'WHT')
    .reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  const amt = fromLines > 0 ? Math.round(fromLines * 100) / 100 : Number(d.header.whtAmount) || 0;
  if (amt <= 0) return d;
  const base = Number(d.header.subTotal) || 0;
  const whtLines = (d.lines || []).filter((l) => String(l.extCode || '').toUpperCase() === 'WHT');
  const rows = whtLines.length
    ? whtLines.map((l) => {
        const amtFc = Number(l.amount) || 0;
        const code = guessWhtCode(String(l.desc || ''));
        const rate = WHT_CODE_RATE[code];
        return {
          wtType: DEFAULT_WHT_TYPE,
          whtCode: code,
          recipientType: DEFAULT_RECIPIENT_TYPE,
          // The description the read writes carries the rate ("Withholding Tax 1% ..."), so the
          // base of the invoice that was actually withheld can be worked back out of it. Falls
          // back to the document subtotal when the rate is unknown.
          // base = amount / (rate%). WHT_CODE_RATE holds whole percents (3 means 3%), so the rate
          // has to be divided by 100 first — dividing by 3 instead of 0.03 made the base 100x too
          // small (63.00 at 3% came out as 21.00 instead of 2,100.00).
          baseFc: rate && amtFc > 0 ? Math.round((amtFc / (rate / 100)) * 100) / 100 : base,
          amtFc,
          vendorCode: String(l.extra?.vendorCode ?? ''),
        };
      })
    : [{
        wtType: DEFAULT_WHT_TYPE,
        whtCode: '',
        recipientType: DEFAULT_RECIPIENT_TYPE,
        baseFc: base,
        amtFc: amt,
        vendorCode: '',
      }];
  return { ...d, header: { ...d.header, whtItems: rows } };
}

// SAP-like VAT prefill for the Tax tab, mirroring seedWhtItems: on an AP/II
// supplier invoice, if OCR captured a VAT amount/rate but no tax rows exist yet,
// seed one input-VAT row (D/C = S, amount = vatAmount, rate = vatRate). Tax Code
// defaults to V1 for the standard Thai 7% input VAT; a non-VAT invoice gets no row.
// Incoming Invoice (FB60) shows its items as G/L rows (header.glItems), but OCR returns the
// document's rows in `lines` — which the II page never displays — so the table stayed empty even
// when the read found every row. Seed one debit G/L row per OCR line that carries an amount; the
// G/L account / cost center are not on the document, so they are left for the user to fill.
// Only when glItems is still empty, so rows the user already edited/saved are never replaced.
// What the purchase order does NOT cover, and so must be posted as a G/L line even on a document
// that references a PO: anything the Customs or Excise Department charges. isDutyRow alone is too
// narrow here — its word list is anchored and holds only the four duty names, so a line read as
// "OTHER : CUSTOMS FEE" did not match it and the fee of 200 was dropped from the document for good.
// This one matches anywhere in the wording, which is how the item list actually writes them.
const CUSTOMS_WORDING =
  /customs|excise|interior tax|import duty|ศุลกากร|สรรพสามิต|มหาดไทย|อากร/i;

function notCoveredByPo(line: { extCode?: unknown; desc?: unknown }): boolean {
  return isDutyRow(line) || CUSTOMS_WORDING.test(String(line.desc ?? ''));
}

function seedGlItems(d: DocModel): DocModel {
  // Both invoice modules. It used to seed FB60 (II) only, so a PO-referenced invoice (AP/MIRO)
  // showed an empty G/L Account Items table and there was nowhere to pick the G/L account, tax
  // code or assignment before exporting — the file came out with those columns blank.
  if (d.module !== 'II' && d.module !== 'AP') return d;
  // Duty and customs fees belong in G/L Account Items and NOT on the Tax tab — that tab is the VAT
  // alone, which is the only figure SAP posts from it. This moves them rather than just deleting
  // them: a row missing from G/L is added before it leaves the tab, so nothing can fall through the
  // gap (the customs fee of 200 disappeared from the document exactly that way). It runs even when
  // G/L is already filled in, because that is the document where the seeding below is skipped, and
  // it is idempotent — running it again on a tidy document changes nothing.
  const moveDutyToGl = (doc: DocModel): DocModel => {
    const gl = ((doc.header.glItems as Array<Record<string, any>>) || []).slice();
    const tax = (doc.header.taxItems as Array<Record<string, any>>) || [];
    const amt = (v: unknown) => Number(v) || 0;
    // Duty, excise, and fees belong in G/L. VAT stays on the Tax tab so its Tax Code can also
    // drive any matching G/L row.
    const isDutyTax = (t: Record<string, any>) => !isVatTaxRow(t) && amt(t.docCurrencyAmt) !== 0;
    // Either side may carry no vendor on an older row, so a blank matches anything.
    const sameVendor = (a: unknown, b: unknown) => {
      const x = String(a ?? '').trim();
      const y = String(b ?? '').trim();
      return x === y || x === '' || y === '';
    };
    const poRef = String(doc.header.poRef ?? '').trim();
    const missing: Array<Record<string, any>> = [];
    const alreadyThere = (amount: number, vendor: unknown) =>
      gl.some((g) => amt(g.amount) === amount && sameVendor(g.vendorCode, vendor))
      || missing.some((g) => amt(g.amount) === amount && sameVendor(g.vendorCode, vendor));

    // Source 1: duty rows sitting on the Tax tab. They carry the customs receipt's number and the
    // issuing agency, so they make the better G/L line when both sources describe the same money.
    tax.filter(isDutyTax).forEach((t) => {
      if (alreadyThere(amt(t.docCurrencyAmt), t.vendorCode)) return;
      missing.push({
        glAccount: GL_INPUT_TAX,
        drCr: 'D',
        amount: amt(t.docCurrencyAmt),
        taxCode: String(t.taxCode ?? '').trim() || 'VX',
        assignment: String(t.taxDocNo ?? ''),
        itemText: String(t.issuerName ?? '').slice(0, 50),
        costCenter: '',
        vendorCode: String(t.vendorCode ?? '').trim(),
      });
    });

    // Source 2: duty rows still only in the item list. This is the one that was missed: a document
    // whose G/L table had already been saved skipped the seeding below entirely, so a customs fee
    // read as a line item (OTHER : CUSTOMS FEE, 200) had no way in and the money simply vanished.
    (doc.lines || []).filter((l) => notCoveredByPo(l) && amt(l.amount) !== 0).forEach((l) => {
      const vendor = String(l.extra?.vendorCode ?? '').trim();
      if (alreadyThere(amt(l.amount), vendor)) return;
      missing.push({
        glAccount: GL_DUTY,
        drCr: 'D',
        amount: amt(l.amount),
        taxCode: 'VX',
        assignment: poRef,
        itemText: String(l.desc ?? '').slice(0, 50),
        costCenter: '',
        vendorCode: vendor,
        ...(String(l.extCode ?? '').trim().toUpperCase() === 'VAT'
          ? { taxDocNo: l.extra?.taxDocNo, issuerName: l.extra?.issuerName }
          : {}),
      });
    });

    const kept = tax.filter((t) => !isDutyTax(t));
    if (!missing.length && kept.length === tax.length) return doc;
    return {
      ...doc,
      header: { ...doc.header, glItems: [...gl, ...missing], taxItems: kept },
    };
  };
  if (d.header.glItems && d.header.glItems.length) return moveDutyToGl(d);

  // The shape of a posted document (5100001269 and the MIRO examples Finance keyed by hand):
  // the costs go in exempt, the VAT is its own line per tax invoice, and withholding tax is a
  // credit line marked "WHT". Assignment carries the PO number on the cost lines and the tax
  // invoice number on the tax lines, which is how Finance ties them back afterwards.
  const poRef = String(d.header.poRef ?? '').trim();
  const text = (v: unknown) => String(v ?? '').slice(0, 50); // SAP item text is 50 chars
  // vendorCode travels with the row: the export groups G/L items by it (GroupByVendor), and the
  // screen's "Vendor in this document" filter hides the rows that are not this supplier's. Seeded
  // rows used to leave it blank, so every tax row — the Customs Department's included — landed on
  // whichever supplier was selected.
  const row = (o: Record<string, unknown>) => ({
    glAccount: '', drCr: 'D', amount: 0, taxCode: 'VX',
    assignment: '', itemText: '', costCenter: '', vendorCode: '', ...o,
  });

  // With a purchase order behind the invoice, the costs are posted against the PO — in SAP they
  // sit under Purchasing Document References, which is what our PO Reference tab shows. Repeating
  // them as G/L Account Items would post them a second time and throw the balance out, so the
  // G/L table then carries only the taxes. Without a PO (FB60) there is nothing to post the costs
  // against, so they stay here.
  const hasPo = poRef.length > 0;

  // Duty and customs fees are NOT posted against the purchase order — the PO covers the goods, not
  // what the Customs Department charges — so they stay here as G/L lines even when a PO is present.
  // Only the freight and handling the PO already carries is left out. Without this the customs fee
  // of 200 had nowhere to go and simply vanished from the document.
  const dutyTaxRows = ((d.header.taxItems as Array<Record<string, any>>) || [])
    .filter((t) => isDutyRow({ desc: t.label }) && (Number(t.docCurrencyAmt) || 0) !== 0);
  const dutyKey = (label: unknown, amount: unknown) =>
    `${dutyLabelEn(label)}|${Number(amount) || 0}`;
  const alreadyOnTaxTab = new Set(dutyTaxRows.map((t) => dutyKey(t.label, t.docCurrencyAmt)));

  // Keyed against the purchase order the invoice is ONE line for the goods, credit, against
  // "<supplier>,INV.<invoice no>" — not one line per product. The eleven KIMEX rows SAP showed in
  // red were this document sent the old way.
  const poGoodsTotal = Number(d.header.totalAmount) || 0;
  const poGoodsRow = isInventoryPoDoc(d) && poGoodsTotal !== 0
    ? [row({
        glAccount: GL_PO_GOODS,
        drCr: 'C',
        amount: poGoodsTotal,
        assignment: poRef,
        itemText: text(itemTextFor(d.header)),
      })]
    : [];

  const costs = isInventoryPoDoc(d) ? poGoodsRow : (d.lines || [])
    // VAT and withholding rows live in their own tabs; they come back below, reviewed, rather
    // than twice — once raw from the read and once from the tab.
    .filter((l) => !['VAT', 'WHT'].includes(String(l.extCode || '').toUpperCase()))
    .filter((l) => (Number(l.amount) || 0) !== 0)
    .filter((l) => !hasPo || notCoveredByPo(l))
    // A duty already carried by a Tax-tab row becomes one G/L line, not two.
    .filter((l) => !alreadyOnTaxTab.has(dutyKey(l.desc, l.amount)))
    .map((l) =>
      row({
        // Duty repeated from the customs paperwork is not a freight cost and has no account yet.
        glAccount: isDutyRow(l) ? GL_DUTY : GL_FREIGHT_HANDLING,
        amount: Number(l.amount) || 0,
        assignment: poRef,
        itemText: text(l.desc),
        vendorCode: String(l.extra?.vendorCode ?? '').trim(),
      }),
    );

  // One line per tax invoice, to the account that matches it. Which account is decided by the
  // Input Tax Type the person picked in the Tax tab — that dropdown IS the mapping, and it is
  // what they reviewed. The tax code's first letter is only a fallback for a row read before
  // anyone touched it: D1/D0/D2 are the deferred codes, so they imply deferred tax.
  // VAT belongs on the Tax tab and nowhere else: that tab is what SAP posts the input tax from, so
  // repeating the same amount as a G/L line books it twice — the customs document showed 60,049 on
  // the Tax tab AND again under Basic Data. Duty and fees have no tab of their own, so those rows
  // become G/L lines here and come off the tab below.
  const taxes = dutyTaxRows
    .map((t) => {
      const code = String(t.taxCode ?? '').trim();
      const kind = String(t.taxKind ?? '').trim().toUpperCase();
      const deferred = kind ? kind === 'DEFERRED' : code.toUpperCase().startsWith('D');
      return row({
        glAccount: deferred ? GL_DEFERRED_INPUT_TAX : GL_INPUT_TAX,
        amount: Number(t.docCurrencyAmt) || 0,
        taxCode: code,
        assignment: String(t.taxDocNo ?? ''),
        itemText: text(t.issuerName),
        vendorCode: String(t.vendorCode ?? '').trim(),
      });
    });

  // Withholding tax on a PO-referenced invoice is carried by SAP's own Withholding Tax tab, which
  // computes and posts it — a credit G/L line as well would deduct it twice.
  const wht = (hasPo ? [] : ((d.header.whtItems as Array<Record<string, any>>) || []))
    .filter((w) => (Number(w.amtFc) || 0) !== 0)
    .map((w) =>
      row({
        glAccount: GL_WITHHOLDING_TAX,
        drCr: 'C', // withholding is deducted from what we pay, so it is the credit side
        amount: Number(w.amtFc) || 0,
        assignment: poRef,
        itemText: 'WHT',
        vendorCode: String(w.vendorCode ?? '').trim(),
      }),
    );

  const items = [...costs, ...taxes, ...wht];
  if (!items.length) return d;
return moveDutyToGl({ ...d, header: { ...d.header, glItems: items } });
}

// MIRO / FB60 header Tax Code: fixed to VX (Input VAT Exempt Purchases) per Finance — the real
// tax per invoice is carried by the rows in the Tax tab (V1 / D1 / ...), so the header code is
// only the document-level default. Change this constant when Finance settles on another code.
const HEADER_TAX_CODE = 'VX';

/* Which input-tax code a document carries, decided by the SAP vendor code — per Finance:
     vendor 1xxxxxx  = a Thai supplier  -> V1, input VAT 7%, and SAP works the tax out itself
                                           ("Calculate Tax" ticked, as MIRO does for a domestic
                                           invoice with one rate)
     vendor 2xxxxxx  = an overseas supplier -> VX, no input VAT on the invoice at all; the import
                                           VAT comes separately on the Customs receipt
   Unknown or unmatched vendor: left alone rather than guessed, since the wrong code either books
   input VAT that does not exist or drops VAT the company is entitled to claim. */
function taxDefaultsForVendor(vendorCode: string): { taxCode: string; calculateTax: string } | null {
  const code = vendorCode.trim();
  if (/^1\d/.test(code)) return { taxCode: 'V1', calculateTax: 'X' };
  if (/^2\d/.test(code)) return { taxCode: HEADER_TAX_CODE, calculateTax: '' };
  return null;
}

// Business Place = branch for Thai tax purposes. Per the SAP training material both company
// codes (1000 MGT, 2000 GLC) have only Head Office = 0000, so it is filled in rather than left
// for the user; a branch document can still be changed by hand.
const HEAD_OFFICE_BUSINESS_PLACE = '0000';

// Which way the invoice is keyed is decided by the Document Type the person picked on import,
// not by hunting through the Reference Document list afterwards:
//   Inventory (Delivery)        -> Delivery Note      -> the delivery being invoiced (13,751.73)
//   Inventory (Purchase Order)  -> Purchase Order     -> the goods the PO covers (22,798.00)
// Everything else keeps Delivery Note. Only an empty field is filled, so a choice someone made by
// hand on the tab is never overwritten.
const INVENTORY_PO_CATEGORY = 'INVENTORY_PO';

/** The item text Finance writes on every row: the supplier's short name, then the invoice number
 *  — "KIMEX,INV.2230000581", the same shape as "PILOT,INV.INCI26081151" on posted document
 *  5100001269. The PO number stands in when the supplier's own invoice number was not read. */
function firstWordOf(name: unknown): string {
  const n = String(name ?? '').trim();
  const cut = n.search(/[\s,]/);
  return (cut > 0 ? n.slice(0, cut) : n).toUpperCase();
}

/** The supplier's abbreviation, typed by the user on the Vendor card (ocr.Vendor.ShortName) and
 *  kept on the header as vendorShortName; the first word of the name only until one is added
 *  (AP, 2026-11-12: "KCC,INV.KCCCI260715-012" — abbreviation, INV., the supplier's invoice no). */
function itemTextFor(h: Record<string, any>): string {
  const vendor = String(h.vendorShortName ?? '').trim().toUpperCase() || firstWordOf(h.vendorName);
  const invoiceNo = String(h.invoiceNo ?? '').trim() || String(h.poRef ?? '').trim();
  if (!vendor) return invoiceNo ? `INV.${invoiceNo}` : '';
  return invoiceNo ? `${vendor},INV.${invoiceNo}` : vendor;
}

/** The PO item an invoice line bills, by the same rule the backend uses when it posts: the
 *  lot/article code first, then the opening words of the description. Returns undefined rather
 *  than a near-miss — a wrong item number posts the invoice against the wrong goods. */
function matchPoItem(items: SapPurchaseOrderItem[], line: DocLine): SapPurchaseOrderItem | undefined {
  const code = String(line.extCode ?? '').trim();
  if (code.length >= 4) {
    const hit = items.find(
      (i) =>
        i.material.toUpperCase().includes(code.toUpperCase())
        || i.text.toUpperCase().includes(code.toUpperCase()),
    );
    if (hit) return hit;
  }
  const words = String(line.desc ?? '').split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const needle = words.slice(0, 2).join(' ').toUpperCase();
    const hit = items.find((i) => i.text.toUpperCase().startsWith(needle));
    if (hit) return hit;
  }
  return undefined;
}

/* Which PO item does each invoice line bill?

   Decided by the MONEY first, because that is the only thing both documents state in the same
   terms: a PO item's quantity x net price is what the supplier may bill for it. On PO 2230000031
   that settles all eleven lines on its own, including the trap the names set — the PO carries
   material KIM0322-KR-S01 twice, "ROAD V8" at 25.00 (item 10) and "MY ROAD V8" at 24.50 (item
   120), and the invoice bills 7,350 for 300 KG, which is 24.50. By name or by position that line
   goes to item 10 and SAP posts against the wrong goods at the wrong price.

   Only a UNIQUE hit counts. Two PO items worth the same amount leave the line for the next pass,
   and a line that nothing identifies is left blank rather than given a number that looks checked.
   Each PO item is used once: SAP answers a repeat with M8/321 "Document contains same order item
   more than once" and takes nothing. */
function matchLinesToPoItems(
  lines: DocLine[],
  items: SapPurchaseOrderItem[],
): Map<number, SapPurchaseOrderItem> {
  const out = new Map<number, SapPurchaseOrderItem>();
  const unused = [...items];
  const billable = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => !['VAT', 'WHT', 'DUTY'].includes(String(l.extCode || '').toUpperCase()))
    .filter(({ l }) => (Number(l.amount) || 0) !== 0);
  const take = (i: number, hit: SapPurchaseOrderItem) => {
    out.set(i, hit);
    const at = unused.indexOf(hit);
    if (at >= 0) unused.splice(at, 1);
  };
  const value = (it: SapPurchaseOrderItem) => it.quantity * it.netPrice;
  const sameMoney = (it: SapPurchaseOrderItem, amount: number) =>
    Math.abs(value(it) - amount) <= 0.01;

  // 1) amount AND quantity — the strongest statement either document makes.
  for (const { l, i } of billable) {
    const amount = Number(l.amount) || 0;
    const qty = Number(l.qty) || 0;
    const hits = unused.filter(
      (it) => sameMoney(it, amount)
        && (qty === 0 || Math.abs(it.quantity - qty) <= 0.001),
    );
    if (hits.length === 1) take(i, hits[0]);
  }
  // 2) the article code the read found, then the opening words — the same rule the backend uses.
  for (const { l, i } of billable) {
    if (out.has(i)) continue;
    const hit = matchPoItem(unused, l);
    if (hit) take(i, hit);
  }
  // 3) the amount alone, for a line whose quantity was read in a different unit.
  for (const { l, i } of billable) {
    if (out.has(i)) continue;
    const hits = unused.filter((it) => sameMoney(it, Number(l.amount) || 0));
    if (hits.length === 1) take(i, hits[0]);
  }
  return out;
}

/** The purchase order this invoice is posted against. MIRO's own "Purchasing Order" box (the one
 *  on the PO Reference tab, header.PurchasingOrder) is the SAP purchase order and wins; header
 *  poRef is the reference number the reader picked up off the shipping bundle, which is only the
 *  same thing when the supplier quoted our PO number back at us. They were not the same on the
 *  KIMEX bundle (PO 2230000020 against reference 2230000581), and looking the wrong one up is why
 *  "Assign all" found no items. */
function poNumberOf(h: Record<string, any>): string {
  // A bundle for several POs reads "2230000511, 2230000604, 2230000605"; the first stands for it
  // wherever one PO is asked for (same rule as the backend's PoNumber).
  const all = docPosOf(h);
  if (all.length > 1) return all[0];
  return String(h.PurchasingOrder ?? '').trim() || String(h.poRef ?? '').trim();
}

/** Every purchase order of a shipping bundle, in the order that builds the SAP Assignment and
 *  Text ("2230000511,604,605"): the order set on the PO Reference tab (header.poOrder), else the
 *  FORMs' MEMO order (header.poList), else as written in the PO box. Mirrors the backend. */
function docPosOf(h: Record<string, any>): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    for (const m of String(v ?? '').match(/\b\d{10}\b/g) ?? []) if (!out.includes(m)) out.push(m);
  };
  if (Array.isArray(h.poOrder)) h.poOrder.forEach(add);
  if (Array.isArray(h.poList)) h.poList.forEach((e: any) => add(e?.po));
  add(h.PurchasingOrder);
  add(h.poRef);
  return out;
}

/** The PO of the FORM a cost row was read from (extra.poRef), '' when the row names none. */
function poOfLine(l: DocLine): string {
  return /\d{10}/.exec(String((l.extra as Record<string, unknown> | undefined)?.poRef ?? ''))?.[0] ?? '';
}

function isInventoryPoDoc(d: DocModel): boolean {
  return String(d.apDocCategory ?? '').trim().toUpperCase() === INVENTORY_PO_CATEGORY;
}

function isPlannedDeliveryCostsDoc(d: DocModel): boolean {
  return d.module === 'AP' && String(d.apDocCategory ?? '').trim().toUpperCase() === 'INVENTORY';
}

function usesMiroGoodsPostingDate(d: DocModel): boolean {
  return DEPLOYMENT_COMPANY === 'GLC' && d.module === 'AP' && isInventoryPoDoc(d)
    && !['2', '3'].includes(String(d.header.refDocType ?? '').trim());
}

function refDocumentFor(d: DocModel): string {
  return isInventoryPoDoc(d) ? 'PO' : 'DELIVERY_NOTE';
}

/* Fills the PO item on every goods line that has none, as position x 10 (10, 20, 30 ...) — the
   numbering SAP uses when a purchase order's items were never deleted while it was being written.

   It is a GUESS and is marked as one: each line it touches also gets extra.sapPoItemAuto, which
   the PO Reference tab shows as an "auto" badge instead of the assigned tick, and which is cleared
   the moment somebody types over the number. PO 2230000581 runs 10..110 straight through, but
   2230000020 runs 10, 40, 50, 60 — a deleted item leaves a hole and every number after it is
   wrong, which SAP reports as "M8/036 PO item 00001 does not exist", naming neither the line nor
   the reason. The badge is what keeps a guessed number distinguishable from a checked one.

   Seeded at load rather than left to a button because the button was missed: the grey placeholder
   showing the same number read as "already filled in", so the table sat at 0 of 11 assigned while
   looking complete. */
function seedPoItems(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  const h = d.header as Record<string, unknown>;
  // Planned delivery costs are not assigned line by line the way goods are: they are settled by
  // naming the PO's condition, and the purchase order has no item that corresponds to "STORAGE
  // CHARGE". Numbering them 10, 20, 30 ... produced seven "auto" rows and a warning banner for
  // work that does not exist on this kind of document.
  if (String(h.refDocType ?? '').trim() === '2') return d;
  const poRef = String(h.PurchasingOrder ?? h.poRef ?? '').trim();
  if (!poRef || !Array.isArray(d.lines)) return d;
  // The goods receipt's own line number, filled on the same terms and for the same reason: the
  // GR Item column showed a grey 1, 2, 3 ... that was only a placeholder, so eleven boxes looked
  // filled while every one of them was empty. Only where a material document is named — without
  // one SAP must not be sent a GR reference at all.
  const hasMatDoc = String(h.refMatDoc ?? '').trim().length > 0;
  let touched = false;
  const lines = d.lines.map((l, i) => {
    const extra = (l.extra ?? {}) as Record<string, unknown>;
    // A PO item already there does not mean the GR item is: they are filled from different places
    // and a document saved before the GR column existed has the first without the second.
    if (String(extra.sapPoItem ?? '').trim()) {
      if (!hasMatDoc || String(extra.sapGrItem ?? '').trim()) return l;
      touched = true;
      return { ...l, extra: { ...extra, sapGrItem: String(i + 1), sapGrItemAuto: '1' } };
    }
    // Tax and withholding rows are not goods and never name a PO item.
    if (['VAT', 'WHT', 'DUTY'].includes(String(l.extCode ?? '').toUpperCase())) return l;
    touched = true;
    const next: Record<string, string> = {
      ...(extra as Record<string, string>), sapPoItem: String((i + 1) * 10), sapPoItemAuto: '1',
    };
    if (hasMatDoc && !String(extra.sapGrItem ?? '').trim()) {
      next.sapGrItem = String(i + 1);
      next.sapGrItemAuto = '1';
    }
    return { ...l, extra: next };
  });
  return touched ? { ...d, lines } : d;
}

/* The Text box on Basic Data — SAP's BKTXT, what Finance reads in the supplier line-item list.
   It is the same string the G/L rows carry as Item Text ("KIMEX,INV.2230000581"), so it is
   filled from the first non-tax G/L row rather than typed again; with no G/L rows at all — a
   PO-keyed document posts the goods against the purchase order, not as G/L lines — it is built
   from the header the same way those rows are. Cut to 25 because that is all SAP keeps, so what
   the box shows is what gets posted. Only an empty box is filled. */
function seedHeaderText(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  const h = d.header as Record<string, any>;
  if (String(h.headerText ?? '').trim()) return d;
  const taxAccounts = [GL_INPUT_TAX, GL_DEFERRED_INPUT_TAX].filter(Boolean);
  const fromGl = ((h.glItems as Array<Record<string, any>>) || [])
    .filter((g) => !taxAccounts.includes(String(g.glAccount ?? '').trim()))
    .map((g) => String(g.itemText ?? '').trim())
    .find((t) => t.length > 0 && t.toUpperCase() !== 'WHT');
  const text = (fromGl || itemTextFor(h)).slice(0, 25);
  if (!text) return d;
  return { ...d, header: { ...h, headerText: text } };
}

/* The PO condition a cost line settles, worked out from the document itself — no PO lookup.
   The FORM SHIPPING EXPENSE sheet files every row under a COSTS heading (Local / Fee / Insurance /
   Overseas, read into extra.costType), and that heading is the condition: Local is ZLH1 Local
   Handling, Fee ZFE2, Insurance ZINS, Overseas ZOVS. A few charges are named more precisely by the
   row itself (EXCISE → ZED1 Excise Duty, import duty → ZIM1), so the description is checked first.
   Tax and withholding rows settle no condition. Empty when nothing on the line says. */
const COST_TYPE_CONDITION: Record<string, string> = {
  LOCAL: 'ZLH1', FEE: 'ZFE2', INSURANCE: 'ZINS', OVERSEAS: 'ZOVS',
};
function conditionFromDocument(l: DocLine): string {
  const ext = String(l.extCode ?? '').trim().toUpperCase();
  if (ext === 'VAT' || ext === 'WHT') return '';
  const extra = (l.extra ?? {}) as Record<string, unknown>;
  const desc = String(l.desc ?? '').toUpperCase();
  if (/^\s*(VAT|WITHHOLDING)/.test(desc)) return '';
  // Excise and the interior ("มหาดไทย") tax are one condition: the PO accrues them together as ZED1
  // (PO 2230000714: 17 ZED1 rows add up to 92,236.00 + 9,223.60, and the PO has no ZIM1 at all).
  if (/EXCISE|INTERIOR|สรรพสามิต|มหาดไทย/.test(desc)) return 'ZED1';
  if (ext === 'DUTY' || /IMPORT\s*DUTY|อากรขาเข้า/.test(desc)) return 'ZIM1';
  if (/INSURANCE|ประกัน/.test(desc)) return 'ZINS';
  const byHeading = COST_TYPE_CONDITION[String(extra.costType ?? '').trim().toUpperCase()];
  if (byHeading) return byHeading;
  if (/OVERSEA/.test(desc)) return 'ZOVS';
  if (/\bFEE\b|ค่าธรรมเนียม/.test(desc)) return 'ZFE2';
  // A forwarder's bill is local handling unless it says otherwise: DO, storage, trucking,
  // labour, shipping service, EDI … are all filed under Local on the form.
  return 'ZLH1';
}

/* Fills the condition on every cost line of a delivery-cost document that has none, from the
   document (above). Marked extra.deliveryCondAuto so "Assign all" may still correct it against
   the purchase order; a condition the person picked is never touched. */
function seedDeliveryConditions(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  if (!['2', '3'].includes(String(d.header.refDocType ?? '').trim())) return d;
  if (!Array.isArray(d.lines)) return d;
  let touched = false;
  const lines = d.lines.map((l) => {
    const extra = (l.extra ?? {}) as Record<string, unknown>;
    if (String(extra.deliveryCondType ?? '').trim()) return l;
    if (!(Number(l.amount) || 0)) return l;
    const cond = conditionFromDocument(l);
    if (!cond) return l;
    touched = true;
    return { ...l, extra: { ...extra, deliveryCondType: cond, deliveryCondAuto: '1' } };
  });
  return touched ? { ...d, lines } : d;
}

function seedRefDocument(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  const h = d.header;
  const poRef = String(h.poRef ?? '').trim();
  const next: Record<string, any> = {};
  const planned = isPlannedDeliveryCostsDoc(d);
  if (planned) next.refDocument = 'PO';
  else if (!String(h.refDocument ?? '').trim()) next.refDocument = refDocumentFor(d);
  // MIRO's Reference Document Category is the same choice the person already made on import, so it
  // follows it: against the purchase order = the goods ("1"), by the delivery = the delivery costs
  // ("2"). Only seeded when the read left it blank.
  // The Document Type chosen on import decides it. The reader also guesses refDocType from the page
  // (VisionPrompt), and on a forwarder's bill of DO / storage / trucking it can answer "1" — which
  // turned a "Planned delivery costs" document into a goods invoice with PO items 10, 20, 30 guessed
  // by position (document #877). A guess that contradicts the category is corrected; "3" (both) is
  // left alone because it is a real choice on either.
  const curRefType = String(h.refDocType ?? '').trim();
  const cat = String(d.apDocCategory ?? '').trim().toUpperCase();
  const wantRefType = isInventoryPoDoc(d) ? '1' : cat === 'INVENTORY' ? '2' : '';
  if (planned) next.refDocType = '2';
  else if (!curRefType) next.refDocType = isInventoryPoDoc(d) ? '1' : '2';
  else if (wantRefType && curRefType !== '3' && curRefType !== wantRefType) next.refDocType = wantRefType;
  // MIRO's PO Reference tab has its own Purchasing Order box, holding the same number the header
  // already carries. Nothing filled it, so it sat empty on every PO document and had to be typed
  // again by hand.
  if (poRef && !String(h.PurchasingOrder ?? '').trim()) next.PurchasingOrder = poRef;
  // The supplier's own invoice number — SAP keeps it as the document's Reference, and the PO
  // Reference tab refuses to agree without it. On a shipping bundle the reader does read it, but
  // under its own name: header.goodsInvoiceNo is the INVOICE NO. box at the head of FORM SHIPPING
  // EXPENSE ("2230000581" on the KIMEX bundle), while header.invoiceNo — which the reader fills
  // from the main supplier's tax invoice — stays empty. So the number was on the document all
  // along and the tab still complained that it was missing.
  // Goods documents only: on a delivery-cost document the invoice is the forwarder's own, and the
  // goods supplier's number would be the wrong one to post against.
  // poRef stands behind it: on these bundles the reference the reader picked up IS the supplier's
  // invoice number (2230000581 on the KIMEX one, against purchase order 2230000020), and every
  // export already falls back to it the same way — Or(invoiceNo, poRef).
  // AP, 2026-11-12 (#929): the goods supplier's invoice is the import declaration's
  // "INVNO.KCCCI260715-012", and the bundle's file name carries it too —
  // "C-MatDoc_5000002086_KCCCI260715-012.pdf". A PO number (2230xxxxxx) is never the invoice;
  // an Invoice No. that is only the PO is replaced, one somebody typed otherwise is kept.
  const looksLikePo = (v: string) => !!v && (v === poRef || /^2230\d{6}$/.test(v));
  const fromFile = /MatDoc[_\s-]*\d{6,12}[_\s-]+([A-Z0-9][A-Z0-9\-\/]{3,})/i.exec(
    String(d.fileName ?? '').replace(/\.[a-z0-9]+$/i, ''))?.[1] ?? '';
  const readGoodsNo = String((h as Record<string, any>).goodsInvoiceNo ?? '').trim();
  const realGoodsNo = [readGoodsNo, fromFile].find((v) => v && !looksLikePo(v)) ?? '';
  const goodsInvoiceNo = realGoodsNo || readGoodsNo || poRef;
  const curInvoiceNo = String(h.invoiceNo ?? '').trim();
  if (isInventoryPoDoc(d) && goodsInvoiceNo && (!curInvoiceNo || (looksLikePo(curInvoiceNo) && realGoodsNo
    && !['POSTED', 'PARTIAL', 'POSTING', 'SPLIT'].includes(String(d.status))))) {
    next.invoiceNo = goodsInvoiceNo;
  }
  // The goods-receipt material document, needed whenever the PO item uses GR-based invoice
  // verification. The bundle is filed under it — "A-MatDoc_5000002095_2230000581.pdf" — so the
  // number is taken from the file name rather than typed again.
  // ...but only where a goods receipt can even be referenced. A domestic purchase order
  // (vendor 1xxxxxx) is not GR-based here, and SAP refuses the invoice outright when the fields
  // are filled anyway: "Only fill fields 'ReferenceDocument, -FiscalYear, -Item' ... if GR-based
  // IV is active". So the number is seeded for overseas purchases only, where it is required.
  const vendorForGr = String((d as Record<string, any>).partnerCode ?? h.vendorCode ?? '');
  if (!String(h.refMatDoc ?? '').trim() && !/^1\d/.test(vendorForGr.trim())) {
    const m = /MatDoc[_\s-]*(\d{6,12})/i.exec(String(d.fileName ?? ''));
    if (m) next.refMatDoc = m[1];
  }
  // The material document's own fiscal year — the YEAR THE GOODS RECEIPT WAS POSTED, which is not
  // always the invoice's. It used to sit empty behind a grey placeholder, so it looked filled
  // while the posting quietly fell back to the invoice's year; SAP then rejects the triple with
  // M8/429 "Goods receipt item <doc> <year> 0001 is invalid", naming a year nobody chose.
  // Seeded visibly so a wrong one can be seen and corrected.
  const matDocForYear = String(next.refMatDoc ?? h.refMatDoc ?? '').trim();
  if (matDocForYear && !String(h.refMatDocYear ?? '').trim() && !usesMiroGoodsPostingDate(d)) {
    const raw = String(h.postingDate ?? h.invoiceDate ?? '').trim();
    const yr = /^(\d{4})/.exec(raw)?.[1] ?? String(new Date().getFullYear());
    next.refMatDocYear = yr;
  }
  // Keyed against the purchase order, the document total IS the PO's goods total — both are the
  // Total Amount of the same PURCHASE ORDER page — so the comparison box is filled from it when
  // the read did not return it on its own.
  if (isInventoryPoDoc(d) && !(Number(h.poTotalAmount) || 0)) {
    // The header total if the read produced one, otherwise the goods lines themselves — on the
    // KIMEX bundle neither poTotalAmount nor totalAmount came back, so the comparison box sat
    // empty and the tab complained about it with nothing the person could do.
    const fromLines = (d.lines || []).reduce((a, l) => a + (Number(l.amount) || 0), 0);
    const amount = Number(h.totalAmount) || fromLines;
    if (amount) next.poTotalAmount = amount;
  }
  if (!Object.keys(next).length) return d;
  return { ...d, header: { ...h, ...next } };
}

/** Does the goods invoice agree with our purchase order? A PO-referenced MIRO is posted against
 *  the PO, so the purchase order has to be known, the supplier's own invoice number has to be
 *  there (SAP keeps it as the document's reference) and the goods total has to match the PO —
 *  22,798.00 against PO 2230000020 on the KIMEX bundle. The invoice number is NOT compared with
 *  the PO number: those matched on that one bundle by coincidence. Returns null when there is
 *  nothing to compare yet. */
function poReferenceCheck(h: Record<string, any>): { ok: boolean; lines: string[] } | null {
  if (String(h.refDocument ?? '').trim() !== 'PO') return null;
  const poNo = poNumberOf(h);
  const invNo = String(h.invoiceNo ?? '').trim();
  const poAmt = Number(h.poTotalAmount) || 0;
  const docAmt = Number(h.totalAmount) || 0;
  if (!poNo && poAmt === 0) return null;
  const lines: string[] = [];
  if (!poNo) lines.push('ยังไม่มีเลขใบสั่งซื้อในช่อง Purchasing Order');
  if (!invNo) lines.push('ยังไม่มีเลขที่ใบแจ้งหนี้ของผู้ขาย (Invoice No.)');
  if (poAmt > 0 && docAmt > 0 && Math.abs(poAmt - docAmt) > 0.005) {
    lines.push(`ยอดในเอกสาร ${docAmt.toLocaleString()} ไม่ตรงกับยอดตามใบสั่งซื้อ ${poAmt.toLocaleString()}`);
  }
  // No complaint when the PO's own total is not known: it is only known once the purchase order
  // has been read from SAP, which is a separate thing from the invoice being right.
  return { ok: lines.length === 0, lines };
}

function seedHeaderTaxCode(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  const businessPlace = String(d.header.businessPlace ?? '').trim() || HEAD_OFFICE_BUSINESS_PLACE;
  // Per Finance, the vendor branch on these documents is always head office, so an empty Branch
  // is filled rather than left for the person to type the same four characters every time.
  const branch = String(d.header.branch ?? '').trim() || HEAD_OFFICE_BUSINESS_PLACE;

  // The tax code follows the vendor, and it is SEEDED, not forced: this used to write VX over
  // the header on every load, so a domestic invoice silently went out as exempt and the input
  // VAT vanished. A code already on the document — read, or chosen by the person — stays.
  // ...and only on a GOODS document. A delivery bundle carries one tax invoice per supplier —
  // some deferred (D1, the tax invoice is not in hand yet), some input (V1) — and its cost lines
  // are exempt (VX) because the tax lives on the Tax tab, one row per invoice. Letting the
  // "vendor 1xxxxxx = V1" rule touch those would overwrite codes the read got right.
  const vendor = String((d as Record<string, any>).partnerCode ?? d.header.vendorCode ?? '');
  const byVendor = isInventoryPoDoc(d) ? taxDefaultsForVendor(vendor) : null;
  const next: Record<string, any> = {};
  if (!String(d.header.taxCode ?? '').trim()) {
    next.taxCode = byVendor?.taxCode ?? HEADER_TAX_CODE;
    // Only alongside a tax code we just decided: "Calculate Tax" changes what SAP posts.
    if (byVendor) next.calculateTax = byVendor.calculateTax;
  }
  if (d.header.businessPlace !== businessPlace) next.businessPlace = businessPlace;
  if (d.header.branch !== branch) next.branch = branch;
  if (!Object.keys(next).length) return d;
  return { ...d, header: { ...d.header, ...next } };
}

// Branch is four digits, head office 0000 — per Finance. A five-digit value (an older document,
// or a read that padded it) is trimmed to its last four rather than shown as it came.
function padBranch(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length ? digits.slice(-4).padStart(4, '0') : HEAD_OFFICE_BUSINESS_PLACE;
}

function seedTaxItems(d: DocModel): DocModel {
  if (d.module !== 'AP' && d.module !== 'II') return d;
  // Rows the user already has stay as they are — only a row with no D/C at all gets the S default.
  if (d.header.taxItems && d.header.taxItems.length) {
    const items = d.header.taxItems.map((t: Record<string, unknown>) => {
      const row: Record<string, unknown> = t.drCr ? { ...t } : { ...t, drCr: 'S' };
      // A row read before the agency names were translated still holds the Thai name; swap it
      // here so the screen and the exported file are in English without needing a re-read.
      const en = agencyNameEn(row.issuerName);
      if (en !== String(row.issuerName ?? '')) row.issuerName = en;
      return row;
    });
    // Duty rows that are not on the Tax tab yet are appended rather than ignored: a document read
    // before duties were recognised has its VAT row already, so the whole seed used to be skipped
    // and Import Duty / Excise Tax / Interior Tax stayed stranded in the item list.
    const missing = (d.lines || [])
      .filter((l) => isDutyRow(l) && (Number(l.amount) || 0) !== 0)
      .filter((l) => !items.some(
        (t: Record<string, unknown>) => String(t.label ?? '').trim() === String(l.desc ?? '').trim(),
      ))
      .map((l) => ({
        label: dutyLabelEn(l.desc),
        drCr: 'S',
        docCurrencyAmt: Number(l.amount) || 0,
        taxCode: 'VX',
        validFrom: '',
        taxRate: '0',
        taxKind: '',
        vendorCode: String(l.extra?.vendorCode ?? ''),
        issuerName: '', issuerTaxId: '', issuerBranch: '', taxDocNo: '', taxDocDate: '',
        baseAmount: 0,
      }));
    return { ...d, header: { ...d.header, taxItems: linkDutyRows([...items, ...missing]) } };
  }
  const amt = Number(d.header.vatAmount) || 0;
  const rate = Number(d.header.vatRate) || 0;
  if (amt <= 0 && rate <= 0) return d;
  // SAP codes (procedure 0TXTH): claimable input VAT is V0/V1/V2, and VAT that is still waiting
  // for the supplier's tax invoice is booked as deferred tax D0/D1/D2 at the same rate.
  const codeFor = (kind: string) => {
    const suffix = rate === 10 ? '2' : rate === 0 ? '0' : '1';
    return (kind === 'DEFERRED' ? 'D' : 'V') + suffix;
  };
  const mkRow = (
    value: number,
    taxKind = '',
    vendorCode = '',
    label = 'Input VAT',
    src?: DocLine,
  ) => ({
    label,
    drCr: 'S',
    docCurrencyAmt: value,
    taxCode: codeFor(taxKind),
    validFrom: '',
    taxRate: rate ? String(rate) : '7',
    // INPUT = ใบกำกับภาษี/ใบเสร็จ (เข้ารายงานภาษีซื้องวดนี้), DEFERRED = ใบแจ้งหนี้ (รอเรียกเก็บ)
    taxKind,
    // which vendor's invoice this tax belongs to — the MIRO tabs are keyed per vendor
    vendorCode,
    // Identity of the tax invoice behind this row. The Input VAT file Finance sends to SAP is one
    // row per tax invoice, so these ride on the tax row and are reviewable before export. The
    // read fills them; base amount falls back to VAT / rate when the document did not spell it out.
    issuerName: agencyNameEn(src?.extra?.issuerName),
    issuerTaxId: String(src?.extra?.issuerTaxId ?? ''),
    // Branch is 5 digits in the Input VAT file, head office = 00000. A read that returns 0 or "0"
    // must still show as 00000, so pad rather than take the value as it comes.
    issuerBranch: src ? padBranch(src.extra?.issuerBranch) : '',
    taxDocNo: String(src?.extra?.taxDocNo ?? ''),
    taxDocDate: String(src?.extra?.taxDocDate ?? ''),
    baseAmount:
      Number(src?.extra?.baseAmount) ||
      (value > 0 && rate ? Math.round((value / (rate / 100)) * 100) / 100 : 0),
  });
  // A shipping bundle carries VAT on several invoices; the read returns one "VAT" line per
  // invoice, so seed a tax row for each instead of a single row for one page's VAT.
  const vatLines = (d.lines || []).filter((l) => String(l.extCode || '').toUpperCase() === 'VAT');
  // Fallback when the read did not classify a VAT row: the document's own supplier bills us with
  // an invoice / billing note, so its VAT is only claimable once the tax invoice arrives
  // (DEFERRED). VAT on the other documents in the bundle comes from tax invoices / receipts and
  // goes straight on the input-VAT report (INPUT).
  const onInvoice = /ใบแจ้งหนี้|ใบวางบิล|invoice|billing/i.test(String(d.header.docType ?? ''));
  const vendorWords = String(d.header.vendorName ?? '')
    .replace(/บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน|company|limited|public|co\.|ltd\.?/gi, ' ')
    .split(/[\s.,()-]+/)
    .filter((w) => w.length >= 3);
  const kindOf = (l: DocLine) => {
    const given = String(l.extra?.taxKind ?? '').toUpperCase();
    if (given === 'INPUT' || given === 'DEFERRED') return given;
    const desc = String(l.desc ?? '');
    const isOwnVendor = vendorWords.length > 0 && vendorWords.some((w) => desc.includes(w));
    return isOwnVendor && onInvoice ? 'DEFERRED' : 'INPUT';
  };
  const vatRows = vatLines.length
    ? vatLines
        .map((l) => mkRow(Number(l.amount) || 0, kindOf(l), String(l.extra?.vendorCode ?? ''), 'Input VAT', l))
        .filter((r) => r.docCurrencyAmt > 0)
    : [mkRow(amt, onInvoice ? 'DEFERRED' : 'INPUT')];
  // Customs charges (import duty, excise, interior tax) are not items on the FORM, so the read
  // returns them as "DUTY" rows and they are recorded here in the Tax tab, named per row.
  const dutyRows = (d.lines || [])
    .filter((l) => isDutyRow(l))
    .map((l) =>
      mkRow(Number(l.amount) || 0, '', String(l.extra?.vendorCode ?? ''), dutyLabelEn(l.desc)),
    )
    .filter((r) => r.docCurrencyAmt > 0)
    // Import duty / excise carry no input VAT of their own — booked with VX (Input VAT Exempt).
    .map((r) => ({ ...r, taxCode: 'VX', taxRate: '0' }));
  const rows = linkDutyRows(fillMissingTaxIds([...vatRows, ...dutyRows]));
  if (!rows.length) return d;
  return { ...d, header: { ...d.header, taxItems: rows } };
}

// A tax invoice from the same issuer appears more than once in a bundle (a government receipt
// especially), and the read does not always pick the tax ID off every copy — the number is often
// printed small under the agency's name. When one row has it and another from the same issuer does
// not, copy it across rather than exporting a blank cell. Only ever copies within the same
// document, and never overwrites a value that was read.
// A duty row has no tax invoice of its own — it is a line on the SAME customs receipt as that
// vendor's VAT row. Take the receipt's issuer, tax ID, branch, number and date from that row so the
// Tax tab shows one consistent document instead of a dated VAT row beside blank duty rows. Also
// puts the label into English. Never overwrites a value that is already there.
function linkDutyRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  const source = new Map<string, T>();
  for (const r of rows) {
    if (!String(r.taxDocDate ?? '').trim()) continue;
    const key = String(r.vendorCode ?? '').trim();
    if (!source.has(key)) source.set(key, r);
  }
  return rows.map((r) => {
    const label = dutyLabelEn(r.label);
    const next: Record<string, unknown> = label === r.label ? { ...r } : { ...r, label };
    const isDuty = String(r.taxCode ?? '').toUpperCase() === 'VX';
    if (isDuty && !String(r.taxDocDate ?? '').trim()) {
      const from = source.get(String(r.vendorCode ?? '').trim());
      if (from) {
        for (const k of ['issuerName', 'issuerTaxId', 'issuerBranch', 'taxDocNo', 'taxDocDate']) {
          if (!String(next[k] ?? '').trim()) next[k] = from[k];
        }
      }
    }
    return next as T;
  });
}

function fillMissingTaxIds<T extends { issuerName?: string; issuerTaxId?: string }>(rows: T[]): T[] {
  const byIssuer = new Map<string, string>();
  for (const r of rows) {
    const name = String(r.issuerName ?? '').trim().toLowerCase();
    const id = String(r.issuerTaxId ?? '').trim();
    if (name && id && !byIssuer.has(name)) byIssuer.set(name, id);
  }
  if (!byIssuer.size) return rows;
  return rows.map((r) => {
    if (String(r.issuerTaxId ?? '').trim()) return r;
    const name = String(r.issuerName ?? '').trim();
    // Another copy of the same issuer's invoice in this bundle, then the confirmed list of
    // government-agency numbers. Never an invented value.
    const found = byIssuer.get(name.toLowerCase()) ?? AGENCY_TAX_ID[name];
    return found ? { ...r, issuerTaxId: found } : r;
  });
}

// Merges person-confirmed AI material matches into a GET .../preview response for display only
// -- moves a skipped line into `lines` (built from the chosen Deal Item + the document's own
// qty/price/unit, the same sourcing rule the backend's TryBuildMatchedLine uses) so the Material
// cards and the Send-to-Zoho confirm modal show it as matched immediately, without waiting on a
// re-fetch. Never changes what's actually sent to Zoho by itself -- that only happens once the
// same override is included as a line's materialId in the POST .../create request (see
// the Zoho step), which the backend independently re-validates against the Deal's own Items.
/* "Use & Save" learning (SAP and Zoho paths). The mapping engine (MappingEngine.MatchMaterial)
   recognises a line next time by the CUSTOMER's own wording: ExtCode = MaterialCodeCode, then
   ExtDesc = MaterialCodeName (>= 85% similar). So the row must store the DOCUMENT's code/description,
   not the SAP/Zoho English name — storing the SAP name meant the next PO never matched and the user
   had to pick the item again every time (Megachem, 6 Oct 2026, customer 1000609 / HYCE02-JP-LO-01).
   A customer can word the same item differently on different POs, so an existing row only counts
   when it would actually match THIS line; otherwise another row is added for the same SAP code. */
const normItemText = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
function customerMaterialCoversLine(m: Record<string, any>, line: { extCode?: string; desc?: string }): boolean {
  const ext = String(line.extCode ?? '').trim().toUpperCase();
  const desc = normItemText(line.desc);
  if (!ext && !desc) return true; // nothing on the line to learn from
  if (ext && String(m.MaterialCodeCode ?? '').trim().toUpperCase() === ext) return true;
  return !!desc && normItemText(m.MaterialCodeName) === desc;
}

function InvoiceChangesTable({ changes }: { changes: InvoiceChange[] }) {
  const display = (value: unknown) => value == null || value === '' ? '—'
    : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const label = (path: InvoiceChange['path']) => path.map(part => typeof part === 'number' ? part + 1 : part).join(' › ');
  return (
    <div className="tw">
      <table>
        <thead><tr><th>Field</th><th>Before</th><th>New value</th></tr></thead>
        <tbody>{changes.map(({ path, before, after }) => (
          <tr key={JSON.stringify(path)}><td>{label(path)}</td><td>{display(before)}</td><td>{display(after)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function syncInvoiceHeaderEdits(doc: DocModel, previous: DocModel): DocModel {
  const before = previous.header;
  const header = { ...doc.header };
  for (const [field, related] of [['poRef', 'PurchasingOrder'], ['PurchasingOrder', 'poRef']]) {
    if (header[field] === before[field] || header[related] !== before[related]) continue;
    const references = (value: unknown) => String(value ?? '').match(/\d{10}/g) ?? [];
    if (references(header[field]).length <= 1 && references(before[related]).length <= 1) {
      header[related] = String(header[field] ?? '').trim();
      const oldPo = references(before[field])[0] ?? references(before[related])[0];
      const newPo = references(header[field])[0];
      if (oldPo && newPo && docPosOf(before).length <= 1) {
        if (Array.isArray(header.poOrder)) header.poOrder = header.poOrder.map(value => value === oldPo ? newPo : value);
        if (Array.isArray(header.poList)) header.poList = header.poList.map(entry => entry?.po === oldPo ? { ...entry, po: newPo } : entry);
        doc = { ...doc, lines: doc.lines.map(line => line.extra?.poRef === oldPo
          ? { ...line, extra: { ...line.extra, poRef: newPo } } : line) };
      }
    }
  }
  if (header.invoiceDate !== before.invoiceDate) {
    for (const field of ['taxReportingDate', 'taxFulfillDate', 'taxDate']) {
      if (header[field] === before[field]) header[field] = header.invoiceDate;
    }
  }
  if (header.invoiceNo !== before.invoiceNo && header.headerText === before.headerText) {
    const current = String(before.headerText ?? '').trim();
    if (!current || current === itemTextFor(before).slice(0, 25)) header.headerText = itemTextFor(header).slice(0, 25);
  }
  return { ...doc, header };
}

export default function DocumentPage() {
  const { docId } = useParams<{ docId: string }>();
  const id = Number(docId);
  const navigate = useNavigate();
  const { guard, showToast } = useAppState();
  const { ocrProviders, loadOcrProviders, apDocCategories, loadApDocCategories, masters, loadMasters } =
    useMeta();
  const { me } = useOutletContext<{ me: Me | null }>();

  // Provider-agnostic document core (working doc, mapping result, and every edit that is the
  // same regardless of SAP vs Zoho). Everything else on this page -- loading, re-OCR, chat,
  // split, master-edit, and the SAP/Zoho-specific steps -- consumes these.
  const {
    doc, setDoc, map, setMap, failed, setFailed, manual, runMap,
    editHeader, editLine, editLineExtra, addLine, delLine,
    editGlItem, addGlItem, delGlItem,
    editTaxItem, addTaxItem, delTaxItem,
    editWhtItem, addWhtItem, delWhtItem,
    setManualLine, manualLineKey,
  } = useDocumentEditor(USER);
  // Where this document is posted, decided by company x module: an MGT Sales Order goes to
  // Zoho CRM, everything else (liability modules, and Sales Orders under any other company)
  // goes to SAP -- see resolveDocTarget. `isMgt` is kept as the in-file alias for "the Zoho
  // target" so the existing branches keep working during the flow split; unlike the old
  // company-only flag it is now module-aware, so an MGT user opening a non-SO document (e.g.
  // an Incoming Invoice) correctly routes to SAP. New code should call resolveDocTarget.
  const isMgt = resolveDocTarget(doc, me) === 'zoho';
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatImage, setChatImage] = useState<string | null>(null);
  const [chatProvider, setChatProvider] = useState('gemini');
  const [reocrEngine, setReocrEngine] = useState('gemini');
  const [recalculated, setRecalculated] = useState<DocModel | null>(null);
  const recalBaseline = useRef<DocModel | null>(null);
  const [pendingAiEdit, setPendingAiEdit] = useState<{ base: DocModel; changes: InvoiceChange[] } | null>(null);
  const [pendingRead, setPendingRead] = useState<{ base: DocModel; changes: InvoiceChange[] } | null>(null);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceFormVersion, setInvoiceFormVersion] = useState(0);
  const activeDocument = useRef(id);
  activeDocument.current = id;
  // "Split Sales Order" board (SO only) and the ship-to list its cards pick from.
  const [splitOpen, setSplitOpen] = useState(false);
  const splitShipTos = useSoShipToOptions({
    enabled: splitOpen && !!map,
    isMgt,
    customerCode: String(map?.header.customer?.code || ''),
    soldToSapCode: String(map?.header.customer?.sapCode || map?.header.customer?.code || ''),
    salesOrg: isMgt ? '1000' : '2000',
  });

  // Keep the working document's salesOrg in step with the active company view. The /map, /payload
  // and /post requests all send doc.header, and the backend resolves the company from
  // header.salesOrg — so for a Sales Order it must carry the CURRENT view's salesOrg (isMgt tracks
  // the "View as" dev toggle via effectiveMe), not a stale stored value or the signed-in user's own
  // company. Without this, simulating GLC still mapped/posted as the real MGT login. SO only.
  useEffect(() => {
    if (!doc || doc.module !== 'SO') return;
    const want = isMgt ? '1000' : '2000';
    if (doc.header.salesOrg !== want) editHeader('salesOrg', want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.module, doc?.header?.salesOrg, isMgt]);

  // A Customer search that comes back ambiguous (>1 candidate) gets resolved by chatting about
  // it right in the Chat to Fix Data box below, instead of a separate popup — see
  // proposeCustomerMatch/sendMatchChat. matchChatLog is appended (not persisted server-side, on
  // purpose — this is a lightweight local conversation, not a document field-fix) after the real
  // chatHistory when handed to ChatFixCard, so it reads as one continuous conversation.
  interface PendingCustomerMatch extends CustomerMatchProposal {
    /** The candidate the AI last proposed, if any — lets a plain "yes"/"ใช่" reply resolve it
     *  without another round trip. */
    lastSuggestedId?: string;
  }
  const [pendingMatch, setPendingMatch] = useState<PendingCustomerMatch | null>(null);
  const [matchChatLog, setMatchChatLog] = useState<ChatMessage[]>([]);
  // Signal to make the on-screen Zoho customer search run a query the AI chose (the AI "pressing"
  // the Search Zoho button). nonce lets the same query fire again. Read-only: the person still picks.
  const [customerSearchSignal, setCustomerSearchSignal] = useState<{ query: string; nonce: number } | undefined>();

  // modals
  const [reviewOpen, setReviewOpen] = useState(false);
  // The original file lives behind the same Bearer-token auth as every other endpoint, and a plain
  // <iframe src="/api/..."> cannot send that header — the request came back 401 and the viewer was
  // simply blank. Fetch it with the token instead and hand the iframe/img a blob URL.
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // The purchase order read from SAP for the PO Reference tab, and whether a read is in flight.
  const [poSapItems, setPoSapItems] = useState<SapPurchaseOrderItem[]>([]);
  // The PO's own header, kept so the screen can say whose purchase order this is before the
  // invoice is sent against it.
  const [poSapHead, setPoSapHead] = useState<SapPurchaseOrderHead | null>(null);
  // The goods-receipt boxes are hidden on a domestic purchase, which is not GR-based here. Kept
  // one click away rather than removed, because GR-based IV is a per-PO-item setting: a domestic
  // PO could be flagged for it one day, and then the invoice cannot be posted without them.
  const [showGrFields, setShowGrFields] = useState(false);
  const [goodsPoDetailsFor, setGoodsPoDetailsFor] = useState<number | null>(null);
  // View document: the page pictures with the frames of what was read, or the original file.
  const [viewMode, setViewMode] = useState<'frames' | 'file'>('frames');
  const [poAssigning, setPoAssigning] = useState(false);
  // Why the document could not be loaded, shown in place of a bare "Failed to load document".
  const [failedReason, setFailedReason] = useState('');
  // The three export files live behind one button so the header stays a single row — adding a
  // fourth file later costs a line in the menu, not another button competing for the width.
  const [exportOpen, setExportOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  // Close the export menu on a click anywhere outside it, and on Escape.
  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!exportMenuRef.current?.contains(e.target as Node)) setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExportOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  // Load (and release) the original file whenever the viewer is opened.
  useEffect(() => {
    if (!reviewOpen || !doc || doc.provider === 'demo') return;
    let url: string | null = null;
    let alive = true;
    setFileErr(null);
    setFileUrl(null);
    fetchBlobUrl(`/api/documents/${doc.docId}/file`)
      .then((u) => {
        url = u;
        if (alive) setFileUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch((e) => {
        if (alive) setFileErr(e?.message || 'Could not open the original file');
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [reviewOpen, doc?.docId, doc?.provider]);

  const [rawText, setRawText] = useState<string | null>(null);
  const [payload, setPayload] = useState<Record<string, any> | null>(null);
  const [vendorFilter, setVendorFilter] = useState('');
  // Multi-PO shipping bundle: the PO chip picked on the PO Reference tab ('' = all POs).
  const [selectedPo, setSelectedPo] = useState('');
  const [lineExtraIdx, setLineExtraIdx] = useState<number | null>(null);
  const [postOpen, setPostOpen] = useState(false);
  // SAP's own words when it refused the document, shown inside the confirmation dialog.
  const [postError, setPostError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  // The deferred VAT JV is being sent: the button stays disabled until SAP answers (AP, 2026-11-16).
  const [jvPosting, setJvPosting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  // The newest PO reconciliation snapshot, counted per condition, shown at the top of an AP document
  // (it used to be a toast only). poReconTick re-reads it once a new snapshot has been saved.
  const [poRecon, setPoRecon] = useState<PoReconData | null>(null);
  const [poReconLoading, setPoReconLoading] = useState(false);
  const [poReconError, setPoReconError] = useState('');
  const [poReconTick, setPoReconTick] = useState(0);
  const poReconPo =
    doc && (doc.module === 'AP' || doc.module === 'II') ? String(doc.header.poRef ?? '').trim() : '';
  const poReconDocId = doc?.docId;
  useEffect(() => {
    if (!poReconPo || poReconDocId == null) {
      setPoRecon(null);
      setPoReconError('');
      return;
    }
    let alive = true;
    setPoReconLoading(true);
    getPurchaseOrderReconciliationSummary(poReconPo, poReconDocId)
      .then((r) => { if (alive) { setPoRecon(r); setPoReconError(''); } })
      .catch((e: unknown) => {
        if (alive) setPoReconError(`PO reconciliation summary unavailable: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => { if (alive) setPoReconLoading(false); });
    return () => { alive = false; };
  }, [poReconPo, poReconDocId, poReconTick]);
  // What SAP says about each supplier invoice this (posted) document created: "A" Parked — AP still has
  // to post it — or "5" Posted. Read live, since it changes the moment AP posts. null = not read, or SAP
  // did not answer: the buttons below then stay as they were.
  const [sapInvStatus, setSapInvStatus] = useState<SapInvoiceStatusRow[] | null>(null);
  const [sapInvTick, setSapInvTick] = useState(0);
  const sapInvDocId =
    doc && (doc.module === 'AP' || doc.module === 'II') && (doc.status === 'POSTED' || doc.sapDocNos?.length)
      ? doc.docId : null;
  useEffect(() => {
    if (sapInvDocId == null) {
      setSapInvStatus(null);
      return;
    }
    let alive = true;
    getSapInvoiceStatus(sapInvDocId)
      .then((r) => { if (alive) setSapInvStatus(r.invoices); })
      .catch(() => { if (alive) setSapInvStatus(null); });
    return () => { alive = false; };
  }, [sapInvDocId, sapInvTick]);
  const sapStepRef = useRef<SalesOrderStepHandle | null>(null);
  const zohoStepRef = useRef<SalesOrderStepHandle | null>(null);
  // Mapping owns the selected Deal/Ship-to seam; the Zoho Step owns preview, editable payload,
  // posting state, result, and its payload modal.
  const [selectedDealId, setSelectedDealId] = useState('');
  const [resolvedDeal, setResolvedDeal] = useState<ZohoDeal | null>(null);
  const [selectedZohoShipTo, setSelectedZohoShipTo] = useState<ZohoShipToInfo | null>(null);

  const [masterEdit, setMasterEdit] = useState<MasterEditState | null>(null);

  // GLC Sales Order — per-line Sales Employee (SD item custom field YY1_SDSalesEmployeeI_SDI).
  // salesEmps: the full pick list (DB master + live SAP), loaded once. lineSalesEmpSuggest: the
  // history-based suggestion per line (who handled this customer+material last time), shown as a hint.
  // salesEmpAutoRef guards the auto-fill effect so it runs once per set of matched materials.
  const [salesEmps, setSalesEmps] = useState<SapSalesEmployee[]>([]);
  const [lineSalesEmpSuggest, setLineSalesEmpSuggest] = useState<Record<number, SapSalesEmployeeSuggestion | null>>({});
  const salesEmpAutoRef = useRef<string>('');

  // Load document on mount / id change.
  useEffect(() => {
    let alive = true;
    setDoc(null);
    setVendorFilter('');
    setPendingAiEdit(null);
    setPendingRead(null);
    setInvoiceBusy(false);
    setMap(null);
    setFailed(false);
    setPendingMatch(null);
    setMatchChatLog([]);
    manual.current = { header: {}, lines: {} };
    loadOcrProviders();
    loadMasters();
    (async () => {
      let reason = '';
      const d = await guard(async () => {
        try {
          return await getDocument(id);
        } catch (e) {
          // Keep why it failed. "Failed to load document" on its own sends people hunting
          // through the API logs for what is usually a stale link to a document that is not
          // there — the id and the status say it outright.
          reason = e instanceof ApiError && e.status === 404
            ? `Document #${id} does not exist. The link may be from an older session — open it from the Invoice List instead.`
            : e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (!alive) return;
      if (!d) {
        setFailedReason(reason || `Document #${id} could not be loaded.`);
        setFailed(true);
        return;
      }
      // Re-reading always uses Gemini (ChatGPT Vision removed 4 Nov 2026), whatever read the document first.
      setReocrEngine('gemini');
      const withTax = seedGlItems(seedTaxItems(seedWhtItems(d)));
      const seeded = seedHeaderText(seedDeliveryConditions(seedPoItems(seedRefDocument(seedHeaderTaxCode(withTax)))));
      recalBaseline.current = seeded;
      setRecalculated(null);
      setDoc(seeded);
      if (d.module === 'AP') loadApDocCategories();
      try {
        const chat = await getChat(d.docId);
        if (alive) setChatHistory(chat);
      } catch {
        /* ignore */
      }
      if (d.mapStatus) runMap(true, seeded);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // GLC Sales Order: load the full Sales Employee pick list once (Ms_User.PersonID + live SAP).
  // MGT/Zoho and non-SO documents don't use it. Best-effort — an empty list just means the per-line
  // picker shows only whatever history suggested. (Declared here, above the early returns below, so
  // the hook order stays stable on every render — React requires every hook to run unconditionally.)
  useEffect(() => {
    if (isMgt || !doc || doc.module !== 'SO') return;
    let alive = true;
    getSapSalesEmployees()
      .then((r) => { if (alive) setSalesEmps(r.results || []); })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMgt, doc?.module]);

  // GLC Sales Order: once the mapping is in, look up who was the Sales Employee the LAST time this
  // customer bought each matched material, and auto-fill the line with it (the person can still
  // change it via the per-line picker). Runs once per set of matched material codes (salesEmpAutoRef),
  // fetches every line's suggestion in parallel, then persists all found suggestions with ONE re-map.
  // Only fills lines that don't already have a chosen sales employee, so it never overwrites a manual
  // pick and converges (after the re-map the filled lines are no longer empty).
  useEffect(() => {
    if (isMgt || !doc || doc.module !== 'SO' || !map) return;
    const cust = map.header.customer?.sapCode || map.header.customer?.code;
    if (!cust) return;
    const sig = doc.docId + '|' + (map.lines || []).map((m) => m?.code || '').join(',');
    if (salesEmpAutoRef.current === sig) return;
    salesEmpAutoRef.current = sig;

    let alive = true;
    (async () => {
      const targets: { i: number; code: string }[] = [];
      doc.lines.forEach((l, i) => {
        const code = map.lines?.[i]?.code;
        const has = (l.extra as Record<string, string> | undefined)?.salesEmployee;
        if (code && !has) targets.push({ i, code });
      });
      if (!targets.length) return;
      const results = await Promise.all(
        targets.map((t) =>
          getSapLastSalesEmployee(cust, t.code)
            .then((r) => ({ i: t.i, s: r.suggestion }))
            .catch(() => ({ i: t.i, s: null as SapSalesEmployeeSuggestion | null })),
        ),
      );
      if (!alive) return;
      const suggMap: Record<number, SapSalesEmployeeSuggestion | null> = {};
      results.forEach((r) => { suggMap[r.i] = r.s; });
      setLineSalesEmpSuggest((prev) => ({ ...prev, ...suggMap }));

      const found = results.filter((r) => r.s && r.s.personId);
      if (!found.length) return;
      const lines = doc.lines.slice();
      found.forEach((r) => {
        lines[r.i] = { ...lines[r.i], extra: { ...(lines[r.i].extra || {}), salesEmployee: r.s!.personId } };
      });
      const updated = { ...doc, lines };
      setDoc(updated);
      await runMap(true, updated);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMgt, doc?.docId, map]);

  // The matched vendor's abbreviation from the master. Kept on the header (vendorShortName) so the
  // generated texts use it; texts that were generated with the old prefix move over with it.
  const vendorAbbr = (() => {
    if (!doc || !masters || doc.module === 'SO') return '';
    const code = String(map?.header.vendor?.code || doc.partnerCode || '').trim();
    const row = code ? (masters.vendors || []).find((v) => String(v.VendorCode ?? '').trim() === code) : undefined;
    return String(row?.ShortName ?? '').trim().toUpperCase();
  })();
  useEffect(() => {
    if (!doc || doc.module === 'SO' || !map) return;
    if (['POSTED', 'SPLIT', 'PARTIAL', 'POSTING'].includes(String(doc.status))) return;
    const hh = doc.header as Record<string, any>;
    const prev = String(hh.vendorShortName ?? '').trim().toUpperCase();
    if (prev === vendorAbbr) return;
    const oldPrefix = (prev || firstWordOf(hh.vendorName)) + ',INV.';
    const newPrefix = (vendorAbbr || firstWordOf(hh.vendorName)) + ',INV.';
    const fix = (t: unknown, max: number) => {
      const v = String(t ?? '');
      return oldPrefix.length > 5 && v.toUpperCase().startsWith(oldPrefix)
        ? (newPrefix + v.slice(oldPrefix.length)).slice(0, max)
        : v;
    };
    const header: Record<string, any> = { ...hh, vendorShortName: vendorAbbr };
    if (hh.headerText) header.headerText = fix(hh.headerText, 25);
    if (Array.isArray(hh.glItems))
      header.glItems = (hh.glItems as Array<Record<string, any>>).map((g) =>
        g.itemText ? { ...g, itemText: fix(g.itemText, 50) } : g);
    setDoc({ ...doc, header });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.docId, vendorAbbr, map?.header.vendor?.code]);

  /* Payment tab as SAP shows it (AP, 2026-11-18, PRD 5105601505: Pyt Terms 5004 / 30 days,
     BaselineDt 06.11.2025 = the invoice date, Due on 06.12.2025). Filled only where empty:
     - Pyt Terms key: the words on the paper when they match ONE term of the master exactly
       ("30 days" -> 5004), else the matched vendor's own terms from the vendor master. Sent as the
       key, so SAP no longer falls back to whatever the PO carries (TEST took 1001, 0 days).
     - Baseline Date: the invoice date (an overseas supplier's goods, vendor 2xxxxxx: the posting date).
     - Due Date: baseline + N days, for a plain "N Days" term only; anything that counts from
       another date (B/L, end of month) is left to SAP. */
  const vendorTermsCode = (() => {
    if (!doc || !masters || doc.module === 'SO') return '';
    const code = String(map?.header.vendor?.code || doc.partnerCode || '').trim();
    const row = code ? (masters.vendors || []).find((v) => String(v.VendorCode ?? '').trim() === code) : undefined;
    return String(row?.PaymentTerms ?? '').trim();
  })();
  useEffect(() => {
    if (!doc || doc.module === 'SO' || !masters) return;
    if (['POSTED', 'SPLIT', 'PARTIAL', 'POSTING'].includes(String(doc.status))) return;
    const hh = doc.header as Record<string, any>;
    const terms = ((masters as Record<string, any>).paymentterms || []) as Array<Record<string, any>>;
    const norm = (t: unknown) => String(t ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const next: Record<string, any> = {};
    const existingCode = normalizePaymentTermCode(hh.paymentTermsCode);
    if (!existingCode) {
      const txt = norm(paymentTermDescription(hh.paymentTerms));
      const choices = paymentTermOptions(terms);
      const exactCode = choices.find(term => norm(term.code) === txt);
      const hits = txt ? choices.filter(term => norm(term.description) === txt) : [];
      const code = exactCode?.code ?? (hits.length === 1 ? hits[0].code : normalizePaymentTermCode(vendorTermsCode));
      if (code || hh.paymentTermsCode) next.paymentTermsCode = code;
    }
    const vendorCode = String(map?.header.vendor?.code ?? (doc as Record<string, any>).partnerCode ?? '').trim();
    if (!String(hh.baselineDate ?? '').trim()) {
      const base = /^2\d/.test(vendorCode) && isInventoryPoDoc(doc)
        ? String(hh.postingDate ?? '').trim()
        : String(hh.invoiceDate ?? '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(base)) next.baselineDate = base;
    }
    const base = String(next.baselineDate ?? hh.baselineDate ?? '').trim();
    const code = String(next.paymentTermsCode ?? hh.paymentTermsCode ?? '').trim();
    if (doc.module !== 'AP' && !String(hh.dueDate ?? '').trim() && /^\d{4}-\d{2}-\d{2}$/.test(base) && code) {
      const text = String(terms.find((t) => String(t.Code ?? '').trim() === code)?.Text ?? '');
      const m = /^\s*(?:within\s+)?(\d{1,3})\s*days?(?:\s+(?:net|due\s+net))?\s*$/i.exec(text);
      if (m) {
        const d = new Date(`${base}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + Number(m[1]));
        next.dueDate = d.toISOString().slice(0, 10);
      }
    }
    if (!Object.keys(next).length) return;
    setDoc({ ...doc, header: { ...hh, ...next } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.docId, masters, map?.header.vendor?.code, vendorTermsCode, doc?.header.invoiceDate, doc?.header.postingDate, doc?.header.paymentTerms, doc?.header.paymentTermsCode]);

  /* Goods keyed against the PO: the G/L row's Item Text and the Basic Data Text were generated
     while Invoice No. still held the PO ("KCC,INV.2230000565"); the supplier's real invoice
     (KCCCI260715-012, from the import declaration) came afterwards and the texts kept the PO.
     A text that is exactly "<abbr>,INV.<this document's PO>" is moved to the invoice number;
     anything somebody typed is left alone. Shipping bundles are not touched: there Invoice No. is
     the forwarder's, not the goods supplier's. */
  useEffect(() => {
    if (!doc || (doc.module !== 'AP' && doc.module !== 'II') || !isInventoryPoDoc(doc)) return;
    if (['POSTED', 'SPLIT', 'PARTIAL', 'POSTING'].includes(String(doc.status))) return;
    const hh = doc.header as Record<string, any>;
    const inv = String(hh.invoiceNo ?? '').trim();
    const pos = new Set([hh.poRef, hh.PurchasingOrder].flatMap((v) => String(v ?? '').match(/\d{10}/g) ?? []));
    if (!inv || pos.size === 0 || pos.has(inv) || /^2[12]30\d{6}$/.test(inv)) return;
    let changed = false;
    const fix = (t: unknown, max: number) => {
      const v = String(t ?? '');
      const m = /^(.+,INV\.)(\d{10})$/i.exec(v.trim());
      if (!m || !pos.has(m[2])) return v;
      changed = true;
      return (m[1] + inv).slice(0, max);
    };
    const header: Record<string, any> = { ...hh };
    if (hh.headerText) header.headerText = fix(hh.headerText, 25);
    if (Array.isArray(hh.glItems))
      header.glItems = (hh.glItems as Array<Record<string, any>>).map((g) =>
        g.itemText ? { ...g, itemText: fix(g.itemText, 50) } : g);
    if (changed) setDoc({ ...doc, header });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.docId, doc?.header.invoiceNo, doc?.header.glItems, doc?.header.headerText]);

  /* Posting Date follows the goods receipt (AP, 2026-11-24).

     Basic Data Posting Date used to be the day the file was uploaded, so a goods invoice for a
     receipt booked earlier showed a date that matched neither the receipt nor the supplier's
     invoice (doc 982: invoice 20.10, upload 18.11). Accounting wants it read from the GR: the
     receipt's posting date is taken from SAP's material document - the same list the PO Reference
     tab offers - and written to Posting Date. Only Posting Date moves; Document Date and the tax
     dates stay on the supplier's invoice date (FF/785).

     Which receipt: the one named in Goods Receipt (Material Doc.); with none named, the latest
     receipt of the PO that has not been reversed (once only). header.postingDateGr remembers which
     receipt was applied, so a date typed afterwards is not written over, and picking another
     receipt applies that receipt's date. A document without the mark whose Posting Date is already
     more than a day from the day it was created counts as typed by hand and is left alone. Nothing
     changes when SAP cannot be reached, the PO has no receipt or the receipt was reversed - the
     upload date stays. For an overseas PO the Due Calculation Base Date was seeded from the same
     Posting Date: while it still equals the old Posting Date it moves with it, and the due date by
     the same number of days. A posted document is never touched. */
  const grPoNo = doc ? poNumberOf(doc.header as Record<string, any>).split(/[,\s]+/)[0] || '' : '';
  const grMatDoc = String(doc?.header.refMatDoc ?? '').trim();
  const grYear = String(doc?.header.refMatDocYear ?? '').trim();
  const miroGoods = !!doc && usesMiroGoodsPostingDate(doc);
  const grLocked = ['POSTED', 'SPLIT', 'PARTIAL', 'POSTING'].includes(String(doc?.status));
  const goodsVendor = String(map?.header.vendor?.code || doc?.partnerCode || doc?.header.vendorCode || '').trim();
  type GoodsTaxDecision = { code: string; issue: string; taxRows?: Record<string, unknown>[] };
  const [goodsTaxCheck, setGoodsTaxCheck] = useState<{ key: string; decision: GoodsTaxDecision }>();
  const goodsTaxInput = doc && miroGoods && !grLocked && goodsVendor ? JSON.stringify({
    vendorCode: goodsVendor,
    header: {
      refDocType: doc.header.refDocType,
      vendorTaxId: doc.header.vendorTaxId,
      vatAmount: doc.header.vatAmount,
      subTotal: doc.header.subTotal,
      invoiceNo: doc.header.invoiceNo,
      invoiceDate: doc.header.invoiceDate,
      vendorName: doc.header.vendorName,
      vatRate: doc.header.vatRate,
      taxItems: doc.header.taxItems,
    },
    lines: doc.lines.map(({ amount, extCode, extra }) => ({ amount, extCode, extra })),
  }) : '';
  const goodsTaxKey = doc?.docId + '|' + goodsTaxInput;
  const checkedGoodsTax = goodsTaxCheck?.key === goodsTaxKey ? goodsTaxCheck.decision : undefined;
  const goodsTaxCode = checkedGoodsTax?.code || '';
  const goodsTaxIssue = !goodsVendor ? 'Match the goods supplier before checking its SAP tax details.'
    : checkedGoodsTax?.issue ?? 'Checking the supplier country and tax registration in SAP.';
  useEffect(() => {
    if (!doc?.docId || !goodsTaxInput) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const decision = await apiClient.post<GoodsTaxDecision>(
          '/api/documents/' + doc.docId + '/goods-tax', JSON.parse(goodsTaxInput));
        if (active) setGoodsTaxCheck({ key: goodsTaxKey, decision });
      } catch {
        if (active) setGoodsTaxCheck({ key: goodsTaxKey, decision: {
          code: '', issue: 'Could not verify the supplier tax details in SAP. Reload the document to retry.',
        } });
      }
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [doc?.docId, goodsTaxInput, goodsTaxKey]);
  useEffect(() => {
    if (!goodsTaxCode) return;
    setDoc(current => {
      if (current !== doc || !current) return current;
      const header = current.header;
      const glItems = (header.glItems || []).map((row: Record<string, unknown>) => {
        const vendor = String(row.vendorCode ?? '').trim();
        const isGoodsSummary = ['C', 'H'].includes(String(row.drCr ?? '').trim().toUpperCase())
          && String(row.glAccount ?? '').trim() === GL_PO_GOODS
          && num(row.amount) === num(header.totalAmount) && (!vendor || vendor === goodsVendor);
        return isGoodsSummary && row.taxCode !== goodsTaxCode ? { ...row, taxCode: goodsTaxCode } : row;
      });
      const calculateTax = '';
      const taxItems = checkedGoodsTax?.taxRows ?? header.taxItems;
      const sameTaxItems = JSON.stringify(taxItems) === JSON.stringify(header.taxItems);
      if (header.taxCode === goodsTaxCode && header.calculateTax === calculateTax && sameTaxItems
        && glItems.every((row: Record<string, unknown>, index: number) => row === header.glItems?.[index])) return current;
      return { ...current, header: { ...header, taxCode: goodsTaxCode, calculateTax, glItems, taxItems } };
    });
  }, [doc, checkedGoodsTax, goodsTaxCode, goodsVendor, setDoc]);
  const [grRefresh, refreshGr] = useState(0);
  const [miroGr, setMiroGr] = useState<{ key: string; date?: string; error?: string }>();
  const grKey = JSON.stringify([doc?.docId, grPoNo, grMatDoc, grYear, grRefresh]);
  const checkedGr = miroGr?.key === grKey ? miroGr : undefined;
  const miroGrIssue = !grPoNo ? 'Enter the Purchasing Order in PO Reference.'
    : !grMatDoc ? 'Select a Goods Receipt (Material Doc.) in PO Reference.'
    : checkedGr?.error ?? (!checkedGr?.date ? 'Waiting for the Goods Receipt Posting Date from SAP.' : '');
  const grVendorCode = String(map?.header.vendor?.code ?? doc?.partnerCode ?? '').trim();
  useEffect(() => {
    const docId = doc?.docId;
    if (!docId || !miroGoods || grLocked || !grMatDoc || !/^\d{10}$/.test(grPoNo)) return;
    let cancelled = false;
    void (async () => {
      try {
        type GrRow = { matDoc: string; year: string; postingDate: string; reversed: boolean };
        const result = await apiClient.get<{ configured: boolean; receipts: GrRow[] }>(
          `/api/sap/po/${encodeURIComponent(grPoNo)}/goods-receipts?miroGoods=true`);
        if (cancelled) return;
        const matches = result.receipts.filter(gr => gr.matDoc === grMatDoc && (!grYear || gr.year === grYear));
        const gr = matches.length === 1 ? matches[0] : undefined;
        if (!result.configured || !gr || !gr.year || gr.reversed || !/^\d{4}-\d{2}-\d{2}$/.test(gr.postingDate)) {
          setMiroGr({ key: grKey, error: gr?.reversed
            ? `Goods Receipt ${grMatDoc}/${gr.year} has been reversed. Check PO Reference.`
            : `Could not verify the Posting Date for Goods Receipt ${grMatDoc}. Check the Material Doc. and Fiscal Year in PO Reference.` });
          return;
        }
        setMiroGr({ key: grKey, date: gr.postingDate });
        setDoc(current => {
          if (current?.docId !== docId) return current;
          const header = current.header;
          const oldDate = String(header.postingDate ?? '').trim();
          const oldBase = String(header.baselineDate ?? '').trim();
          const next: DocModel['header'] = { ...header, postingDate: gr.postingDate };
          if (/^2\d/.test(grVendorCode) && oldDate !== gr.postingDate && oldDate && oldBase === oldDate) {
            next.baselineDate = gr.postingDate;
            const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
            const due = day(String(header.dueDate ?? '').trim());
            const previous = day(oldDate);
            if (Number.isFinite(due) && Number.isFinite(previous))
              next.dueDate = new Date(due + day(gr.postingDate) - previous).toISOString().slice(0, 10);
          }
          return { ...current, header: next };
        });
      } catch {
        if (!cancelled) setMiroGr({ key: grKey, error: 'Could not read Goods Receipt from SAP. Use the GR refresh button in PO Reference to retry.' });
      }
    })();
    return () => { cancelled = true; };
  }, [doc?.docId, miroGoods, grLocked, grPoNo, grMatDoc, grYear, grKey, grVendorCode, setDoc]);
  const grDone = useRef('');
  useEffect(() => {
    if (!doc || miroGoods || (doc.module !== 'AP' && doc.module !== 'II') || !isInventoryPoDoc(doc)) return;
    if (['POSTED', 'SPLIT', 'PARTIAL', 'POSTING'].includes(String(doc.status))) return;
    if (!/^\d{10}$/.test(grPoNo)) return;
    const mark = String((doc.header as Record<string, any>).postingDateGr ?? '');
    if (grMatDoc ? mark === grMatDoc : mark !== '') return;
    const runKey = `${doc.docId}|${grPoNo}|${grMatDoc}`;
    if (grDone.current === runKey) return;
    let cancelled = false;
    void (async () => {
      type GrRow = { matDoc: string; year: string; postingDate: string; reversed: boolean };
      let receipts: GrRow[] = [];
      try {
        const r = await apiClient.get<{ configured: boolean; receipts: GrRow[] }>(
          `/api/sap/po/${encodeURIComponent(grPoNo)}/goods-receipts`);
        receipts = r.configured ? r.receipts : [];
      } catch { /* SAP cannot be reached: the upload date stays */ }
      if (cancelled) return;
      grDone.current = runKey;
      const gr = grMatDoc ? receipts.find((x) => x.matDoc === grMatDoc) : receipts.find((x) => !x.reversed);
      if (!gr || gr.reversed || !/^\d{4}-\d{2}-\d{2}$/.test(gr.postingDate)) return;
      const day = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
      setDoc((cur) => {
        if (!cur || cur.docId !== doc.docId) return cur;
        const c = cur.header as Record<string, any>;
        if (String(c.postingDateGr ?? '') === gr.matDoc) return cur;
        const oldPd = String(c.postingDate ?? '').trim();
        const created = String(cur.createdAt ?? '');
        const typedByHand = !String(c.postingDateGr ?? '')
          && /^\d{4}-\d{2}-\d{2}/.test(created) && /^\d{4}-\d{2}-\d{2}/.test(oldPd)
          && Math.abs(day(oldPd) - day(created)) > 86400000;
        const next: Record<string, any> = { postingDateGr: gr.matDoc };
        if (!typedByHand && oldPd !== gr.postingDate) {
          next.postingDate = gr.postingDate;
          const vendorCode = String(map?.header.vendor?.code ?? cur.partnerCode ?? '').trim();
          const oldBase = String(c.baselineDate ?? '').trim();
          if (/^2\d/.test(vendorCode) && oldPd && oldBase === oldPd) {
            next.baselineDate = gr.postingDate;
            const due = String(c.dueDate ?? '').trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(due))
              next.dueDate = new Date(day(due) + (day(gr.postingDate) - day(oldBase))).toISOString().slice(0, 10);
          }
        }
        return { ...cur, header: { ...c, ...next } };
      });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.docId, doc?.status, grPoNo, grMatDoc, miroGoods]);

  if (failed)
    return (
      <div className="card">
        <div className="empty">
          <p>{failedReason || 'Failed to load document'}</p>
          <button className="btn sm ghost" onClick={() => navigate('/list/AP')}>
            <i className="fa-solid fa-list" /> Go to Invoice List
          </button>
        </div>
      </div>
    );
  if (!doc || !masters) return <div className="card"><div className="empty">Loading…</div></div>;

  const h = doc.header;
  const invoicePaymentTerms = paymentTermOptions(masters?.paymentterms);
  // One shipping bundle for several purchase orders (one FORM SHIPPING EXPENSE per PO): every PO
  // of the bundle in its posting order, and whether this document is such a bundle.
  const docPos = docPosOf(h as Record<string, any>);
  const multiPo = docPos.length > 1 && ['2', '3'].includes(String(h.refDocType ?? '').trim());
  // Cost rows (not VAT / WHT, non-zero) of a multi-PO bundle, by the PO their FORM names.
  const multiPoCostRows = multiPo
    ? (doc.lines || []).map((l, i) => ({ l, i })).filter(({ l }) =>
        (Number(l.amount) || 0) !== 0
        && !['VAT', 'WHT', 'DUTY'].includes(String(l.extCode ?? '').trim().toUpperCase())
        && !/^\s*(VAT|WITHHOLDING)/i.test(String(l.desc ?? '')))
    : [];
  const unplacedPoRows = multiPoCostRows.filter(({ l }) => !docPos.includes(poOfLine(l)));
  const setPoOrder = (order: string[]) =>
    setDoc((d) => (d ? { ...d, header: { ...d.header, poOrder: order } } : d));
  // For a Sales Order the company context follows the CURRENT view — `isMgt` already tracks the
  // "View as" dev toggle through effectiveMe (AppLayout), so an admin simulating GLC actually
  // maps/posts as GLC (salesOrg 2000), not as their own signed-in company or a stale stored
  // salesOrg. A real GLC user's SO resolves the same way. Non-SO modules keep the original
  // resolution (stored value → the user's own SalesOrg → the isMgt fallback).
  const salesOrg = doc.module === 'SO'
    ? (isMgt ? '1000' : '2000')
    : (h.salesOrg || me?.salesOrganization || (isMgt ? '1000' : '2000'));
  const companyCode = doc.module === 'SO' ? salesOrg : (me?.sapCompanyCode || salesOrg);
  const posted = doc.status === 'POSTED';
  const isSplit = doc.status === 'SPLIT';
  // Some of this document's delivery-date Sales Orders are already in SAP/Zoho: locked like a posted
  // document (editing would diverge from what was sent) — only "send the remaining ones" is allowed.
  // POSTING = another request is sending this document right now: locked like a partly posted one.
  const partial = doc.status === 'PARTIAL' || doc.status === 'POSTING';
  // A split parent must be read-only: its lines now live in the child Sales Orders, so editing it
  // would diverge from what was actually created. `locked` gates every editing surface (header/detail/
  // mapping/tax/wht/gl) for BOTH posted and split, while `posted` alone still drives the posted-only
  // UI (the "sent to SAP" banner, step 3). Split shows its own banner + status below.
  const locked = posted || isSplit || partial;
  // Ship-to of one SO Group (Sales Order step's group table). Stored on the header as
  // soGroupShipTos[soGroup] -- null clears it so the group falls back to the document's ship-to --
  // and saved through the silent re-map like the per-line Delivery Date / SO Group edits. The
  // backend does not treat this key as a header text edit, so the matched customer is kept.
  const setGroupShipTo = (soGroup: string, data: Record<string, unknown> | null) => {
    if (locked) return;
    const current = { ...((doc.header.soGroupShipTos as Record<string, unknown>) || {}) };
    if (data) current[soGroup] = data;
    else delete current[soGroup];
    const next = { ...doc, header: { ...doc.header, soGroupShipTos: current } };
    setDoc(next);
    void runMap(true, next);
  };
  // GLC VAT mode from the Step 3 summary (header.vatMode) -- saved the same silent way; 'include'
  // makes the backend send each price ÷ 1.07 (see SapPayloadBuilder).
  // "Change unit" popup (GLC Step 3): the line's unit, quantity and price change together so the
  // amount stays the same (350 KG x 500 -> 7 DR x 25,000), saved through the silent re-map.
  const fixLineUnit = (index: number, fix: { uom: string; qty: number; price: number; amount: number }) => {
    if (locked || !doc.lines[index]) return;
    const lines = doc.lines.slice();
    lines[index] = { ...lines[index], uom: fix.uom, qty: fix.qty, price: fix.price, amount: fix.amount };
    const next = { ...doc, lines };
    setDoc(next);
    void runMap(true, next);
  };
  // GLC freight charge (SHIPPING / ค่าขนส่ง): the person's call on a line -- 'freight' = send its amount
  // as the Freight condition on the Sales Order header, 'item' = map it to a Material as usual.
  // Stored on the line (extra.charge) and saved through the same silent re-map.
  const setLineCharge = (index: number, value: 'freight' | 'item' | '') => {
    if (locked || !doc.lines[index]) return;
    const lines = doc.lines.slice();
    lines[index] = { ...lines[index], extra: { ...(lines[index].extra || {}), charge: value } };
    const next = { ...doc, lines };
    setDoc(next);
    void runMap(true, next);
    showToast(value === 'freight' ? `Row ${index + 1} will be sent as Freight` : `Row ${index + 1} is an item again`, 'success');
  };
  // How the freight is shared between the Sales Orders (Step 3); null = all on the first one.
  const setFreightSplit = (split: Record<string, number> | null) => {
    if (locked) return;
    const header = { ...doc.header };
    if (split) header.soGroupFreight = split;
    else delete header.soGroupFreight;
    const next = { ...doc, header };
    setDoc(next);
    void runMap(true, next);
  };
  const setVatMode = (mode: string) => {
    if (locked || doc.header.vatMode === mode) return;
    const next = { ...doc, header: { ...doc.header, vatMode: mode } };
    setDoc(next);
    void runMap(true, next);
  };
  // Save from the Split Sales Order board: each line's SO Group + each Sales Order's ship-to, in one
  // silent re-map (which stores them). Group "1" is stored blank, like a line never split.
  const saveSplit = (groups: string[], shipTos: Record<string, Record<string, unknown>>) => {
    if (locked) return;
    const lines = doc.lines.map((l, i) => ({
      ...l,
      extra: { ...(l.extra || {}), soGroup: groups[i] && groups[i] !== '1' ? groups[i] : '' },
    }));
    const next = { ...doc, lines, header: { ...doc.header, soGroupShipTos: shipTos } };
    setDoc(next);
    setSplitOpen(false);
    void runMap(true, next);
    const n = new Set(groups).size;
    showToast(n > 1 ? `Items split into ${n} Sales Orders` : 'All items are on one Sales Order', 'success');
  };
  // Uploaded file of a never-posted document is removed after the retention period (FileCleanupWorker).
  const retention = fileRetention(doc, doc.retentionHours);
  const fileExpired = retention.kind === 'expired';
  const glItems = h.glItems || [];
  const showDetail = doc.module !== 'II' && doc.module !== 'PODP';
  const showGlItems = doc.module === 'AP' || doc.module === 'II';

  // Document-editing handlers (patchDoc / header / line / GL / Tax / WHT + setManualLine) now
  // live in useDocumentEditor and are destructured above.

  const setManualHeader = (k: string, v: string) => {
    manual.current.header[k] = v;
    if (k === 'customer') {
      manual.current.header.shipTo = '';
      // a different customer invalidates any prior "no ship-to" fallback choice (GLC)
      manual.current.header.shipToFallback = '';
      setSelectedZohoShipTo(null);
    }
    // picking a real ship-to supersedes the "use sold-to / omit" fallback choice (GLC)
    if (k === 'shipTo') {
      if (v) manual.current.header.shipToFallback = '';
      setSelectedZohoShipTo(null);
    }
    runMap(true);
  };

  // Same comparison the mapping engine uses (MappingHelpers.Norm): lower-case, legal-entity words
  // stripped, only a-z / 0-9 / Thai kept — so "MILOTT LABORATORIES CO., LTD." and
  // "Milott Laboratories Co.,Ltd." count as the same name.
  const normName = (v: unknown) =>
    String(v ?? '')
      .toLowerCase()
      .replace(/บริษัท|จำกัด|มหาชน|หจก\.|ห้างหุ้นส่วนจำกัด|co\.,?\s*ltd\.?|company|limited|public|pcl\.?|corp\.?|inc\.?/g, '')
      .replace(/[^a-z0-9\u0E00-\u0E7F]/g, '');

  // A customer picked by hand on the Customer card (candidate list or "Select master mapping"):
  // besides matching this document, REMEMBER the document's customer name for that code (7 Oct
  // 2026). If no master row of that code already carries this name in CompanyName, a new row is
  // added (copy of the code's existing row, CompanyName = the name on this document), so the next
  // document written the same way — e.g. a branch that uses the English name — maps by itself.
  const pickHeader = (k: string, v: string) => {
    setManualHeader(k, v);
    if (k !== 'customer' || !v || doc.module !== 'SO') return;
    const docName = (h.customerName || '').trim();
    if (!normName(docName)) return;
    const sameCode = masters.customers.filter(
      (c) => String(c.ComcompyCodeSAP ?? '').trim() === v && String(c.SalesOrg) === companyCode,
    );
    if (sameCode.length === 0 || sameCode.some((c) => normName(c.CompanyName) === normName(docName))) return;
    // Mapping this document is immediate, but adding the OCR name as a permanent customer alias is
    // a separate decision. Everyone who can map may still teach the master; confirmation prevents
    // an OCR typo or an accidental customer click from silently affecting future documents.
    if (!window.confirm(
      `Use customer ${v} for this document and remember the name "${docName}" for future documents?`,
    )) return;
    const base = sameCode[0];
    void (async () => {
      try {
        await createMaster('customers', {
          SalesOrg: companyCode,
          ComcompyCodeSAP: v,
          CompanyName: docName,
          CompanyNameSAP: base.CompanyNameSAP ?? '',
          TaxId: base.TaxId || h.customerTaxId || '',
          Branch: base.Branch ?? '',
          DistChannel: base.DistChannel ?? '',
          Division: base.Division ?? '',
          Currency: base.Currency ?? '',
          PaymentTerms: base.PaymentTerms ?? '',
          IsActive: 1,
        });
        await loadMasters(true);
        showToast(`Remembered "${docName}" for customer ${v}`);
      } catch {
        // Best-effort: the match on this document already stands; only the "remember" step failed.
      }
    })();
  };

  // GLC: apply the SAP sales area the person picked (or the single one auto-used) on the Customer
  // card — persists DistributionChannel / Division / Sales Group onto the document header (so the
  // SAP payload uses them) and re-maps. Values live on the header, not as a manual match override,
  // because the payload is rebuilt from the stored header (see PayloadForAsync / HeaderJson).
  const setSalesArea = (fields: { distChannel?: string; division?: string; salesGroup?: string }) =>
    guard(async () => {
      const updated = { ...doc, header: { ...doc.header, ...fields } };
      setDoc(updated);
      await runMap(true, updated);
    });

  // GLC: record which sales person handled/verified THIS line's mapping. Stored in the line's
  // `extra` bag (extra.salesEmployee) so it survives the DB round-trip and is emitted per item as the
  // SAP custom field YY1_SDSalesEmployeeI_SDI. Re-maps to persist (same reason as setSalesArea — the
  // payload is rebuilt from the stored document at send time).
  const setLineSalesEmployee = (i: number, personId: string) =>
    guard(async () => {
      const lines = doc.lines.slice();
      lines[i] = { ...lines[i], extra: { ...(lines[i].extra || {}), salesEmployee: personId } };
      const updated = { ...doc, lines };
      setDoc(updated);
      await runMap(true, updated);
    });

  const learn = (i: number) =>
    guard(async () => {
      const code = map?.lines[i]?.code;
      const l = doc.lines[i];
      if (!code) return;
      await learnMaterial(doc.docId, {
        partnerCode: doc.partnerCode,
        extCode: l.extCode,
        extDesc: l.desc,
        materialCode: code,
      });
      await loadMasters(true);
      showToast('Saved to Master Mapping — the system will match it automatically next time', 'success');
      await runMap(true);
    });

  const isInvoice = doc.module === 'AP' || doc.module === 'II';
  const doReocr = () =>
    guard(async () => {
      if (isInvoice) {
        if (invoiceBusy || locked || posting) return;
        setInvoiceBusy(true);
        try {
          const read = await reocrDocument(doc.docId, reocrEngine, USER, true);
          if (activeDocument.current !== doc.docId) return;
          if (read.provider === 'failed') {
            showToast(read.confidenceNote || 'Could not re-read the document.', 'error');
            return;
          }
          if (miroGoods) refreshGr(version => version + 1);
          const edited = recalBaseline.current?.docId === doc.docId ? invoiceChanges(recalBaseline.current, doc) : [];
          const changes = invoiceChanges(doc, missingInvoiceFields(doc, seedTaxItems(read))).filter(({ path }) =>
            !(miroGoods && path[0] === 'header' && path[1] === 'postingDate')
            && !edited.some(edit => edit.path.every((part, index) => part === path[index])));
          setPendingRead(changes.length ? { base: doc, changes } : null);
          showToast(changes.length ? 'Review the values found by Re-read Document.' : 'Re-read found no new values for empty fields.');
        } finally {
          if (activeDocument.current === doc.docId) setInvoiceBusy(false);
        }
        return;
      }
      const d = await reocrDocument(doc.docId, reocrEngine, USER);
      const withTax = seedGlItems(seedTaxItems(seedWhtItems(d)));
      const seeded = seedHeaderText(seedDeliveryConditions(seedPoItems(seedRefDocument(seedHeaderTaxCode(withTax)))));
      recalBaseline.current = seeded;
      setRecalculated(null);
      setDoc(seeded);
      setMap(null);
      manual.current = { header: {}, lines: {} };
      if (d.provider === 'failed')
        // Surface the real reason the read failed (e.g. "Gemini HTTP 503 …", "timed out", bad key)
        // instead of a generic message — and never silently fall back to sample/demo data. The
        // backend now returns Provider="failed" with the reason in confidenceNote for any read
        // failure (see OcrEngine.FailedResult) rather than substituting demo data.
        showToast(
          d.confidenceNote
            ? `Could not read the document — ${d.confidenceNote}`
            : 'Could not read the document — the OCR engine is unavailable. Try again, choose another engine, or attach an image in the AI chat below.',
        );
      else
        showToast(
          'Document re-read complete — engine ' +
            (d.provider || '') +
            ' · found ' +
            d.lines.length +
            ' items',
        );
    });

  const openRaw = () =>
    guard(async () => {
      const r = await getRawText(doc.docId);
      setRawText(r.text || '(No text — this is a scanned file or generated from sample data)');
    });
  const readCurrentPayload = () => isInvoice && !locked
    ? previewDraftPayload(doc.docId, syncGlTaxCodes(doc), manual.current, invoiceSelection)
    : getPayload(doc.docId);
  const openPayload = () =>
    guard(async () => {
      const r = await readCurrentPayload();
      setPayload(r.payload);
    });

  const confirmPost = () =>
    guard(async () => {
      setPosting(true);
      setPostError(null);
      try {
        // The post endpoint builds its payload from the DATABASE, not from this screen, and the
        // only thing that writes the screen back is the mapping call. A PO item or GR item typed
        // here and sent straight away would never reach SAP — it would post whatever was stored
        // last. So the current lines are saved first, every time.
        const saved = await runMap(true);
        if (!saved) {
          setPostError('บันทึกข้อมูลล่าสุดไม่สำเร็จ กรุณาบันทึกใหม่ก่อนส่ง SAP');
          return;
        }
        // Through the send queue: SAP takes one document at a time, oldest first, so two people
        // pressing Step 3 on the same purchase order no longer collide (ME/006).
        let toldPosition = -1;
        const r = await postToSapQueued(doc.docId, (s) => {
          if (s.status === 1 && s.position > 0 && s.position !== toldPosition) {
            toldPosition = s.position;
            showToast(`รอคิวส่ง SAP — มี ${s.position} เอกสารก่อนหน้า`, 'info');
          }
        }, invoiceSelection);
        setDoc(r.document);
        setSapInvTick((t) => t + 1);
        // SAP refusing the document comes back as 200 with success = false (the attempt is
        // logged either way). Showing that as "Created successfully" sent people looking for a
        // document that was never created — and the stepper stayed on Step 2, because the
        // status only becomes POSTED when SAP really took it.
        if (!r.success) {
          setPostError(r.message || 'SAP did not accept the document (no reason given)');
          showToast('SAP ไม่รับเอกสาร — ดูรายละเอียดในกล่องด้านล่าง', 'error');
          return;
        }
        setPostError(null);
        setPostOpen(false);
        const sapReference = r.sapDocNo ? ` — SAP document ${r.sapDocNo}` : '';
        showToast(
          `${r.simulated ? 'Simulation completed' : 'Document created in SAP successfully'}${sapReference}`,
          'success',
        );
        // Only AP supplier invoices with a PO feed the PO/GR reconciliation snapshots. Run it
        // after SAP accepted the invoice; a reconciliation read failure must never undo or hide
        // the successful SAP result. The button below lets users retry and backfill older AP docs.
        const poRef = String(h.poRef ?? '').trim();
        if ((doc.module === 'AP' || doc.module === 'II') && poRef && !r.simulated) {
          setReconciling(true);
          void reconcilePurchaseOrder(poRef, doc.docId)
            .then((recon) => {
              setPoReconTick((t) => t + 1);
              showToast(
                `PO ${poRef} reconciliation saved: ${recon.goodsRows} goods row(s), ${recon.shippingRows} shipping row(s)`,
                'success',
              );
            })
            .catch((error: unknown) => showToast(
              `SAP invoice was created, but PO reconciliation did not finish: ${error instanceof Error ? error.message : String(error)}`,
              'error',
            ))
            .finally(() => setReconciling(false));
        }
        document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' }); window.scrollTo({ top: 0, behavior: 'smooth' });
      } finally {
        setPosting(false);
      }
    });

  const sapInvoiceStatuses = new Map<string, string>();
  for (const row of poRecon?.shipping ?? []) {
    if (row.supplierInvoice && row.supplierInvoiceStatus)
      sapInvoiceStatuses.set(row.supplierInvoice, row.supplierInvoiceStatus);
  }
  for (const [number, status] of Object.entries(poRecon?.submissionStatuses ?? {}))
    sapInvoiceStatuses.set(number, status);
  for (const row of sapInvStatus ?? []) sapInvoiceStatuses.set(row.sapDocNo, row.status);

  const removedSapInvoiceNos = new Set([...sapInvoiceStatuses]
    .filter(([, status]) => statusOf(status).gone).map(([number]) => number));
  const apSapDocumentNos = doc.sapDocNos?.length ? doc.sapDocNos
    : String(doc.sapDocNo ?? '').split(',').map((number) => number.trim()).filter(Boolean);
  // The submission list is newest first. A successful resend only replaces the old
  // invoice for the same vendor and reference.
  const activeInvoiceKeys = new Set<string>();
  const replacedInvoiceNos = new Set<string>();
  for (const invoice of doc.sapInvoices ?? []) {
    if (!invoice.vendor || !invoice.reference) continue;
    const key = JSON.stringify([invoice.vendor, invoice.reference]);
    if (activeInvoiceKeys.has(key)) replacedInvoiceNos.add(invoice.sapDocNo);
    else if (!removedSapInvoiceNos.has(invoice.sapDocNo)) activeInvoiceKeys.add(key);
  }
  const hiddenSapInvoiceNos = new Set([...removedSapInvoiceNos, ...replacedInvoiceNos]);
  const activeSapInvoiceNos = apSapDocumentNos.filter((number) => !hiddenSapInvoiceNos.has(number));
  const pendingSapInvoiceNos = apSapDocumentNos.filter((number) =>
    removedSapInvoiceNos.has(number) && !replacedInvoiceNos.has(number));

  const reopenDeletedAp = () =>
    guard(async () => {
      const sapDocNo = window.prompt(
        'Enter the SAP invoice number you deleted (for example, 5105600172):',
        pendingSapInvoiceNos[0] || doc.sapDocNo || '',
      )?.trim();
      if (!sapDocNo) return;
      if (!window.confirm(
        `Confirm that SAP invoice ${sapDocNo} was deleted. Only this supplier invoice will be eligible for retry; other successful invoices will remain protected from duplicate submission.`,
      )) return;

      const reopened = await reopenDeletedApInvoice(doc.docId, sapDocNo);
      setDoc(reopened);
      setPostError(null);
      showToast(`AP invoice ${sapDocNo} reopened for correction`, 'success');
    });

  const fillJeTexts = () =>
    guard(async () => {
      const r = await fillJournalEntryTexts(doc.docId);
      const lines = (r.results || []).map((x) => `${x.supplierInvoice}: ${x.ok ? '' : 'NOT DONE — '}${x.message}`);
      const allOk = (r.results || []).every((x) => x.ok);
      showToast(
        `Assignment/Text — ${lines.join(' · ')}${allOk ? ' (SAP applies the change within a few seconds)' : ''}`,
        allOk ? 'success' : 'error',
      );
    });

  const postDeferredJv = () =>
    guard(async () => {
      const today = new Date();
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const postingDate = window.prompt(
        'Posting date of the deferred VAT transfer (yyyy-mm-dd) — the day the forwarder was paid:',
        iso,
      )?.trim();
      if (!postingDate) return;
      if (jvPosting) return;
      if (!window.confirm(`Post the deferred VAT transfer (Dr Input tax V1 / Cr Deferred input tax D1, one journal entry per tax invoice) to SAP on ${postingDate}?`)) return;
      let r;
      setJvPosting(true);
      try {
      try {
        r = await postDeferredVatJv(doc.docId, postingDate);
      } catch (e: any) {
        // Already posted once: SAP would book the input tax twice, so it asks before going again.
        // Also when the same tax invoice was reversed from another (re-uploaded) document.
        if (/already posted|ถูกกลับค่าภาษีไปแล้ว/.test(String(e?.message || ''))
          && window.confirm(`${e.message}\n\nPost anyway?`)) {
          r = await postDeferredVatJv(doc.docId, postingDate, true);
        } else throw e;
      }
      const lines = (r.results || []).map((x) => `${x.reference}: ${x.ok ? x.message : 'NOT POSTED — ' + x.message}`);
      if (r.notSent?.length) lines.push(`Not sent: ${r.notSent.join(', ')}`);
      showToast(`Deferred VAT JV — ${lines.join(' · ')}`, r.ok ? 'success' : 'error');
      // Reload so the JV numbers appear in the "Sent to SAP" box for whoever looks next.
      try { setDoc(await getDocument(doc.docId)); } catch { /* the toast already has them */ }
      } finally {
        setJvPosting(false);
      }
    });

  const refreshApReconciliation = () =>
    guard(async () => {
      const po = String(h.poRef ?? '').trim();
      if (!po || !['AP', 'II'].includes(doc.module) || !posted) return;
      setReconciling(true);
      try {
        const result = await reconcilePurchaseOrder(po, doc.docId);
        setPoReconTick((t) => t + 1);
        const warning = result.warnings?.length ? ` · ${result.warnings.length} SAP warning(s)` : '';
        showToast(
          `PO ${po} reconciled: ${result.goodsRows} goods row(s), ${result.shippingRows} shipping row(s) saved${warning}`,
          'success',
        );
      } finally {
        setReconciling(false);
      }
    });

  /* Why the "Confirm send to SAP" button is greyed out. It used to hang off a single
     SEND_DISABLED flag, so the dialog gave no reason at all; now every condition that would make
     SAP refuse the document is named here and listed in the dialog, and the button opens by
     itself once the list is empty. */
  // Plain function, deliberately NOT a hook: everything below this point in the component runs
  // after the "Loading…" early return above, so a useMemo here would be a hook that only exists
  // on some renders — React then throws "Rendered more hooks than during the previous render".
  const sendBlockersOf = (): string[] => {
    if (doc.module === 'SO' || isMgt) return [];
    const out: string[] = [];
    if (SEND_DISABLED_AP) out.push('ปิดการส่งเข้า SAP ไว้ชั่วคราว (webfront/src/constants/flags.ts → SEND_DISABLED_AP)');
    // SAP needs a reference on the document; the invoice number is what it wants, and the
    // bundle's reference number is what the payload falls back to. Both empty = nothing to send.
    if (!String(h.invoiceNo ?? '').trim() && !String(h.poRef ?? '').trim()) {
      out.push('ยังไม่มีเลขที่ใบแจ้งหนี้ (Invoice No.) — SAP ใช้เป็น Reference ของเอกสาร');
    }
    if (multiPo && unplacedPoRows.length > 0) {
      out.push(`ชุดนี้มีหลาย PO แต่ ${unplacedPoRows.length} แถวยังไม่ระบุว่าเป็นของ PO ไหน — เลือก PO ของแถวในแท็บ PO Reference`);
    }
    if (!String(map?.header.vendor.code ?? '').trim()) {
      out.push('ยังไม่ได้จับคู่ผู้ขาย (Vendor) ใน Step 2');
    } else if (!vendorAbbr) {
      out.push('ผู้ขายยังไม่มีอักษรย่อ — เพิ่มที่การ์ด Vendor / Supplier ใน Step 2 (ใช้ขึ้นต้น Text เช่น KCC,INV.<เลขที่ invoice>)');
    }
    // Issuer names go to SAP as the Input tax line's Text and to the input tax report: English
    // only (AP, 2026-11-11). The read is asked for English and Thai agency names are mapped, so a
    // Thai name left here is one the read kept — corrected once in Master 8, it stays English.
    const thaiIssuers = [...new Set(((h.taxItems as Array<Record<string, any>>) || [])
      .map((t) => String(t.issuerName ?? '').trim())
      .filter((n) => /[\u0E00-\u0E7F]/.test(n)))];
    if (thaiIssuers.length) {
      out.push(`ชื่อผู้ออกใบกำกับต้องเป็นภาษาอังกฤษ: ${thaiIssuers.join(', ')} — แก้ในแท็บ Tax หรือ Master Mapping → 8. Tax Invoice Issuer`);
    }
    if (isInventoryPoDoc(doc)) {
      if (miroGoods && miroGrIssue) out.push(miroGrIssue);
      if (miroGoods && goodsTaxIssue) out.push(goodsTaxIssue);
      if (!poNumberOf(h)) {
        out.push('ยังไม่มีเลขใบสั่งซื้อ — กรอกช่อง Purchasing Order ในแท็บ PO Reference');
      }
      // The tax code has to match the kind of supplier, because nothing downstream can tell the
      // difference once it is posted: a Thai supplier (1xxxxxx) charges VAT and the document
      // needs V1 with Calculate Tax ticked; an overseas supplier (2xxxxxx) charges none and the
      // document is VX. The wrong one either invents input VAT or throws away a claim.
      const vendorCode = String(map?.header.vendor.code ?? '').trim();
      // Goods only, for the reason above: on a delivery bundle each tax invoice carries its own
      // code and the cost lines are exempt, so comparing the header against the vendor's rule
      // would stop a document that is perfectly correct.
      const want = goodsTaxCode ? { taxCode: goodsTaxCode } : taxDefaultsForVendor(vendorCode);
      const haveCode = String(h.taxCode ?? '').trim().toUpperCase();
      const haveCalc = String(h.calculateTax ?? '').trim().toUpperCase() === 'X';
      if (want && haveCode && haveCode !== want.taxCode) {
        out.push(
          `ผู้ขาย ${vendorCode} ควรใช้ภาษี ${want.taxCode}`
            + `${want.taxCode === 'V1' ? ' (ในประเทศ มี VAT 7%)' : ' (ต่างประเทศ ไม่มี VAT)'}`
            + ` แต่เอกสารตั้งไว้เป็น ${haveCode}`,
        );
      }
      if (want?.taxCode === 'V1' && haveCode === 'V1' && !haveCalc && goodsTaxCode !== 'V1') {
        out.push('ซื้อในประเทศ (V1) ต้องติ๊ก Calculate Tax ในแท็บ Basic Data');
      }
      // The purchase order belongs to a supplier of its own. Invoicing party 2000236 against
      // PO 2230000020 (Kimex 2000014) is a different Kimex record, and SAP refuses the document
      // — better to say so here than after the whole screen is filled in.
      const poSupplier = String(poSapHead?.supplier ?? '').trim();
      const invParty = String(map?.header.vendor.code ?? '').trim();
      if (poSupplier && invParty && poSupplier.replace(/^0+/, '') !== invParty.replace(/^0+/, '')) {
        out.push(
          `ผู้ขายในใบสั่งซื้อคือ ${poSupplier}${poSapHead?.supplierName ? ` (${poSapHead.supplierName})` : ''}`
            + ` แต่เอกสารจับคู่ไว้เป็น ${invParty} — ต้องเป็นรายเดียวกัน`,
        );
      }
      // Only when the grid is the document's own lines: the read-only PO copy (header.poLines on
      // a delivery document) has nowhere to keep an assignment, and SAP takes the items from the
      // PO itself there.
      const ownLines = isInventoryPoDoc(doc) || ((h.poLines as DocLine[] | undefined) || []).length === 0;
      const assigned = (doc.lines || []).filter(
        (l) => String((l.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim(),
      ).length;
      // MIRO takes a PO item once per document: a second line on the same item comes back as
      // M8/321 "Document contains same order item more than once". Two invoice lines that really
      // do bill one PO item have to be merged into one line before the invoice is sent.
      const seen = new Map<string, number>();
      (doc.lines || []).forEach((l) => {
        const it = String((l.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim();
        if (it) seen.set(it, (seen.get(it) ?? 0) + 1);
      });
      const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([it]) => it);
      if (dupes.length) {
        out.push(`รายการใน PO ซ้ำกัน: item ${dupes.join(', ')} — หนึ่ง item ใส่ได้บรรทัดเดียวเท่านั้น`);
      }
      // EVERY goods line, not just one: a PO-reference row with an empty item number makes SAP
      // answer M8/375 "Fill in mandatory field 'ReferenceDocument, -FiscalYear, -Item'" against
      // row 000001, which points nowhere near the line that is actually missing one.
      const goods = (doc.lines || []).filter(
        (l) => !['VAT', 'WHT', 'DUTY'].includes(String(l.extCode || '').toUpperCase())
          && (Number(l.amount) || 0) !== 0,
      );
      const missing = goods.filter(
        (l) => !String((l.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim(),
      );
      if (ownLines && missing.length) {
        out.push(
          assigned === 0
            ? 'ยังไม่ได้ผูกบรรทัดกับรายการใน PO (ทุกบรรทัดเป็น Not assigned) — กด Assign all ในแท็บ PO Reference'
            : `ยังมี ${missing.length} บรรทัดที่ไม่ได้ผูกกับรายการใน PO — ต้องผูกให้ครบทุกบรรทัด หรือลบบรรทัดที่ไม่มีใน PO ออก`,
        );
      }
    }
    return out;
  };
  const sendBlockers = sendBlockersOf();

  const changeCategory = (v: string) =>
    guard(async () => {
      const d = await setDocCategory(doc.docId, v, USER);
      // Switching between "Planned delivery costs" and "Goods/service items" must move MIRO's
      // Reference Document Category with it — it used to keep the old value, so a document moved to
      // Planned delivery costs still opened its PO Reference tab as goods.
      setDoc(seedDeliveryConditions(seedRefDocument({ ...d, header: { ...d.header, refDocType: '', refDocument: '' } })));
    });

  // ---- quick-add master flows ----
  const quickAddVendor = () =>
    setMasterEdit({
      tab: 'vendors',
      rowKey: null,
      prefill: { VendorName: h.vendorName || '', TaxId: h.vendorTaxId || '', Currency: h.currency || 'THB' },
      dupes: findDupes(masters, 'vendors', h.vendorName, h.vendorTaxId),
      onSaved: async (code) => setManualHeader('vendor', code),
      onUseDupe: (code) => setManualHeader('vendor', code),
    });
  const quickAddCustomer = () =>
    setMasterEdit({
      tab: 'customers',
      rowKey: null,
      prefill: { CompanyName: h.customerName || '', TaxId: h.customerTaxId || '', Branch: h.branch || '', SalesOrg: companyCode },
      dupes: findDupes(masters, 'customers', h.customerName, h.customerTaxId, (x) => String(x.SalesOrg) === companyCode),
      onSaved: async (code) => setManualHeader('customer', code),
      onUseDupe: (code) => setManualHeader('customer', code),
    });

  // One-click path from the Customer card's live "Data from SAP" panel: create the local
  // Customer master row straight from the chosen SAP Business Partner and apply it as the
  // match — no modal, no second save step (the person already picked the right one).
  const useSapCustomer = (bp: SapBusinessPartner) =>
    guard(async () => {
      const code = bp.businessPartnerId;
      await createMaster('customers', {
        ComcompyCodeSAP: code,
        CompanyName: h.customerName || '',
        CompanyNameSAP: bp.businessPartnerFullName || bp.businessPartnerName || '',
        SalesOrg: companyCode,
        Branch: h.branch || '',
        IsActive: 1,
        // SAP's own Tax ID wins when it has one — same rationale as useZohoCustomer below: SAP is
        // the source of truth here, and should show up even when the document had no Tax ID (or a
        // stale/wrong one) of its own to go on.
        TaxId: bp.taxId || h.customerTaxId || '',
        // Address sub-fields added 2026-09-22, so the Customer card's persisted "main table" can
        // show the Sold-to's real SAP address (previously never saved here at all).
        HouseNumber: bp.addressHouseNumber || '', Street: bp.addressStreet || '',
        Street2: bp.addressStreet2 || '', Street3: bp.addressStreet3 || '',
        Street4: bp.addressStreet4 || '', Street5: bp.addressStreet5 || '',
        District: bp.addressDistrict || '', City: bp.addressCity || '',
        DifferenceCity: bp.addressDifferenceCity || '',
        PostCode: bp.addressPostalCode || '', CountryReg: bp.addressCountry || '',
      });
      await loadMasters(true);
      setManualHeader('customer', code);
      if (pendingMatch) {
        setMatchChatLog((log) => [...log, { role: 'assistant', text: `Selected "${code}" directly from the table.` }]);
        setPendingMatch(null);
      }
      showToast('Customer added from SAP and matched');
    });

  // Add a supplier to the local vendor master straight from SAP. ocr.Vendor is a local table
  // that starts with only the sample rows, so before this every new supplier failed mapping and
  // had to be typed in by hand. A supplier is an A_BusinessPartner in S/4HANA exactly like a
  // customer, so the same lookup serves both — VendorCode is the SAP Business Partner id, which
  // is what MIRO/FB60 need anyway.
  // Download the Input VAT workbook for this document. The endpoint sits behind the same Bearer
  // auth as everything else, so the file is fetched with the token and handed to the browser as a
  // blob rather than linked to directly (a plain <a href> would come back 401).
  const downloadExport = (
    kind: 'input-vat' | 'journal-voucher' | 'sap-import' | 'journal-entry',
    fileName: string,
    toast: string,
    // Appended to the endpoint as-is (already encoded). Only the SAP import file uses it, to pass
    // the screen's "Vendor in this document" selection — the export reads the database, so without
    // it the file came back holding every supplier in the bundle no matter what was selected.
    query = '',
  ) =>
    guard(async () => {
      setExporting(true);
      try {
        setExportOpen(false);
        const url = await fetchBlobUrl(`/api/documents/${doc.docId}/export/${kind}${query}`);
        // Guard against saving something that is not a workbook. This bit once: the API route was
        // missing from the running build, the SPA fallback answered with index.html under a plain
        // 200, and the browser wrote that HTML to disk as an .xlsx that Excel then refused to
        // open. Check what actually came back rather than trusting the status code.
        const blob = await (await fetch(url)).blob();
        if (!/sheet|excel|octet-stream/i.test(blob.type)) {
          URL.revokeObjectURL(url);
          throw new Error(
            'The server did not return a spreadsheet — the API is most likely running an older ' +
              'build without this export. Rebuild and restart the backend, then try again.',
          );
        }
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        // Give the browser a moment to start the download before the blob is released.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        showToast(toast);
      } finally {
        setExporting(false);
      }
    });

  const exportInputVat = () =>
    downloadExport('input-vat', `InputVat_${doc.docId}.xlsx`, 'Input VAT file downloaded');

  const exportJournalVoucher = () =>
    downloadExport('journal-voucher', `JournalVoucher_${doc.docId}.xlsx`, 'Journal Voucher file downloaded');

  // The second half of the process: the journal entry that moves this document's VAT out of
  // deferred input tax once the supplier's tax invoice has arrived. Only offered when the Tax tab
  // actually holds a deferred row — the API refuses otherwise, and a menu item that always fails
  // is worse than one that is not there.
  const exportJournalEntry = () =>
    downloadExport(
      'journal-entry',
      `JournalEntry_${doc.docId}.xlsx`,
      'Journal entry (deferred VAT reversal) downloaded',
    );

  // How many tax rows the journal entry would move to V1 (AP, 2026-11-12): the rows chosen as V1
  // on the Tax tab, which a shipping bundle posts deferred (D1) first. A row chosen as D1 stays
  // deferred and is not reversed; the Customs Department's import VAT goes straight to V1.
  const isShippingBundleDoc = !isInventoryPoDoc(doc) && ['2', '3'].includes(String(h.refDocType ?? '').trim());
  const deferredTaxCount = !isShippingBundleDoc ? 0 : ((h.taxItems as Array<Record<string, any>>) || []).filter((t) => {
    if ((Number(t.docCurrencyAmt) || 0) === 0) return false;
    const code = String(t.taxCode ?? '').trim().toUpperCase();
    const issuer = String(t.issuerName ?? '');
    if (/CUSTOMS|ศุลกากร|กรมศุล/i.test(issuer)) return false;
    return code.length === 2 && code[0] === 'V' && code !== 'VX';
  }).length;
  const hasDeferredTax = deferredTaxCount > 0;

  // The file the SAP Fiori app "Import Supplier Invoices" reads. Same content the direct post
  // sends, in the shape that app's Download Template produces, for whoever wants to check it
  // before it goes in.
  const exportSapImport = () =>
    downloadExport(
      'sap-import',
      vendorFilter
        ? `SapImportSupplierInvoice_${doc.docId}_${vendorFilter}.xlsx`
        : `SapImportSupplierInvoice_${doc.docId}.xlsx`,
      vendorFilter
        ? `SAP import file for vendor ${vendorFilter} downloaded`
        : 'SAP import file downloaded',
      vendorFilter ? `?vendor=${encodeURIComponent(vendorFilter)}` : '',
    );

  const useSapVendor = (bp: SapBusinessPartner) =>
    guard(async () => {
      const code = bp.businessPartnerId;
      // ocr.Vendor's columns are short (VendorCode/TaxId 20, VendorName 200, Branch 10,
      // Currency 5), and SQL Server rejects the whole INSERT rather than trimming, so every value
      // is cut to fit here. Branch especially: the document says "Head Office" but the master
      // stores the 5-digit code, so it goes through the same normalizer the Tax tab uses.
      const cut = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
      const row = {
        VendorCode: cut(code, 20),
        SapVendorCode: cut(code, 20),
        VendorName: cut(bp.businessPartnerFullName || bp.businessPartnerName || h.vendorName, 200),
        // SAP's own Tax ID wins when it has one; the document's is the fallback, same rule as
        // useSapCustomer — SAP is the source of truth and the document may carry a stale one.
        TaxId: cut(bp.taxId || h.vendorTaxId, 20),
        Branch: padBranch(h.branch),
        Currency: cut(h.currency || 'THB', 5),
        IsActive: 1,
      };
      // VendorCode is the primary key, so a second "Use" on a supplier already in the master used
      // to fail with a duplicate-key error instead of simply matching. Refresh the list first so
      // the check is not made against a stale copy, then update in place rather than insert.
      await loadMasters(true);
      const already = (masters?.vendors ?? []).some((v) => String(v.VendorCode).trim() === row.VendorCode);
      if (already) await updateMaster('vendors', row.VendorCode, row);
      else await createMaster('vendors', row);
      await loadMasters(true);
      setManualHeader('vendor', code);
      showToast(already ? 'Vendor refreshed from SAP and matched' : 'Vendor added from SAP and matched');
    });

  // The supplier's abbreviation, typed on the Vendor card (Step 2). Saved on the vendor master so
  // every later document of this supplier has it; the effect above moves the texts over.
  const saveVendorShortName = (code: string, abbr: string) =>
    guard(async () => {
      const v = abbr.trim().toUpperCase().slice(0, 20);
      if (!code || !v) { showToast('กรอกอักษรย่อของผู้ขายก่อน'); return; }
      await updateMaster('vendors', code, { ShortName: v });
      await loadMasters(true);
      showToast(`บันทึกอักษรย่อ ${v} ให้ผู้ขาย ${code} แล้ว`, 'success');
    });

  // MGT uses the real Zoho Account Code stored in Customer.ComcompyCodeSAP.
  const useZohoCustomer = (acc: ZohoAccount) =>
    guard(async () => {
      const code = acc.accountCode?.trim();
      if (!code) { showToast('This Zoho record has no Account Code'); return; }
      // Sold-to address sub-fields added 2026-09-22: the account search result itself doesn't
      // carry them (see ZohoAccount), so fetch the same Sold-to address the live "Sold-to
      // Address" panel shows (getZohoAccountSoldTo) and save it into the Customer master row too
      // -- previously this was never persisted, only shown live/transiently.
      const soldTo = await getZohoAccountSoldTo(acc.accountId).catch(() => null);
      await createMaster('customers', {
        ComcompyCodeSAP: code,
        CompanyName: h.customerName || '',
        CompanyNameSAP: acc.accountName || '',
        SalesOrg: companyCode,
        IsActive: 1,
        TaxId: acc.taxId || h.customerTaxId || '',
        Branch: h.branch || '',
        HouseNumber: soldTo?.houseNumber || '', Street: soldTo?.street || '',
        Street2: soldTo?.street2 || '', Street3: soldTo?.street3 || '',
        Street4: soldTo?.street4 || '', Street5: soldTo?.street5 || '',
        District: soldTo?.district || '', City: soldTo?.city || '',
        DifferenceCity: soldTo?.differenceCity || '', PostCode: soldTo?.postCode || '',
        CountryReg: soldTo?.countryReg || '',
      });
      await loadMasters(true);
      setManualHeader('customer', code);
      if (pendingMatch) {
        setMatchChatLog((log) => [...log, { role: 'assistant', text: `Selected "${code}" directly from the table.` }]);
        setPendingMatch(null);
      }
      showToast('Customer added from Zoho CRM and matched');
    });
  // One-click path for MGT: pull the Ship-to address straight from the same Zoho Account
  // record as the already-matched Sold-to customer, and save it as a local Ship-to master row.
  // Zoho's ship-to sub-block on the Account has no separate location-name field, so we fall
  // back to the document's own shipToName (or the customer name) for ShipToName.
  const useZohoShipTo = (info: ZohoShipToInfo, _accountId: string) =>
    guard(async () => {
      const custCode = map?.header.customer.code;
      if (!custCode) {
        showToast('Please identify the customer first');
        return;
      }
      setMasterEdit({
        tab: 'shiptos', rowKey: null,
        // ShipToCode / ShipToName / ShipToAddress are the DOCUMENT's own text (constants/fields.ts
        // marks them source:'document'): the mapping engine matches the next PO's ship-to name /
        // address against them, so SAP/Zoho wording here would stop it recognising the location.
        // Zoho's own code and address live in SapShipToCode and the per-field columns below.
        prefill: { SalesOrg: companyCode, ShipToCode: h.shipToCode || '', CustomerCode: custCode,
          SapShipToCode: info.code || custCode, ShipToName: h.shipToName || '',
          ShipToAddress: h.shipToAddress || '',
          // Address sub-fields added 2026-09-22 -- info already carries every Zoho field
          // individually (see ZohoShipToInfo); previously only the collapsed info.address string
          // above was kept, so the persisted "main table" only ever showed one joined row.
          HouseNumber: info.houseNumber || '', Street: info.street || '',
          Street2: info.street2 || '', Street3: info.street3 || '', Street4: info.street4 || '',
          Street5: info.street5 || '', District: info.district || '', City: info.city || '',
          DifferenceCity: info.differenceCity || '', PostCode: info.postCode || '',
          CountryReg: info.countryReg || '' },
        onSaved: async (code) => {
          setManualHeader('shipTo', code);
          setSelectedZohoShipTo(info);
        },
      });
    });
  // Same one-click path, GLC/SAP side: create the local Ship-to master row from a chosen SAP
  // A_CustSalesPartnerFunc partner-function link (see SapShipToPanel — looked up by the already-
  // matched Sold-to's own SAP code, not a name search) and apply it.
  const useSapShipTo = (link: SapPartnerFunctionLink) =>
    guard(async () => {
      const custCode = map?.header.customer.code;
      if (!custCode) {
        showToast('Please identify the customer first');
        return;
      }
      const code = link.partnerCustomer;
      const bp = link.partner;
      setMasterEdit({
        tab: 'shiptos', rowKey: null,
        prefill: { SalesOrg: companyCode, ShipToCode: h.shipToCode || '', CustomerCode: custCode, SapShipToCode: code,
          ShipToName: h.shipToName || '',
          // The DOCUMENT's address (Megachem, 6 Oct 2026): ShipToAddress is what the next PO's
          // address is matched against, so it must be the customer's own wording. SAP's real
          // address is kept in the per-field columns below (shown on the mapping card).
          ShipToAddress: h.shipToAddress || '',
          HouseNumber: bp?.addressHouseNumber || '', Street: bp?.addressStreet || '',
          Street2: bp?.addressStreet2 || '', Street3: bp?.addressStreet3 || '',
          Street4: bp?.addressStreet4 || '', Street5: bp?.addressStreet5 || '',
          District: bp?.addressDistrict || '', City: bp?.addressCity || '',
          DifferenceCity: bp?.addressDifferenceCity || '',
          PostCode: bp?.addressPostalCode || '', CountryReg: bp?.addressCountry || '' },
        onSaved: async (savedCode) => setManualHeader('shipTo', savedCode),
      });
    });
  const quickAddShipTo = () => {
    const custCode = map?.header.customer.code;
    if (!custCode) {
      showToast('Please identify the customer first');
      return;
    }
    setMasterEdit({
      tab: 'shiptos',
      rowKey: null,
      prefill: { SalesOrg: companyCode, CustomerCode: custCode, ShipToCode: h.shipToCode || '', ShipToName: h.shipToName || '', ShipToAddress: h.shipToAddress || '' },
      dupes: findDupes(masters, 'shiptos', h.shipToName, null, (x) => x.CustomerCode === custCode && String(x.SalesOrg) === companyCode),
      onSaved: async (code) => setManualHeader('shipTo', code),
      onUseDupe: (code) => setManualHeader('shipTo', code),
    });
  };
  const quickAddMaterial = (i: number) => {
    const l = doc.lines[i];
    const customerCode = map?.header.customer?.code || doc.partnerCode;
    const so = doc.module === 'SO';
    if (so && !customerCode) { showToast('Please identify the customer first'); return; }
    setMasterEdit({
      tab: so ? 'custmaterials' : 'apmaterials',
      rowKey: null,
      prefill: so ? { SalesOrg: companyCode, CustomerCode: customerCode, MaterialCodeCode: l.extCode || '', MaterialCodeName: l.desc || '' } : { Description: l.desc || '', Uom: l.uom || '', Plant: '1000' },
      dupes: so ? findDupes(masters, 'custmaterials', l.desc, null, (x) => x.CustomerCode === customerCode && String(x.SalesOrg) === companyCode) : findDupes(masters, 'apmaterials', l.desc, null),
      onSaved: async (code) => {
        manual.current.lines[manualLineKey(i)] = code;
        if (!so) await learnMaterial(doc.docId, { partnerCode: doc.partnerCode, extCode: l.extCode, extDesc: l.desc, materialCode: code });
        await loadMasters(true);
        await runMap(true);
      },
      onUseDupe: (code) => setManualLine(i, code),
    });
  };

  // Best-effort text -> SAP-unit-code normalizer. Only used to decide whether the document's unit
  // already matches SAP's Base Unit (so no conversion rule is needed) and to guess a starting
  // point for the SAP Unit field in the confirmation popup below — the person still reviews and
  // can correct it in that popup, this is never applied blind to what gets saved or posted.
  const normUom = (s: string) => {
    // "G." / "KG." / "pcs." on a document: the trailing dot is an abbreviation mark, not part of the
    // unit (Thai keys like "กก." are still looked up with their dot first, below).
    const raw = (s || '').trim().toLowerCase();
    const noDot = raw.replace(/\.+$/, '');
    const t = noDot.replace(/s$/, '');
    const map: Record<string, string> = {
      kilogram: 'KG', kilo: 'KG', kg: 'KG',
      // Thai spellings — GLC documents write units in Thai ("กิโลกรัม", "กรัม"), which must still
      // resolve to the SAP unit code, otherwise the raw Thai word ends up as the SAP unit.
      'กิโลกรัม': 'KG', 'กิโล': 'KG', 'กก': 'KG', 'กก.': 'KG',
      gram: 'G', g: 'G', 'กรัม': 'G', 'ก.': 'G',
      ton: 'TON', tonne: 'TON', metricton: 'TON', 'ตัน': 'TON',
      liter: 'L', litre: 'L', l: 'L', 'ลิตร': 'L',
      milliliter: 'ML', millilitre: 'ML', ml: 'ML', 'มิลลิลิตร': 'ML',
      meter: 'M', metre: 'M', m: 'M', 'เมตร': 'M',
      piece: 'EA', pc: 'EA', each: 'EA', ea: 'EA', 'ชิ้น': 'EA',
      box: 'BOX', bag: 'BAG', drum: 'DRUM',
      'กล่อง': 'BOX', 'ถุง': 'BAG', 'ถัง': 'DRUM',
    };
    return map[raw] || map[noDot] || map[t] || t.toUpperCase();
  };

  // Picking a SAP search result saves the CustomerMaterial mapping, then (only when needed) pops an
  // editable confirmation for the Unit Conversion rule, pre-filled from SAP. The old ocr.Material
  // ("apmaterials") master step was removed — material data now lives entirely in CustomerMaterial,
  // and unit handling in ocr.UomConversion. Because there is no material base unit anymore, a
  // conversion rule is created whenever the document's unit isn't already a code SAP recognises.
  const useSapMaterial = (i: number, material: SapMaterial) =>
    guard(async () => {
      const customerCode = map?.header.customer?.code || doc.partnerCode;
      if (!customerCode) {
        showToast('Please identify the customer first');
        return;
      }
      const line = doc.lines[i];
      const docUnit = (line.uom || '').trim();

      let detail: SapMaterialDetail | null = null;
      try {
        detail = (await getSapMaterialDetail(material.materialCode)).detail;
      } catch {
        detail = null; // best-effort only — the popup below just opens with blanker defaults
      }

      const finishLine = async () => {
        await setManualLine(i, material.materialCode);
        showToast(`Selected Material ${material.materialCode} from SAP`);
      };

      const maybeAddUomRule = async () => {
        const baseUnit = (detail?.baseUnit || '').trim();
        const alreadyHasRule = masters.uoms.some((u) =>
          u.MaterialCode === material.materialCode
            && String(u.ExtUom || '').trim().toLowerCase() === docUnit.toLowerCase(),
        );
        // With ocr.Material gone the SO mapping has no base unit and relies entirely on these
        // UomConversion rules. Skip only when the document literally already uses a unit SAP knows
        // for this material (its base unit or an alternative, e.g. "KG"/"BAG") — SAP takes that
        // as-is. A word like "Kilogram" always needs a rule.
        const alts = detail?.altUnits || [];
        const sapUnits = [baseUnit, ...alts.map((a) => a.unit)].filter((u) => !!u && u.length > 0);
        const docIsSapCode = sapUnits.some((u) => u.toLowerCase() === docUnit.toLowerCase());
        if (alreadyHasRule || docUnit.length === 0 || docIsSapCode) {
          await finishLine();
          return;
        }

        // GLC only (this whole useSapMaterial path is GLC/SAP-only — see the MGT/Zoho counterpart
        // below): NO unit conversion. Per the user, GLC sells in the document's own unit — almost
        // always KG, occasionally G — even when the material is physically packaged as a BAG/DRUM,
        // so the SAP unit must be the DOCUMENT's unit normalized to a SAP code (กิโลกรัม -> KG),
        // NOT the material's SAP base unit (which for a "...-BG-..." material comes back as BAG and
        // would wrongly turn "40 KG" into "40 BAG"). Factor is always 1 — this row is a pure
        // KG->KG normalization, not a pack-size conversion. Picking the actual unit is a human
        // decision (CS asks Sales) made outside the software; the popup just lets them confirm/
        // correct the defaulted unit. Last Price (best-effort, live from SAP — see getSapLastPrice)
        // is shown alongside purely as reference, never written to the saved row.
        // Prefer the matched customer's SAP code (SoldToParty) for the billing lookup; for GLC it
        // equals customerCode (both are ComcompyCodeSAP), but sapCode is the authoritative SAP key.
        const lastPriceCustomer = map?.header.customer?.sapCode || customerCode;
        let lastPrice: SapLastPrice | null = null;
        try {
          lastPrice = (await getSapLastPrice(lastPriceCustomer, material.materialCode)).price;
        } catch {
          lastPrice = null; // best-effort only — never blocks confirming the unit
        }

        setMasterEdit({
          tab: 'uoms',
          rowKey: null,
          prefill: {
            MaterialCode: material.materialCode,
            ExtUom: docUnit,
            // The document's own unit normalized to a SAP code (KG/G), NOT the material's SAP base
            // unit — GLC never converts to the pack unit (BAG/DRUM). Falls back to the raw doc unit
            // only if normalization can't map it, so the person can fix it in the popup.
            SapUom: normUom(docUnit) || docUnit,
            Factor: 1,
          },
          lastPrice,
          onSaved: async () => {
            await loadMasters(true);
            await finishLine();
          },
        });
      };

      const finishSapMaterial = async () => {
        const existingCm = masters.custmaterials.find((m) =>
          m.MaterialCodeSAP === material.materialCode
            && m.CustomerCode === customerCode
            && String(m.SalesOrg) === companyCode
            && customerMaterialCoversLine(m, line),
        );
        if (!existingCm) {
          await createMaster('custmaterials', {
            SalesOrg: companyCode,
            CustomerCode: customerCode,
            // MaterialCodeCode is required by the master form, so the SAP code stands in when the
            // document has no customer item code (harmless: matching only uses it when the line has one).
            MaterialCodeCode: line.extCode || material.materialCode,
            // The DOCUMENT's wording, so the next PO is recognised (see customerMaterialCoversLine).
            MaterialCodeName: line.desc || material.materialDescription,
            MaterialCodeSAP: material.materialCode,
            Isactive: 1,
          });
          await loadMasters(true);
        }
        await maybeAddUomRule();
      };

      // ocr.Material (apmaterials) master was removed — no material-master step anymore. Save the
      // CustomerMaterial mapping directly, then (only if needed) confirm the UoM conversion rule.
      await finishSapMaterial();
    });

  // MGT/Zoho counterpart of useSapMaterial: the candidate came from the matched Deal's Ordered
  // Items, so there is nothing to look up in SAP — save a CustomerMaterial mapping straight away
  // and, when the document unit differs from the Deal item's selling unit, save the conversion
  // rule too. Example: Deal unit BAG, Sub Unit KG, ratio 25 => 1 KG = 0.04 BAG.
  const saveZohoMaterial = (i: number, item: ZohoDealItem) =>
    guard(async () => {
      const customerCode = map?.header.customer?.code || doc.partnerCode;
      if (!customerCode) {
        showToast('Please identify the customer first');
        return;
      }
      const matCode = (item.materialCode || '').trim();
      if (!matCode) {
        showToast('This item has no Material Code in Zoho');
        return;
      }
      const line = doc.lines[i];
      const existingCm = masters.custmaterials.find((m) =>
        m.MaterialCodeSAP === matCode
          && m.CustomerCode === customerCode
          && String(m.SalesOrg) === companyCode
          && customerMaterialCoversLine(m, line),
      );
      if (!existingCm) {
        await createMaster('custmaterials', {
          SalesOrg: companyCode,
          CustomerCode: customerCode,
          MaterialCodeCode: line.extCode || matCode,
          // The DOCUMENT's wording, so the next PO is recognised (see customerMaterialCoversLine).
          MaterialCodeName: line.desc || item.materialName || item.materialDescription,
          MaterialCodeSAP: matCode,
          Isactive: 1,
        });
        await loadMasters(true);
      }

      const docUnit = (line.uom || '').trim();
      const zohoUnit = (item.unit || '').trim();
      const existingRule = masters.uoms.find((u) =>
        String(u.MaterialCode ?? u.MaterialCodeSAP ?? '') === matCode
          && String(u.ExtUom || '').trim().toLowerCase() === docUnit.toLowerCase()
          && (!u.SalesOrg || String(u.SalesOrg) === companyCode),
      );
      const ratio = Number(item.conversionRatio);
      const zohoDefaultFactor = Number.isFinite(ratio) && ratio > 0 ? 1 / ratio : 1;
      const existingFactor = Number(existingRule?.Factor);
      const existingRuleMatchesZoho = !!existingRule
        && String(existingRule.SapUom || '').trim().toLowerCase() === zohoUnit.toLowerCase()
        && (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(existingFactor - zohoDefaultFactor) < 0.000001);
      const finishLine = async () => {
        await loadMasters(true);
        await setManualLine(i, matCode);
        showToast(`Saved Material ${matCode} from the Deal`);
      };

      if (!docUnit || !zohoUnit || docUnit.toLowerCase() === zohoUnit.toLowerCase() || existingRuleMatchesZoho) {
        await finishLine();
        return;
      }

      const factor = zohoDefaultFactor;
      setMasterEdit({
        tab: 'uoms',
        rowKey: existingRule?.Id ?? null,
        prefill: {
          MaterialCode: matCode,
          ExtUom: docUnit,
          SapUom: zohoUnit,
          Factor: factor,
          Note: Number.isFinite(ratio) && ratio > 0
            ? `Zoho: 1 ${zohoUnit} = ${ratio} ${docUnit} (document #${doc.docId})`
            : `Zoho unit conversion — please verify Factor (document #${doc.docId})`,
        },
        onSaved: finishLine,
      });
    });

  const addUomRule = (i: number) => {
    const l = doc.lines[i];
    const code = map?.lines[i]?.code;
    const mat = masters.materials.find((m) => m.MaterialCode === code) || {};
    // Open the rule this line actually uses (this company's first, then an all-company one) so a
    // wrong rule can be corrected in place; only when there is none is a new one pre-filled.
    const docUnit = (l.uom || '').trim().toLowerCase();
    const sameRule = (u: Record<string, any>) =>
      String(u.MaterialCode ?? u.MaterialCodeSAP ?? '') === String(code || '')
        && String(u.ExtUom || '').trim().toLowerCase() === docUnit;
    const existingRule =
      masters.uoms.find((u) => sameRule(u) && String(u.SalesOrg || '') === companyCode)
      ?? masters.uoms.find((u) => sameRule(u) && !u.SalesOrg);
    setMasterEdit({
      tab: 'uoms',
      rowKey: existingRule?.Id ?? null,
      prefill: existingRule ? undefined : {
        SalesOrg: companyCode,
        MaterialCode: code || '',
        ExtUom: l.uom || '',
        SapUom: mat.Uom || '',
        Note: 'Added from document #' + doc.docId,
      },
      onSaved: async () => {
        showToast('Unit conversion rule added — re-running Mapping');
        await runMap(true);
      },
    });
  };

  // Raised by MappingCards' SapCustomerPanel/ZohoCustomerPanel as soon as a Customer search
  // comes back with more than one candidate. Posts the question into the chat log (as if the AI
  // asked it) and kicks off loading each candidate's full record in the background so it's ready
  // once the person actually replies.
  const proposeCustomerMatch = (p: CustomerMatchProposal) => {
    setPendingMatch({ ...p });
    const lines = [
      `Found ${p.candidates.length} possible customer matches — please review:`,
      '',
      ...p.candidates.map((c, i) => {
        const bits = c.fields.filter((f) => f.value).map((f) => `${f.label}: ${f.value}`).join(' · ');
        return `${i + 1}. ${c.label}${bits ? ' — ' + bits : ''}`;
      }),
      '',
      'Just tell me which one to use (e.g. "use 1000698"), or ask me to "compare them" and I will analyze.',
    ];
    setMatchChatLog((log) => [...log, { role: 'assistant', text: lines.join('\n') }]);

    const fetchFull = p.fetchFull;
    if (fetchFull) {
      Promise.all(
        p.candidates.map((c) =>
          fetchFull(c.id)
            .then((fields) => [c.id, fields] as const)
            .catch(() => [c.id, null] as const),
        ),
      ).then((pairs) => {
        setPendingMatch((cur) => {
          if (!cur) return cur;
          const fullById = new Map(
            pairs.filter((pair): pair is [string, CompareField[]] => pair[1] != null),
          );
          if (fullById.size === 0) return cur;
          return {
            ...cur,
            candidates: cur.candidates.map((c) => (fullById.has(c.id) ? { ...c, fields: fullById.get(c.id)! } : c)),
          };
        });
      });
    }
  };

  // Raised when a Customer search stops being ambiguous (0 or 1 result) — e.g. the person edited
  // the customer name/tax ID and it now resolves cleanly. Drops a stale question rather than
  // leaving it sitting in the chat unanswered.
  const clearCustomerMatch = () => {
    setPendingMatch(null);
  };

  const applyPendingMatch = (pm: PendingCustomerMatch, candidateId: string, reason?: string) => {
    const c = pm.candidates.find((x) => x.id === candidateId);
    pm.onSelect(candidateId);
    setMatchChatLog((log) => [
      ...log,
      { role: 'assistant', text: `Selected "${c?.label ?? candidateId}" for you.${reason ? ' — ' + reason : ''}` },
    ]);
    // pm.onSelect() above runs useSapCustomer/useZohoCustomer, which already clears pendingMatch
    // itself once the master row is saved — not duplicated here to avoid racing that async save.
  };

  const AFFIRMATIONS = new Set([
    'ใช่', 'ใช่ครับ', 'ใช่ค่ะ', 'ใช้เลย', 'ตกลง', 'โอเค', 'yes', 'ok', 'okay', 'confirm', 'ยืนยัน',
  ]);

  // While pendingMatch is set, chat messages are about resolving that ambiguity, not about
  // fixing the document's OCR'd field values — route them to /api/compare instead of chatFix(),
  // and critically, never call setMap(null) here (that's what made the whole Mapping section
  // disappear before: chatFix() always cleared it, since a real field-fix really can invalidate
  // an old SAP/Zoho search — but proposing/discussing a match doesn't change any field).
  const sendMatchChat = (pm: PendingCustomerMatch, message: string) => {
    setMatchChatLog((log) => [...log, { role: 'user', text: message }]);
    const normalized = message.trim().toLowerCase();
    if (pm.lastSuggestedId && AFFIRMATIONS.has(normalized)) {
      applyPendingMatch(pm, pm.lastSuggestedId);
      return;
    }
    (async () => {
      let result: CompareResult;
      try {
        result = await compareCandidates(
          pm.docFields,
          pm.candidates.map((c) => ({ id: c.id, label: c.label, fields: c.fields })),
          chatProvider,
          message,
          pm.lastSuggestedId,
        );
      } catch (e) {
        setMatchChatLog((log) => [
          ...log,
          { role: 'assistant', text: 'Sorry, the analysis failed: ' + (e instanceof Error ? e.message : String(e)) },
        ]);
        return;
      }
      if (result.decision?.action === 'select' && result.decision.candidateId) {
        applyPendingMatch(pm, result.decision.candidateId, result.decision.reason);
        return;
      }
      if (result.decision?.action === 'suggest' && result.decision.candidateId) {
        const candidateId = result.decision.candidateId;
        const reason = result.decision.reason;
        const c = pm.candidates.find((x) => x.id === candidateId);
        setMatchChatLog((log) => [
          ...log,
          {
            role: 'assistant',
            text: `I think it's probably "${c?.label ?? candidateId}" — ${reason}\n\nType "yes" to confirm, or tell me which one to use instead.`,
          },
        ]);
        setPendingMatch((cur) => (cur ? { ...cur, lastSuggestedId: candidateId } : cur));
        return;
      }
      const summary = result.verdicts.length
        ? result.verdicts
            .map((v) => {
              const c = pm.candidates.find((x) => x.id === v.candidateId);
              return `- ${c?.label ?? v.candidateId}: ${v.match} (${v.confidence}%) — ${v.reason}`;
            })
            .join('\n')
        : 'I could not analyze that yet — try being more specific, e.g. "use the first one".';
      setMatchChatLog((log) => [...log, { role: 'assistant', text: summary }]);
    })();
  };

  const sendChat = (message: string) => {
    if (pendingMatch) {
      sendMatchChat(pendingMatch, message);
      return;
    }
    if (isInvoice && (invoiceBusy || posting || locked)) return;
    const invoiceDraft = isInvoice && pendingAiEdit
      ? applyInvoiceChanges(doc, pendingAiEdit.base, pendingAiEdit.changes)
      : { doc, conflicts: [] };
    if (invoiceDraft.conflicts.length) {
      showToast('An AI correction conflicts with an edit on the form. Discard the proposal and send the correction again.', 'error');
      return;
    }
    if (isInvoice) setInvoiceBusy(true);
    const image = chatImage;
    setChatHistory((hist) => [...hist, { role: 'user', text: message, image: image || undefined }]);
    setChatImage(null);
    (async () => {
      try {
        const r = await chatFix(doc.docId, {
          message,
          image,
          user: USER,
          provider: chatProvider,
          draft: isInvoice ? { header: invoiceDraft.doc.header, lines: invoiceDraft.doc.lines } : undefined,
          // Give the chat the current Deal's own Ordered Items so it can also pick a Material for
          // the Zoho Sales Order editor's lines (matched separately from Step 2 Data Mapping) --
          // backend has no visibility into which Deal is picked, that's pure page state.
          dealItems: isMgt && resolvedDeal
            ? resolvedDeal.items.map((it) => ({
                materialId: it.materialId,
                materialCode: it.materialCode,
                materialName: it.materialName,
              }))
            : undefined,
        });
        if (activeDocument.current !== doc.docId) return;
        if (isInvoice) {
          const changes = invoiceChanges(doc, r.document);
          setPendingAiEdit(changes.length ? { base: doc, changes } : null);
          if (changes.length) showToast('AI corrections are ready. Click Recal to apply them to the form.');
          return;
        }
        setDoc(r.document);
        // The AI can add or remove lines (e.g. "it's 2 lines, not 1"). The old mapping result still
        // has the OLD line count until the re-map below returns, and every card/table indexes
        // map.lines[i] by document line — so line 2 had no mapping row and the page crashed into
        // the error screen. Drop a mapping whose line count no longer matches; runMap refills it.
        setMap((m) => (m && m.lines.length !== (r.document?.lines?.length ?? 0) ? null : m));
        // The AI asked the screen to run the Zoho customer search for it (MGT documents) — open the
        // Customer card's Search Zoho panel and search the AI's query; the person picks + saves.
        if (r.action?.type === 'searchZoho' && r.action.query) {
          setCustomerSearchSignal({ query: r.action.query, nonce: Date.now() });
        }
        // The AI may also have picked a whole new Customer/Account from a live SAP search -- e.g.
        // "ลูกค้าไม่ใช่รายนี้ ช่วยหาใหม่จาก SAP" -- staged the same way setManualHeader('customer', …)
        // does (including its own side effect of clearing the stale Ship-to, since a different
        // customer means the old Ship-to list no longer applies), minus that function's immediate
        // runMap so it lands in the single re-map below. Applied before shipToCode so a Ship-to the
        // AI also picked in this same turn isn't wiped out by the customer change that precedes it.
        if (r.customerCode) {
          manual.current.header.customer = r.customerCode;
          manual.current.header.shipTo = '';
          setSelectedZohoShipTo(null);
        }
        // The AI may also have picked a Material for one or more lines -- e.g. "แถวที่ 2 เปลี่ยน
        // Material เป็น SOCA01-CN-BG-12" -- when the person asked for that in the chat message.
        // Neither branch below creates/updates a CustomerMaterial or UomConversion row itself
        // (that stays an explicit save action, e.g. picking straight from the SAP/Zoho search
        // panel, or "+ Master") -- this only stages the pick the same way a plain manual selection
        // does, for the person to review before Send.
        if (r.materialCodes) {
          for (const [idxStr, code] of Object.entries(r.materialCodes)) {
            const idx = Number(idxStr);
            if (Number.isNaN(idx) || !code) continue;
            const dl = doc.lines[idx];
            // Zoho path: if the code matches one of the current Deal's Ordered Items, stage it as
            // that Deal Item the same (non-saving) way the "Ask AI to suggest a match" popup does
            // (see useAiMaterialMatch) -- this is what the Zoho Sales Order editor's own line items
            // (and so the actual Zoho POST) read from, unlike Step 2's map.lines[i].code below.
            const dealItem = isMgt && dl ? resolvedDeal?.items.find((it) => it.materialCode === code) : undefined;
            if (dealItem && dl) {
              zohoStepRef.current?.stageMaterialMatch?.(idx, dealItem);
              continue;
            }
            // SAP path (or a Zoho code that only matched a CustomerMaterial row, not a Deal Item):
            // set the manual override for Step 2, same as picking a code straight from the Material
            // dropdown's plain (non-SAP-search) path.
            manual.current.lines[manualLineKey(idx)] = code;
          }
        }
        // The AI may also have picked a Ship-to for the whole document -- e.g. "เปลี่ยนที่อยู่จัดส่ง
        // เป็น ..." -- staged the same way picking one from the Ship-to dropdown does (setManualHeader),
        // just without that function's own immediate runMap so it lands in the single re-map below.
        if (r.shipToCode) {
          manual.current.header.shipTo = r.shipToCode;
          setSelectedZohoShipTo(null);
        }
        // A field fix can genuinely invalidate the old SAP/Zoho search, so the stale map can't
        // just be kept -- but leaving it null and stopping here (the old behaviour) made the
        // whole Mapping Results section disappear until the person noticed and pressed "Run
        // Mapping" again themselves, which reads as the page "going back" to before mapping ran.
        // Re-run it ourselves, silently, against the just-updated document, the same way every
        // other data-changing action on this page already does (quickAddMaterial, addUomRule, …).
        await runMap(true, r.document);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        try {
          const history = await getChat(doc.docId);
          if (activeDocument.current === doc.docId) setChatHistory(history);
        } catch {
          /* ignore */
        }
        if (isInvoice && activeDocument.current === doc.docId) setInvoiceBusy(false);
      }
    })();
  };

  // ---- derived render pieces ----
  // The vendor lookup shows read-only totals for the selected supplier.
  // The vendor carrying the largest cost total is the one the bundle is paid to — the shipping
  // agent that re-bills everything else. A tax row with no vendor code of its own belongs to it:
  // the supporting pages of a long bundle are read without the form in view, so their VAT rows
  // come back untagged, and the split already keeps untagged rows with this vendor.
  const mainVendorCode = (() => {
    if (doc.module !== 'AP' && doc.module !== 'II') return '';
    const totals = new Map<string, number>();
    for (const l of doc.lines) {
      if (l.extCode === 'WHT' || l.extCode === 'VAT' || l.extCode === 'DUTY') continue;
      const c = String(l.extra?.vendorCode ?? '').trim();
      if (!c) continue;
      totals.set(c, (totals.get(c) ?? 0) + (Number(l.amount) || 0));
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  })();

  const headerVendor = String(doc.partnerCode ?? '').trim() || String(h.vendorCode ?? '').trim();
  const invoiceMainVendor = mainVendorCode || headerVendor;
  const canRecal = isInvoice && !locked && !posting && !invoiceBusy;
  const recalRequested = isInvoice && recalculated?.docId === doc.docId;
  const recalCurrent = recalRequested && !pendingAiEdit && !pendingRead
    && recalculated.header === doc.header && recalculated.lines === doc.lines;
  const recalBlocked = isInvoice && (invoiceBusy || !!pendingAiEdit || !!pendingRead || (recalRequested && !recalCurrent));
  const totalsByVendor = isInvoice
    ? (recalCurrent ? invoiceRecalTotals : vendorInvoiceTotals)(doc, invoiceMainVendor)
    : new Map<string, never>();
  const recalChanges = recalCurrent && recalBaseline.current?.docId === doc.docId
    ? invoiceChanges(recalBaseline.current, doc) : [];
  const recalShippingRows = recalCurrent ? shippingCheckRows(doc) : [];

  const acceptReRead = () => {
    if (!canRecal || !pendingRead) return;
    const filled = applyInvoiceChanges(doc, pendingRead.base, pendingRead.changes);
    if (filled.conflicts.length) {
      showToast('Some fields changed after the read. Discard these suggestions or re-read the current document.', 'error');
      return;
    }
    setDoc(filled.doc);
    setPendingRead(null);
    setMap(null);
    setInvoiceFormVersion(version => version + 1);
    showToast('Missing values were filled on the form. Click Recal to update totals.');
  };

  const runRecal = () => {
    if (!canRecal) return;
    if (pendingRead) {
      showToast('Accept or discard the Re-read suggestions first.', 'info');
      return;
    }
    const applied = pendingAiEdit ? applyInvoiceChanges(doc, pendingAiEdit.base, pendingAiEdit.changes) : { doc, conflicts: [] };
    if (applied.conflicts.length) {
      showToast('An AI correction conflicts with an edit on the form. Discard the proposal and send the correction again.', 'error');
      return;
    }
    const previous = recalculated ?? recalBaseline.current ?? doc;
    const invalid = invalidInvoiceChange(invoiceChanges(previous, applied.doc));
    if (invalid) {
      showToast(invalid, 'error');
      return;
    }
    const synced = syncInvoiceHeaderEdits(applied.doc, previous);
    const next = recalculateInvoice(synced, previous, invoiceMainVendor);
    const error = next.lines.length ? missingRecalAmount(next) : 'Add at least one line item before recalculating.';
    if (error) {
      // Keep the correction visible on the form so the user can fix other incomplete fields.
      if (pendingAiEdit) {
        setDoc(applied.doc);
        setMap(null);
        setPendingAiEdit(null);
        setInvoiceFormVersion(version => version + 1);
      }
      showToast(error, 'error');
      return;
    }
    const changed = invoiceChanges(doc, next).length > 0;
    const updated = changed ? next : doc;
    if (changed) {
      setDoc(updated);
      setMap(null);
      setInvoiceFormVersion(version => version + 1);
    }
    setPendingAiEdit(null);
    setRecalculated(updated);
  };

  const saveRecal = async () => {
    if (!canRecal || !recalCurrent) return;
    setInvoiceBusy(true);
    try {
      const saved = await guard(() => saveDocumentDraft(doc.docId, doc));
      if (saved && activeDocument.current === doc.docId) {
        setDoc(current => current?.docId === doc.docId && current.header === doc.header && current.lines === doc.lines ? saved : current);
        setMap(null);
        setRecalculated(saved);
        showToast('Recal changes saved.', 'success');
      }
    } finally {
      if (activeDocument.current === doc.docId) setInvoiceBusy(false);
    }
  };

  const mapCurrentDocument = async () => {
    const result = await runMap(false);
    if (result && recalCurrent && activeDocument.current === doc.docId) setRecalculated(result.document);
  };

  // The confirmation and the document tabs show the same on-screen totals per supplier.
  const sendBreakdown = (() => {
    if (doc.module !== 'AP' && doc.module !== 'II') return [];
    const main = invoiceMainVendor;
    const counts = new Map<string, number>();
    for (const l of doc.lines || []) {
      if (['VAT', 'WHT', 'DUTY'].includes(String(l.extCode ?? '').trim().toUpperCase())) continue;
      const code = String(l.extra?.vendorCode ?? '').trim() || main;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const references = new Map<string, string>();
    for (const t of (h.taxItems as Record<string, any>[] | undefined) || []) {
      const code = String(t.vendorCode ?? '').trim() || main;
      const reference = String(t.taxDocNo ?? '').trim();
      if (reference && !references.has(code)) references.set(code, reference);
    }
    const vendors = new Set([...counts.keys(), ...totalsByVendor.keys()]);
    return [...vendors]
      .flatMap((code) => {
        const total = totalsByVendor.get(code);
        if (!total || !(total.totalAmount || total.subTotal || total.vatAmount)) return [];
        return [{
          code,
          name: code === main ? String(map?.header.vendor.text ?? '') : '',
          invoiceNo: (code === main ? String(h.invoiceNo ?? '').trim() : '') || references.get(code) || '',
          lines: counts.get(code) ?? 0,
          total: total.totalAmount,
        }];
      });
  })();

  // Dev tenant only: the server swaps these vendor codes when it sends (Sap:SupplierInvoice:VendorMap_Dev),
  // so the box names the code that really goes to SAP instead of the one on the document.
  const vendorSwapMap = doc.sapVendorMap ?? {};
  const vendorSwapActive = (doc.module === 'AP' || doc.module === 'II') && Object.keys(vendorSwapMap).length > 0;
  const vendorSwapped = (code?: string) => {
    const from = String(code ?? '').trim();
    const to = vendorSwapActive ? vendorSwapMap[from] : undefined;
    return to && to !== from ? <b style={{ color: '#9C0006' }}> → {to} (TEST)</b> : null;
  };

  const selectedVendorTotals = vendorFilter ? totalsByVendor.get(vendorFilter) : undefined;
  const invoiceTabs = (() => {
    if (doc.module !== 'AP') return [];
    const poKeyed = isInventoryPoDoc(doc);
    const po = poNumberOf(h);
    const looksPo = (v: string) => !!v && (v === po || /^2[12]30\d{6}$/.test(v));
    const inv = String(h.invoiceNo ?? '').trim();
    const goodsInv = String(h.goodsInvoiceNo ?? '').trim();
    return screenTabs({
      lines: doc.lines || [],
      mainVendor: poKeyed ? headerVendor : invoiceMainVendor,
      po,
      invoiceNo: inv,
      text: String(h.headerText ?? '').trim() || itemTextFor(h),
      totalsByVendor,
      singleDoc: poKeyed,
      singleDocTotal: h.totalAmount,
      goodsReference: (!looksPo(inv) && inv) || (!looksPo(goodsInv) && goodsInv) || po,
      invoiceDate: String(h.invoiceDate ?? '').trim(),
      sourceDocs: Array.isArray(h.sourceDocs) ? (h.sourceDocs as Array<Record<string, any>>) : [],
    });
  })();
  const selectedGroup = doc.module === 'AP' && isShippingBundleDoc && vendorFilter
    ? sendBreakdown.find(v => v.code === vendorFilter) : undefined;
  const selectedCosts = selectedGroup ? doc.lines.filter(l =>
    (String(l.extra?.vendorCode || invoiceMainVendor) === vendorFilter)
    && !['VAT', 'WHT', 'DUTY'].includes(String(l.extCode).toUpperCase())) : [];
  const invoiceSelection = selectedGroup ? {
    vendor: selectedGroup.code,
    reference: invoiceTabs.find(tab => tab.vendor === vendorFilter)?.reference || selectedGroup.invoiceNo,
    amount: selectedGroup.total,
  } : undefined;
  const invoiceLabel = (code: string) => [...new Set(doc.lines
    .filter(l => String(l.extra?.vendorCode || invoiceMainVendor) === code)
    .map(l => String(l.extra?.costType || '').trim()).filter(Boolean))].join(' + ');
  const labeledSapSubmissions = (doc.sapInvoices ?? []).map((invoice) => {
    const originalVendor = Object.keys(vendorSwapMap).find((code) => vendorSwapMap[code] === invoice.vendor);
    return { ...invoice, label: invoiceLabel(invoice.vendor) || (originalVendor ? invoiceLabel(originalVendor) : '') };
  });
  const foreignHeaderText = invoiceSelection && (h.glItems || []).some((g: Record<string, any>) =>
    String(g.vendorCode || invoiceMainVendor) !== vendorFilter && g.itemText && g.itemText === h.headerText);
  const selectedHeaderText = foreignHeaderText
    ? (h.glItems || []).find((g: Record<string, any>) => String(g.vendorCode || invoiceMainVendor) === vendorFilter && g.itemText)?.itemText || selectedCosts[0]?.desc || ''
    : h.headerText;
  const vendorTotals = selectedVendorTotals ? { ...h, ...selectedVendorTotals, headerText: selectedHeaderText } : null;

  const totalsFields =
    doc.module === 'AP' ? (
      <FieldGrid
        // The numeric inputs are uncontrolled (defaultValue, so typing is not fought by a
        // re-render), which means switching vendors would leave the old figures on screen —
        // remount the grid when the lookup changes.
        key={vendorTotals
          ? [vendorFilter, vendorTotals.subTotal, h.vatRate, vendorTotals.vatAmount, vendorTotals.whtAmount, vendorTotals.totalAmount].join('|')
          : `all-${invoiceFormVersion}`}
        fields={AP_TOTALS_H}
        values={vendorTotals ?? h}
        posted={locked || !!vendorTotals}
        numeric
        onEdit={editHeader}
      />
    ) : doc.module === 'SO' ? (
      <>
        <FieldGrid fields={SO_TOTALS_H} values={h} posted={locked} numeric onEdit={editHeader} />
      </>
    ) : doc.module === 'PODP' ? (
      <FieldGrid fields={PODP_TOTALS_H} values={h} posted={locked} numeric onEdit={editHeader} />
    ) : null;

  const sb = statusBadge(doc.status);
  // Locked to Gemini everywhere (per Megachem): every AI/engine dropdown fed by `providers`
  // (re-OCR engine, Chat-fix AI, Zoho step) shows only Gemini. Falls back to the full list only if
  // no Gemini engine is present, so a control is never empty.
  const allProviders = ocrProviders ?? [];
  // Exact id: 'paddle_gemini' also contains "gemini" but is an OCR engine, not a chat AI.
  const geminiProviders = allProviders.filter((p) => p.id.toLowerCase() === 'gemini');
  const providers = geminiProviders.length ? geminiProviders : allProviders;

  // The goods the purchase order covers, read from the PO page / the supplier's goods invoice and
  // kept apart from doc.lines, which are the delivery costs this document invoices.
  const poGoodsLines = ((h.poLines as DocLine[] | undefined) || []).filter(
    (l) => (Number(l.amount) || 0) !== 0 || String(l.desc ?? '').trim().length > 0,
  );
  /* Which rows the PO Reference grid shows, and whether they can be edited.
     On a DELIVERY document the goods are not what this invoice bills — they are the PO copy the
     read kept beside the delivery costs (header.poLines), with nowhere to save an edit, so that
     grid is read-only. On a PURCHASE ORDER document the goods ARE the document: doc.lines is
     what gets posted, so the grid must stay editable even when the read also left a poLines
     copy behind. It did on the KIMEX bundle, which is why every row sat on "Not assigned" with
     no way to assign it. */
  const usePoCopy = !isInventoryPoDoc(doc) && poGoodsLines.length > 0;

  /* The rows the PO Reference grid shows, narrowed to the supplier picked in "Vendor in this
     document". A shipping bundle carries several suppliers on one form and becomes one SAP
     invoice per supplier, so a grid showing all of them contradicts the Totals card right above
     it — vendor 4000002 reading "1 item · 200" while the grid listed fourteen rows adding up to
     183,318.95.

     `at` carries each shown row back to its position in the real line list: every edit on this
     grid (tax code, PO item, GR item, condition, delete) is by index, and a filtered list
     renumbers them. Without it, editing the first row of 4000002's grid would write to whatever
     line happens to be first in the document.

     A filter that matches nothing falls back to the whole list rather than showing an empty grid:
     that is a document whose rows were never tagged with a supplier, not a document with no rows. */
  const poGridLines = (() => {
    const rows: DocLine[] = usePoCopy ? poGoodsLines : (doc.lines || []);
    // On a delivery-cost document the VAT / WHT / duty rows belong on the Tax and Withholding Tax
    // tabs — they are never sent as PO lines — so the grid shows the cost lines only.
    const costsOnly = !usePoCopy && String(h.refDocType ?? '').trim() === '2';
    const keep = (l: DocLine) => !costsOnly
      || !(['VAT', 'WHT'].includes(String(l.extCode ?? '').trim().toUpperCase())
        || /^\s*(VAT|WITHHOLDING)/i.test(String(l.desc ?? '')));
    const kept = rows.map((l, i) => ({ l, i }))
      .filter((x) => keep(x.l))
      // Multi-PO bundle with one PO chip picked: that PO's rows only.
      .filter((x) => !selectedPo || !multiPo || poOfLine(x.l) === selectedPo);
    const all = { items: kept.map((x) => x.l), at: kept.map((x) => x.i) };
    if (!vendorFilter) return all;
    const items: DocLine[] = [];
    const at: number[] = [];
    kept.forEach(({ l, i }) => {
      const code = String((l.extra as Record<string, unknown> | undefined)?.vendorCode ?? '').trim();
      if ((code || mainVendorCode) === vendorFilter) { items.push(l); at.push(i); }
    });
    return { items, at };
  })();

  /* MIRO's "Assign all": read the purchase order from SAP and tie each invoice line to the PO item
     it bills. Matched the way the backend matches when it posts — the lot/article code the read
     found (CSN084379) against the PO item's material and short text, then the first words of the
     description — so what the screen shows is what SAP will be sent. A line that matches nothing
     is left unassigned rather than given a guessed number. */
  /* Writes a matched set onto the lines. Shared by "Assign all" (items read from SAP) and by the
     pasted purchase-order table, so both routes assign by exactly the same rule — only the source
     of the items differs. A matched number is NOT marked auto: it was decided against the real PO,
     not guessed from the line's position. */
  /* The Basic Data Text follows the Reference while nobody has written their own.

     Both say the same thing — "KIMEX,INV.2230000031" against Reference 2230000031 — and the Text
     was filled in once, when the document was first opened. Change the Reference afterwards and
     the two drift apart: this document went to SAP with Reference 2230000031 and Text
     "KIMEX,INV.2230000581", the number the shipping form carried before the purchase order was
     corrected. So the Text is rebuilt whenever the Reference changes, but ONLY while it still
     holds exactly what was generated from the old Reference — a text somebody typed is theirs. */
  const editHeaderSynced = (k: string, v: string) => {
    editHeader(k, v);
    // The header's PO Reference and the PO Reference tab's Purchasing Order are one number: change
    // either and the other follows (AP, 2026-11-18). A multi-PO bundle's list ("2230000511,
    // 2230000604") is left alone — the tab box holds a single PO.
    if (k === 'poRef' || k === 'PurchasingOrder') {
      const other = k === 'poRef' ? 'PurchasingOrder' : 'poRef';
      const pos = (s: unknown) => String(s ?? '').match(/\d{10}/g) ?? [];
      if (pos(v).length <= 1 && pos(h[other]).length <= 1 && String(h[other] ?? '').trim() !== v.trim())
        editHeader(other, v.trim());
      return;
    }
    // The Tax tab's three dates ARE the document date: GLC PRD refuses anything else with FF/785
    // (AP, 2026-11-19), and the payload sends the document date regardless — so the tab shows it.
    if (k === 'invoiceDate') {
      for (const t of ['taxReportingDate', 'taxFulfillDate', 'taxDate'])
        if (String(h[t] ?? '') !== v) editHeader(t, v);
      return;
    }
    if (k !== 'invoiceNo') return;
    const current = String(h.headerText ?? '').trim();
    if (current.length > 0 && current !== itemTextFor(h).slice(0, 25)) return;
    const next = itemTextFor({ ...h, invoiceNo: v }).slice(0, 25);
    if (next && next !== current) editHeader('headerText', next);
  };

  const applyPoItems = (items: SapPurchaseOrderItem[]): number => {
    const hits = matchLinesToPoItems(doc.lines || [], items);
    hits.forEach((hit, i) => {
      editLineExtra(i, 'sapPoItem', hit.item);
      editLineExtra(i, 'sapPoItemAuto', '');
      // The goods receipt's own numbering, re-guessed from the item we just settled. A receipt
      // taken for the whole purchase order at once numbers its lines in PO item order, so PO item
      // 120 is line 12, not line 1 — which is what the position-based guess sent, and what SAP
      // refused as "Goods receipt item <doc> <year> 0001 is invalid". Still a guess (a partial or
      // a second receipt numbers from 1 again), so it keeps the auto mark and only ever replaces
      // another guess, never a number somebody checked.
      const extra = (doc.lines?.[i]?.extra ?? {}) as Record<string, unknown>;
      const guessed = String(extra.sapGrItemAuto ?? '').trim().length > 0
        || String(extra.sapGrItem ?? '').trim().length === 0;
      const n = Number(hit.item);
      if (guessed && Number.isFinite(n) && n > 0 && n % 10 === 0) {
        editLineExtra(i, 'sapGrItem', String(n / 10));
        editLineExtra(i, 'sapGrItemAuto', '1');
      }
    });
    return hits.size;
  };

  // A multi-PO bundle reads the picked PO, or every PO in turn on "All"; each read only touches
  // the rows of its own PO, so one PO's conditions never land on another's charges.
  const assignFromPo = () =>
    guard(async () => {
      const targets = multiPo ? (selectedPo ? [selectedPo] : docPos) : [poNumberOf(h)];
      for (const po of targets) await readPoFor(po, multiPo ? po : '');
    });
  const readPoFor = async (po: string, linePo: string) => {
    {
      if (!po) throw new Error('Enter the purchase order number first');
      setPoAssigning(true);
      try {
        // The gateway refuses this service in the test tenant (403, "no start authorization for
        // API_PURCHASEORDER_PROCESS_SRV" — communication scenario SAP_COM_0053 is not open), and
        // it will go on refusing it until Basis opens it. The raw message says nothing about what
        // to do instead, and there IS something to do instead, so it says so.
        const useThePasteButton =
          ' — กด “วางตาราง PO” แล้ว copy ตาราง Item จากหน้า PO ใน Fiori มาวางแทนได้เลย ได้ผลเหมือนกัน';
        let r;
        try {
          r = await getSapPurchaseOrder(po);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          throw new Error(
            /\b403\b|authorization/i.test(msg)
              ? `SAP ยังไม่เปิดสิทธิ์อ่านใบสั่งซื้อให้ (API_PURCHASEORDER_PROCESS_SRV 403)${useThePasteButton}`
              : msg + useThePasteButton,
          );
        }
        if (!r.configured) {
          throw new Error(
            'ยังไม่ได้ตั้งค่าการอ่านใบสั่งซื้อจาก SAP (Sap:PurchaseOrder:BaseUrl)'
              + useThePasteButton,
          );
        }
        setPoSapItems(r.items);
        setPoSapHead(r.head ?? null);
        // The rate the purchase order was priced at, shown in the Exchange Rate box. It is NOT
        // sent with the invoice — SAP inherits it from the PO by itself, and sending our own
        // would overrule it — but seeing it beside the figures is how a wrong one gets noticed:
        // the document SAP proposed on 26.10 used 32.75880 from its own table while the goods
        // were received at 33.50860, and nothing on screen said so. Only fills an empty box.
        const poRate = Number(r.exchangeRate) || 0;
        if (poRate > 0 && !String(h.exchangeRate ?? '').trim()) {
          editHeader('exchangeRate', String(poRate));
        }
        // The purchase order's own currency. SAP locks an invoice that names a PO to it, so the
        // export restates every figure in it before writing the file — the shipping agent bills
        // in baht against a PO kept in dollars, and converting box by box on screen is how
        // 13,819.73 ends up labelled USD. Stored even when it matches the document's own
        // currency: that is what tells the export there is nothing to convert.
        const poCurrency = r.items.map((i) => i.currency).find((c) => c && c.trim()) ?? '';
        if (poCurrency && poCurrency !== String(h.poCurrency ?? '').trim()) {
          editHeader('poCurrency', poCurrency);
        }
        // The condition each cost line settles, for a delivery-cost invoice. Matched on the
        // amount as the PO states it: ZLH1 was entered as 13,751.73 THB and the shipping form
        // bills exactly that, so the two meet without anyone reading the purchase order. Only a
        // unique hit counts, and only a line with no condition chosen yet is touched.
        if (['2', '3'].includes(String(h.refDocType ?? '').trim())) {
          const conds = r.items.flatMap((i) => i.conditions ?? []);
          const onPo = new Set(conds.map((x) => x.conditionType.trim().toUpperCase()));
          // The delivery-cost conditions the PO really holds. A forwarder's bill is usually ONE
          // ZLH1 entered as a lump sum (17,838 for DO + storage + trucking + …), so no single line
          // ever equals it and the amount match below cannot place them; when the PO holds exactly
          // one such condition, that is the one every unplaced cost line settles.
          const knownTypes = new Set(['ZFRE', 'ZLH1', 'ZED1', 'ZFE2', 'ZINS', 'ZIM1', 'ZOVS', 'ZOTH']);
          const costTypes = [...onPo].filter((c) => knownTypes.has(c));
          const onlyType = costTypes.length === 1 ? costTypes[0] : '';
          (doc.lines || []).forEach((l, i) => {
            if (linePo && poOfLine(l) !== linePo) return;
            const extra = (l.extra ?? {}) as Record<string, unknown>;
            const current = String(extra.deliveryCondType ?? '').trim().toUpperCase();
            // A condition the person chose stays. One filled from the document stays too when the
            // PO really holds it -- or when SAP returned no conditions at all, which says nothing
            // about the PO (it used to wipe every line's ZLH1 and leave the column on "— Select —").
            // Otherwise it is re-matched below.
            if (current && (extra.deliveryCondAuto !== '1' || onPo.has(current) || onPo.size === 0)) return;
            if (['VAT', 'WHT'].includes(String(l.extCode ?? '').trim().toUpperCase())) return;
            const amount = Number(l.amount) || 0;
            if (amount === 0) return;
            const hits = [...new Set(
              conds
                .filter((x) => Math.abs(x.rateValue - amount) <= 0.01
                  || Math.abs(x.amount - amount) <= 0.01)
                .map((x) => x.conditionType),
            )];
            const next = hits.length === 1 ? hits[0] : onlyType;
            if (next) {
              editLineExtra(i, 'deliveryCondType', next);
              editLineExtra(i, 'deliveryCondAuto', '1');
            } else if (current) {
              editLineExtra(i, 'deliveryCondType', '');
            }
          });
        }
        // On a delivery-cost document the point of the button is the purchase order itself —
        // its currency, its rate, its conditions — not matching lines to items. Those were read
        // above; nothing else is assigned.
        if (String(h.refDocType ?? '').trim() === '2') {
          showToast(
            poRate > 0
              ? `อ่านใบสั่งซื้อ ${po} แล้ว — สกุล ${poCurrency || '-'} อัตรา ${poRate}`
              : `อ่านใบสั่งซื้อ ${po} แล้ว (${r.count} รายการ)`,
          );
          return;
        }
        const matched = applyPoItems(r.items);
        showToast(
          matched === 0
            ? `Purchase order ${po} has ${r.count} item(s) but none matched these lines — assign by hand`
            : `Assigned ${matched} line(s) to purchase order ${po}`,
        );
      } finally {
        setPoAssigning(false);
      }
    }
  };

  /* Fills every unassigned line with the item number SAP would use if the purchase order numbers
     its items 10, 20, 30 ... with no gaps — the same arithmetic the Invoice Item column already
     shows, because both are "position x 10".

     This is a GUESS, not a read. PO 2230000022 happens to run 10..110 straight through, but
     2230000020 runs 10, 40, 50, 60: items deleted while the PO was being written leave holes, and
     on a PO like that every number this fills in is wrong. SAP answers a wrong number with
     "M8/036 PO item 00001 does not exist", which names neither the line nor the reason.

     So it is a button the person presses, never something that happens on load: filling saved
     fields by itself would make invented numbers indistinguishable from checked ones. Once
     SAP_COM_0053 is open, "Assign all" reads the real items and this stops being needed. */
  const autoNumberPoItems = () =>
    guard(async () => {
      (doc.lines || []).forEach((l, i) => {
        if (!String((l.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim()) {
          editLineExtra(i, 'sapPoItem', String((i + 1) * 10));
        }
      });
    });

  const unassignAllPo = () =>
    guard(async () => {
      (doc.lines || []).forEach((l, i) => {
        if (String((l.extra as Record<string, unknown> | undefined)?.sapPoItem ?? '').trim()) {
          editLineExtra(i, 'sapPoItem', '');
        }
      });
    });

  // Shared props for the item tables (used standalone for SO/II and inside the AP item tabs).
  const detailProps = {
    doc,
    map,
    masters,
    posted: locked,
    onEditLine: editLine,
    onEditLineExtra: editLineExtra,
    // Save + re-map silently (same path setLineSalesEmployee uses), so the note is stored and
    // the SAP/Zoho payload — built from the stored document — includes it.
    onCommitLineExtra: () => { if (!locked) runMap(true); },
    onManualLine: setManualLine,
    onDelLine: delLine,
    onAddLine: addLine,
    onLearn: learn,
    onShowLineExtra: (i: number) => setLineExtraIdx(i),
    onAddUomRule: addUomRule,
    vendorFilter,
    onVendorFilter: setVendorFilter,
    // Resolve a line's chosen Sales Employee Person ID to a display name for the DETAIL table's
    // "Sales Employee Name" column (GLC/SO). Falls back to the raw ID inside DetailTable when unknown.
    resolveSalesEmp: (id: string) => salesEmps.find((s) => s.personId === id)?.name || undefined,
    onOpenSplit: doc.module === 'SO' && !locked ? () => setSplitOpen(true) : undefined,
  };
  // The MIRO tabs are read per vendor, so the Tax / Withholding rows show only that vendor's
  // invoices. Rows keep their real position in the header so editing and deleting still hit the
  // right one; when no row carries a vendor code (older documents) nothing is filtered out.
  const forVendor = <T extends { vendorCode?: string }>(rows: T[]) => {
    if (!vendorFilter) return { items: rows, at: rows.map((_, i) => i) };
    const at: number[] = [];
    rows.forEach((r, i) => {
      // Untagged rows belong to the main vendor, the same rule the totals above use.
      if ((String(r.vendorCode ?? '').trim() || mainVendorCode) === vendorFilter) at.push(i);
    });
    if (at.length === 0 && !mainVendorCode) {
      return { items: rows, at: rows.map((_, i) => i) };
    }
    return { items: at.map((i) => rows[i]), at };
  };
  const taxRows = forVendor<Record<string, any>>(h.taxItems || []);
  const whtRows = forVendor<Record<string, any>>(h.whtItems || []);
  // The G/L table follows the same filter. Without it, picking a supplier narrowed the Tax tab but
  // left every tax row in the G/L table — a GLC bundle showed the Customs Department's duty and VAT
  // under the shipping agent, and the exported file posted them there too.
  const glRows = forVendor<Record<string, any>>(glItems);
  const glTaxCodes = linkedGlTaxCodes(glItems, h.taxItems || []);
  const glProps = {
    module: doc.module,
    items: glRows.items,
    linkedTaxRows: glRows.at.map((i) => glTaxCodes.has(i)),
    posted: locked,
    onEdit: (i: number, k: string, v: string) => editGlItem(glRows.at[i], k, v),
    onAdd: addGlItem,
    onDelete: (i: number) => delGlItem(glRows.at[i]),
  };
  const taxProps = {
    items: taxRows.items,
    posted: locked,
    onEdit: (i: number, k: string, v: string) => editTaxItem(taxRows.at[i], k, v),
    onAdd: addTaxItem,
    onDelete: (i: number) => delTaxItem(taxRows.at[i]),
  };
  const whtProps = {
    items: whtRows.items,
    posted: locked,
    onEdit: (i: number, k: string, v: string) => editWhtItem(whtRows.at[i], k, v),
    onAdd: addWhtItem,
    onDelete: (i: number) => delWhtItem(whtRows.at[i]),
  };

  const plannedDeliveryCosts = isPlannedDeliveryCostsDoc(doc);
  const hideGoodsPoDetails = miroGoods && goodsPoDetailsFor !== doc.docId;
  const miroFields = {
    ...(vendorTotals ?? h),
    ...(plannedDeliveryCosts ? { refDocument: 'PO', refDocType: '2' } : {}),
    ...(miroGoods && !grLocked ? { postingDate: checkedGr?.date ?? '' } : {}),
  };
  const miroUsesPoReference = String(miroFields.refDocument ?? '').trim() === 'PO';
  const domesticVendor = taxDefaultsForVendor(String(map?.header.vendor?.code ?? ''))?.taxCode === 'V1';
  const showMiroGr = plannedDeliveryCosts || (miroUsesPoReference
    && (miroGoods || !domesticVendor || showGrFields || String(h.refMatDoc ?? '').trim().length > 0));

  return (
    <>
      <Steps current={posted ? 3 : 2} isMgt={isMgt} />

      {/* Map result panel */}
      {map &&
        (map.pass ? (
          <div className="result ok">
            <h3>
              <span className="badge b-ok"><i className="fa-solid fa-check" /> Passed</span> Data mapping complete —{' '}
              {isMgt ? 'continue to Step 3 to review the Sales Order' : 'ready to send to SAP'}
            </h3>
            {map.warns.length > 0 && (
              <ul>
                {map.warns.map((w, i) => (
                  <li key={i}><i className="fa-solid fa-triangle-exclamation" /> {w}</li>
                ))}
              </ul>
            )}
          </div>
        ) : doc.module === 'SO' ? (
          <SoMappingIssues map={map} isMgt={isMgt} onOpenMaster={() => navigate('/master')} />
        ) : (
          <div className="result bad">
            <h3>
              <span className="badge b-fail"><i className="fa-solid fa-xmark" /> Failed</span> {map.errors.length} items not found
            </h3>
            <ul>
              {map.errors.map((e, i) => (
                <li key={i}>
                  <b>{e.field}:</b> {e.msg}
                  <br />
                  <span className="hint"><i className="fa-solid fa-arrow-turn-down" /> How to fix: {e.fix}</span>
                </li>
              ))}
            </ul>
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn" onClick={() => navigate('/master')}>
                <i className="fa-solid fa-gear" /> Go to Mapping data
              </button>
              <span className="hint">or select the correct value from the dropdown below</span>
            </div>
          </div>
        ))}

      {posted && (
        // Where it actually went: CompanyCode is stamped at post time (MGT Sales Order = Zoho CRM,
        // everything else = SAP); older rows without it fall back to the current routing.
        (() => {
          const toZoho =
            doc.module === 'SO' && (doc.companyCode ? String(doc.companyCode).toUpperCase() === 'MGT' : isMgt);
          // Invoices SAP still holds as Parked: Fill Assignment/Text and the Deferred VAT JV have nothing
          // to work on until AP posts them (no journal entry yet, the deferred VAT is not booked). An
          // invoice deleted or cancelled in SAP holds them back too: the document has to be reopened
          // and sent again first.
          const invoiceStatuses = activeSapInvoiceNos.map((sapDocNo) => ({
            sapDocNo,
            label: labeledSapSubmissions.find((invoice) => invoice.sapDocNo === sapDocNo)?.label,
            status: sapInvoiceStatuses.get(sapDocNo) ?? null,
          }));
          const parkedNos = invoiceStatuses.filter((i) => statusOf(i.status).parked).map((i) => i.sapDocNo);
          const checkingParked = invoiceStatuses.some((i) => i.status == null
            && doc.sapInvoices?.some((invoice) => invoice.sapDocNo === i.sapDocNo && invoice.parked));
          const goneNos = pendingSapInvoiceNos;
          const waitingForPost = parkedNos.length > 0 || goneNos.length > 0 || checkingParked;
          const sapDocumentNumbers =
            doc.module === 'AP' || doc.module === 'II'
              ? activeSapInvoiceNos.join(', ') || '—'
              : doc.sapDocNo;
          return (
            <div className="result ok">
              <h3>
                <i className="fa-solid fa-check" /> {toZoho ? 'Sent to Zoho CRM successfully' : 'Sent to SAP S/4HANA successfully'}
              </h3>
              <div>
                {toZoho ? 'Zoho Sales Order' : 'SAP Document'}: <code>{sapDocumentNumbers}</code> | {moduleLabel(doc.module)} |{' '}
                {dt(doc.postedAt)}
              </div>
              {(doc.module === 'AP' || doc.module === 'II') && invoiceStatuses.length > 0 && (
                <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 18px' }}>
                  {invoiceStatuses.map((i) => (
                    <span key={i.sapDocNo}>
                      {i.label && <strong>{i.label}{' '}</strong>}
                      <code>{i.sapDocNo}</code>{' '}
                      {i.status ? <InvoiceStatusChip code={i.status} /> : <span className="hint">ส่งสำเร็จ · รอตรวจสถานะ SAP</span>}
                    </span>
                  ))}
                </div>
              )}
              {(doc.module === 'AP' || doc.module === 'II') && (doc.deferredJvs?.length ?? 0) > 0 && (
                <div style={{ marginTop: 8 }}>
                  Deferred VAT JV:{' '}
                  {doc.deferredJvs!.map((j, k) => (
                    <span key={k} style={{ marginRight: 12, whiteSpace: 'nowrap' }}>
                      <code>{j.journalEntry}</code>
                      {j.reference && <span className="hint"> ({j.reference})</span>}
                    </span>
                  ))}
                  <span className="hint">
                    {' '}| {dt(doc.deferredJvs![doc.deferredJvs!.length - 1].postedAt)}
                    {doc.deferredJvs![doc.deferredJvs!.length - 1].postedBy ? ` · ${doc.deferredJvs![doc.deferredJvs!.length - 1].postedBy}` : ''}
                  </span>
                </div>
              )}
              {(doc.module === 'AP' || doc.module === 'II') && (
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn" onClick={reopenDeletedAp}>
                    Reopen after deleting an SAP invoice
                  </button>
                  <span className="hint">
                    Use only after deleting that parked invoice in SAP. Other supplier invoices stay protected.
                  </span>
                </div>
              )}
              {(doc.module === 'AP' || doc.module === 'II') && (
                <div className="row" style={{ marginTop: 8 }}>
                  <button
                    className="btn"
                    onClick={fillJeTexts}
                    disabled={waitingForPost}
                    style={waitingForPost ? { opacity: 0.45 } : undefined}
                  >
                    <i className="fa-solid fa-pen-to-square" /> Fill Assignment/Text in SAP
                  </button>
                  <button
                    className="btn"
                    onClick={postDeferredJv}
                    disabled={jvPosting || waitingForPost}
                    style={waitingForPost ? { opacity: 0.45 } : undefined}
                  >
                    <i className="fa-solid fa-file-invoice" /> {jvPosting ? 'Sending JV…' : 'Post Deferred VAT JV to SAP'}
                  </button>
                  {waitingForPost ? (
                    <span style={{ color: goneNos.length > 0 ? 'var(--danger, #e5484d)' : 'var(--warn, #b7791f)', fontWeight: 600 }}>
                      {goneNos.length > 0 && <>มีใบที่ถูกลบหรือยกเลิกใน SAP รอเปิดส่งใหม่{' '}</>}
                      {parkedNos.length > 0 && <>รอ AP Post {parkedNos.join(', ')} ใน SAP{' '}</>}
                      {checkingParked && <>รอตรวจสถานะใบล่าสุดใน SAP{' '}</>}
                      <button className="btn" onClick={() => setSapInvTick((t) => t + 1)}>
                        <i className="fa-solid fa-rotate" /> Check again
                      </button>
                    </span>
                  ) : (
                    <span className="hint">
                      Fills the empty Assignment and Text on the posted journal entry (Local Hand&amp;Fr, Fee,
                      Purchase Variance) — only empty fields are changed.
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })()
      )}

      {poReconPo && (
        <PoReconSummary po={poReconPo} data={poRecon} loading={poReconLoading} error={poReconError} posted={posted}
          submissions={labeledSapSubmissions}
          invoiceStatuses={sapInvoiceStatuses}
          hiddenInvoiceNos={hiddenSapInvoiceNos}
          onRefresh={() => {
            setPoReconTick((t) => t + 1);
            setSapInvTick((t) => t + 1);
          }} />
      )}

      {partial && (doc.module === 'AP' || doc.module === 'II') && (
        <div className="result warn">
          <h3><i className="fa-solid fa-circle-exclamation" /> Some supplier invoices were sent to SAP</h3>
          <div>After deleting a parked invoice in SAP, reopen only that invoice here to correct and retry it.</div>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={reopenDeletedAp}>
              Reopen after deleting an SAP invoice
            </button>
            <span className="hint">Other successful supplier invoices remain protected from duplicate submission.</span>
          </div>
        </div>
      )}

      {fileExpired && (
        <div className="result warn">
          <h3>
            <i className="fa-solid fa-file-circle-xmark" /> Original file removed
          </h3>
          <div>
            The uploaded file was removed on {dt(retention.expiredAt)} because this document was not posted within
            the retention period. The data read from it is still here and can be edited and posted, but View document
            and Re-read Document are no longer available. Upload the file again if you need it.
          </div>
        </div>
      )}
      {retention.kind === 'soon' && (
        <div className="result warn">
          <h3>
            <i className="fa-solid fa-hourglass-half" /> Original file will be removed in {retention.left}
          </h3>
          <div>
            This document has not been posted. Its uploaded file is kept for a limited time and will be removed around{' '}
            {retention.expiresAt?.toLocaleString('en-GB')}. Post the document, or save a change to it to restart the
            countdown.
          </div>
        </div>
      )}

      {isSplit && (
        <div className="result">
          <h3>
            <span className="badge b-idle"><i className="fa-solid fa-code-branch" /> Split</span> This Sales Order was
            split into separate Sales Orders — it is now locked and read-only
          </h3>
          <div>
            The line items were moved into the new Sales Orders created from the split
            {Array.isArray(doc.splitChildren) && doc.splitChildren.length > 0
              ? ` (${doc.splitChildren.length} document(s))`
              : ''}
            . Open those documents to review, edit, or send them to SAP. This original is kept only as a reference.
          </div>
          {/* Navigation links straight to each split-off Sales Order (from the parent's splitChildren,
              populated by GetDocumentAsync via ocr.SalesOrder.SourceDocId — persists across reloads). */}
          {Array.isArray(doc.splitChildren) && doc.splitChildren.length > 0 && (
            <div className="split-links">
              {doc.splitChildren.map((c: Record<string, any>) => {
                const cid = c.DocId ?? c.docId;
                const cno = c.DocNo ?? c.docNo;
                const cStatus = c.Status ?? c.status;
                const cTotal = c.TotalAmount ?? c.totalAmount;
                // Open each split-off Sales Order in a NEW TAB (anchor, not router navigate) so the
                // person keeps this reference document open while working the children.
                return (
                  <a key={cid} className="btn sm split-link" href={'/doc/' + cid} target="_blank" rel="noopener noreferrer">
                    <i className="fa-solid fa-arrow-up-right-from-square" /> Open #{cid}
                    {cno ? ` · ${cno}` : ''}
                    {cTotal != null ? ` · ${fmt(cTotal)}` : ''}
                    {cStatus ? (
                      <span className={'badge ' + statusBadge(String(cStatus)).cls} style={{ marginLeft: 6 }}>
                        {cStatus}
                      </span>
                    ) : null}
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Document header card */}
      <div className="card">
        <div className="card-h">
          <h2>Document #{doc.docId}</h2>
          <span
            className={
              'badge ' +
              (doc.provider === 'failed' ? 'b-fail' : (doc.confidence ?? 0) >= 0.9 ? 'b-ok' : 'b-warn')
            }
            title={doc.confidenceNote || undefined}
          >
            OCR {Math.round((doc.confidence || 0) * 100)}% · {doc.provider || ''}
          </span>
          {doc.tokensIn != null && (
            <span className="badge" title="Tokens used to read this document">
              <i className="fa-solid fa-bolt" /> {intFmt(doc.tokensIn)} in / {intFmt(doc.tokensOut)} out
            </span>
          )}
          {doc.cost != null && (
            <span className="badge">
              <i className="fa-solid fa-money-bill-wave" /> {fmtCost(doc.cost)} {doc.costCurrency || ''}
            </span>
          )}
          <span className="filechip"><i className="fa-solid fa-file-lines" /> {doc.fileName}</span>
          {doc.createdBy && (
            <span className="badge" title={`Uploaded ${dt(doc.createdAt)}`}>
              <i className="fa-solid fa-user" /> Uploaded by {doc.createdBy}
            </span>
          )}
          {doc.postedBy && (
            <span className="badge" title={`Posted ${dt(doc.postedAt)}`}>
              <i className="fa-solid fa-paper-plane" /> Posted by {doc.postedBy}
            </span>
          )}
          <span className={'badge ' + sb.cls}>{sb.label}</span>
          {/* Every action in one nowrap group on its own row, left aligned under the title. The
              buttons never split across rows, so nobody has to hunt for "Change Document" on a
              line of its own, and the row starts where the eye already is. */}
          <div className="card-h-actions">
          {!posted && !isSplit && !doc.sourceDocId && (
            <OcrProviderSelect
              providers={allProviders}
              value={reocrEngine}
              onChange={setReocrEngine}
              choices={doc.module === 'AP' || doc.module === 'II' ? AP_READ_ENGINE_IDS : READ_ENGINE_IDS}
            />
          )}
          <button
            className="btn sm primary"
            onClick={doReocr}
            disabled={locked || posting || invoiceBusy || !!doc.sourceDocId || fileExpired}
            title={fileExpired ? 'The original file was removed after the retention period' : undefined}
          >
            <i className="fa-solid fa-arrow-rotate-right" /> Re-read Document
          </button>
          {(doc.module === 'AP' || doc.module === 'II') && (
            <button className="btn sm ghost" onClick={runRecal} disabled={!canRecal}
              title="Apply proposed AI corrections and calculate from the current entries">
              <i className="fa-solid fa-calculator" /> Recal
            </button>
          )}
          <button className="btn sm ghost" onClick={openRaw}>
            <i className="fa-solid fa-file-lines" /> Extracted Text
          </button>
          {(doc.module === 'AP' || doc.module === 'II') && (
            <div className="btnmenu" ref={exportMenuRef}>
              <button
                className="btn sm ghost"
                onClick={() => setExportOpen((v) => !v)}
                disabled={exporting}
                aria-haspopup="menu"
                aria-expanded={exportOpen}
              >
                <i className="fa-solid fa-file-excel" /> {exporting ? 'Preparing…' : 'Export'}
                <i className="fa-solid fa-chevron-down btnmenu-caret" />
              </button>
              {exportOpen && (
                <div className="btnmenu-list" role="menu">
                  <button role="menuitem" onClick={exportInputVat} disabled={exporting}>
                    <i className="fa-solid fa-file-excel" /> Input VAT
                  </button>
                  <button role="menuitem" onClick={exportJournalVoucher} disabled={exporting}>
                    <i className="fa-solid fa-file-excel" /> Journal Voucher
                  </button>
                  <button role="menuitem" onClick={exportSapImport} disabled={exporting}>
                    <i className="fa-solid fa-file-excel" /> SAP Import
                  </button>
                  {hasDeferredTax && (
                    <button role="menuitem" onClick={exportJournalEntry} disabled={exporting}>
                      <i className="fa-solid fa-file-excel" /> Journal Entry (Deferred VAT ·{' '}
                      {deferredTaxCount} {deferredTaxCount === 1 ? 'row' : 'rows'})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <button
            className="btn sm ghost"
            onClick={() => setReviewOpen(true)}
            disabled={fileExpired}
            title={fileExpired ? 'The original file was removed after the retention period' : undefined}
          >
            <i className="fa-solid fa-eye" /> View document
          </button>
          <button className="btn sm ghost" onClick={() => navigate('/import/' + doc.module)}>
            Change Document
          </button>
          </div>
        </div>
        <div className="card-b">
          {pendingRead && (
            <div className="card">
              <div className="card-h"><h2>Re-read suggestions</h2></div>
              <div className="card-b">
                <InvoiceChangesTable changes={pendingRead.changes} />
                <div className="row">
                  <button className="btn primary" disabled={!canRecal} onClick={acceptReRead}>Fill empty fields</button>
                  <button className="btn ghost" disabled={invoiceBusy} onClick={() => setPendingRead(null)}>Discard</button>
                </div>
              </div>
            </div>
          )}
          {recalRequested && (
            <div className="card" id="recal-preview">
              <div className="card-h"><h2>Recal Preview</h2></div>
              <div className="card-b">
                {!recalCurrent ? (
                  <p role="status">Document changed. Click Recal again to calculate from the latest entries.</p>
                ) : (
                  <>
                    <p role="status">
                      {recalChanges.length ? `${recalChanges.length} field change(s) since opening the document.` : 'Recalculated from the current entries.'}
                    </p>
                    {recalChanges.length > 0 && (
                      <details open>
                        <summary>Before and after</summary>
                        <InvoiceChangesTable changes={recalChanges} />
                      </details>
                    )}
                    <p className="hint">Calculated vendor totals</p>
                    <div className="tw">
                      <table>
                        <thead>
                          <tr><th>Vendor</th><th>Before VAT</th><th>VAT</th><th>WHT</th><th>Total before WHT</th></tr>
                        </thead>
                        <tbody>
                          {[...totalsByVendor].map(([vendor, total]) => (
                            <tr key={vendor}>
                              <td>{vendor || 'Unassigned'}</td><td>{fmt(total.subTotal)}</td><td>{fmt(total.vatAmount)}</td>
                              <td>{fmt(total.whtAmount)}</td><td>{fmt(total.totalAmount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {!!h.formTextReview && (
                      <p className="hint">Shipping Check needs review: {String(h.formTextReview)}</p>
                    )}
                    {recalShippingRows.length > 0 && (
                      <p className="hint">
                        Shipping Check DIFF (Form − Documents){' · '}
                        {recalShippingRows.map((row) => `${row.type}: ${row.docCount > 0 ? fmt(row.diff) : 'Supporting documents missing'}`).join(' · ')}
                      </p>
                    )}
                    <button className="btn primary" disabled={!canRecal} onClick={saveRecal}>Save</button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Shown for both invoice modules: picking "Expense" moves the document from AP (MIRO,
              matched against materials) to II (FB60, posted to G/L accounts), so the dropdown has
              to stay reachable afterwards to move it back. */}
          {(doc.module === 'AP' || doc.module === 'II') && (
            <div className="f" style={{ maxWidth: 320, marginBottom: 14 }}>
              <label>Document Type</label>
              <select
                disabled={posted}
                value={doc.apDocCategory || ''}
                onChange={(e) => changeCategory(e.target.value)}
              >
                <option value="">— Select Document Type —</option>
                <CategoryOptions items={apDocCategories ?? []} />
              </select>
            </div>
          )}
          {doc.sourceDocId && (
            <div
              className="hint"
              style={{ margin: '-6px 0 14px', padding: '8px 12px', background: 'var(--line-soft)', borderRadius: 'var(--r2)' }}
            >
              <i className="fa-solid fa-reply" /> Split from document{' '}
              <a href="#" onClick={(e) => { e.preventDefault(); navigate('/doc/' + doc.sourceDocId); }}>
                #{doc.sourceDocId}
              </a>
            </div>
          )}
          {/* FORM SHIPPING EXPENSE could not be trusted (no form, PO missing, rows missing or the rows
              not adding up to the form's TOTAL): the cost rows are the AI's and must be checked
              against the form before sending to SAP (AP, 2026-11-19). */}
          {!!doc.header?.customsReview && (
            <div
              className="hint"
              style={{ margin: '-6px 0 10px', padding: '8px 12px', background: 'var(--orange-bg)', color: 'var(--orange)', borderRadius: 'var(--r2)', fontWeight: 600 }}
            >
              <i className="fa-solid fa-flag" /> Needs Review: {String(doc.header.customsReview)} — แก้เป็นเลขที่ชำระอากรของใบเสร็จกรมศุลกากรก่อนส่ง SAP
            </div>
          )}
          {!!doc.header?.formTextReview && (
            <div
              className="hint"
              style={{ margin: '-6px 0 10px', padding: '8px 12px', background: 'var(--orange-bg)', color: 'var(--orange)', borderRadius: 'var(--r2)', fontWeight: 600 }}
            >
              <i className="fa-solid fa-flag" /> Needs Review: {String(doc.header.formTextReview)} — ตรวจรายการค่าขนส่งกับ FORM SHIPPING EXPENSE ก่อนส่ง SAP
            </div>
          )}
          {doc.confidenceNote && (
            <div
              className="hint"
              style={{ margin: '-6px 0 14px', padding: '8px 12px', background: 'var(--line-soft)', borderRadius: 'var(--r2)' }}
            >
              <i className="fa-solid fa-triangle-exclamation" /> Reason accuracy is below 100%: {doc.confidenceNote}
            </div>
          )}
          {doc.module !== 'II' && (
            <>
              <p className="sec-title">HEADER — Header Information</p>
              <FieldGrid fields={headerDefFor(doc.module)} values={miroGoods && !grLocked ? { ...h, postingDate: checkedGr?.date ?? '' } : h}
                posted={locked} readOnlyField={miroGoods ? 'postingDate' : undefined} onEdit={editHeaderSynced} />
            </>
          )}
        </div>
      </div>

      {/* Mapping cards */}
      {map && (
        <MappingCards
          doc={doc}
          map={map}
          masters={masters}
          companyCode={companyCode}
          plant={me?.defaultPlant || ''}
          posted={locked}
          onManualHeader={pickHeader}
          onSetSalesArea={setSalesArea}
          onManualLine={setManualLine}
          onQuickAddVendor={quickAddVendor}
          onQuickAddCustomer={quickAddCustomer}
          onQuickAddShipTo={quickAddShipTo}
          onQuickAddMaterial={quickAddMaterial}
          onUseSapMaterial={useSapMaterial}
          onSetLineCharge={setLineCharge}
          onAddUomRule={addUomRule}
          salesEmployees={salesEmps}
          lineSalesEmpSuggest={lineSalesEmpSuggest}
          onSetLineSalesEmployee={setLineSalesEmployee}
          onUseSapCustomer={useSapCustomer}
          onUseSapVendor={useSapVendor}
          vendorShortName={vendorAbbr}
          onSaveVendorShortName={saveVendorShortName}
          onUseZohoAccount={useZohoCustomer}
          onUseSapShipTo={useSapShipTo}
          isMgt={isMgt}
          customerSearchSignal={customerSearchSignal}
          onProposeMatch={proposeCustomerMatch}
          onClearMatch={clearCustomerMatch}
          onUseZohoShipTo={useZohoShipTo}
          selectedDealId={selectedDealId}
          onSelectDeal={setSelectedDealId}
          onDealResolved={setResolvedDeal}
          dealItems={resolvedDeal?.items ?? []}
          onUseZohoMaterial={saveZohoMaterial}
          detailContent={isMgt && showDetail ? <DetailTable {...detailProps} bare isMgt /> : undefined}
        />
      )}

      {/* Detail table — item lines (AP/SO; hidden for II/PODP). For MGT/Zoho it's rendered inside
          the Mapping Results card above (via detailContent), so only non-MGT shows it here. */}
      {showDetail && !isMgt && <DetailTable {...detailProps} />}

      {/* Totals */}
      {totalsFields && (
        <div className="card">
          <div className="card-h">
            <h2>Totals</h2>
            {vendorTotals && (
              <>
                <div className="sp" />
                <span className="hint">
                  Vendor {vendorFilter} only · pick "All vendors" to go back to the whole document
                </span>
              </>
            )}
          </div>
          <div className="card-b">{totalsFields}</div>
        </div>
      )}

      {/* Shipping cost check: FORM SHIPPING EXPENSE vs the invoices / receipts behind it, per COSTS
          heading (Local / Insurance / Fee / Overseas). A heading that does not agree shows its DIFF
          in red. Shown only when the bundle has form lines or supporting documents. */}
      {(doc.module === 'AP' || doc.module === 'II') && (
        <ShippingCheck
          key={invoiceFormVersion}
          doc={doc}
          posted={posted}
          // header values are plain JSON; editHeader is typed for strings only
          onDocsChange={(docs) => editHeader('sourceDocs', docs as unknown as string)}
        />
      )}

      {/* MIRO trade groups (AP) */}
      {doc.module === 'AP' && (
        <div className="card">
          <div className="card-h">
            <h2>Supplier Invoice (MIRO)</h2>
            {vendorTotals && (
              <>
                <div className="sp" />
                <span className="hint">Totals for vendor {vendorFilter}</span>
              </>
            )}
          </div>
          <TabbedGroups
            // Amount / tax figures follow the vendor lookup so the MIRO tabs show exactly what
            // this vendor's run is worth; remount on change because the numeric inputs are
            // uncontrolled (see the Totals card).
            key={`${vendorFilter || 'all'}-${invoiceFormVersion}`}
            groups={AP_TRADE_GROUPS}
            values={miroFields}
            posted={posted}
            readOnlyField={plannedDeliveryCosts ? ['refDocument', 'refDocType'] : miroGoods ? 'postingDate' : undefined}
            onEdit={editHeaderSynced}
            beforeFields={{
              Payment: <SupplierInvoicePayment
                key={doc.docId}
                docId={doc.docId}
                terms={invoicePaymentTerms}
                code={normalizePaymentTermCode(h.paymentTermsCode)}
                description={paymentTermDescription(h.paymentTerms)}
                baseline={String(h.baselineDate ?? '')}
                purchaseOrder={selectedPo || poNumberOf(h)}
                locked={locked}
                sent={doc.module === 'AP' && (posted || partial)}
                onTerm={term => {
                  editHeader('paymentTermsCode', term.code);
                  editHeader('paymentTerms', term.description);
                }}
                onBaseline={date => editHeader('baselineDate', date)}
              />,
            }}
            extras={{
              // What the figures on this tab come to in the company's own books. The invoice is
              // in the supplier's currency — PROMPT bills in THB against a purchase order kept in
              // USD — so the rate is the only thing that says whether 13,751.73 is a few hundred
              // dollars or half a million baht. Shown rather than left to be discovered in SAP.
              'Basic Data': (
                <>
                  {/* One tab per SAP document with its Reference / Assignment / Text, the Reference
                      editable (extra.sapRef on that document's rows) — same as MGT (AP, 2026-11-18). */}
                  {!miroGoods && <SapDocTabs
                        key={doc.docId + ':' + vendorFilter}
                        draft={doc}
                        loadPayload={readCurrentPayload}
                        onReference={posted ? undefined : (idx, value) => idx.forEach((i) => editLineExtra(i, 'sapRef', value))}
                        onDocDate={posted ? undefined : (idx, value) => idx.forEach((i) => editLineExtra(i, 'sapDocDate', value))}
                        fromScreen={invoiceSelection ? invoiceTabs.filter(tab => tab.vendor === vendorFilter).map(tab => ({ ...tab, text: selectedHeaderText || tab.text })) : invoiceTabs}
                      />}
                  {(() => {
                    const cur = String(h.currency ?? '').trim().toUpperCase();
                    const rate = Number(h.exchangeRate) || 0;
                    const amount = Number((vendorTotals ?? h).totalAmount) || 0;
                    if (!cur || cur === 'THB') return null;
                    if (!rate) {
                      return (
                        <span className="hint">
                          เอกสารเป็น {cur} — ปล่อยช่อง Exchange Rate ว่างไว้ SAP จะใช้อัตราในระบบ ณ วันลงบัญชี
                          ถ้าอยากล็อกอัตราให้ตรงกับ PO (Fixed Exch.Rate) ให้กรอกลงไป
                        </span>
                      );
                    }
                    return (
                      <span className="hint">
                        1 {cur} = {rate.toLocaleString()} THB · {fmt(amount)} {cur} ≈{' '}
                        <b>{fmt(Math.round(amount * rate * 100) / 100)} THB</b>
                      </span>
                    );
                  })()}
                </>
              ),
              'PO Reference': (
                <>
                  {miroGoods && <button type="button" className="btn sm ghost"
                    aria-expanded={!hideGoodsPoDetails}
                    onClick={() => setGoodsPoDetailsFor(hideGoodsPoDetails ? doc.docId : null)}>
                    {hideGoodsPoDetails ? 'แสดงรายละเอียด PO / GR' : 'ซ่อนรายละเอียด PO / GR'}
                  </button>}
                  {(() => {
                    if (hideGoodsPoDetails) return null;
                    const check = poReferenceCheck(h);
                    if (!check) return null;
                    return (
                      <p
                        className="hint"
                        style={{
                          margin: '0 0 12px',
                          padding: '8px 12px',
                          borderRadius: 8,
                          background: check.ok ? 'rgba(0,139,83,.10)' : 'rgba(192,0,0,.08)',
                          color: check.ok ? 'var(--brand)' : '#9C0006',
                        }}
                      >
                        <i className={check.ok ? 'fa-solid fa-circle-check' : 'fa-solid fa-triangle-exclamation'} />{' '}
                        {check.ok
                          ? 'ใบแจ้งหนี้ตรงกับใบสั่งซื้อ — เลขที่และยอดเงินตรงกัน'
                          : check.lines.join(' · ')}
                      </p>
                    );
                  })()}
                  {/* The dropdown is a switch, not a label. Purchase Order shows the GOODS the PO
                      covers (22,798.00 on this bundle); Delivery Note — the default — shows the
                      delivery being invoiced (13,751.73). The goods list is read-only here: SAP
                      pulls the PO's own items when it posts, so this side is for checking that the
                      invoice and the purchase order agree. */}
                  {!hideGoodsPoDetails && miroUsesPoReference && !showMiroGr ? (
                    <p className="hint" style={{ margin: '0 0 12px' }}>
                      ซื้อในประเทศ — ไม่ต้องอ้างใบรับของ{' '}
                      <button
                        className="btn sm ghost"
                        onClick={() => setShowGrFields(true)}
                        style={{ marginLeft: 6 }}
                      >
                        PO นี้เปิด GR-Based IV?
                      </button>
                    </p>
                  ) : null}
                  {!hideGoodsPoDetails && showMiroGr && (
                    /* GR-based invoice verification: a stock PO item can only be invoiced
                       against the goods receipt, and SAP asks for the material document by
                       number, fiscal year and item (M8/375). Left empty when the PO item does
                       not use GR-based IV — nothing is then sent. */
                    <div className="row" style={{ gap: 14, margin: '0 0 12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      <label style={{ display: 'grid', gap: 4 }}>
                        <span className="hint">Goods Receipt (Material Doc.)</span>
                        <input
                          value={String(h.refMatDoc ?? '')}
                          onChange={(e) => {
                            editHeader('refMatDoc', e.target.value.replace(/\D/g, ''));
                            if (miroGoods) editHeader('refMatDocYear', '');
                          }}
                          disabled={locked}
                          placeholder="เช่น 5000002095"
                          style={{ width: 170 }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: 4 }}>
                        <span className="hint">Fiscal Year</span>
                        <input
                          value={String(h.refMatDocYear ?? '')}
                          onChange={(e) => editHeader('refMatDocYear', e.target.value.replace(/\D/g, ''))}
                          disabled={locked}
                          placeholder={`เช่น ${new Date().getFullYear()}`}
                          style={{ width: 100 }}
                        />
                      </label>
                      <span className="hint" style={{ paddingBottom: 6 }}>
                        กรอกเมื่อ PO เปิด GR-Based IV ไว้ — ว่างได้ถ้าไม่ได้เปิด
                      </span>
                      <div style={{ flexBasis: '100%' }}>
                        <GoodsReceiptPicker
                          po={poNumberOf(h).split(/[,\s]+/)[0] || ''}
                          matDoc={String(h.refMatDoc ?? '')}
                          year={grYear}
                          miroGoods={miroGoods}
                          onRefresh={miroGoods ? () => refreshGr(version => version + 1) : undefined}
                          locked={locked}
                          onPick={(m, y) => { editHeader('refMatDoc', m); editHeader('refMatDocYear', y); }}
                        />
                      </div>
                    </div>
                  )}
                  {/* The MIRO grid — Assign all, the PO item per line, the GR item, the
                      condition — belongs to any document posted against a purchase order, not
                      only to one whose Reference Document says "Purchase Order". A delivery-cost
                      invoice is filed as "Delivery Note" with Category 2 and still names a PO,
                      and on that combination the old mapping table used to appear instead: no way
                      to assign an item, no Assign all, and so no rate or currency read from the
                      PO either. The purchase order number is what decides it. */}
                  {String(h.refDocument ?? '').trim() === 'PO' || poNumberOf(h).length > 0 ? (
                    // Keyed against the purchase order the goods are either the document's own
                    // lines (Document Type = Goods/service items) or the PO copy the read kept
                    // beside the delivery costs (header.poLines). The second has nowhere to save
                    // an edit, so the grid is read-only there.
                    <>
                    {multiPo && (() => {
                      // One tile per PO of the bundle, in posting order — the order builds the SAP
                      // Assignment "2230000511,604,605" and the Text. A tile shows that PO's FORM:
                      // the goods invoice, how many charges, their total, and whether every charge
                      // names its condition. Clicking narrows the grid to it; "All" groups the grid
                      // by PO. The whole bundle is still sent together.
                      const invOf = (po: string) =>
                        String(((h.poList as Array<Record<string, any>>) || []).find((e) => e?.po === po)?.goodsInvoiceNo ?? '');
                      const allTotal = multiPoCostRows.reduce((a, { l }) => a + (Number(l.amount) || 0), 0);
                      const tile = (active: boolean, warn: boolean): React.CSSProperties => ({
                        display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, textAlign: 'left',
                        padding: '8px 12px', borderRadius: 8, cursor: 'pointer',
                        border: `1.5px solid ${active ? 'var(--primary, #0a6ed1)' : warn ? 'var(--warn, #e08900)' : 'var(--line, #d9e0e6)'}`,
                        background: active ? 'var(--primary-soft, #e3effb)' : 'var(--card, #fff)',
                      });
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                            <b>PO ในชุดนี้ ({docPos.length})</b>
                            <span className="hint">ลำดับ PO = ลำดับใน Assignment / Text ที่ส่ง SAP · กด ‹ › เพื่อสลับ</span>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(190px, 1fr))`, gap: 8 }}>
                            <button type="button" style={tile(!selectedPo, false)} onClick={() => setSelectedPo('')}>
                              <span style={{ fontWeight: 600 }}>ทั้งหมด</span>
                              <span className="hint">{multiPoCostRows.length} แถว · {fmtAmt(allTotal)}</span>
                              {unplacedPoRows.length > 0
                                ? <span className="badge b-fail" style={{ alignSelf: 'flex-start' }}>ยังไม่ระบุ PO {unplacedPoRows.length} แถว</span>
                                : <span className="badge b-ok" style={{ alignSelf: 'flex-start' }}>ทุกแถวมี PO</span>}
                            </button>
                            {docPos.map((po, k) => {
                              const rows = multiPoCostRows.filter(({ l }) => poOfLine(l) === po);
                              const total = rows.reduce((a, { l }) => a + (Number(l.amount) || 0), 0);
                              const missing = rows.filter(({ l }) =>
                                !String((l.extra as Record<string, unknown> | undefined)?.deliveryCondType ?? '').trim()).length;
                              const warn = rows.length === 0 || missing > 0;
                              const move = (dir: number) => {
                                const next = docPos.slice();
                                const j2 = k + dir;
                                if (j2 < 0 || j2 >= next.length) return;
                                [next[k], next[j2]] = [next[j2], next[k]];
                                setPoOrder(next);
                              };
                              return (
                                <div key={po} role="button" tabIndex={0} style={tile(selectedPo === po, warn)}
                                  onClick={() => setSelectedPo(selectedPo === po ? '' : po)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') setSelectedPo(selectedPo === po ? '' : po); }}>
                                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                                    <span style={{ fontWeight: 600 }}>{k + 1}. {po}</span>
                                    {!locked && (
                                      <span className="row" style={{ gap: 2 }}>
                                        <button type="button" className="btn sm ghost" disabled={k === 0} aria-label="Move earlier"
                                          title="เลื่อนขึ้นก่อน" onClick={(e) => { e.stopPropagation(); move(-1); }}>‹</button>
                                        <button type="button" className="btn sm ghost" disabled={k === docPos.length - 1} aria-label="Move later"
                                          title="เลื่อนลงหลัง" onClick={(e) => { e.stopPropagation(); move(1); }}>›</button>
                                      </span>
                                    )}
                                  </div>
                                  <span className="hint">INV {invOf(po) || '—'}</span>
                                  <span className="hint">{rows.length} แถว · {fmtAmt(total)}</span>
                                  {rows.length === 0
                                    ? <span className="badge b-warn" style={{ alignSelf: 'flex-start' }}>ไม่มีแถว</span>
                                    : missing > 0
                                      ? <span className="badge b-warn" style={{ alignSelf: 'flex-start' }}>ยังไม่เลือก Condition {missing}</span>
                                      : <span className="badge b-ok" style={{ alignSelf: 'flex-start' }}>Condition ครบ</span>}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                    <PoReferenceTable
                      key={vendorFilter || 'all'}
                      lines={poGridLines.items}
                      poRef={multiPo ? (selectedPo || docPos.join(', ')) : poNumberOf(h)}
                      poChoices={multiPo ? docPos : undefined}
                      onLinePo={
                        multiPo && !usePoCopy && !locked
                          ? (i, po) => editLineExtra(poGridLines.at[i], 'poRef', po)
                          : undefined
                      }
                      taxDate={String(h.invoiceDate ?? '').trim()}
                      headerTaxCode={String(h.taxCode ?? '').trim()}
                      posted={locked}
                      onTaxCode={
                        usePoCopy
                          ? undefined
                          : (i, code) => editLineExtra(poGridLines.at[i], 'taxCode', code)
                      }
                      onAssignAll={usePoCopy || locked || hideGoodsPoDetails ? undefined : assignFromPo}
                      hideAutoNotice={hideGoodsPoDetails}
                      onAutoNumber={usePoCopy || locked ? undefined : autoNumberPoItems}
                      onUnassignAll={unassignAllPo}
                      assigning={poAssigning}
                      sapItemCount={poSapItems.length}
                      sapItems={poSapItems}
                      onAssignItem={
                        usePoCopy || locked
                          ? undefined
                          : (i, item) => {
                              const at = poGridLines.at[i];
                              editLineExtra(at, 'sapPoItem', item);
                              // Typed by a person = checked. Drops the "auto" badge.
                              editLineExtra(at, 'sapPoItemAuto', '');
                            }
                      }
                      onDelLine={usePoCopy || locked ? undefined : (i) => delLine(poGridLines.at[i])}
                      matDoc={String(h.refMatDoc ?? '').trim()}
                      onGrItem={
                        usePoCopy || locked
                          ? undefined
                          : (i, item) => {
                              const at = poGridLines.at[i];
                              editLineExtra(at, 'sapGrItem', item);
                              // Typed by a person = checked, same as the PO item.
                              editLineExtra(at, 'sapGrItemAuto', '');
                            }
                      }
                      deliveryCostsOnly={String(h.refDocType ?? '').trim() === '2'}
                      showCondition={
                        // Planned delivery costs clear the accrual the goods receipt made under a
                        // PO condition, so each charge has to name its condition. The purchase
                        // order holds it, but the read of the PO is refused in this tenant
                        // (403, SAP_COM_0053), so it is picked here.
                        ['2', '3'].includes(String(h.refDocType ?? '').trim())
                      }
                      onCondType={
                        usePoCopy || locked
                          ? undefined
                          : (i, code) => { editLineExtra(poGridLines.at[i], 'deliveryCondType', code); editLineExtra(poGridLines.at[i], 'deliveryCondAuto', ''); }
                      }
                    />
                    </>
                  ) : (
                    <DetailTable {...detailProps} bare />
                  )}
                </>
              ),
              Tax: <TaxDataTable {...taxProps} bare />,
              'Withholding Tax': <WhtTable {...whtProps} bare />,
            }}
          />
        </div>
      )}

      {/* Incoming Invoice (SAP FB60 · no PO) */}
      {doc.module === 'II' && (
        <IncomingInvoiceCard
          key={`${vendorFilter || 'all'}-${glRows.items.length}`}
          values={h}
          posted={posted}
          onEdit={editHeaderSynced}
          glItems={glRows.items}
          taxProps={taxProps}
          whtProps={whtProps}
        />
      )}

      {/* G/L Account items (AP/II) */}
      {/* Remounted when the vendor filter or the row count changes. The Amount cell is an
          uncontrolled input (it has to be, so a half-typed number is not reformatted under the
          cursor), and with a plain index key React reuses the same DOM node for a different row —
          which is how switching to the customs vendor showed the customs rows' assignment and tax
          code beside the PREVIOUS vendor's amounts. */}
      {showGlItems && (
        <GlItemsTable key={`${vendorFilter || 'all'}-${glRows.items.length}-${invoiceFormVersion}`} {...glProps} />
      )}

      {/* Chat fix -- hidden on every locked document (posted, partly posted, split): the chat
          rewrites header and lines, and on a split parent it used to reopen it for a second send. */}
      {!locked && (
        <ChatFixCard
          docId={doc.docId}
          history={matchChatLog.length ? [...chatHistory, ...matchChatLog] : chatHistory}
          chatImage={chatImage}
          setChatImage={setChatImage}
          chatProvider={chatProvider}
          setChatProvider={setChatProvider}
          providers={providers}
          onSend={sendChat}
          busy={invoiceBusy}
          pendingEdits={pendingAiEdit?.changes.length}
          onDiscardEdits={() => setPendingAiEdit(null)}
        />
      )}

      {isMgt && map && !isSplit && (
        <ZohoSalesOrderStep
          ref={zohoStepRef}
          doc={doc}
          map={map}
          selectedDealId={selectedDealId}
          resolvedDeal={resolvedDeal}
          selectedShipTo={selectedZohoShipTo}
          providers={providers}
          uomRules={masters?.uoms || []}
          shipTos={masters?.shiptos || []}
          salesOrg={salesOrg}
          posted={posted}
          onUseMaterial={async (lineIndex, item) => {
            await saveZohoMaterial(lineIndex, item);
            showToast('Saved the CustomerMaterial from Zoho — it will be used for this Sales Order');
          }}
          onPosted={setDoc}
          onGroupShipTo={setGroupShipTo}
        />
      )}

      {!isMgt && doc.module === 'SO' && map && !isSplit && (
        <SapSalesOrderStep
          ref={sapStepRef}
          doc={doc}
          map={map}
          salesOrg={salesOrg}
          posted={posted}
          onPosted={setDoc}
          onGroupShipTo={setGroupShipTo}
          onVatModeChange={setVatMode}
          onFreightSplitChange={setFreightSplit}
          salesEmployees={salesEmps}
          uomRules={masters?.uoms || []}
          onFixLineUnit={fixLineUnit}
        />
      )}

      {splitOpen && doc.module === 'SO' && !locked && (
        <SoSplitBoard
          doc={doc}
          skipCharges={!isMgt}
          headerDate={String(doc.header.deliveryDate || '')}
          shipToOptions={splitShipTos.options}
          shipToLoading={splitShipTos.loading}
          shipToError={splitShipTos.error}
          docShipToLabel={[map?.header.shipTo?.code, map?.header.shipTo?.text].filter((x) => String(x || '').trim()).join(' — ')}
          canPickShipTo={!!map?.header.customer?.code}
          onClose={() => setSplitOpen(false)}
          onSave={saveSplit}
        />
      )}

      {/* Action bar */}
      <div className="card">
        <div className="card-b row">
          <button className="btn primary" onClick={mapCurrentDocument} disabled={posted || isSplit || recalBlocked}>
            <i className="fa-solid fa-magnifying-glass" /> Step 2 — Data Mapping
          </button>
          {/* MGT/Zoho Step 3: reveal the Sales Order editor above (mirrors how Step 2 reveals the
              mapping results). The actual Send lives inside that editor; this only opens it. */}
          {isMgt && (
            <button
              className="btn success"
              onClick={() => zohoStepRef.current?.open()}
              disabled={!(map && !posted && !isSplit)}
            >
              ⎋ Step 3 · Review Sales Order
            </button>
          )}
          {/* For MGT/Zoho and SAP/SO the Send button lives inside the review card above (next to
              the data it sends); only AP/II keep the old popup-based Send here (Zoho has no AP/II
              equivalent to match against). */}
          {!isMgt && doc.module === 'SO' && (
            <button
              className="btn success"
              onClick={() => sapStepRef.current?.open()}
              disabled={!(map && map.pass && !posted && !isSplit)}
            >
              ⎋ Step 3 · Review and send to SAP
            </button>
          )}
          {!isMgt && doc.module === 'AP' && isShippingBundleDoc && (
            <label>รายการที่จะส่งเข้า SAP <select value={vendorFilter} disabled={posting || locked}
              onChange={e => setVendorFilter(e.target.value)}>
              <option value="">ทุกใบในเอกสาร</option>
              {sendBreakdown.map(v => <option key={v.code} value={v.code}>
                {invoiceLabel(v.code)} · {v.code} · {invoiceTabs.find(tab => tab.vendor === v.code)?.reference || v.invoiceNo} · {fmt(v.total)} {h.currency}
              </option>)}
            </select></label>
          )}
          {!isMgt && doc.module !== 'SO' && (
            <button
              className="btn success"
              onClick={() => setPostOpen(true)}
              disabled={!(map && map.pass && !posted && !isSplit) || recalBlocked || (!!vendorFilter && isShippingBundleDoc && !invoiceSelection)}
            >
              ⎋ Step 3 · Review and send to SAP
            </button>
          )}
          {!isMgt && doc.module !== 'SO' && (
            <button className="btn" onClick={openPayload} disabled={!(map && map.pass)}>
              {'{}'} View Payload
            </button>
          )}
          {!isMgt && ['AP', 'II'].includes(doc.module) && posted && String(h.poRef ?? '').trim() && (
            <button className="btn" onClick={refreshApReconciliation} disabled={reconciling}>
              <i className={`fa-solid ${reconciling ? 'fa-spinner fa-spin' : 'fa-arrows-rotate'}`} />{' '}
              {reconciling ? 'Reading SAP…' : 'Refresh PO reconciliation'}
            </button>
          )}
          <div style={{ flex: 1 }} />
          <span className="hint">
            {isSplit
              ? 'This document has been split into other Sales Orders'
              : posted
                ? isMgt
                  ? 'This document has been sent to Zoho CRM'
                  : 'This document has been sent to SAP'
                : isMgt
                  ? map
                    ? selectedDealId
                      ? 'Press Step 3 to review and send the Sales Order'
                      : 'Match the customer and pick a Deal, then press Step 3'
                    : 'Click Mapping first (Step 2), then pick a Deal and press Step 3'
                  : map
                    ? map.pass
                      ? doc.module === 'SO'
                        ? 'Press Step 3 to review and send the Sales Order'
                        : 'Ready to send to SAP'
                      : 'Fix the items that failed before sending'
                    : 'Click Mapping to validate against Master Data'}
          </span>
        </div>
      </div>

      {/* ---- Modals ---- */}
      <Modal open={reviewOpen} onClose={() => setReviewOpen(false)} wide>
        <ModalHeader
          title={<><i className="fa-solid fa-eye" /> View document — {doc.fileName}</>}
          onClose={() => setReviewOpen(false)}
        />
        <div className="card-b">
          <p className="hint">Compare the original file with the data extracted in the HEADER/DETAIL sections</p>
          {doc.provider !== 'demo' && hasDocumentFrames(doc.header, doc.lines || []) && (
            <div className="row" style={{ gap: 6, marginBottom: 8 }}>
              <button type="button" className={`btn sm${viewMode === 'frames' ? ' primary' : ''}`} onClick={() => setViewMode('frames')}>
                <i className="fa-regular fa-square" /> แสดงกรอบที่อ่าน
              </button>
              <button type="button" className={`btn sm${viewMode === 'file' ? ' primary' : ''}`} onClick={() => setViewMode('file')}>
                <i className="fa-regular fa-file-pdf" /> ไฟล์ต้นฉบับ
              </button>
            </div>
          )}
          {doc.provider !== 'demo' && viewMode === 'frames' && hasDocumentFrames(doc.header, doc.lines || []) ? (
            <DocumentBoxes
              docId={doc.docId}
              header={doc.header}
              lines={doc.lines || []}
              // A frame the person dragged into place replaces the read's position (saved with Save).
              onMove={posted ? undefined : (key, value) => {
                if (key.startsWith('h:')) {
                  // editHeader is typed for strings; the positions map is stored as the object it is.
                  editHeader('_positions', { ...((doc.header._positions as Record<string, string>) ?? {}), [key.slice(2)]: value } as unknown as string);
                } else if (key.startsWith('l:')) {
                  editLineExtra(Number(key.slice(2)), '_box', value);
                }
              }}
              // Read the value again from inside a moved frame and put it in the field (Save keeps it).
              onReadRegion={posted ? undefined : async (field, page, box) => {
                try {
                  const r = await apiClient.post<{ value: string }>(`/api/documents/${doc.docId}/read-region`, { field, page, box });
                  if (!r.value) { showToast('ไม่พบค่าในกรอบนี้ — ลองขยายกรอบให้ครอบข้อความ'); return; }
                  editHeader(field, r.value);
                  showToast(`อ่านได้ "${r.value}" — กด Save เพื่อบันทึก`, 'success');
                } catch (e) {
                  showToast(e instanceof Error ? e.message : String(e));
                }
              }}
            />
          ) : doc.provider === 'demo' ? (
            <p className="hint">This document was generated from sample data (demo) — no original file to view</p>
          ) : fileErr ? (
            <p className="hint">Could not open the original file: {fileErr}</p>
          ) : !fileUrl ? (
            <p className="hint">Loading the original file…</p>
          ) : ['jpg', 'jpeg', 'png', 'tif', 'tiff', 'bmp', 'webp'].includes(
              (doc.fileName || '').split('.').pop()?.toLowerCase() || '',
            ) ? (
            <img
              src={fileUrl}
              style={{ maxWidth: '100%', borderRadius: 'var(--r3)', border: '1px solid var(--line)' }}
              alt=""
            />
          ) : (
            <iframe
              src={fileUrl}
              style={{ width: '100%', height: '78vh', border: '1px solid var(--line)', borderRadius: 'var(--r3)' }}
              title="document"
            />
          )}
        </div>
      </Modal>

      <Modal open={rawText != null} onClose={() => setRawText(null)}>
        <ModalHeader title="Text Extracted from File" onClose={() => setRawText(null)} />
        <div className="card-b">
          <p className="hint">Use this to check what the document reader detected</p>
          <pre className="json">{rawText}</pre>
        </div>
      </Modal>

      <Modal open={payload != null} onClose={() => setPayload(null)}>
        <ModalHeader title={isMgt ? 'Payload to Send to Zoho CRM' : 'Payload to Send to SAP'} onClose={() => setPayload(null)} />
        <div className="card-b">
          <p className="hint">Review the data prepared for submission.</p>
          <pre className="json">{JSON.stringify(payload, null, 2)}</pre>
        </div>
      </Modal>

      <Modal open={postOpen} onClose={() => setPostOpen(false)}>
        <ModalHeader
          title="Confirm Submission to SAP S/4HANA"
          onClose={() => setPostOpen(false)}
        />
        <div className="card-b">
            <>
              <p>
                The system will create a <b>{moduleLabel(doc.module)}</b> document in SAP
              </p>
              {vendorSwapActive && (
                <div
                  className="hint"
                  style={{ margin: '0 0 12px', padding: '8px 12px', borderRadius: 8, background: 'rgba(255,170,0,.14)', color: '#7A4B00' }}
                >
                  ระบบทดสอบ (dev): รหัสผู้ขายบางตัวจะถูกแปลงก่อนส่งเข้า SAP ตามที่แสดงเป็นสีแดงด้านล่าง
                </div>
              )}
              <div className="tw">
                <table style={{ minWidth: 'auto' }}>
                  <tbody>
                    {doc.module === 'SO' ? (
                      <>
                        <tr>
                          <th>Sold-to</th>
                          <td>{map?.header.customer.code} — {map?.header.customer.text}</td>
                        </tr>
                        <tr>
                          <th>Ship-to</th>
                          <td>{map?.header.shipTo.code} — {map?.header.shipTo.text}</td>
                        </tr>
                        <tr>
                          <th>Customer PO</th>
                          <td>{h.poNo || ''}</td>
                        </tr>
                      </>
                    ) : invoiceSelection ? (
                      <tr><th>ใบที่จะส่ง</th><td>{invoiceLabel(invoiceSelection.vendor)} · {invoiceSelection.vendor} · {invoiceSelection.reference}</td></tr>
                    ) : sendBreakdown.length > 1 ? (
                      // Several suppliers on one bundle: one SAP document each, listed here so
                      // nobody presses Send thinking it is a single invoice.
                      <tr>
                        <th style={{ verticalAlign: 'top' }}>
                          จะสร้าง {sendBreakdown.length} เอกสาร
                        </th>
                        <td>
                          <table style={{ minWidth: 'auto' }}>
                            <thead>
                              <tr>
                                <th>Vendor</th>
                                <th>Invoice No.</th>
                                <th style={{ textAlign: 'right' }}>Rows</th>
                                <th style={{ textAlign: 'right' }}>Total</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sendBreakdown.map((v) => (
                                <tr key={v.code}>
                                  <td>{v.code}{v.name ? ` — ${v.name}` : ''}{vendorSwapped(v.code)}</td>
                                  <td>{v.invoiceNo || <span className="hint">—</span>}</td>
                                  <td style={{ textAlign: 'right' }}>{v.lines}</td>
                                  <td style={{ textAlign: 'right' }}>{fmt(v.total)}</td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr>
                                <td colSpan={3} style={{ textAlign: 'right' }}><b>รวม</b></td>
                                <td style={{ textAlign: 'right' }}>
                                  <b>{fmt(sendBreakdown.reduce((a, v) => a + v.total, 0))} {h.currency || 'THB'}</b>
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </td>
                      </tr>
                    ) : (
                      <>
                        <tr>
                          <th>Vendor</th>
                          <td>{map?.header.vendor.code} — {map?.header.vendor.text}{vendorSwapped(map?.header.vendor.code)}</td>
                        </tr>
                        <tr>
                          <th>Invoice No.</th>
                          <td>
                            {String(h.invoiceNo ?? '').trim() || (
                              <>
                                {String(h.poRef ?? '').trim()}{' '}
                                <span className="hint">(เลขอ้างอิงจากเอกสาร — ยังไม่มีเลขใบแจ้งหนี้ของผู้ขาย)</span>
                              </>
                            )}
                          </td>
                        </tr>
                        {isInventoryPoDoc(doc) && (
                          <tr>
                            <th>Purchasing Order</th>
                            <td>{poNumberOf(h) || <span className="hint">ยังไม่ได้กรอก</span>}</td>
                          </tr>
                        )}
                      </>
                    )}
                    {!invoiceSelection && sendBreakdown.length > 1 ? null : (
                      <tr>
                        <th>Number of Items</th>
                        <td>{invoiceSelection ? selectedCosts.length : doc.lines.length} rows</td>
                      </tr>
                    )}
                    {!invoiceSelection && sendBreakdown.length > 1 ? null : (
                      <tr>
                        <th>Total</th>
                        <td>
                          <b>
                            {fmt(invoiceSelection?.amount ?? h.totalAmount)} {h.currency || 'THB'}
                          </b>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {postError && (
                <div
                  className="hint"
                  style={{
                    margin: '14px 0 0',
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'rgba(192,0,0,.08)',
                    color: '#9C0006',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: 220,
                    overflow: 'auto',
                  }}
                >
                  <b>SAP ไม่รับเอกสาร</b>
                  <br />
                  {postError}
                </div>
              )}
              {sendBlockers.length > 0 && (
                <ul
                  className="hint"
                  style={{
                    margin: '14px 0 0',
                    padding: '10px 12px 10px 28px',
                    borderRadius: 8,
                    background: 'rgba(192,0,0,.08)',
                    color: '#9C0006',
                  }}
                >
                  {sendBlockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              )}
              <div className="row" style={{ marginTop: 18 }}>
                <button
                  className="btn success"
                  onClick={confirmPost}
                  disabled={sendBlockers.length > 0 || posting || recalBlocked}
                  title={sendBlockers.join(' · ')}
                >
                  {posting ? 'Sending…' : (invoiceSelection ? 'ส่ง ' + invoiceLabel(invoiceSelection.vendor) + ' · ' + invoiceSelection.reference + ' · ' + fmt(invoiceSelection.amount) + ' ' + h.currency : 'Confirm send to SAP')}
                </button>
                <button className="btn" onClick={() => setPostOpen(false)}>
                  Cancel
                </button>
              </div>
            </>
        </div>
      </Modal>

      {lineExtraIdx != null && (
        <LineExtraModal
          line={doc.lines[lineExtraIdx]}
          onClose={() => setLineExtraIdx(null)}
          onEdit={(k, v) => editLineExtra(lineExtraIdx, k, v)}
        />
      )}
      <MasterEditModal
        state={masterEdit}
        masters={masters}
        onClose={() => setMasterEdit(null)}
        afterSave={async () => {
          await loadMasters(true);
        }}
        isMgt={isMgt}
      />
    </>
  );
}
