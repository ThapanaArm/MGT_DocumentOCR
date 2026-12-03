import { api } from './client';

/* Documents API — ports the /api/documents/* and related endpoints used by
   the work/document/inbox screens. The document object is large and dynamic
   (mirrors the Python/JS dict), so header/line are loosely typed. */

export interface DocLine {
  itemNo: number;
  extCode: string;
  desc: string;
  qty: number | string;
  uom: string;
  price: number | string;
  amount: number | string;
  materialCode?: string;
  extra?: Record<string, string>;
  [k: string]: unknown;
}

export type DocHeader = Record<string, any>;

export interface DocModel {
  docId: number;
  module: string;
  header: DocHeader;
  lines: DocLine[];
  status: string;
  provider?: string;
  confidence?: number;
  confidenceNote?: string;
  ocrNote?: string;
  fileName?: string;
  tokensIn?: number | null;
  tokensOut?: number | null;
  cost?: number | null;
  costIn?: number | null;
  costOut?: number | null;
  costCurrency?: string;
  apDocCategory?: string;
  partnerCode?: string;
  sapDocNo?: string;
  sapDocNos?: string[];
  sapInvoices?: SapInvoiceSubmission[];
  /** Vendor codes the server swaps when it sends (dev tenant only): code on the document -> code sent to SAP. */
  sapVendorMap?: Record<string, string>;
  /** Deferred VAT JVs posted from this document: one per tax invoice. */
  deferredJvs?: { reference: string; journalEntry: string; postedAt?: string; postedBy?: string }[];
  postedAt?: string;
  createdAt?: string;
  createdBy?: string;
  postedBy?: string;
  sourceDocId?: number;
  splitChildren?: Array<Record<string, any>>;
  mapStatus?: string;
  updatedAt?: string | null;
  fileExpiredAt?: string | null;
  hasFile?: boolean;
  retentionHours?: number;
  [k: string]: unknown;
}

export interface MapField {
  label: string;
  value: string;
  match?: boolean | null;
}
export interface MapEntry {
  status: string;
  code?: string;
  method?: string;
  sapCode?: string;
  text?: string;
  /** Candidate codes when the match is ambiguous (e.g. one name / Tax ID on several customer codes). */
  cands?: string[];
  doc?: MapField[];
  sap?: MapField[];
  unit?: { doc: MapField[]; sap: MapField[]; status: string };
  uom?: {
    status: string;
    sapQty?: number;
    sapUom?: string;
    factor?: number;
    method?: string;
  };
  [k: string]: unknown;
}
export interface MapResult {
  document: DocModel;
  pass: boolean;
  errors: Array<{ field: string; msg: string; fix: string }>;
  warns: string[];
  header: Record<string, MapEntry>;
  lines: MapEntry[];
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text?: string;
  image?: string;
  hasImage?: boolean;
  chatId?: number;
}

export interface BatchJob {
  jobId: number;
  fileName: string;
  status: 'QUEUED' | 'PROCESSING' | 'DONE' | 'FAILED';
  error?: string | null;
  resultDocId?: number | null;
  module?: string;
}
export interface BatchResult {
  batchId: string;
  module: string;
  jobs: BatchJob[];
}
// Queue up to 10 files for the current module; each is OCR'd in the background.
export const uploadDocumentBatch = (fd: FormData) =>
  api.upload<BatchResult>('/api/documents/upload-batch', fd);
// Poll one batch's per-file status.
export const getBatch = (batchId: string) =>
  api.get<{ batchId: string; jobs: BatchJob[] }>('/api/documents/batch/' + batchId);

export const uploadDocument = (fd: FormData) =>
  api.upload<DocModel>('/api/documents/upload', fd);

export const sampleDocument = (body: {
  module: string;
  index: number;
  user: string;
  apDocCategory?: string;
}) => api.post<DocModel>('/api/documents/sample', body);

export const getDocument = (id: number) => api.get<DocModel>('/api/documents/' + id);

type DocumentDraft = Pick<DocModel, 'header' | 'lines'>;

export const saveDocumentDraft = (id: number, draft: DocumentDraft) =>
  api.put<DocModel>('/api/documents/' + id, { header: draft.header, lines: draft.lines });

export const reocrDocument = (id: number, ocr: string, user: string, fillMissing = false) =>
  api.post<DocModel>('/api/documents/' + id + (fillMissing ? '/reocr-missing' : '/reocr'), { ocr, user });

export const getRawText = (id: number) =>
  api.get<{ text: string }>('/api/documents/' + id + '/rawtext');

