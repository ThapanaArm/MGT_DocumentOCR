/* =====================================================================
   Header/detail field definitions & master-data schema — ported verbatim
   from app.js so the ported screens render the exact same fields.
   ===================================================================== */

// A header field is one of:
//   [key, label]                              → text input
//   [key, label, 'checkbox']                  → checkbox (value 'X' when checked)
//   [key, label, 'date']                      → calendar date picker (stored as YYYY-MM-DD)
//   [key, label, 'select', [value,label][]]   → dropdown
export type FieldDef =
  | [string, string]
<<<<<<< HEAD
  | [string, string, 'checkbox' | 'date']
=======
  | [string, string, 'checkbox']
  | [string, string, 'date']
>>>>>>> develop-mgt
  | [string, string, 'select', [string, string][]];
export interface FieldGroup {
  title: string;
  fields: FieldDef[];
  required?: string[]; // keys shown with a required (*) marker
}

export const SO_H: FieldDef[] = [
  ['docType', 'Document Type'], ['poNo', 'Customer PO No.'], ['poDate', 'Document Date', 'date'],
  ['customerName', 'Customer Name'], ['customerTaxId', 'Tax ID'], ['customerAddress', 'Customer Address (Sold-to)'],
  ['shipToCode', 'Ship-to code in document'], ['shipToName', 'Ship-to Location'], ['shipToAddress', 'Delivery Address (Ship-to)'],
  ['deliveryDate', 'Requested Delivery Date', 'date'], ['currency', 'Currency'],
  ['paymentTerms', 'Payment Terms'], ['incoterms', 'Incoterms'],
];
export const SO_TOTALS_H: FieldDef[] = [
  ['subTotal', 'Amount before Tax'], ['vatAmount', 'VAT'], ['totalAmount', 'Grand Total'],
];
export const SO_REMARK_H: FieldDef[] = [['remark', 'Remark']];

// Tax on Sales/Purchases codes from SAP (procedure 0TXTH, T007A — 22 entries). S/4HANA Cloud
// public edition has no released API that lists tax codes, so this mirrors the F4 help in
// MIRO/FB60 — keep it in sync if Finance adds a code.
// G/L accounts the G/L Account Items table is seeded with, read off documents Finance actually
// posted for company 2000 rather than guessed from account names:
//
//   5100001269  21229108 Local Hand&Fr   VX   <- the freight / handling costs of a shipping bundle
//               11730000 Deferred Input tax  D1   <- the VAT, as its own line, one per tax invoice
//               52110001 Purchase Variance   VX   <- rounding
//
// The tax does NOT come from a rate on the cost line: the cost line is exempt (VX) and the VAT is
// keyed as separate lines. 11720000 / 11730000 are the same pair the Input VAT export already
// calls Line 1 / Line 2 — plain input tax and deferred input tax.
//
// These are starting values, not rules. Every one of them is editable in the table, because the
// chart of accounts is Finance's to change and a wrong account should be fixable on the document
// rather than in a release.
export const GL_FREIGHT_HANDLING = '21229108'; // Local Hand&Fr
export const GL_INPUT_TAX = '11720000';        // Input tax          (V1 and the other V* codes)
export const GL_DEFERRED_INPUT_TAX = '11730000'; // Deferred input tax (D1 and the other D* codes)
// Duty (Excise / Interior) and withholding tax: the account is not confirmed for company 2000
// yet, so the row is seeded with everything except the number and the person fills that one cell.
// Import duty — "Import Tax" on posted document 5100001372 (company 2000).
export const GL_DUTY = '21229100';
// The goods a purchase order covers. Not the freight account — SAP rejected all eleven rows when
// they were posted there — and Accounting has not given the right one yet, so it stays blank.
export const GL_PO_GOODS = '';
// Withholding tax payable. Taken from the account picked by hand in SAP on the PROMPT LOGISTICS
// document — 21431003 "WHT PGD 2,3,5..." — because the export left this blank and every
// withholding row went out with no account at all, which SAP refuses. One account for every
// withholding type is an assumption: Accounting should confirm whether PND 3 and PND 53, and the
// different rates, really post to the same one.
export const GL_WITHHOLDING_TAX = '21431003';

const TAX_CODE_OPTIONS: Array<[string, string, number]> = [
  // Input tax
  ['V1', 'V1 — Input VAT 7%', 7],
  ['V0', 'V0 — Input VAT 0%', 0],
  ['V2', 'V2 — Input VAT 10%', 10],
  ['V3', 'V3 — Input VAT 0% - Imports (Services)', 0],
  ['V4', 'V4 — Input VAT RC 7% - Imports Services', 7],
  ['VX', 'VX — Input VAT Exempt Purchases', 0],
  // Deferred input tax (tax invoice not yet received)
  ['D1', 'D1 — Input Deferred Tax 7%', 7],
  ['D0', 'D0 — Input Deferred Tax 0%', 0],
  ['D2', 'D2 — Input Deferred Tax 10%', 10],
  // Unclaimable input tax
  ['U1', 'U1 — Unclaimed Purchase Tax Rate 7% (incl. Assets & Exp)', 7],
  ['U2', 'U2 — Unclaimed Purchase Tax Rate 10% (incl. Assets & Exp)', 10],
  ['N1', "N1 — Unclaimed Purchase Tax Rate 7% (can't to exp.)", 7],
  ['N2', "N2 — Unclaimed Purchase Tax Rate 10% (can't to exp.)", 10],
  ['WP', 'WP — Non-taxable Purchase: 0%', 0],
  // Output tax (not used on a supplier invoice, kept so the list matches SAP)
  ['O0', 'O0 — Output VAT 0%', 0],
  ['O1', 'O1 — Output VAT 7%', 7],
  ['O2', 'O2 — Output VAT 10%', 10],
  ['OX', 'OX — Output VAT Exempt Sales', 0],
  ['DL', 'DL — Output Deferred Tax 0%', 0],
  ['WS', 'WS — Non-taxable Sales: 0%', 0],
];
export const TAX_CODES: Array<[string, string]> = TAX_CODE_OPTIONS.map(([code, label]) => [code, label]);
export const TAX_CODE_RATES = new Map(TAX_CODE_OPTIONS.map(([code, , rate]) => [code, rate]));

