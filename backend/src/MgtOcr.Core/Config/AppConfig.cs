namespace MgtOcr.Core.Config;

// Ported from app/config.py — every field here mirrors a value read from .env there.
// Keep field names close to the Python names so cross-referencing during the port stays easy.
public class AppConfig
{
    public required string DbServer { get; init; }
    public required string DbName { get; init; }
    public required string DbUser { get; init; }
    public required string DbPassword { get; init; }
    public required string DbDriver { get; init; }

    public string AppHost { get; init; } = "0.0.0.0";
    public int AppPort { get; init; } = 8080;

    public string[] OwnCompanyKeywords { get; init; } = ["MEGACHEM"];
    public string OwnTaxId { get; init; } = "";

    // Gemini is the only reading engine (OcrEngine). Kept for the health check only.
    public string OcrProvider { get; init; } = "gemini";
    public string AnthropicApiKey { get; init; } = "";
    public string AnthropicModel { get; init; } = "claude-sonnet-5";
    // Anthropic / OpenAI keys are for the AI chat and "Compare with AI" helpers only, not for reading.
    public string GeminiApiKey { get; init; } = "";
    public string GeminiModel { get; init; } = "gemini-2.5-flash";
    // Ocr:Positions:Enabled (default true): the main Gemini read also reports WHERE it found each
    // header value and each line (boxes 0-1000 per page), shown as frames on "View document" so a
    // form whose layout changed shows what was read from where (AP, 2026-11-18).
    public bool OcrRecordPositions { get; init; } = true;
    // Long AP bundles are read as a lead request plus groups of supporting pages; this many groups
    // are sent at the same time (Ocr:ChunkParallelism). 1 = one after another, as before.
    public int OcrChunkParallelism { get; init; } = 3;
    // Page memory for AP/II bundles (sql/43_page_memory.sql, Ocr:PageMemory:*). Default "on" since
    // 2026-11-18 (AP: "OCR Document Scope" — goods read the PO + invoice only, shipping skips pages
    // with no money, every image goes out with its focus area):
    //   "off"    — nothing runs, nothing is recorded.
    //   "shadow" — each page is classified (one small Gemini call on the page headers) and recorded
    //              in ocr.DocPageMap, but the read itself is exactly as before. For measuring.
    //   "on"     — the classification is used: the FORM SHIPPING EXPENSE / PURCHASE ORDER page is
    //              found even on a scan without a text layer, and pages that carry no money or tax
    //              (packing list, B/L, certificates, blank) are left out of the read. If that read
    //              comes back empty the document is read again the old way.
    public string OcrPageMemoryMode { get; init; } = "on";
    // Bundles shorter than this are not classified (nothing to gain on a 3-page file).
    public int OcrPageMemoryMinPages { get; init; } = 2;
    // Model for the page classification call; blank = GeminiModel.
    public string OcrPageMemoryModel { get; init; } = "";
    // Backfill (PageMemoryBackfillWorker): go back over AP/II documents read before page memory
    // existed. Text-layer anchors are free and certain; OcrPageMemoryBackfillClassify > 0 also runs
    // the classifier on up to that many old documents (billed Gemini calls; for measuring only).
    public bool OcrPageMemoryBackfill { get; init; }
    public int OcrPageMemoryBackfillClassify { get; init; }
    // TEST ONLY (Ocr:Duplicate:CopyUnchecked): a re-uploaded file is copied even from an earlier
    // document nobody has checked yet (NEW / INCOMPLETE) — for measuring the time saved where
    // documents cannot be mapped. Keep false in production.
    public bool DuplicateCopyUnchecked { get; init; }
    // Position hints (Ocr:PositionHints:Enabled): the main Gemini request reports where it found each
    // header value and the line table ("_positions", saved in ocr.FieldPositionMemory), and is told
    // which box held which field on earlier documents of the same type — one record per vendor tax ID
    // (newest 3 vendors), so Gemini looks there first. Gemini still reads every value from the image.
    public bool OcrPositionHints { get; init; } = true;
    // Thinking cap for every Gemini read (ReadTuning): Ocr:ThinkingBudget (Gemini 2.5, tokens; 0 = no
    // thinking) or Ocr:ThinkingLevel (Gemini 3, e.g. "low"). Unset = model default, as before.
    public int? OcrThinkingBudget { get; init; }
    public string OcrThinkingLevel { get; init; } = "";
    public string OpenAiApiKey { get; init; } = "";
    public string OpenAiModel { get; init; } = "gpt-4o";
    // Sales Order reading rules per customer (sql/39, Ocr:ReadHints:Enabled, default on): where each field
    // is printed on a customer's PO, sent with the same Gemini request. false = no rules sent, nothing recorded.
    public bool ReadHintsEnabled { get; init; } = true;