export const mapDocument = (
  id: number,
  body: { header: DocHeader; lines: DocLine[]; manual: unknown; user: string },
) => api.post<MapResult>('/api/documents/' + id + '/map', body);

export const learnMaterial = (
  id: number,
  body: { partnerCode?: string; extCode: string; extDesc: string; materialCode: string },
) => api.post('/api/documents/' + id + '/learn', body);

export const getPayload = (id: number) =>
  api.get<{ payload: Record<string, any> }>('/api/documents/' + id + '/payload');

export interface InvoiceSelection { vendor: string; reference: string; amount: number }
export const previewDraftPayload = (id: number, draft: DocumentDraft, manual: unknown, selection?: InvoiceSelection) =>
  api.post<{ payload: Record<string, any>; errors?: unknown }>('/api/documents/' + id + '/payload', {
    header: draft.header, lines: draft.lines, manual, selection,
  });

/* The post endpoint answers 200 even when SAP REFUSED the document: the attempt is logged either
   way and `success` is what says whether a document now exists in SAP. `message` carries SAP's own
   words when it does not. The screen has to read both — a refusal that is shown as success sends
   the person off to look for a document that was never created. */
export const postToSap = (id: number, user: string) =>
  api.post<{
    document: DocModel;
    success: boolean;
    simulated: boolean;
    sapDocNo: string;
    endpoint?: string;
    message?: string;
  }>('/api/documents/' + id + '/post', { user });

/* Step 3 send queue (sql/32_sap_post_queue.sql). SAP gets one document at a time, first come first
   served. status: 1 Pending, 0 In process, 2 Completed, 9 Error. position = rows ahead of it. */
export interface SapPostQueueStatus {
  queueId: number;
  docId: number;
  module: string;
  status: 0 | 1 | 2 | 9;
  requestedBy: string;
  requestedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  attempts: number;
  sapDocNos?: string | null;
  resultMessage?: string | null;
  resultJson?: string | null;
  position: number;
}

export const enqueueSapPost = (id: number, selection?: InvoiceSelection) =>
  api.post<SapPostQueueStatus>(
    '/api/documents/' + id + (selection ? '/post-queue/selected-invoice' : '/post-queue'),
    { selection },
  );
export const getSapPostQueue = (id: number, queueId?: number) =>
  api.get<SapPostQueueStatus | null>('/api/documents/' + id + '/post-queue' + (queueId ? '?queueId=' + queueId : ''));
export const listSapPostQueue = (top = 50) =>
  api.get<SapPostQueueStatus[]>('/api/sap-post-queue?top=' + top);

/* Same answer as postToSap, but through the queue: waits its turn, then reads what the worker got
   back from SAP. onWait is told the position while the document is still waiting. */
export async function postToSapQueued(id: number, onWait?: (s: SapPostQueueStatus) => void, selection?: InvoiceSelection) {
  let s = await enqueueSapPost(id, selection);
  while (s.status === 1 || s.status === 0) {
    onWait?.(s);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const next = await getSapPostQueue(id, s.queueId);
    if (!next) break;
    s = next;
  }
  let result: { success?: boolean; simulated?: boolean; sapDocNo?: string; endpoint?: string; message?: string } = {};
  try { result = s.resultJson ? JSON.parse(s.resultJson) : {}; } catch { result = {}; }
  const document = await getDocument(id);
  return {
    document,
    success: s.status === 2 && result.success !== false,
    simulated: !!result.simulated,
    sapDocNo: result.sapDocNo || s.sapDocNos || '',
    endpoint: result.endpoint,
    message: result.message || s.resultMessage || undefined,
  };
}

export interface SapInvoiceSubmission {
  sapDocNo: string;
  vendor: string;
  reference: string;
  amount: string;
  currency: string;
  parked: boolean;
  conditions: string[];
  hasGoodsItems: boolean;
}

export interface PurchaseOrderReconciliationResult {
  purchaseOrder: string;
  goodsRows: number;
  shippingRows: number;
  goodsNotMatching: number;
  shippingNotMatching: number;
  warnings: string[];
}

/** Read the current SAP PO/GR/invoice state and append an AP reconciliation snapshot. */
export const reconcilePurchaseOrder = (po: string, docId: number) =>
  api.post<PurchaseOrderReconciliationResult>(
    `/api/reconcile/purchase-order/${encodeURIComponent(po)}?docId=${docId}`,
  );