// Government agencies that only ever print their name in Thai on a receipt. The input-VAT report
// and every screen in this app are in English, so the name is swapped to the agency's official
// English name. Company names are left alone — a tax invoice already carries their English name.
// Mirrors the same list in the backend's VisionPrompt so an already-read document is fixed on
// screen without waiting for a re-read. Add a pair here and in VisionPrompt.cs together.
export const AGENCY_NAME_EN: Array<[string, string]> = [
  ['กรมศุลกากร', 'The Customs Department'],
  ['กรมสรรพสามิต', 'The Excise Department'],
  ['กรมสรรพากร', 'The Revenue Department'],
  ['กรมการค้าต่างประเทศ', 'Department of Foreign Trade'],
  ['กรมปศุสัตว์', 'Department of Livestock Development'],
  ['กรมวิชาการเกษตร', 'Department of Agriculture'],
  ['กรมโรงงานอุตสาหกรรม', 'Department of Industrial Works'],
  ['สำนักงานคณะกรรมการอาหารและยา', 'Food and Drug Administration'],
  ['การท่าเรือแห่งประเทศไทย', 'Port Authority of Thailand'],
  ['การนิคมอุตสาหกรรมแห่งประเทศไทย', 'Industrial Estate Authority of Thailand'],
  ['สถานกงสุล', 'Consulate'],
  ['สถานเอกอัครราชทูต', 'Embassy'],
];

/** Tax IDs of the agencies above, confirmed off their own receipts. Used only to fill a blank —
 *  a number the read actually found always wins. Mirrors AgencyTaxIds in VisionPrompt.cs; add an
 *  entry in both, and only after checking it on the paper receipt. */
export const AGENCY_TAX_ID: Record<string, string> = {
  // A government number starts 099…; a 010… number on a customs receipt is the PAYER's (ours).
  // Check the name printed above the number before adding an entry here.
  'The Customs Department': '0994000163011',
};

/** The English name of a government agency written in Thai, or the value unchanged. */
export function agencyNameEn(value: unknown): string {
  const v = String(value ?? '').trim();
  if (!v) return '';
  for (const [thai, english] of AGENCY_NAME_EN) if (v.includes(thai)) return english;
  return v;
}

// Customs duties and the excise/interior pair. They are taxes, not things we bought, so they
// belong in the Tax tab and never in the DETAIL item list. The read tags them extCode "DUTY", but
// a document read before that tag existed — or one whose EXCISE FEE row the split produced from a
// cost line — carries the wording only, so the name is checked too. Matching on the name means an
// already-read document is put right by a refresh instead of a re-read.
const DUTY_DESCRIPTIONS = /^\s*(import duty|excise tax|interior tax|customs duty|อากรขาเข้า|ภาษีสรรพสามิต|ภาษีเก็บเพิ่มเพื่อมหาดไทย)\s*$/i;

/** English name of a duty line. The read is asked for English, but a row produced by the
 *  excise/interior split — or read before that rule — can still carry the Thai wording. */
const DUTY_LABEL_EN: Array<[RegExp, string]> = [
  [/อากรขาเข้า|import duty|customs duty/i, 'Import Duty'],
  [/ภาษีเก็บเพิ่มเพื่อมหาดไทย|ภาษีมหาดไทย|interior tax/i, 'Interior Tax'],
  [/ภาษีสรรพสามิต|excise/i, 'Excise Tax'],
];

export function dutyLabelEn(value: unknown): string {
  const v = String(value ?? '').trim();
  if (!v) return '';
  for (const [re, en] of DUTY_LABEL_EN) if (re.test(v)) return en;
  return v;
}

export function isDutyRow(line: { extCode?: unknown; desc?: unknown }): boolean {
  if (String(line.extCode ?? '').trim().toUpperCase() === 'DUTY') return true;
  return DUTY_DESCRIPTIONS.test(String(line.desc ?? ''));
}

// ---- Withholding tax master data (SAP · from KUT-FI-AP-204) ----
// Withholding Tax Type: X1-X2 where the pair says when the tax is posted.
export const WHT_TYPES: Array<[string, string]> = [
  ['', '— Select —'],
  ['TI', 'TI — WHT Type for Invoice Posting 1'],
  ['TJ', 'TJ — WHT Type for Invoice Posting 2'],
  ['TK', 'TK — WHT Type for Invoice Posting 3'],
  ['OA', 'OA — WHT Type for Payment Posting 1'],
  ['OB', 'OB — WHT Type for Payment Posting 2'],
  ['OC', 'OC — WHT Type for Payment Posting 3'],
];