    public string SapBaseUrl { get; init; } = "";
    public string SapUser { get; init; } = "";
    public string SapPassword { get; init; } = "";
    public string SapClient { get; init; } = "100";
    public string SapCompanyCode { get; init; } = "1000";
    public string SapDefaultPlant { get; init; } = "1000";

    // Business Partner (customer) master-data lookup — used to match a customer name read off
    // an OCR'd document (Sales Order first) back to its SAP Business Partner record. Separate
    // BaseUrl/AuthHeader from the fields above because this is a read-only GET against
    // API_BUSINESS_PARTNER, which may use a different communication user than the write-side
    // Sap:User/Sap:Password. AuthHeader, if set, is used as-is (e.g. "Basic <base64>") and wins
    // over Sap:User/Sap:Password; leave it blank to fall back to those.
    public string SapBusinessPartnerBaseUrl { get; init; } = "";
    public string SapSupplierInvoiceBusinessPartnerBaseUrl { get; init; } = "";
    public string SapBusinessPartnerAuthHeader { get; init; } = "";

    // Sales Order (module "SO") posting can use its own dedicated Dev/Prod service root
    // (Sap:SalesOrder:BaseUrl_Dev/BaseUrl_Prod + optional AuthHeader) instead of the generic flat
    // Sap:BaseUrl/Sap:User/Sap:Password — same shape as the Business Partner lookup above. Falls
    // back to the flat fields (in SapClient) when blank, so this still works before
    // Sap:SalesOrder is filled in.
    public string SapSalesOrderBaseUrl { get; init; } = "";
    public string SapSalesOrderAuthHeader { get; init; } = "";

    // --- Write (POST) target, kept separate from the read target ---
    // Reads (Business Partner / Product / Billing / Sales Order lookups) and writes (creating a
    // document in SAP) can point at different tenants: Sap:ActiveEnvironment picks the read one,
    // Sap:WriteEnvironment the write one. With WriteEnvironment = "dev" and ActiveEnvironment =
    // "prod", master data is matched against live production while nothing is ever created there.
    // When Sap:WriteEnvironment is absent these fall back to the read URLs, i.e. the old behaviour.
    // --- Excel export (Input VAT / Journal Voucher) ---
    // Company name printed on row 1 of the workbook, and the two G/L accounts written into the
    // "Line 1" / "Line 2" columns. Defaults are the values in the sample template Finance sent;
    // they are configuration (Export:*) so the numbers can change without touching the code.
    public string ExportCompanyName { get; init; } = "";
    public string InputVatLine1Account { get; init; } = "";
    public string InputVatLine2Account { get; init; } = "";
    /// <summary>Base of the JOURNAL VOUCHER running number (Export:JournalVoucher:StartRunning).</summary>
    public long JournalVoucherStartRunning { get; init; } = 1000000;

    public string SapWriteEnvironment { get; init; } = "";
    public string SapWriteBaseUrl { get; init; } = "";
    public string SapSalesOrderWriteBaseUrl { get; init; } = "";
    // Manual Gross Price condition type used for GLC lines (Sap:SalesOrder:PriceConditionType).
    // Not hardcoded: the existing, already-working Excel/Zoho -> SAP Sales Order integration
    // (SalesOrderImportJob.BuildCreateBody) keeps this in config for exactly the same reason —
    // the user isn't 100% sure ZPR0 is fixed for every case, so it's a setting, not a literal.
    public string SapSalesOrderPriceConditionType { get; init; } = "ZPR0";
    // Header freight condition for GLC Sales Orders (Sap:SalesOrder:FreightConditionType): a PO's
    // shipping-charge line (SHIPPING / ค่าขนส่ง) is sent as this amount on the order header, shown
    // by SAP as "Freight" (15 Oct 2026). Blank = freight is not sent at all.
    public string SapSalesOrderFreightConditionType { get; init; } = "ZFHD";