/** One condition (Local Handling / Fee / Excise Duty …) on one SAP supplier invoice, from the newest
 *  shipping snapshot of a document. Only rows SAP holds an invoice for are returned.
 *  supplierInvoiceStatus is read from SAP while the card loads: "A" = Parked (AP still has to post it),
 *  "5" = Posted, "DELETED" = deleted draft / no longer in SAP, "REVERSED" = posted then cancelled; when SAP
 *  did not answer it is the snapshot's own code. */
export interface PoReconShippingRow {
  conditionType: string;
  conditionName: string;
  rowCount: number;
  supplierInvoice: string | null;
  supplierInvoiceStatus: string | null;
}

export interface PoReconSummary {
  purchaseOrder: string;
  docId: number | null;
  shipping: PoReconShippingRow[];
  submissionStatuses?: Record<string, string>;
}

/** The shipping rows of a document's newest PO reconciliation snapshot, per condition and SAP invoice. */
export const getPurchaseOrderReconciliationSummary = (po: string, docId: number) =>
  api.get<PoReconSummary>(`/api/reconcile/purchase-order/${encodeURIComponent(po)}/summary?docId=${docId}`);

/** What SAP holds for one supplier invoice this document created: "A" = Parked (AP still has to post
 *  it), "5" = Posted, "DELETED" = deleted draft / no longer in SAP, "REVERSED" = posted then cancelled
 *  (both: Reopen and send again). Read live; an invoice SAP did not answer for is missing from the list. */
export interface SapInvoiceStatusRow {
  sapDocNo: string;
  status: string;
}

export const getSapInvoiceStatus = (docId: number) =>
  api.get<{ invoices: SapInvoiceStatusRow[] }>(`/api/documents/${docId}/sap-invoice-status`);

export interface PurchaseOrderReconciliationBatchResult {
  purchaseOrders: number;
  results: Array<{
    purchaseOrder: string;
    docIds: number[];
    goodsRows?: number;
    shippingRows?: number;
    goodsNotMatching?: number;
    shippingNotMatching?: number;
    warnings?: string[];
    error?: string;
  }>;
}

/** Capture reconciliation snapshots for every PO referenced by AP/II documents. */
export const reconcileAllPurchaseOrders = () =>
  api.post<PurchaseOrderReconciliationBatchResult>('/api/reconcile/run');

/** Fills the empty Assignment / Text of the posted supplier invoices' journal entries
 *  (Journal Entry - Change). One result per SAP supplier invoice of the document. */
export const fillJournalEntryTexts = (id: number) =>
  api.post<{ results: { supplierInvoice: string; fiscalYear: string; ok: boolean; message: string }[] }>(
    '/api/documents/' + id + '/fill-je-texts', {});

/** Posts the deferred-VAT transfer journal entries (one per tax invoice) straight to SAP. */
export const postDeferredVatJv = (id: number, postingDate: string, force = false) =>
  api.post<{
    ok: boolean;
    postingDate: string;
    results: { reference: string; ok: boolean; accountingDocument: string; message: string }[];
    notSent: string[];
  }>('/api/documents/' + id + '/post-deferred-vat-jv', { postingDate, force });

export const reopenDeletedApInvoice = (id: number, sapDocNo: string) =>
  api.post<DocModel>('/api/documents/' + id + '/reopen-deleted-ap-invoice', { sapDocNo });

/* Sales Order: one Sales Order PER DELIVERY DATE, all sent from this one document (replaces the
   old split into child documents). One entry per delivery-date group (key = date YYYY-MM-DD,
   '' = none): posted = every line of the group carries the SO it went into (SalesOrderLine.PostedSoNo),
   docNo = that SAP SO no. / Zoho id, error = the group's last send error. */
export interface SoGroupState {
  key: string;
  itemNos: string[];
  posted: boolean;
  docNo?: string | null;
  postedAt?: string | null;
  error?: string | null;
}
export interface SoGroupResult {
  key: string;
  itemNos: string[];
  success: boolean;
  skipped?: boolean;
  docNo?: string | null;
  zohoId?: string | null;
  message?: string | null;
  simulated?: boolean;
}

export const getSoPosts = (id: number) =>
  api.get<{ groups: SoGroupState[] }>('/api/documents/' + id + '/so-posts');

export const getSoPayloads = (id: number) =>
  api.get<{ pass: boolean; payloads: { key: string; soGroup?: string; deliveryDate?: string; itemNos: string[]; payload: Record<string, any> }[] }>(
    '/api/documents/' + id + '/payload-so',
  );

/** GLC: send every delivery-date group not yet posted as its own SAP Sales Order. */
export const postSalesOrderGroups = (id: number) =>
  api.post<{ status: string; simulated: boolean; results: SoGroupResult[]; document: DocModel }>(
    '/api/documents/' + id + '/post-so',
    {},
  );