// AP Withholding Tax Code — the rate is part of the code, so picking the code fixes the rate.
export const WHT_CODES: Array<[string, string]> = [
  ['', '— Select —'],
  ['01', '01 — Transportation 1%'],
  ['02', '02 — Interest 1%'],
  ['03', '03 — Insurance 1%'],
  ['04', '04 — Advertising 2%'],
  ['05', '05 — Hire of work 3%'],
  ['06', '06 — Software 3%'],
  ['07', '07 — Repair & maintenance 3%'],
  ['08', '08 — Commission 3%'],
  ['09', '09 — Service 3%'],
  ['10', '10 — Licence 3%'],
];

// Rate that belongs to each W/Tax Code, used to work back to the W/Tax Base.
export const WHT_CODE_RATE: Record<string, number> = {
  '01': 1, '02': 1, '03': 1, '04': 2, '05': 3, '06': 3, '07': 3, '08': 3, '09': 3, '10': 3,
};

// Recipient Type — which Phaw.Ngaw.Daw. (withholding return) form the withholding is reported on. Mandatory in SAP.
export const RECIPIENT_TYPES: Array<[string, string]> = [
  ['', '— Select —'],
  ['02', '02 — Phaw.Ngaw.Daw. 02'],
  ['03', '03 — Phaw.Ngaw.Daw. 03 (individual)'],
  ['53', '53 — Phaw.Ngaw.Daw. 53 (juristic person)'],
  ['54', '54 — Phaw.Ngaw.Daw. 54 (paid abroad)'],
];

// SAP document types used by AP (KUT-FI-AP-201 / 204). KR and RE are the two that
// matter for a supplier invoice; the rest are here so the dropdown matches SAP's F4 help.
export const SAP_DOC_TYPES: Array<[string, string]> = [
  ['', '— Select —'],
  ['KR', 'KR — Vendor Invoice'],
  ['RE', 'RE — Invoice (Gross)'],
  ['RN', 'RN — Invoice (Net)'],
  ['KG', 'KG — Vendor Credit Memo'],
  ['KA', 'KA — Vendor Document'],
  ['KN', 'KN — Net Vendors'],
  ['KP', 'KP — Account Maintenance'],
  ['KZ', 'KZ — Vendor Payment'],
  ['RV', 'RV — Billing Doc. Transfer'],
];

export const AP_H: FieldDef[] = [
  ['docType', 'Document Type'], ['invoiceNo', 'Invoice No.'], ['invoiceDate', 'Invoice Date', 'date'],
  ['postingDate', 'Posting Date', 'date'], ['vendorName', 'Vendor Name'], ['vendorTaxId', 'Tax ID'],
  ['branch', 'Branch'], ['poRef', 'PO Reference'], ['currency', 'Currency'],
  // Shipping bundle: the goods supplier and ITS invoice no. (import declaration "INVNO.KCCCI260715-012"),
  // which the cost-line Text is built from ("KCC,INV.KCCCI260715-012"). Editable when the read missed it.
  ['goodsSupplier', 'Goods Supplier'], ['goodsInvoiceNo', 'Goods Invoice No. (INVNO.)'],
];
export const AP_TOTALS_H: FieldDef[] = [
  ['subTotal', 'Amount before Tax'], ['vatRate', 'Tax Rate (%)'], ['vatAmount', 'VAT'],
  ['whtAmount', 'Withholding Tax'], ['totalAmount', 'Net Total'],
];