    // Item Note 1 (SD item long text) sent per Sales Order line via the to_Text
    // navigation. LongTextID = the SAP text ID configured for "Item Note 1"
    // (Sap:SalesOrder:ItemNoteTextId, default "ZI01" per this tenant's VOTXN config).
    // ItemNoteLanguages = comma-separated SAP language keys the note is sent under so it
    // shows whatever the SAP logon language (Sap:SalesOrder:ItemNoteLanguages, default
    // "TH,EN"). Blank ItemNoteTextId = feature off (nothing sent). NOTE: the exact
    // Language key FORMAT this service accepts (ISO "TH"/"EN" vs SAP internal "2"/"E")
    // is not yet verified against $metadata — adjust the config value if SAP rejects it.
    public string SapSalesOrderItemNoteTextId { get; init; } = "ZI01";
    public string SapSalesOrderItemNoteLanguages { get; init; } = "TH,EN";

    // Material (Product) plant-extension lookup — Step 2 of SAP integration for the Sales Order
    // module (after the Business Partner lookup above): confirms a material has been extended to
    // the target Plant in SAP before a Sales Order is posted. Same shape/fallback as the other
    // read-only SAP lookups; blank BaseUrl = not configured yet = the check is skipped.
    public string SapProductBaseUrl { get; init; } = "";
    public string SapProductAuthHeader { get; init; } = "";

    // Billing Document (invoice) lookup — used for the "Last Price" shown when confirming a
    // material match in the GLC Sales Order flow: the last actual selling price SAP billed this
    // customer for this material (see SapBillingClient). Same shape/fallback as the other
    // read-only SAP lookups; blank BaseUrl = not configured yet = the lookup is skipped (returns
    // null, never blocks the save flow). Point this at API_BILLING_DOCUMENT_SRV.
    public string SapBillingBaseUrl { get; init; } = "";
    public string SapBillingAuthHeader { get; init; } = "";

    // Supplier Invoice posting — API_SUPPLIERINVOICE_PROCESS_SRV. This is the only route that can
    // reference a purchase order: the Import Supplier Invoices spreadsheet has no PO column at all
    // (its two bands are Header Data and G/L Account Items), so a freight invoice billed against a
    // PO can only be created through this service, via to_SuplrInvcItemPurOrdRef.
    //
    // It has its own environment key rather than following Sap:ActiveEnvironment, and that key
    // defaults to dev: this service CREATES documents, and posting a test invoice into the live
    // tenant is not something a misread setting elsewhere should be able to cause.
    public string SapSupplierInvoiceBaseUrl { get; init; } = "";
    public string SapSupplierInvoiceAuthHeader { get; init; } = "";
    // Vendor codes translated at the moment a supplier invoice is SENT, read from
    // Sap:SupplierInvoice:VendorMap_{Dev|Prod}. The test tenant numbers suppliers differently from
    // production (PROMPT is 4000357 in production, 1000134 in test), and changing the code on the
    // document itself detaches its Tax tab rows. Empty = send the codes exactly as the document has them.
    public IReadOnlyDictionary<string, string> SapSupplierInvoiceVendorMap { get; init; } =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    // Same idea for the goods-receipt material document (ReferenceDocument on a PO line), read from
    // Sap:SupplierInvoice:MatDocMap_{Dev|Prod}: the bundle carries production's number
    // (A-MatDoc_5000002095_...) while the test tenant's GR for the same PO is another one.
    public IReadOnlyDictionary<string, string> SapSupplierInvoiceMatDocMap { get; init; } =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    // G/L account that carries the BASE of a tax row no line on the invoice stands for — the import
    // VAT on a Customs Department receipt (26,228.00 on a declared value of 374,685.71, while the
    // invoice itself bills a 200.00 fee). Sap:SupplierInvoice:TaxBaseClearingAccount. The base goes
    // in as a debit with the tax code and straight back out as a credit without it, so the account
    // nets to zero and SAP books the input VAT on the right base. Empty = such a row is refused
    // before sending, with the reason, instead of SAP's FF812.
    public string SapSupplierInvoiceTaxBaseClearingAccount { get; init; } = "";
    // Sap:SupplierInvoice:TestReferenceSuffix — true puts "-T{docId}" after the Reference so the
    // same real bundle can be sent to TEST again without SAP's duplicate check (M8/804). Off by
    // default: the Reference is the invoice number exactly as printed, as Accounting keys it.
    public bool SapSupplierInvoiceTestReferenceSuffix { get; init; }