export const splitDocument = (id: number, assign: Record<string, number>, user: string) =>
  api.post<{ source: DocModel; created: unknown[] }>('/api/documents/' + id + '/split', {
    assign,
    user,
  });

/** Splits an AP/II shipping bundle into one document per vendor code read from the FORM's
 *  VENDOR column. Withholding-tax and VAT rows stay with the document's main vendor. */
export const splitByVendor = (id: number, user: string) =>
  api.post<{ source: DocModel; created: unknown[] }>('/api/documents/' + id + '/split', {
    mode: 'vendor',
    user,
  });

export const setDocCategory = (id: number, apDocCategory: string, user: string) =>
  api.post<DocModel>('/api/documents/' + id + '/category', { apDocCategory, user });

export const getChat = (id: number) =>
  api.get<ChatMessage[]>('/api/documents/' + id + '/chat');

export const chatFix = (
  id: number,
  body: {
    message: string;
    image: string | null;
    user: string;
    provider: string;
    draft?: DocumentDraft;
    // The currently-selected Zoho Deal's own Ordered Items (isMgt SO documents only, once a Deal is
    // picked) -- backend has no visibility into which Deal is selected (pure frontend state), so it
    // rides along here to give the chat real Material options for the Zoho send path too, not just
    // the SAP CustomerMaterial-based one it already builds server-side.
    dealItems?: { materialId?: string | null; materialCode?: string | null; materialName?: string | null }[];
  },
) =>
  api.post<{
    document: DocModel;
    reply?: string;
    materialCodes?: Record<string, string>;
    shipToCode?: string;
    customerCode?: string;
    // A front-end action the AI asked to run (currently only { type: 'searchZoho', query }).
    action?: { type: string; query: string } | null;
  }>('/api/documents/' + id + (body.draft ? '/chat-fix-draft' : '/chat-fix'), body);

export interface InboxRow {
  DocId: number;
  Module: string;
  FileName: string | null;
  DocNo: string | null;
  DocDate: string | null;
  PartnerName: string | null;
  TotalAmount: number | null;
  Status: string;
  ApDocCategory: string | null;
  OcrConfidence: number | null;
  OcrConfidenceNote: string | null;
  OcrProvider: string | null;
  OcrTokensIn: number | null;
  OcrTokensOut: number | null;
  OcrCost: number | null;
  OcrInputCost: number | null;
  OcrOutputCost: number | null;
  OcrCostCurrency: string | null;
  SapDocNo: string | null;
  CreatedAt: string | null;
  CreatedBy?: string | null;
  PostedAt?: string | null;
  PostedBy?: string | null;
  UpdatedAt?: string | null;
  FileExpiredAt?: string | null;
  HasFile?: number | boolean | null;
  [k: string]: unknown;
}

export const listDocuments = (module?: string | null, apDocCategory?: string) => {
  let url = '/api/documents?limit=5000';
  if (module) url += '&module=' + module;
  if (module === 'AP' && apDocCategory) url += '&apDocCategory=' + apDocCategory;
  return api.get<InboxRow[]>(url);
};

export interface DocumentsPage {
  results: InboxRow[];
  total: number;
  counts?: { all: number; AP: number; II: number } | null;
  retentionHours?: number;
  retentionModules?: string[];
}

/* Real server-side paging for the Document Register: search / date range / module+category /
   invoice sub-tab / page / pageSize are all applied on the backend, which returns one page plus
   the true total (and per-tab counts for the merged AP+II invoice list). */
export const listDocumentsPaged = (params: {
  module?: string | null;
  apDocCategory?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  invModule?: string;
  page: number;
  pageSize: number;
}) => {
  const qs = new URLSearchParams();
  if (params.module) qs.set('module', params.module);
  if (params.module === 'AP' && params.apDocCategory) qs.set('apDocCategory', params.apDocCategory);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.invModule) qs.set('invModule', params.invModule);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  return api.get<DocumentsPage>('/api/documents?' + qs.toString());
};

export const deleteDocument = (id: number, user: string) =>
  api.del('/api/documents/' + id + '?user=' + encodeURIComponent(user));

export type SupplierInvoicePaymentReadback = {
  supplierInvoice: string;
  paymentTerms: string;
  baselineDate: string;
  dueDates: string[];
};

export const getSupplierInvoicePayment = (id: number) =>
  api.get<{ payments: SupplierInvoicePaymentReadback[] }>(`/api/documents/${id}/supplier-invoice-payment`);