export const II_H: FieldDef[] = [
  ['transaction', 'Transaction'], ['invoiceNo', 'Reference'], ['invoiceDate', 'Invoice Date'],
  ['postingDate', 'Posting Date'], ['vendorName', 'Supplier'], ['vendorTaxId', 'Tax ID'],
  ['sapDocType', 'Document type'], ['currency', 'Currency'],
];
export const II_TOTALS_H: FieldDef[] = [
  ['totalAmount', 'Amount'], ['vatAmount', 'Tax Amount'], ['whtAmount', 'Withholding Tax Amount FC'],
];
// One-time vendor Address & Bank Data (SAP FB60 popup, shown here as a card).
export const II_ONETIME_H: FieldDef[] = [
  ['language', 'Language'], ['vendorName', 'Name'], ['addressStreet', 'Street'],
  ['addressCity', 'City'], ['addressPostalCode', 'Postal Code'], ['addressCountry', 'Ctry/Reg.'],
  ['vendorEmail', 'E-Mail'], ['bankCountry', 'Bank Ctry/Reg.'], ['bankKey', 'Bank Key'],
  ['bankAccountNo', 'Bank Account'], ['vendorTaxId', 'Tax Number 3'],
];
// SAP "Enter Supplier Invoice" (FB60 · no PO) tabs. Transaction sits in the top
// strip (see IncomingInvoiceCard), so Basic Data starts at Supplier.
export const II_GROUPS: FieldGroup[] = [
  {
    title: 'Basic Data',
    required: ['vendorName', 'sapDocType', 'businessPlace'],
    fields: [
      ['vendorName', 'Supplier'],           // 2)
      ['invoiceDate', 'Invoice Date'],      // 3)
      ['invoiceNo', 'Reference'],           // 4)
      ['postingDate', 'Posting Date'],      // 5)
      ['sapDocType', 'Document Type', 'select', SAP_DOC_TYPES], // 6)
      ['totalAmount', 'Amount'],            // 7)
      ['currency', 'Currency'],             // 8)
      // Only meaningful when the invoice is not in the company code's own currency. Left empty
      // SAP takes the rate from its own table for the posting date; filled in it posts at exactly
      // this rate, the way the purchase order's "Fixed Exch.Rate" does, so the invoice clears the
      // accrual the goods receipt made instead of throwing an exchange difference.
      ['exchangeRate', 'Exchange Rate'],    // 8b)
      ['calculateTax', 'Calculate Tax', 'checkbox'], // 9)
      ['vatAmount', 'Tax Amount'],          // 10)
      ['taxCode', 'Tax Code', 'select', TAX_CODES], // 11)
      ['businessPlace', 'Business Place'],  // 12)
      ['headerText', 'Text'],               // 13)
    ],
  },
  {
    title: 'Payment',
    fields: [
      ['baselineDate', 'Baseline Date'],
      ['paymentTerms', 'Payment Terms'],
      ['dueDate', 'Due On'],
      ['paymentMethod', 'Payment Method'],
      ['paymentBlock', 'Payment Block', 'select', [
        ['', 'Free for payment'],
        ['A', 'A - Blocked for payment'],
        ['B', 'B - Blocked for payment'],
        ['R', 'R - Invoice verification'],
      ]],
      ['partnerBank', 'Partner Bank'],
      ['houseBank', 'House Bank'],
      ['bankAccountId', 'Account ID'],
    ],
  },
  {
    title: 'Details',
    fields: [
      ['assignmentText', 'Assignment'],
      ['headerText', 'Header Text'],
      ['refKey1', 'Ref. Key 1'],
      ['refKey2', 'Ref. Key 2'],
      ['refKey3', 'Ref. Key 3'],
    ],
  },
  {
    title: 'Tax',
    fields: [
      ['taxReportingDate', 'Tax Reporting Date'],
      ['taxFulfillDate', 'Tax Fulfill Date'],
      ['taxDate', 'Tax Date'],
      ['calculateTax', 'Calculate Tax', 'checkbox'],
    ],
  },
  {
    title: 'Withholding Tax',
    fields: [],
  },
  // {
  //   title: 'Notes',
  //   fields: [['notes', 'Notes']],
  // },
];

export const PODP_H: FieldDef[] = [
  ['docType', 'Document Type'], ['invoiceNo', 'Document No.'], ['invoiceDate', 'Document Date'],
  ['postingDate', 'Posting Date'], ['vendorName', 'Vendor'], ['vendorTaxId', 'Tax ID'],
  ['poRef', 'PO Reference'], ['currency', 'Currency'], ['paymentTerms', 'Payment Terms'],
];
export const PODP_TOTALS_H: FieldDef[] = [['totalAmount', 'Down Payment Amount']];

export const AP_TRADE_GROUPS: FieldGroup[] = [
  {
    title: 'Basic Data',
    fields: [
      // 1) Transaction
      ['transaction', 'Transaction', 'select', [
        ['Invoice', '1 Invoice'],
        ['CreditMemo', '2 Credit Memo'],
        ['SubsequentDebit', '3 Subsequent Debit'],
        ['SubsequentCredit', '4 Subsequent Credit'],
      ]],
      ['invoiceDate', 'Invoice Date', 'date'], // 2)
      ['invoiceNo', 'Reference'],          // 3)
      ['postingDate', 'Posting Date', 'date'], // 4)
      ['totalAmount', 'Amount'],           // 5)
      ['currency', 'Currency'],            // 6)
      ['exchangeRate', 'Exchange Rate'],   // 6b)
      ['calculateTax', 'Calculate Tax', 'checkbox'], // 7)
      ['taxCode', 'Tax Code', 'select', TAX_CODES],             // 8)
      ['businessPlace', 'Business Place'], // 9)
      ['headerText', 'Text'],              // 10)
    ],
  },
  {
    title: 'PO Reference',
    fields: [
      ['refDocument', 'Reference Document', 'select', [
        ['PO', 'Purchase Order / Scheduling Agreement'],
        ['DELIVERY_NOTE', 'Delivery Note (Goods Only)'],
        ['BILL_OF_LADING', 'Bill of Lading (Planned Delivery Costs Only)'],
        ['SUPPLIER', 'Supplier'],
        ['OUTBOUND_DELIVERY', 'Outbound Delivery'],
        ['SERVICE_ENTRY', 'Service Entry Sheet - Lean Services'],
      ]],
      ['PurchasingOrder','Purchasing Order'],
      // The supplier's own invoice number, as read off the scanned bundle — "2230000581" on the
      // KIMEX one. SAP keeps it as the document's Reference and a PO-referenced MIRO is refused
      // without it, so it belongs next to the purchase order rather than only on Basic Data: the
      // warning about it appears on THIS tab, and this is the box that answers it.
      // (The goods total that used to sit here compared the document with itself — it was filled
      // from the document's own total — so it told nobody anything; the Totals panel above
      // already shows the same figure.)
      ['invoiceNo', 'Invoice No. (ตามเอกสารที่สแกน)'],
      ['refDocType', 'Reference Document Category', 'select', [
        ['1', 'Goods/service items'],
        ['2', 'Planned delivery costs'],
        ['3', 'Goods/service items + planned delivery costs'],
      ]],
      ['layout', 'Layout', 'select', [
        ['ALL', 'All information'],
        ['ACCT_COST_CENTER', 'Acct Assignment - Cost Center'],
        ['ACCT_ASSET_ORDER', 'Acct assignment - asset, order'],
        ['INVOICE_REDUCTION', 'Invoice reduction'],
        ['PO_JURISDICTION', 'PO - Jurisdiction Code'],
        ['PO_ORDER_PRICE_QTY', 'PO - Order Price Quantity'],
        ['PO_HISTORY', 'PO history'],
        ['PO_DELIVERY_NOTE', 'Purchase order - delivery note'],
        ['PO_ENTRY_SHEET', 'Purchase order - entry sheet'],
        ['SERVICES', 'Services'],
        ['TRANSFERS', 'Transfers'],
      ]],
    ],
  },
  {
    title: 'Payment',
    fields: [
      ['paymentMethod', 'Payment Method'], 
      ['paymentBlock', 'Payment Block', 'select', [ 
        ['', 'Free for payment'],
        ['A', 'A - Blocked for payment'],
        ['B', 'B - Blocked for payment'],
        ['R', 'R - Invoice verification'],
        ['V', 'V - Payment clearing'],
      ]],
      ['partnerBank', 'Partner Bank'],     
      ['houseBank', 'House Bank'],        
      ['bankAccountId', 'Account ID'],    
    ],
  },
  {
    title: 'Details',
    // Matches the SAP "Enter Incoming Invoice · Details" tab (numbered fields 2-7; 1 is the tab).
    fields: [
      ['unplannedDeliveryCost', 'Unplanned Delivery Costs'], // 2)
      ['sapDocType', 'Document Type', 'select', SAP_DOC_TYPES], // 3)
      ['invoicingParty', 'Invoicing Party'],  // 4)
      ['assignmentText', 'Assignment'],        // 5)
      ['glAccountHeader', 'G/L Account'],      // 6)
      ['headerText', 'Header Text'],           // 7)
    ],
  },
  {
    title: 'Tax',
    fields: [
      ['taxReportingDate', 'Tax Reporting Date', 'date'], // 5)
      ['taxFulfillDate', 'Tax Fulfill Date', 'date'], // 6)
      ['taxDate', 'Tax Date', 'date'], // 7)
      ['calculateTax', 'Calculate Tax', 'checkbox'], // 8)
    ],
  },
  {
    title: 'Withholding Tax',
    fields: [],
  },
];