    // Purchase Order lookup — API_PURCHASEORDER_PROCESS_SRV, read-only. A supplier invoice has to
    // name the PO ITEM it is billing (PurchaseOrderItem 10, 20, …), and that number exists only in
    // SAP; the shipping form does not carry it. Blank BaseUrl = not configured = no lookup.
    public string SapPurchaseOrderBaseUrl { get; init; } = "";
    public string SapPurchaseOrderAuthHeader { get; init; } = "";

    // Goods receipts — API_MATERIAL_DOCUMENT_SRV (communication scenario SAP_COM_0108), read-only,
    // for the PO / GR / invoice reconciliation. Its own auth header because the communication user
    // of that arrangement need not be the one the PO service accepts; empty = use the PO one.
    public string SapMaterialDocumentBaseUrl { get; init; } = "";
    public string SapMaterialDocumentAuthHeader { get; init; } = "";
    // Journal Entry - Change (SOAP, journalentrybulkchangerequest_) and the Operational Journal
    // Entry Item read (API_OPLACCTGDOCITEMCUBE_SRV) used to fill Assignment/Text after a supplier
    // invoice posts. Both sit in SAP_COM_0002, whose communication user is usually NOT the supplier
    // invoice one (that one answers 403 "no start authorization for R3TR IWSV
    // API_OPLACCTGDOCITEMCUBE_SRV"). Sap:JournalEntry:AuthHeader; blank = the supplier invoice's.
    public string SapJournalEntryAuthHeader { get; init; } = "";
    // Condition type (KSCHL) and transaction key (KTOSL) per tax code for the direct tax lines of
    // the deferred-VAT journal entry -- Journal Entry - Post refuses a ProductTaxItem without the
    // condition type ("KSCHL is empty"). Read off an entry SAP posted for these codes (Display
    // journal entry -> Taxes). Sap:JournalEntry:TaxConditionType:{V1|D1} / TaxItemClassification:{..}.
    public IReadOnlyDictionary<string, string> SapJournalEntryTaxConditionType { get; init; } =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public IReadOnlyDictionary<string, string> SapJournalEntryTaxItemClassification { get; init; } =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    // "dev" / "prod" — which tenant the supplier-invoice routes point at, stamped on reconciliation rows.
    public string SapSupplierInvoiceEnvironment { get; init; } = "dev";

    // One row per legal entity (Sales Organization + Company Code + Plant) this system posts
    // Sales Orders for. Per user: Plant is what identifies the company in practice (e.g. 2100 =
    // GLC/Green Leaf, 1100 = MGT) — CompanyForPlant is keyed on that. Populated from the
    // "MGT"/"GLC" appsettings.json sections in Program.cs. "Name" is the config section name, not
    // a SAP field.
    public CompanyProfile[] Companies { get; init; } = [];
    public CompanyProfile? CompanyForPlant(string? plant) =>
        string.IsNullOrWhiteSpace(plant) ? null : Companies.FirstOrDefault(c => c.DefaultPlant == plant);
    public CompanyProfile? CompanyForSalesOrg(string? salesOrg) =>
        string.IsNullOrWhiteSpace(salesOrg) ? null : Companies.FirstOrDefault(c => c.SalesOrganization == salesOrg);