export const PO_LINE_EXTRA_FIELDS: FieldDef[] = [
  ['accountAssignment', 'Account Assignment Category', 'select', [['', '— Select —'], ['K', 'K — Cost Center'], ['A', 'A — Asset'], ['P', 'P — Project']]],
  ['itemCategory', 'Item Category', 'select', [['', '— Select —'], ['STANDARD', 'Standard'], ['SERVICE', 'Service']]],
  ['plant', 'Plant'], ['glAccount', 'G/L Account'], ['costCenter', 'Cost Center'],
  ['internalOrder', 'Internal Order'], ['wbsElement', 'WBS Element'], ['assetNumber', 'Asset Number'],
  ['taxCode', 'Tax Code', 'select', TAX_CODES], ['deliveryDate', 'Delivery Date'],
  ['grIndicator', 'GR Indicator', 'select', [['', '— Select —'], ['YES', 'Yes — Goods/service receipt required'], ['NO', 'No']]],
  ['irIndicator', 'IR Indicator', 'select', [['', '— Select —'], ['YES', 'Yes — Invoice receipt allowed'], ['NO', 'No']]],
  ['grBasedIv', 'GR-Based IV', 'select', [['', '— Select —'], ['YES', 'Yes — Must reference goods already received'], ['NO', 'No']]],
];

export const AA_GUIDE: Record<string, { hint: string; field: string }> = {
  '': { hint: 'Goods received into normal stock do not use Account Assignment (can be left blank unless required by company configuration)', field: '' },
  K: { hint: 'Departmental expense → enter Cost Center (or add Internal Order for activity-specific expenses)', field: 'costCenter' },
  A: { hint: 'Fixed asset purchase → enter Asset Number', field: 'assetNumber' },
  P: { hint: 'Project expense → enter WBS Element', field: 'wbsElement' },
};

export const OCR_PROVIDER_SHORT: Record<string, string> = {
  auto: 'Automatic', text: 'Text in File', ocr: 'Tesseract OCR', tesseract: 'Tesseract OCR',
  typhoon: 'Typhoon', azure: 'Azure', claude_text: 'Claude (text)', claude: 'Claude', gemini: 'Gemini',
  openai: 'ChatGPT', demo: 'Demo', failed: 'Read Failed',
};

// ---- Master-data schema ----
export interface MasterCol {
  k: string;
  l: string;
  sap?: boolean;
  ref?: string;
  blank?: boolean;
  help?: string;
  source?: 'document' | 'external' | 'system';
  required?: boolean;
  /** SAP/Zoho-derived field the person rarely edits by hand — collapsed under "SAP details". */
  derived?: boolean;
  /** hard cap on the input length — unit codes must stay <= 3 chars to be valid in SAP/Zoho */
  maxLen?: number;
}
export interface MasterDef {
  label: string;
  mod: string;
  key: string;
  matchKey?: string;
  cols: MasterCol[];
}

export const MASTER_DEF: Record<string, MasterDef> = {
  customers: {
    label: 'Customer', mod: 'SO', key: 'id', matchKey: 'ComcompyCodeSAP', cols: [
      { k: 'CompanyName', l: 'Customer name in document', source: 'document', required: true, help: 'Name read from the document' },
      { k: 'TaxId', l: 'Tax ID', source: 'document', help: 'Customer Tax ID' },
      { k: 'Branch', l: 'Branch in document', source: 'document', help: 'Branch read from the document' },
      { k: 'SalesOrg', l: 'Sales Organization', source: 'external', required: true, help: 'MGT = 1000 / GLC = 2000' },
      { k: 'ComcompyCodeSAP', l: 'SAP Customer Code / Zoho Account Code', source: 'external', sap: true, required: true, help: 'Links CustomerCode in ShipTo and CustomerMaterial; Zoho uses Account Code' },
      { k: 'CompanyNameSAP', l: 'Customer name from SAP', source: 'external' },
      { k: 'DistChannel', derived: true, l: 'Distribution Channel', source: 'external', help: 'Value from SAP' },
      { k: 'Division', derived: true, l: 'Division', source: 'external', help: 'Value from SAP' },
      { k: 'Currency', derived: true, l: 'Currency', source: 'external', help: 'Value from SAP' },
      { k: 'PaymentTerms', derived: true, l: 'Payment Terms', source: 'external', help: 'Value from SAP' },
      // Per-field address breakdown (HouseNumber/Street/Street2-5/District/City/DifferenceCity/
      // PostCode/CountryReg) is intentionally NOT shown in this hand-entry form — same as the Ship-to
      // tab. The DB columns stay, and the one-click "Use & Save" from SAP/Zoho (DocumentPage
      // useSapCustomer/useZohoCustomer) still fills them, so the mapping cards keep the full address;
      // the master INSERT only writes columns the body sends, so a manual add here never touches them.
      { k: 'IsActive', l: 'Status', source: 'system' }],
  },
  shiptos: {
    label: 'Ship-to', mod: 'SO', key: 'id', matchKey: 'SapShipToCode', cols: [
      { k: 'SalesOrg', l: 'Sales Organization', source: 'document', required: true, help: 'MGT = 1000 / GLC = 2000' },
      { k: 'CustomerCode', l: 'SAP Customer Code / Zoho Account Code', ref: 'customers', source: 'document', required: true, help: 'References Customer.ComcompyCodeSAP' },
      { k: 'ShipToCode', l: 'Ship-to code in document', source: 'document', help: 'Ship-to code read from the document; may be left blank if the document does not specify it' },
      { k: 'ShipToName', l: 'Ship-to name in document', source: 'document' },
      { k: 'ShipToAddress', l: 'Delivery address', source: 'document', help: 'Address details from the document' },
      { k: 'SapShipToCode', l: 'ShipToCode', source: 'external', sap: true, required: true, help: 'Ship-to code from SAP / Zoho Account Code' },
      // Per-field address breakdown (HouseNumber/Street/Street2-5/District/City/DifferenceCity/
      // PostCode/CountryReg) is intentionally NOT shown in this hand-entry form — the single
      // "Delivery address" (ShipToAddress) above is enough here. The DB columns stay, and the
      // one-click "Use & Save" from SAP/Zoho (DocumentPage useSapShipTo/useZohoShipTo) still fills
      // them, so the mapping cards keep the full breakdown; UpdateAsync only touches sent columns,
      // so editing here never wipes SAP/Zoho-populated sub-fields.
      { k: 'IsActive', l: 'Status', source: 'system' }],
  },
  custmaterials: {
    label: 'CustomerMaterial', mod: 'SO', key: 'Id', matchKey: 'MaterialCodeSAP', cols: [
      { k: 'SalesOrg', l: 'Sales Organization', source: 'document', required: true, help: 'MGT = 1000 / GLC = 2000' },
      { k: 'CustomerCode', l: 'SAP Customer Code / Zoho Account Code', ref: 'customers', source: 'document', required: true, help: 'References Customer.ComcompyCodeSAP' },
      { k: 'MaterialCodeCode', l: 'Material code in document', source: 'document', required: true },
      { k: 'MaterialCodeName', l: 'Material name in document', source: 'document' },
      { k: 'MaterialCodeSAP', l: 'Material code from SAP', source: 'external', sap: true, required: true },
      { k: 'Isactive', l: 'Status', source: 'system' }],
  },
  vendors: {
    label: 'Vendor', mod: 'AP', key: 'VendorCode', cols: [
      { k: 'VendorCode', l: 'Vendor Code (Internal)' }, { k: 'SapVendorCode', l: 'SAP Code (Supplier)', sap: true },
      { k: 'VendorName', l: 'Vendor Name' },
      { k: 'ShortName', l: 'Abbreviation (Text: <abbr>,INV.<no>)' },
      { k: 'TaxId', l: 'Tax ID' }, { k: 'Branch', l: 'Branch' }, { k: 'Currency', l: 'Currency' },
      { k: 'PaymentTerms', l: 'Payment Terms' }, { k: 'ReconAcct', l: 'Recon. Account' }, { k: 'WhtCode', l: 'Withholding Tax' }],
  },
  venmaterials: {
    label: 'Vendor Materials', mod: 'AP', key: 'Id', cols: [
      { k: 'VendorCode', l: 'Vendor Code', ref: 'vendors' }, { k: 'ExtCode', l: "Vendor's Item Code" },
      { k: 'ExtDesc', l: "Vendor's Item Description" }, { k: 'MaterialCode', l: 'Material (SAP)', ref: 'materials' }],
  },
  // Unit Conversion normalizes the unit label the customer wrote (ExtUom) into a valid unit code
  // we can actually send (SapUom, <=3 chars). Factor converts the quantity and is 1 for almost
  // every GLC row (KG->KG, G->G) — it only differs when a label has to be rolled up into a larger
  // unit (e.g. grams -> PAC, 1 PAC = 50 g -> Factor 50; qty sent = docQty / Factor). SalesOrg
  // scopes a rule to one company because MGT (Zoho) and GLC (SAP) may map the same label differently.
  uoms: {
    label: 'Unit Conversion (UoM)', mod: 'ALL', key: 'Id', cols: [
      { k: 'SalesOrg', l: 'Company', help: 'Leave blank to use this rule for every company · MGT = 1000 / GLC = 2000' },
      { k: 'MaterialCode', l: 'Material code (blank = all materials)', ref: 'materials', blank: true },
      { k: 'ExtUom', l: 'Document Unit', required: true, help: 'The unit exactly as the customer wrote it on the document. Free text and localized units are supported.' },
      { k: 'SapUom', l: 'Order Unit', sap: true, required: true, maxLen: 3, help: 'The valid unit code actually sent on the order, at most 3 chars (KG, G, DR). Usually the same unit, just cleaned up' },
      { k: 'Factor', l: 'Factor (1 document unit = ? order units)', help: 'The quantity is multiplied by this value. Use 1 when the units match, or the appropriate conversion factor when they differ.' },
      { k: 'SapUomIso', l: 'ISO code (SAP only)', sap: true, maxLen: 3, help: 'Optional ISO unit code, used by SAP only' },
      { k: 'Note', l: 'Note' }],
  },
  // The tax code and G/L account a VAT row becomes. These used to be constants in this file
  // (GL_INPUT_TAX / GL_DEFERRED_INPUT_TAX); they belong to Accounting, differ between MGT and GLC
  // and change, so the rules live in ocr.VatMap and are maintained on screen.
  vatmaps: {
    label: 'VAT Mapping', mod: 'AP', key: 'Id', cols: [
      { k: 'SalesOrg', l: 'Company', help: 'Leave blank to use this rule for both companies · MGT = 1000 / GLC = 2000' },
      { k: 'DocKind', l: 'Document kind', required: true, help: 'TAX_INVOICE = ใบกำกับภาษี/ใบเสร็จ · BILLING_NOTE = ใบแจ้งหนี้/ใบวางบิล · IMPORT_VAT = ใบเสร็จกรมศุลกากร · EXEMPT = ยกเว้นภาษี' },
      { k: 'Keywords', l: 'Words on the document', help: 'Comma separated, e.g. ใบกำกับภาษี,Tax Invoice — used to recognise this kind of document' },
      { k: 'VatRate', l: 'VAT rate (%)', help: 'Leave blank to apply at any rate' },
      { k: 'TaxCode', l: 'Tax Code (SAP)', sap: true, required: true, maxLen: 2, help: 'V1 input VAT 7% · D1 deferred 7% · VX exempt' },
      { k: 'TaxKind', l: 'Input Tax Type', help: 'INPUT = claimable this period · DEFERRED = tax invoice not received yet' },
      { k: 'GlAccount', l: 'G/L Account', sap: true, help: '11720000 input tax · 11730000 deferred input tax' },
      { k: 'Note', l: 'Note' },
      { k: 'IsActive', l: 'Status', source: 'system' }],
  },
  // Withholding tax by kind of income: the rate deducted, the SAP withholding type/code and the
  // return it is filed on.
  whtmaps: {
    label: 'Withholding Tax Mapping', mod: 'AP', key: 'Id', cols: [
      { k: 'SalesOrg', l: 'Company', help: 'Leave blank to use this rule for both companies · MGT = 1000 / GLC = 2000' },
      { k: 'VendorTaxId', l: 'Supplier Tax ID', maxLen: 13, help: 'Set = applied by itself to this supplier\'s invoice when it prints no WHT: its charge lines containing the words below are withheld at this rate (S.N.R. 0105539021630: Shipping Charge 3%). Blank = reference only' },
      { k: 'IncomeType', l: 'Kind of income', required: true, help: 'As Accounting names it, e.g. ค่าขนส่ง, ค่าบริการ/ค่าจ้างทำของ, ค่าเช่า' },
      { k: 'Keywords', l: 'Words on the document', help: 'Comma separated, e.g. TRUCKING,ค่าขนส่ง — used to recognise the kind of income from the cost line' },
      { k: 'Rate', l: 'Rate (%)', required: true, help: '1 transport · 3 service / hire of work · 5 rent · 2 advertising' },
      { k: 'WhtType', l: 'WHT Type (SAP)', sap: true, maxLen: 2, help: 'From the SAP withholding tax configuration' },
      { k: 'WhtCode', l: 'WHT Code (SAP)', sap: true, maxLen: 2, help: 'From the SAP withholding tax configuration' },
      { k: 'FormType', l: 'Return', help: 'PND3 = individual payee · PND53 = company payee' },
      { k: 'GlAccount', l: 'G/L Account', sap: true },
      { k: 'Note', l: 'Note' },
      { k: 'IsActive', l: 'Status', source: 'system' }],
  },
  // Tax ID -> standard name of a tax-invoice issuer (ocr.SupplierTaxMap). The read adds a row the
  // first time it meets a Tax ID (IsVerified 0); AP checks the name and sets IsVerified to 1.
  suppliertaxmaps: {
    label: 'Tax Invoice Issuer', mod: 'AP', key: 'TaxId', cols: [
      { k: 'TaxId', l: 'Tax ID', required: true, maxLen: 13, help: '13-digit tax ID of whoever issued the tax invoice' },
      { k: 'SupplierName', l: 'Supplier Name', required: true, maxLen: 50, help: 'The name every document will use for this Tax ID — ENGLISH ONLY (translate a Thai name), max 50 characters, the length of the item Text in SAP (used as the Text of the Input tax line)' },
      { k: 'IsVerified', l: 'Verified', help: '0 = added by the read, waiting for AP to check · 1 = checked' },
      { k: 'FirstDocId', l: 'First seen in document' },
      { k: 'Note', l: 'Note' }],
  },
  materials: {
    label: 'Material / Service', mod: 'ALL', key: 'MaterialCode', cols: [
      { k: 'MaterialCode', l: 'Material Code (Internal)' }, { k: 'SapMaterialCode', l: 'SAP Code (Material)', sap: true },
      { k: 'Description', l: 'Description' }, { k: 'Uom', l: 'Base Unit' },
      { k: 'Plant', l: 'Plant' }, { k: 'MatGroup', l: 'Material Group' }],
  },
};