    // Resolves the appsettings company profile ("MGT"/"GLC") for a signed-in user, given the
    // company fields off CurrentUser/UserCompany. NOT a plain name match: Ms_Company.CompanyCode
    // (MGT_Datawarehouse) stores "MGT" for the first company but "Green Leaf" -- not "GLC" -- for
    // the second, confirmed live via /api/me, so comparing it straight against CompanyProfile.Name
    // only ever resolves MGT and silently returns null for every GLC user (which is exactly the bug
    // that let a company-scoping query run unscoped). The frontend already works around this the
    // same way (AppLayout.tsx keys off "is it MGT?" rather than comparing to the literal "GLC"), so
    // this mirrors that: SalesOrganization is tried first (forward-compatible if Ms_User ever
    // carries it reliably), then "MGT" is matched by name and anything else maps to "GLC" -- safe
    // as long as there are exactly two companies.
    public CompanyProfile? CompanyForUser(string? companyCode, string? salesOrganization)
    {
        var bySalesOrg = CompanyForSalesOrg(salesOrganization);
        if (bySalesOrg is not null) return bySalesOrg;
        if (string.IsNullOrWhiteSpace(companyCode)) return null;
        var name = string.Equals(companyCode, "MGT", StringComparison.OrdinalIgnoreCase) ? "MGT" : "GLC";
        return Companies.FirstOrDefault(c => string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase));
    }

    // Zoho CRM (v8 REST API) — used for the MGT-side Sales Order flow: MGT-opened documents
    // find/send their customer match to Zoho CRM instead of SAP (GLC-opened documents keep
    // using the SAP Business Partner lookup above). OAuth2 refresh-token flow; ClientId/
    // ClientSecret/RefreshToken are real secrets and should come from user-secrets / env vars in
    // any shared environment, same as SapPassword/LocalAuthSigningKey.
    public string ZohoAccountsUrl { get; init; } = "https://accounts.zoho.com";
    public string ZohoApiDomain { get; init; } = "https://www.zohoapis.com";
    // Base address of the Zoho CRM web screens for "Open in Zoho" links, e.g.
    // https://crmsandbox.zoho.com/crm/sandboxf4 (sandbox) or https://crm.zoho.com/crm/org12345678
    // (prod). Blank = worked out from ApiDomain + GET /crm/v8/org (ZohoClient.GetWebBaseUrlAsync).
    public string ZohoWebUrl { get; init; } = "";
    public string ZohoClientId { get; init; } = "";
    public string ZohoClientSecret { get; init; } = "";
    public string ZohoRefreshToken { get; init; } = "";
    public bool ZohoConfigured =>
        !string.IsNullOrWhiteSpace(ZohoClientId) && !string.IsNullOrWhiteSpace(ZohoClientSecret) && !string.IsNullOrWhiteSpace(ZohoRefreshToken);

    // ---- Authentication (Entra ID) ----
    // A list from day one, not a single tenant: the group's second company is expected to sit in
    // its own Microsoft tenant and that tenant is not available yet. Entries whose TenantId is
    // blank are ignored, so the second company is switched on by filling in configuration only.
    public AuthTenant[] AuthTenants { get; init; } = [];
    // Optional extra accepted audience; the tenants' ClientIds are accepted automatically.
    public string AuthAudience { get; init; } = "";
    // Delegated scope the Microsoft token must carry (multi-tenant: rejects app-only tokens).
    public string AuthRequiredScope { get; init; } = "access_as_user";
    // Database holding the shared user master (Ms_User / Ms_UserCompany / Ms_Company). Same SQL
    // Server instance as the OCR database, reached with a three-part name.
    public string UserDatabase { get; init; } = "MGT_Datawarehouse";
    // Ms_Company.CompanyID whose users this OCR installation copies into ocr.AppUser and lets sign
    // in (1 = MGT, 2 = Green Leaf/GLC). Blank = follow DeploymentCompany (MGT -> 1, GLC -> 2).
    // Config key: AzureAd:UserCompanyId. See sql/50_user_sync.sql.
    public string UserCompanyId { get; init; } = "";
    // Nightly full sync of ocr.AppUser from MGT_Datawarehouse (UserAutoSyncWorker): on by default,
    // every day at UserAutoSyncTime (HH:mm) in UserAutoSyncTimeZone. Config keys:
    // Users:AutoSyncEnabled / Users:AutoSyncTime / Users:AutoSyncTimeZone.
    public bool UserAutoSyncEnabled { get; init; } = true;
    public string UserAutoSyncTime { get; init; } = "23:30";
    public string UserAutoSyncTimeZone { get; init; } = "Asia/Bangkok";
    // Development-only: act as this Ms_User while the Entra app registration does not exist yet.
    // Ignored the moment a tenant is configured, and Program.cs refuses to start without one
    // outside Development.
    public string DevFallbackEmail { get; init; } = "";

    public AuthTenant[] ConfiguredTenants =>
        AuthTenants.Where(t => !string.IsNullOrWhiteSpace(t.TenantId)).ToArray();
    public bool AuthConfigured => ConfiguredTenants.Length > 0;

    // ---- Username/password login (OCR-issued JWT) ----
    // SigningKey is a real secret — comes from user-secrets / env var, never appsettings.json.
    public string LocalAuthSigningKey { get; init; } = "";
    public string LocalAuthIssuer { get; init; } = "mgtocr";
    public string LocalAuthAudience { get; init; } = "mgtocr";
    public int LocalAuthLifetimeMinutes { get; init; } = 480;

    public required string UploadDir { get; init; }

    // ---- Upload lifecycle: archive to SharePoint after a successful post, then clean up locally ----
    // Everything is off by default. See FileArchiveWorker / FileCleanupWorker / sql/27_file_archive.sql.
    public bool ArchiveEnabled { get; init; }
    public int ArchiveIntervalSeconds { get; init; } = 60;
    public int ArchiveBatchSize { get; init; } = 20;
    public int ArchiveMaxAttempts { get; init; } = 5;
    public SharePointTarget[] ArchiveTargets { get; init; } = [];
    // In-place compression right after OCR (FileCompressWorker -> MgtOcr.Ocr.FileCompressor:
    // PDF pages re-rendered as JPEG via PDFtoImage/SkiaSharp; JPG/PNG resized). Off by default.
    public bool CompressEnabled { get; init; }
    public int CompressDpi { get; init; } = 150;
    public int CompressQuality { get; init; } = 75;           // JPEG quality 1-100
    public int CompressImageMaxPx { get; init; } = 2000;      // JPG/PNG uploads: longest side
    public int CompressMinAgeMinutes { get; init; } = 0;      // 0 = right after OCR
    public long CompressMinBytes { get; init; } = 150_000;    // smaller files are left alone
    public int CompressMinSavingPercent { get; init; } = 15;  // keep the original unless at least this much smaller
    public bool CleanupEnabled { get; init; }
    public bool CleanupDryRun { get; init; } = true;     // log only, delete nothing, until switched to false
    public int CleanupIntervalMinutes { get; init; } = 60;
    public int CleanupGraceHours { get; init; } = 24;    // keep the local copy this long after archiving
    public int CleanupDraftDays { get; init; } = 30;     // never-posted drafts (0 = never delete)
    public int CleanupDraftHours { get; init; } = 0;
    // TEST overrides in minutes (0 = not used): win over CleanupGraceHours / CleanupDraftHours / CleanupDraftDays.
    public int CleanupGraceMinutes { get; init; } = 0;
    public int CleanupDraftMinutes { get; init; } = 0;
    // Effective periods in minutes, whichever setting is in use.
    public int GraceMinutes => CleanupGraceMinutes > 0 ? CleanupGraceMinutes : Math.Max(0, CleanupGraceHours) * 60;
    public int DraftMinutes => CleanupDraftMinutes > 0 ? CleanupDraftMinutes
        : CleanupDraftHours > 0 ? CleanupDraftHours * 60 : Math.Max(0, CleanupDraftDays) * 1440;
    // Retention of a never-posted document's file in hours (fractional for minute tests), as the UI
    // should show it. 0 when no file will really be removed (cleanup off, dry run, draft cleanup not set).
    public double DraftRetentionHours => !CleanupEnabled || CleanupDryRun ? 0 : DraftMinutes / 60.0;
    // Modules whose uploaded files may be deleted at all (Archive:CleanupModules, comma separated,
    // default "SO"). Files of any other module are never removed: not after archiving, not as drafts,
    // not as failed OCR jobs, and not when the document is deleted.
    public string[] CleanupModules { get; init; } = ["SO"];
    public bool CleansModule(string? module) => CleanupModules.Contains((module ?? "").Trim().ToUpperInvariant());
    public double DraftRetentionHoursFor(string? module) => CleansModule(module) ? DraftRetentionHours : 0;     // TEST override of CleanupDraftDays in hours (0 = use days)
    public int CleanupFailedDays { get; init; } = 7;     // failed OCR uploads (0 = never delete)
    public int CleanupOrphanDays { get; init; } = 0;     // files nothing in the DB refers to (0 = off)

    // Note: app/config.py builds an ODBC connection string (Driver={ODBC Driver 17...}) for pyodbc.
    // Microsoft.Data.SqlClient talks TDS directly and uses ADO.NET connection string syntax instead —
    // there is no "Driver=" concept here. Same server/database/credentials/TrustServerCertificate
    // semantics as the Python side, just the .NET-native string format.
    // If a full connection string is supplied via ConnectionStrings (Default / dbDW),
    // use it as-is; otherwise compose one from the Database:* parts (back-compat).
    public string DbConnectionString { get; init; } = "";
    public string ConnectionString =>
        !string.IsNullOrWhiteSpace(DbConnectionString)
            ? DbConnectionString
            : $"Server={DbServer};Database={DbName};User Id={DbUser};Password={DbPassword};" +
              "TrustServerCertificate=True;";
}