export const MASTER_NOTE: Record<string, string> = {
  customers: 'Used to match Sold-to: checks the Tax ID first, then compares the name if not found (similarity ≥ 82%)',
  shiptos: 'Used to match Ship-to by location name/address under the same customer',
  custmaterials: "Used to convert the customer's item code/name to a SAP Material",
  vendors: 'Used to match Vendor: checks the Tax ID first, then compares the name if not found',
  venmaterials: "Used to convert the vendor's item code/name to a SAP Material",
  materials: 'SAP Material data (should be replicated from S/4HANA)',
  vatmaps: 'Decides the Tax Code and G/L account for a VAT row — looked up by Company + kind of document + rate, falling back to a rule with no company and then to a rule with no rate',
  whtmaps: 'Decides the withholding rate, the SAP withholding type/code and the return (PND3/PND53) for a cost line — looked up by Company + kind of income, falling back to a rule with no company',
  suppliertaxmaps: 'Tax ID → the standard issuer name. A Tax ID read for the first time is added automatically with Verified = 0; later documents use the name stored here',
  uoms: 'Turns the unit written on the document into a valid order-unit code — looked up by Company + Material + document unit, falling back to a rule with no Material, then to a rule with no Company. Factor changes the quantity only when it is not 1',
};

// apmaterials (ocr.Material master) removed — the material master is no longer used; material
// mapping now lives entirely in ocr.CustomerMaterial (tab "4. CustomerMaterial").

export interface MasterGroup {
  key: string;
  label: string;
  mod: string;
  tabs: string[];
  note: string;
}
export const MASTER_GROUPS: MasterGroup[] = [
  { key: 'vendor', label: '1. Vendor / Supplier', mod: 'AP', tabs: ['vendors'], note: 'Checks the 13-digit Tax ID first, then compares the vendor name if not found (similarity ≥ 82%)' },
  { key: 'customer', label: '2. Customer', mod: 'SO', tabs: ['customers'], note: 'Checks the 13-digit Tax ID first, then compares the customer name (Thai/English) if not found (similarity ≥ 82%)' },
  { key: 'shipto', label: '3. Ship-to', mod: 'SO', tabs: ['shiptos'], note: 'Compares location name + delivery address, only under a customer that has already been matched (similarity ≥ 70%)' },
  { key: 'material', label: '4. CustomerMaterial', mod: 'SO', tabs: ['custmaterials', 'uoms'], note: 'Materials use CustomerMaterial: match the document material code or name under the same customer and SalesOrg → SAP material code' },
  { key: 'apmaterial', label: '5. Purchasing materials', mod: 'AP', tabs: ['venmaterials'], note: 'Material and service data for purchasing documents' },
  { key: 'vat', label: '6. VAT', mod: 'AP', tabs: ['vatmaps'], note: 'Kind of document + rate → Tax Code + G/L account. A rule for the company is preferred; a rule with no company serves both' },
  { key: 'wht', label: '7. Withholding Tax', mod: 'AP', tabs: ['whtmaps'], note: 'Kind of income → rate + SAP withholding type/code + PND3/PND53. A rule for the company is preferred; a rule with no company serves both' },
  { key: 'taxissuer', label: '8. Tax Invoice Issuer', mod: 'AP', tabs: ['suppliertaxmaps'], note: 'Tax ID → issuer name. New Tax IDs are added by the read itself and wait for AP to check them (Verified = 0)' },
];

export const M_LABEL: Record<string, string> = {
  customers: 'CompanyName', vendors: 'VendorName', materials: 'Description', shiptos: 'ShipToName', custmaterials: 'MaterialCodeName',
};

export const headerDefFor = (module: string): FieldDef[] =>
  module === 'SO' ? SO_H : module === 'II' ? II_H : module === 'PODP' ? PODP_H : AP_H;