// One Microsoft tenant the system accepts sign-ins from. CompanyId links it back to
// MGT_Datawarehouse.dbo.Ms_Company so a token can be sanity-checked against the company its
// tenant is supposed to represent once phase 2 (per-company separation) lands.
public sealed record AuthTenant(string Name = "", string TenantId = "", string ClientId = "", int CompanyId = 0);

// One legal entity this system can post Sales Orders for. "Name" is the appsettings.json
// section name ("MGT" / "GLC"), not a SAP field. See AppConfig.Companies / CompanyForPlant.
public sealed record CompanyProfile(
    string Name,
    string SalesOrganization,
    string CompanyCode,
    string DefaultPlant,
    string AuthorizationGroup);

// One SharePoint document library that archived files go to. Company = "MGT" / "GLC" to give a
// company its own library (possibly in a different tenant), or "*" as the shared fallback for
// companies without an entry. Module = "SO" / "AP" / "II" / "PODP" limits the target to one module
// (so each department can get its own site later), or "*" for every module. Only documents that
// match a usable target are archived at all - with a single MGT+SO target, nothing else is touched.
// DriveId is the Graph drive id of the library; the app registration needs Sites.Selected (grant
// on that site) or Files.ReadWrite.All. Keep ClientSecret out of appsettings.json (user-secrets /
// environment variable Archive__Targets__0__ClientSecret).
public sealed record SharePointTarget(
    string Company = "*",
    string Module = "*",
    string TenantId = "",
    string ClientId = "",
    string ClientSecret = "",
    string DriveId = "",
    string RootFolder = "OCR",
    string SiteUrl = "",          // informational only (shown on the admin test page)
    // Folder order. false (MGT): {Root}/{subPath}/{year}/{MM}/file. true (GLC, per Megachem 2 Oct
    // 2026): {Root}/{year}/{MM}/{subPath}/file - year and month first, then the customer folder.
    bool DateFirst = false,
    // Name of the year folder; "{yyyy}" is replaced by the year. Not set: MGT = "PO.{yyyy}"
    // (Megachem, 11 Nov 2026: Data/Customer PO Template/{Sales}/{Code}_{Name}/PO.2026/{PO}_{yyMMdd}.pdf),
    // other companies = "{yyyy}".
    string? YearFolder = null,
    // Month folder under the year. Not set: MGT = no month folder (year only), others = yes.
    bool? MonthFolder = null)
{
    private bool IsMgt => string.Equals(Company?.Trim(), "MGT", StringComparison.OrdinalIgnoreCase);
    public string YearFolderOrDefault => string.IsNullOrWhiteSpace(YearFolder) ? (IsMgt ? "PO.{yyyy}" : "{yyyy}") : YearFolder;
    public bool MonthFolderOrDefault => MonthFolder ?? !IsMgt;

    public bool IsUsable => TenantId != "" && ClientId != "" && ClientSecret != "" && DriveId != "";
}
