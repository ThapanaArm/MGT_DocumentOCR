using Microsoft.Extensions.Caching.Memory;
using System.Text.Json;
using Dapper;
using MgtOcr.Core;
using MgtOcr.Core.Auth;
using MgtOcr.Core.Config;
using MgtOcr.Core.Json;
using MgtOcr.Core.Mapping;
using MgtOcr.Sap;
using MgtOcr.Data;
using MgtOcr.Ocr;
using Microsoft.AspNetCore.Mvc;
using MgtOcr.Api.Auth;
using static MgtOcr.Core.Mapping.MappingHelpers;

namespace MgtOcr.Api.Controllers;

// Ported from the "documents" section of app/main.py (lines 402-877) — upload/list/get/put/delete/
// reocr/chat/chat-fix/rawtext/file/map/learn/split/payload/post. One controller, matching the
// original single-file layout, since these all share the same document-lifecycle state machine.
[ApiController]
[ServiceFilter(typeof(DepartmentAccessFilter))]
public class DocumentsController(DocumentRepository repo, MasterRepository masters, OcrEngine ocr,
    SapClient sap, SapBusinessPartnerClient sapBp, IMemoryCache cache, AppConfig config, ICurrentUserAccessor currentUser,
    OcrJobRepository jobs, MgtOcr.Api.Services.DocumentIngestService ingest,
<<<<<<< HEAD
    SapProductClient sapProduct, SapPurchaseOrderClient sapPo, FileArchiveRepository archive, MgtOcr.Api.Services.GraphArchiveClient graph,
    SalesOrderPostRepository soPosts, JobLogRepository jobLog, ILogger<DocumentsController> logger,
    SapPostQueueRepository postQueue) : ControllerBase
=======
    SapProductClient sapProduct, FileArchiveRepository archive, MgtOcr.Api.Services.GraphArchiveClient graph,
    SalesOrderPostRepository soPosts, UserRepository users, ILogger<DocumentsController> logger) : ControllerBase
>>>>>>> develop-mgt
{
    // Who to stamp on CreatedBy / PerformedBy / PostedBy.
    //
    // This used to be read from the request body ("user", defaulting to "system"), which meant any
    // caller could put any name on an audit row — including a name that was not theirs. It now comes
    // from the validated Entra ID token via Ms_User, so the audit trail means something. Throws 403
    // if the signed-in address has no active row in the user master.
    private async Task<string> ActorAsync(CancellationToken ct = default) =>
        (await currentUser.RequireAsync(ct)).AuditName;

    /// <summary>The company whose documents this person may see — "1000" MGT, "2000" GLC, or ""
    /// for Admin and for a user record that names no company (see CompanyScope). Read from the user
    /// master, never from the request.</summary>
    private async Task<string> CompanyScopeAsync(CancellationToken ct = default) =>
        CompanyScope.For(await currentUser.RequireAsync(ct), config);

    /// <summary>The company a document imported right now belongs to — the importer's own, Admin
    /// included. Admin sees both companies but still files under theirs, so an MGT invoice an Admin
    /// imports does not end up on GLC's list as well.</summary>
    private async Task<string> OwnCompanyAsync(CancellationToken ct = default) =>
        CompanyScope.Own(await currentUser.RequireAsync(ct), config);

    /// <summary>The company an import screen asked to file under. Only an Admin may choose; for
    /// everyone else the value is ignored and their own company wins (see CompanyScope.ImportFor),
    /// so the switch on the Import page can never be used to file into another company's list.</summary>
    private async Task<string> ImportCompanyAsync(string? requested, CancellationToken ct = default) =>
        CompanyScope.ImportFor(await currentUser.RequireAsync(ct), config, requested);

    /// <summary>The company profile an exported file should carry — resolved from the document's
    /// own SalesOrg, falling back to GLC for a document that predates the company column.</summary>
    private async Task<MgtOcr.Core.Config.CompanyProfile?> ExportCompanyAsync(int docId)
    {
        var salesOrg = (await repo.GetCompanyAsync(docId) ?? "").Trim();
        return (salesOrg.Length > 0 ? config.CompanyForSalesOrg(salesOrg) : null)
            ?? config.Companies.FirstOrDefault(c => string.Equals(c.Name, "GLC", StringComparison.OrdinalIgnoreCase));
    }

    // The company (SalesOrg) a Sales Order belongs to. The SalesOrg column stamped on the document
    // when it was imported wins (12 Oct 2026): header.salesOrg is editable text and the current user
    // may be an Admin of the other company, so either could map a GLC order with MGT's masters or
    // learn into the wrong company's CustomerMaterial. Older documents without the column fall back
    // to the header, then to the signed-in user, as before.
    private async Task<string> SalesOrgAsync(Dictionary<string, object?> header, int? docId = null)
    {
        // Separate MGT / GLC deployments (27 Oct 2026): a Sales Order on this site is always this
        // site's company — see DeploymentCompany. The resolution below is kept for reference only.
        if (DeploymentCompany.SalesOrg(config) is { Length: > 0 } site) return site;
        if (docId is int id)
        {
            var stamped = (await repo.GetCompanyAsync(id) ?? "").Trim();
            if (stamped is "1000" or "2000") return stamped;
        }
        var org = header.GetStr("salesOrg");
        if (org is "1000" or "2000") return org;
        var user = await currentUser.RequireAsync();
        org = user.SalesOrganization;
        if (org is "1000" or "2000") return org;
        return user.PrimaryCompany?.CompanyCode == "MGT" ? "1000" : "2000";
    }

    private string CompanyCodeForSalesOrg(string salesOrg) =>
        config.CompanyForSalesOrg(salesOrg)?.CompanyCode ?? salesOrg;

    // GLC treats the ship-to as optional (see MappingEngine.RunMapping's shipToOptional): many GLC
    // orders have no separate ship-to and don't need one sent to SAP. Resolved from the document's
    // SalesOrg, which for a Sales Order follows the active company (incl. the admin "View as" dev
    // toggle — see DocumentPage), so simulating GLC correctly makes the ship-to optional.
    private bool IsGlcSalesOrg(string salesOrg) =>
        string.Equals(config.CompanyForSalesOrg(salesOrg)?.Name, "GLC", StringComparison.OrdinalIgnoreCase);

    private string AuthorizationGroupForSalesOrg(string salesOrg) =>
        config.CompanyForSalesOrg(salesOrg)?.AuthorizationGroup ?? "";

    // SharePoint archiving phase-1 foundation (2026-09-22): the canonical "MGT"/"GLC" label to
    // stamp on a document at the moment it posts successfully -- see
    // sql/22_document_company_code.sql for why this must be resolved from the DOCUMENT's own
    // header, never from whoever is signed in. This endpoint only ever posts to SAP, which for
    // AP/II always means GLC (see this controller's own doc comment on Upload -- "Both are
    // separate SAP apps") and for a Sales Order follows the SAME SalesOrg resolution already used
    // to build its payload/master data above, just read back as the "MGT"/"GLC" name instead of
    // the raw SalesOrg. A Sales Order that resolves to MGT never reaches this endpoint in practice
    // (that company posts through ZohoSalesOrderController instead), but this still asks rather
    // than assumes, so it stays correct if that ever changes.
    private async Task<string> CompanyNameForPostAsync(string module, Dictionary<string, object?> header, int? docId = null) =>
        module == "SO"
            ? config.CompanyForSalesOrg(await SalesOrgAsync(header, docId))?.Name ?? "GLC"
            : "GLC";

    private static int? DocIdOf(Dictionary<string, object?> doc) =>
        int.TryParse(doc.Get("docId")?.ToString(), out var n) ? n : null;

    // Department gate for endpoints whose module is not a plain action argument (e.g. it
    // arrives inside the JSON body). DepartmentAccessFilter covers the rest of the controller.
    private async Task RequireModuleAccessAsync(string module, CancellationToken ct = default)
    {
        var u = await currentUser.RequireAsync(ct);
        if (!DepartmentAccess.CanAccess(u, module))
            throw new HttpApiException(403, "You do not have access to this document type (your department can only see its own documents)");
    }

    // Group is what the dropdown nests the entry under; empty means it stands on its own. Inventory
    // is one choice in the list with its two ways of keying underneath, rather than two look-alike
    // lines the person has to read to the end of.
    private static readonly (string Id, string Label, string Group)[] ApDocCategories =
    [
        // Inventory is keyed two ways and the person says which up front, because the whole document
        // follows from it: by the delivery (the shipping agent's costs) or against the purchase
        // order (the goods it covers). The first keeps the id "INVENTORY" so every document already
        // filed under it keeps working and simply reads with the clearer label.
        // Worded exactly as MIRO's Reference Document Category, which is what the choice really
        // sets: the goods the purchase order covers, or the delivery costs billed against it.
        // "Delivery" / "Purchase Order" read as document names and were taken for one.
        ("INVENTORY", "Planned delivery costs", "Liability Recording - Inventory"),
        ("INVENTORY_PO", "Goods/service items", "Liability Recording - Inventory"),
        ("EXPENSE", "Liability Recording - Expense", ""),
        ("FIXED_ASSET_BUDGET", "Liability Recording - Fixed Asset (Budget-controlled)", ""),
        ("FIXED_ASSET_NO_BUDGET", "Liability Recording - Fixed Asset (Non-budget-controlled)", ""),
        ("SUB_CONTRACT", "Liability Recording - Sub Contract", ""),
    ];

    private static readonly HashSet<string> Modules = ["AP", "SO", "II", "PODP"];
    private static readonly Dictionary<string, (string Label, string EnvVar)> ChatFixProviderLabel = new()
    {
        ["claude"] = ("Claude", "ANTHROPIC_API_KEY"), ["gemini"] = ("Gemini", "GEMINI_API_KEY"), ["openai"] = ("ChatGPT", "OPENAI_API_KEY"),
    };

    private static string ValidateModule(string? module)
    {
        var m = (module ?? "").ToUpperInvariant();
        if (!Modules.Contains(m)) throw new HttpApiException(400, "module must be one of AP, SO, II, PODP");
        return m;
    }

    private static string ValidateApDocCategory(string module, string? apDocCategory)
    {
        // Liability-recording category applies to both invoice modules (AP with PO, II without PO).
        var cat = module is "AP" or "II" ? (apDocCategory ?? "").Trim().ToUpperInvariant() : "";
        if (cat.Length > 0 && !ApDocCategories.Any(c => c.Id == cat)) throw new HttpApiException(400, "Invalid document type");
        return cat;
    }

    [HttpGet("api/ap-doc-categories")]
    public IActionResult GetApDocCategories() =>
        Ok(ApDocCategories.Select(c => new { id = c.Id, label = c.Label, group = c.Group }));

    [HttpGet("api/samples/{module}")]
    public IActionResult Samples(string module)
    {
        var list = DemoData.Demo.GetValueOrDefault(module.ToUpperInvariant(), []);
        return Ok(list.Select((s, i) => new { index = i, name = s.Name, label = s.Label, confidence = s.Confidence }));
    }

    [HttpPost("api/documents/sample")]
    public async Task<IActionResult> CreateFromSample([FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var module = ValidateModule(body.GetStr("module"));
        await RequireModuleAccessAsync(module);
        var apCat = ValidateApDocCategory(module, body.GetStr("apDocCategory"));
        var idx = (int)Num(body.Get("index"));
        var pd = DemoData.DemoDoc(module, idx);
        var ext = ExtConversion.ToExtDict(pd);
        var user = await ActorAsync();
        var fileName = pd.SampleName ?? "sample.pdf";
        var docId = await repo.CreateDocumentAsync(module, ext, fileName, "", 0, user, apCat);
        return Ok(await repo.GetDocumentAsync(docId));
    }

    // Same ceiling as the batch endpoint below. Without these the single-file upload fell back to
    // the ~28.6 MB Kestrel/IIS default while ten files at once were allowed 200 MB, so one detailed
    // scan of a long bundle failed with a bare 413 that the screen could not explain.
    [RequestSizeLimit(209_715_200)]
    [RequestFormLimits(MultipartBodyLengthLimit = 209_715_200)]
    [HttpPost("api/documents/upload")]
    public async Task<IActionResult> Upload([FromForm] string module, [FromForm] string ocr_,
        [FromForm(Name = "apDocCategory")] string? apDocCategory, [FromForm] IFormFile file, [FromForm] string? password,
        [FromForm(Name = "company")] string? company = null)
    {
        var jobStartedAt = DateTime.Now; // Job Tasktime starts here: the upload reached the server
        var user = await ActorAsync();
        // AP = the single liability-recording (การตั้งหนี้) reading page: read the document first,
        // then route by PO number (poRef present -> Supplier Invoice / MIRO, still module "AP";
        // absent -> Incoming Invoice / FB60, module "II"). Both are separate SAP apps.
        var mod = ValidateModule(module);
        var stamp = DateTime.Now.ToString("yyyyMMdd_HHmmss");
        var fname = ExtConversion.SafeName(file.FileName);
        var stored = Path.Combine(config.UploadDir, $"{stamp}_{fname}");
        await using (var fs = System.IO.File.Create(stored))
            await file.CopyToAsync(fs);
        var size = (int)new FileInfo(stored).Length;

        // Encrypted PDF? Ask the user for the open password (or say it was wrong) before OCR, so an
        // encrypted file does not silently read as empty.
        if (Path.GetExtension(fname).Equals(".pdf", StringComparison.OrdinalIgnoreCase))
        {
            var pdfStatus = PdfExtraction.CheckPassword(stored, password);
            if (pdfStatus != PdfExtraction.PdfOpenStatus.Ok)
            {
                try { System.IO.File.Delete(stored); } catch { /* best effort */ }
                throw new HttpApiException(400, pdfStatus == PdfExtraction.PdfOpenStatus.PasswordRequired ? "PDF_PASSWORD_REQUIRED" : "PDF_PASSWORD_WRONG");
            }
        }

        // Category applies to both post-routing invoice modules (AP with PO, II without), so it can
        // be validated up front against the pre-routing module before OCR decides AP vs II.
        var apCat = ValidateApDocCategory(mod == "AP" ? "AP" : mod, apDocCategory);
        var (docId, _, note) = await ingest.IngestAsync(mod, stored, fname, size, ocr_, apCat, user, password,
            mod == "SO" ? DeploymentCompany.SalesOrg(config) : await ImportCompanyAsync(company), jobStartedAt: jobStartedAt);
        var outDoc = await repo.GetDocumentAsync(docId);
        outDoc["ocrNote"] = note ?? "";
        return Ok(outDoc);
    }

    // Batch import: accept up to 10 files for the CURRENT module, queue each, and let the
    // background worker read them one by one. Returns immediately with a batchId the client polls.
    // The document itself is created only when OCR finishes (unchanged pipeline), so AP still routes
    // to AP/II per file. Encrypted PDFs can't be prompted for a password mid-batch, so each such
    // file is recorded as FAILED with a note to import it on its own.
    // Default Kestrel body limit is ~30 MB; 10 files can exceed it, so raise it for this endpoint.
    [RequestSizeLimit(209_715_200)]
    [RequestFormLimits(MultipartBodyLengthLimit = 209_715_200)]
    [HttpPost("api/documents/upload-batch")]
    public async Task<IActionResult> UploadBatch([FromForm] string module, [FromForm] string ocr_,
        [FromForm(Name = "apDocCategory")] string? apDocCategory, [FromForm] List<IFormFile> files,
        [FromForm(Name = "company")] string? company = null)
    {
        var mod = ValidateModule(module);
        var user = await ActorAsync();
        if (files is null || files.Count == 0) throw new HttpApiException(400, "No files were uploaded");
        if (files.Count > 10) throw new HttpApiException(400, "Please import at most 10 files at a time");
        var apCat = ValidateApDocCategory(mod == "AP" ? "AP" : mod, apDocCategory);
        var engine = Services.DocumentIngestService.UploadEngineFor(mod, ocr_);

        var batchId = Guid.NewGuid();
        var result = new List<object>();
        // Resolved once: every file in one batch is filed under the same company.
        // A Sales Order is always filed under this site's company (DeploymentCompany).
        var importCompany = mod == "SO" ? DeploymentCompany.SalesOrg(config) : await ImportCompanyAsync(company);
        foreach (var file in files)
        {
            var stamp = DateTime.Now.ToString("yyyyMMdd_HHmmss_fff");
            var fname = ExtConversion.SafeName(file.FileName);
            var stored = Path.Combine(config.UploadDir, $"{stamp}_{fname}");
            await using (var fs = System.IO.File.Create(stored))
                await file.CopyToAsync(fs);
            var size = (int)new FileInfo(stored).Length;

            if (Path.GetExtension(fname).Equals(".pdf", StringComparison.OrdinalIgnoreCase)
                && PdfExtraction.CheckPassword(stored, null) != PdfExtraction.PdfOpenStatus.Ok)
            {
                try { System.IO.File.Delete(stored); } catch { /* best effort */ }
                const string msg = "Password-protected PDF — import this file on its own to enter the password";
                var failId = await jobs.EnqueueAsync(batchId, mod, apCat, engine, fname, "", size, user, "FAILED", msg,
                    importCompany);
                result.Add(new { jobId = failId, fileName = fname, status = "FAILED", error = msg });
                continue;
            }

            var jobId = await jobs.EnqueueAsync(batchId, mod, apCat, engine, fname, stored, size, user,
                salesOrg: importCompany);
            result.Add(new { jobId, fileName = fname, status = "QUEUED", error = (string?)null });
        }
        return Ok(new { batchId, module = mod, jobs = result });
    }

    // Poll one batch's per-file status (QUEUED / PROCESSING / DONE + resultDocId / FAILED + error).
    [HttpGet("api/documents/batch/{batchId:guid}")]
    public async Task<IActionResult> BatchStatus(Guid batchId)
    {
        var rows = (await jobs.ListByBatchAsync(batchId)).ToList();
        return Ok(new { batchId, jobs = rows });
    }

    [HttpGet("api/documents")]
    public async Task<IActionResult> ListDocuments([FromQuery] string module = "", [FromQuery] string status = "",
        [FromQuery] string apDocCategory = "", [FromQuery] string search = "", [FromQuery] string dateFrom = "",
        [FromQuery] string dateTo = "", [FromQuery] string invModule = "", [FromQuery] int page = 1,
        [FromQuery] int pageSize = 10)
    {
        // A specific tab is already authorized by DepartmentAccessFilter; for the all-tabs
        // listing, restrict to the modules this user's department may see.
        var allowed = DepartmentAccess.AllowedModules(await currentUser.RequireAsync());
        page = page < 1 ? 1 : page;
        pageSize = Math.Clamp(pageSize, 1, 200);
        var r = await repo.ListDocumentsPagedAsync(module, status, apDocCategory, search, dateFrom, dateTo,
            invModule, page, pageSize, allowed,
            // The Sales Order list shows this site's company only (DeploymentCompany); other modules unchanged.
            string.Equals(module, "SO", StringComparison.OrdinalIgnoreCase) ? DeploymentCompany.SalesOrg(config) : await CompanyScopeAsync());
        return Ok(new
        {
            results = r.Rows,
            total = r.Total,
            counts = r.CountAll == null ? null : new { all = r.CountAll, AP = r.CountAP, II = r.CountII },
            retentionHours = config.DraftRetentionHours,   // UI: "file will be removed in ..." warning
            retentionModules = config.CleanupModules,       // ... only for these modules
        });
    }

    [HttpGet("api/documents/{docId:int}")]
    public async Task<IActionResult> ReadDocument(int docId)
    {
        var d = await repo.GetDocumentAsync(docId);
        d["retentionHours"] = config.DraftRetentionHoursFor(d.GetStr("module"));   // UI: "file will be removed in ..." warning
        if (d.GetStr("module") == "AP")
            d["supplierInvoiceCompanyCode"] = (await ExportCompanyAsync(docId))?.CompanyCode ?? config.SapCompanyCode;
        if (d.GetStr("module") is "AP" or "II")
        {
            // One AP bundle can create one SAP invoice per supplier. Keep the compact legacy
            // SapDocNo field intact and expose the per-supplier IDs from PostLog for the detail UI.
            await using var conn = await GetDbAsync();
            var submissions = await conn.QueryAsync<PostedBefore>(
                "SELECT SapDocNo, PayloadJson FROM ocr.PostLog WHERE DocId=@docId AND Module IN ('AP','II') AND Success=1 AND ISNULL(SapDocNo,'')<>'' ORDER BY LogId DESC",
                new { docId });
            var invoices = submissions.DistinctBy(row => row.SapDocNo, StringComparer.OrdinalIgnoreCase).Reverse().ToArray();
            d["sapDocNos"] = invoices.Select(row => row.SapDocNo).ToArray();
            d["sapInvoices"] = invoices.Select(DescribeSapInvoice).ToArray();

            // Deferred VAT JVs posted from this document (button "Post Deferred VAT JV to SAP"), so
            // anyone opening the document can find them: one row per tax invoice -> journal entry.
            var jvRuns = await conn.QueryAsync<(string? Detail, string? DocNo, DateTime CreatedAt, string? PerformedBy)>("""
                SELECT Detail, DocNo, CreatedAt, PerformedBy FROM ocr.AuditLog
                 WHERE DocId=@docId AND Action='POST_DEFERRED_JV' AND ISNULL(DocNo,'')<>''
                 ORDER BY LogId
                """, new { docId });
            var jvs = new List<object>();
            foreach (var run in jvRuns)
            {
                var pairs = System.Text.RegularExpressions.Regex.Matches(run.Detail ?? "", @"([^;=]+)=(\d+)")
                    .Select(m => (Ref: m.Groups[1].Value.Trim(), Jv: m.Groups[2].Value.Trim())).ToList();
                // The first runs wrote "PI-2608012: Posted 0100000755 · Assignment/Text: …".
                if (pairs.Count == 0)
                    pairs = System.Text.RegularExpressions.Regex.Matches(run.Detail ?? "", @"(?:^|\| )([^:|]+): Posted (\d+)")
                        .Select(m => (Ref: m.Groups[1].Value.Trim(), Jv: m.Groups[2].Value.Trim())).ToList();
                // Any number in DocNo the detail did not name (cut at 500 characters) is still listed.
                foreach (var n in (run.DocNo ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                    if (!pairs.Any(p => p.Jv.TrimStart('0') == n.TrimStart('0')))
                        pairs.Add((Ref: "", Jv: n));
                foreach (var (r, jv) in pairs)
                    jvs.Add(new { reference = r, journalEntry = jv.TrimStart('0'), postedAt = run.CreatedAt, postedBy = run.PerformedBy });
            }
            d["deferredJvs"] = jvs;
        }
        return Ok(d);
    }

    // 404 text for a missing source file: say so plainly when the cleanup removed it after the retention period.
    private static string MissingFileMessage(object? fileExpiredAt) =>
        fileExpiredAt is DateTime t
            ? $"The original file was removed on {t:dd/MM/yyyy HH:mm} because the document was not posted within the retention period"
            : "Original file not found";

    [HttpPut("api/documents/{docId:int}")]
    public async Task<IActionResult> SaveDocument(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var doc = await repo.GetDocumentAsync(docId);
<<<<<<< HEAD
=======
        if (doc.GetStr("status") is "POSTED" or "PARTIAL" or "POSTING") throw new HttpApiException(400, "This document has been posted (fully or partly), or is being sent right now, and cannot be edited");
        // A split parent is read-only: its lines live in the child documents. Saving it used to flip
        // it back to NEW, which let the whole order be mapped and sent a second time.
        if (doc.GetStr("status") == "SPLIT") throw new HttpApiException(400, "This document was split into separate documents and cannot be edited");
>>>>>>> develop-mgt
        var module = doc.GetStr("module");
        var header = body.Get("header") as Dictionary<string, object?> ?? (Dictionary<string, object?>)doc["header"]!;
<<<<<<< HEAD
        var salesOrg = module == "AP" ? await repo.GetCompanyAsync(docId) : null;
        if (DocumentRepository.UsesShippingInvoiceDate(module, salesOrg, doc.GetStr("apDocCategory"), header))
            header["postingDate"] = DocumentRepository.ShippingPostingDate(header);
        foreach (var row in Export.SapImportSupplierInvoiceExcel.ReadRows(header, "glItems"))
            if (Export.SupplierInvoicePayload.RequiresInputTaxCode(module, salesOrg, row.GetStr("glAccount")))
                row["taxCode"] = Export.DeferredVatReversal.InputTaxCode;
        var lines = (body.Get("lines") as List<object?>)?.OfType<Dictionary<string, object?>>().ToList();
        if (!await repo.SaveDraftAsync(docId, module, header, lines))
            throw new HttpApiException(409, "This document is no longer editable");
=======
        await repo.UpdateHeaderAsync(docId, module, header);
        if (body.Get("lines") is List<object?> linesRaw)
            await repo.SaveLinesAsync(module, docId, linesRaw.OfType<Dictionary<string, object?>>().ToList());
        await using (var conn = await GetDbAsync())
            await conn.ExecuteAsync($"UPDATE {docT} SET Status=CASE WHEN Status IN ('POSTED','SPLIT') THEN Status ELSE 'NEW' END, MapStatus=NULL, MapMessage=NULL WHERE DocId=@docId", new { docId });
        var saved = await repo.GetDocumentAsync(docId);
        saved["fileName"] = await SyncSoFileNameAsync(docId, module, saved);
>>>>>>> develop-mgt
        await repo.LogAuditAsync(docId, module, "UPDATE", await ActorAsync(),
            detail: "Edited document data", fileName: saved.GetStr("fileName"));
        return Ok(saved);
    }

    // MGT Sales Order: keep the document's file name as <PO>_<delivery yyMMdd>.pdf after a re-read or
    // an edit of the PO number / delivery date. Leaves the name alone when either value is missing.
    private async Task<string> SyncSoFileNameAsync(int docId, string module, Dictionary<string, object?> doc)
    {
        var current = doc.GetStr("fileName");
        if (!string.Equals(module, "SO", StringComparison.OrdinalIgnoreCase) || !DeploymentCompany.IsMgt) return current;
        var header = doc.Get("header") as Dictionary<string, object?>;
        var lineDates = ((doc.Get("lines") as System.Collections.IEnumerable)?.OfType<Dictionary<string, object?>>() ?? [])
            .Select(l => (string?)(l.Get("extra") as Dictionary<string, object?>).GetStr("deliveryDate"));
        var name = SalesOrderFileName.Build(header.GetStr("poNo"), header.GetStr("deliveryDate"), lineDates, current);
        if (name is null || name == current) return current;
        await using var conn = await GetDbAsync();
        await conn.ExecuteAsync($"UPDATE {DocumentTables.For(module).Doc} SET FileName=@name WHERE DocId=@docId", new { name, docId });
        return name;
    }

    /// <summary>Fills the empty Assignment / Text of the journal entries behind this document's
    /// supplier invoices that are already posted -- the same step the post now runs right after
    /// creating each invoice (Journal Entry - Change, SAP_COM_0002), for invoices posted before it
    /// existed or when that step failed. Uses each successful post's own payload (ocr.PostLog), so
    /// the text and assignment are exactly what the invoice was sent with. Only empty fields are
    /// filled; nothing else in SAP is touched.</summary>
    [HttpPost("api/documents/{docId:int}/fill-je-texts")]
    public async Task<IActionResult> FillJournalEntryTexts(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "This action is only available for AP supplier invoices");

        List<(string SapDocNo, string PayloadJson)> posts;
        await using (var conn = await GetDbAsync())
        {
            posts = (await conn.QueryAsync<(string, string)>("""
                SELECT SapDocNo, PayloadJson FROM ocr.PostLog
                 WHERE DocId=@docId AND Module IN ('AP','II') AND Success=1 AND ISNULL(SapDocNo,'')<>''
                 ORDER BY LogId
                """, new { docId })).ToList();
        }
        if (posts.Count == 0)
            throw new HttpApiException(404, "This document has no supplier invoice posted to SAP yet");

        var results = new List<object>();
        foreach (var (sapDocNo, payloadJson) in posts.GroupBy(x => x.SapDocNo, StringComparer.OrdinalIgnoreCase).Select(g => g.Last()))
        {
            string company = "", text = "", assignment = "", year = "";
            try
            {
                using var pj = System.Text.Json.JsonDocument.Parse(payloadJson ?? "{}");
                var root = pj.RootElement;
                string Str(string k) => root.ValueKind == System.Text.Json.JsonValueKind.Object
                    && root.TryGetProperty(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.String
                    ? v.GetString() ?? "" : "";
                company = Str("CompanyCode");
                text = Str("SupplierPostingLineItemText");
                // The G/L lines' assignment (the PO); older posts only have the header's.
                assignment = Str("_lineAssignment") is { Length: > 0 } la ? la : Str("AssignmentReference");
                // "/Date(1794355200000)/" -> its year, the invoice's fiscal year (calendar = fiscal here).
                var m = System.Text.RegularExpressions.Regex.Match(Str("PostingDate"), @"-?\d+");
                if (m.Success && long.TryParse(m.Value, out var ms))
                    year = DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime.Year.ToString(System.Globalization.CultureInfo.InvariantCulture);
            }
            catch (System.Text.Json.JsonException) { }
            if (year.Length == 0) year = DateTime.Today.Year.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (company.Length == 0) company = await CompanyNameForPostAsync(module, (Dictionary<string, object?>)doc["header"]!);

            var fill = await sap.FillJournalEntryTextsAsync(sapDocNo, year, company, text, assignment);
            logger.LogInformation("[AP] Manual journal entry text fill for {Inv}/{Year}: {Ok} {Msg}", sapDocNo, year, fill.Ok, fill.Message);
            results.Add(new { supplierInvoice = sapDocNo, fiscalYear = year, ok = fill.Ok, message = fill.Message });
        }
        // ocr.AuditLog.Detail is short: keep the gist there (the full message is in the response
        // and in the API log above). A failure here must not hide the result from the person.
        try
        {
            var detail = string.Join(" | ", results.Select(r => System.Text.Json.JsonSerializer.Serialize(r)));
            await repo.LogAuditAsync(docId, module, "FILL_JE_TEXTS", await ActorAsync(),
                detail: detail.Length > 500 ? detail[..500] : detail);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "[AP] Could not write the FILL_JE_TEXTS audit row for document {DocId}", docId);
        }
        return Ok(new { results });
    }

    /// <summary>Posts the deferred-VAT transfer (D1 -> V1, one journal entry per tax invoice)
    /// straight to SAP with Journal Entry - Post -- the same entries the "Journal Entry (Deferred
    /// VAT)" Excel holds (JournalEntryAccruedExcel.Batches), without the upload step. Refuses a
    /// second run for the same document unless force=true: posting twice would double the input
    /// tax. Body: { postingDate: "yyyy-MM-dd" (default today -- the day the VAT may be claimed,
    /// i.e. when the forwarder was paid), force: bool }.</summary>
    [HttpPost("api/documents/{docId:int}/post-deferred-vat-jv")]
    public Task<IActionResult> PostDeferredVatJv(int docId, [FromBody] Dictionary<string, object?>? rawBody) =>
        WithDocLockAsync("JV", docId,
            "JV ภาษีของเอกสารนี้กำลังส่งอยู่ — รอให้เสร็จแล้วรีเฟรชหน้า ห้ามกดส่งซ้ำ",
            () => PostDeferredVatJvCore(docId, rawBody));

    private async Task<IActionResult> PostDeferredVatJvCore(int docId, Dictionary<string, object?>? rawBody)
    {
        var body = rawBody is null ? new Dictionary<string, object?>() : JsonBodyHelpers.Unwrap(rawBody);
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "This action is only available for AP supplier invoices");
        if (doc.GetStr("status") is not ("POSTED" or "PARTIAL"))
            throw new HttpApiException(400, "Post the supplier invoice to SAP first — the deferred VAT this entry transfers is booked by that invoice");

        var company = await ExportCompanyAsync(docId);
        var companyCode = (company?.CompanyCode ?? "").Trim();
        if (Export.SupplierInvoicePayload.UsesVxForDeliveryCosts(doc, companyCode))
            throw new HttpApiException(400, Export.SupplierInvoicePayload.VxDeferredVatMessage);

        var postingDate = DateTime.Today;
        if (body.GetStr("postingDate").Trim() is { Length: > 0 } pd)
        {
            if (!DateTime.TryParseExact(pd, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.None, out postingDate))
                throw new HttpApiException(400, "postingDate must be yyyy-MM-dd");
        }
        var force = body.Get("force") is true || string.Equals(body.GetStr("force"), "true", StringComparison.OrdinalIgnoreCase);

        await using (var conn = await GetDbAsync())
        {
            var earlier = await conn.ExecuteScalarAsync<string?>("""
                SELECT TOP (1) DocNo FROM ocr.AuditLog
                 WHERE DocId=@docId AND Action='POST_DEFERRED_JV' AND ISNULL(DocNo,'')<>''
                 ORDER BY LogId DESC
                """, new { docId });
            if (!string.IsNullOrWhiteSpace(earlier) && !force)
                throw new HttpApiException(409,
                    $"The deferred VAT of this document was already posted as journal entry {earlier}. "
                    + "Reverse it in SAP first if it has to be posted again (then confirm to post anyway).");
        }

        if (Export.DeferredVatReversal.MissingTaxIds(doc) is { Count: > 0 } noTaxId)
            throw new HttpApiException(400, Export.DeferredVatReversal.MissingTaxIdMessage(noTaxId));
        // The text is "<abbreviation>,INV.<invoice no>" like the supplier invoice's lines.
        await ApplyShortNamesAsync(doc);
        var batches = Export.JournalEntryAccruedExcel.Batches(doc);
        if (batches.Count == 0)
            throw new HttpApiException(400, "ไม่มีภาษีที่ต้องกลับค่า — JV นี้ทำเฉพาะแถวในแท็บ Tax ที่เลือกเป็น V1 (ภาษีซื้อ) "
                + "ซึ่งตอนบันทึก Supplier Invoice ถูกพักไว้ที่ D1; แถวที่เลือกเป็น D1 จะคงเป็นภาษีซื้อไม่ถึงกำหนดและไม่ต้องกลับค่า");

        // Names reach SAP and the input tax report in English only (AP, 2026-11-11).
        var thai = batches.Where(b => MgtOcr.Ocr.VisionPrompt.HasThai(b.Text)).Select(b => $"{b.Reference} \"{b.Text}\"").ToList();
        if (thai.Count > 0)
            throw new HttpApiException(400, "The issuer name must be in English before it goes to SAP: "
                + string.Join(", ", thai) + " — correct it in Master Mapping → 8. Tax Invoice Issuer (or the Tax tab) and save the document");

        // The same tax invoice reversed from ANOTHER document (AP, 2026-11-16): the bundle was
        // imported twice (doc 936 and 938) and each one posted its own JV for 2026-04-015694
        // (100000767, 100000768), so the input tax report listed it twice. The check above only
        // looks at this document; SAP itself has no duplicate check on a journal entry.
        if (!force)
        {
            await using var dupConn = await GetDbAsync();
            var others = (await dupConn.QueryAsync<(int DocId, string Detail)>("""
                SELECT DocId, ISNULL(Detail,'') FROM ocr.AuditLog
                 WHERE Action='POST_DEFERRED_JV' AND DocId<>@docId AND ISNULL(Detail,'')<>''
                """, new { docId })).ToList();
            var hits = new List<string>();
            foreach (var b in batches)
            {
                var reference = b.Reference.Trim();
                if (reference.Length == 0) continue;
                foreach (var o in others)
                    foreach (var pair in o.Detail.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
                    {
                        var eq = pair.LastIndexOf('=');
                        if (eq <= 0) continue;
                        var jv = pair[(eq + 1)..].Trim();
                        if (jv.Length == 0 || jv.Equals("FAILED", StringComparison.OrdinalIgnoreCase)
                            || jv.Equals("ROLLEDBACK", StringComparison.OrdinalIgnoreCase)) continue;
                        if (string.Equals(pair[..eq].Trim(), reference, StringComparison.OrdinalIgnoreCase))
                            hits.Add($"{reference} → JV {jv} (เอกสาร #{o.DocId})");
                    }
            }
            if (hits.Count > 0)
                throw new HttpApiException(409,
                    "ใบกำกับภาษีนี้ถูกกลับค่าภาษีไปแล้วจากเอกสารอื่น: " + string.Join(", ", hits.Distinct())
                    + " — ถ้าเป็นเอกสารที่อัปโหลดซ้ำ ไม่ต้องส่ง JV อีก; ถ้าต้องส่งจริง ให้กลับรายการ JV เดิมใน SAP ก่อนแล้วยืนยันส่ง");
        }

        // The document's own company (MGT 1000 / GLC 2000). Never guess one: a JV in the wrong
        // company code would move another company's input tax.
        if (companyCode.Length == 0)
            throw new HttpApiException(400, "ไม่พบ Company Code ของเอกสารนี้ — ตรวจการตั้งค่าบริษัทของผู้ใช้/เอกสารก่อนส่ง JV");
        var header = (Dictionary<string, object?>)doc["header"]!;
        // The issuer of each tax invoice as a SAP Business Partner, by its Tax ID, so the input tax
        // report can show the Tax Number (a G/L-only entry has no supplier line to take it from).
        // A Tax ID with no BP in SAP simply goes without one; the result says so.
        static string Digits(string? v) => new((v ?? "").Where(char.IsDigit).ToArray());
        var partnerByTaxId = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var taxId in batches.Select(b => Digits(b.TaxId)).Where(t => t.Length == 13).Distinct())
        {
            try
            {
                var bp = (await sapBp.FindByTaxIdAsync(taxId)).Select(p => p.BusinessPartnerId)
                    .FirstOrDefault(id => !string.IsNullOrWhiteSpace(id));
                if (bp != null) partnerByTaxId[taxId] = bp.Trim();
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "[AP] BP lookup by Tax ID {TaxId} failed (deferred VAT JV)", taxId);
            }
        }
        var entries = batches.Select(b => new MgtOcr.Sap.SapClient.DeferredVatJv(
            b.Reference, b.Text, b.Assignment,
            Math.Round((decimal)b.Amount, 2), Math.Round((decimal)b.Base, 2), b.TaxDate,
            partnerByTaxId.GetValueOrDefault(Digits(b.TaxId), ""),
            Export.DeferredVatReversal.GlInputTax, b.InputTaxAssignment)).ToList();
        var results = await sap.PostDeferredVatJournalEntriesAsync(entries, companyCode,
            postingDate, Export.DeferredVatReversal.Reference(header),
            header.GetStr("currency").Trim() is { Length: > 0 } c ? c : "THB");

        // Rollback (AP, 2026-11-16): the JVs of one document go in whole or not at all. When one
        // tax invoice's entry is refused, every entry THIS send posted gets a counter-entry (same
        // lines, sides swapped, same posting date), so V1 and D1 net back to zero in that period
        // and the input tax report is left as it was. results[i] belongs to entries[i]: the post
        // runs in order and stops at the first refusal.
        var rolledJv = new HashSet<int>();
        var jvRollbackNotes = new List<string>();
        if (results.Any(r => !r.Ok) && results.Any(r => r.Ok))
        {
            var okIdx = Enumerable.Range(0, results.Count).Where(i => results[i].Ok).ToList();
            var counters = okIdx.Select(i => entries[i] with { Counter = true }).ToList();
            var back = await sap.PostDeferredVatJournalEntriesAsync(counters, companyCode,
                postingDate, "ROLLBACK DEFERRED VAT",
                header.GetStr("currency").Trim() is { Length: > 0 } rc ? rc : "THB");
            for (var k = 0; k < okIdx.Count; k++)
            {
                var i = okIdx[k];
                var orig = results[i];
                if (k < back.Count && back[k].Ok)
                {
                    rolledJv.Add(i);
                    jvRollbackNotes.Add($"{orig.AccountingDocument}→{back[k].AccountingDocument}");
                    results[i] = (orig.Reference, true, orig.AccountingDocument,
                        $"{orig.Message} · ROLLED BACK by counter-entry {back[k].AccountingDocument}");
                }
                else
                {
                    var why = k < back.Count ? back[k].Message : "not sent (an earlier counter-entry was refused)";
                    jvRollbackNotes.Add($"{orig.AccountingDocument}→FAILED");
                    results[i] = (orig.Reference, true, orig.AccountingDocument,
                        $"{orig.Message} · ROLLBACK FAILED — กลับรายการเองใน SAP: {why}");
                }
            }
            try
            {
                var rbDetail = string.Join("; ", jvRollbackNotes);
                await repo.LogAuditAsync(docId, module, "ROLLBACK_DEFERRED_JV", await ActorAsync(),
                    detail: rbDetail.Length > 500 ? rbDetail[..500] : rbDetail);
            }
            catch (Exception e)
            {
                logger.LogWarning(e, "[AP] Could not write the ROLLBACK_DEFERRED_JV audit row for document {DocId}", docId);
            }
        }

        var posted = results.Where((r, i) => r.Ok && !rolledJv.Contains(i)).Select(r => r.AccountingDocument).ToList();
        foreach (var r in results)
            logger.LogInformation("[AP] Deferred VAT JV for document {DocId}, {Ref}: {Ok} {Msg}", docId, r.Reference, r.Ok, r.Message);
        try
        {
            // Compact on purpose -- "PI-2608012=100000755; RC26070747=100000756" -- so every pair fits
            // the 500-character Detail and the document page can list them (ReadDocument); the full
            // SAP messages are in the API log above.
            // A rolled-back entry is written as "=ROLLEDBACK", so neither duplicate check counts it.
            var detail = string.Join("; ", results.Select((r, i) => rolledJv.Contains(i) ? $"{r.Reference}=ROLLEDBACK"
                : r.Ok ? $"{r.Reference}={r.AccountingDocument}" : $"{r.Reference}=FAILED"));
            var nos = string.Join(",", posted);
            await repo.LogAuditAsync(docId, module, "POST_DEFERRED_JV", await ActorAsync(),
                detail: detail.Length > 500 ? detail[..500] : detail,
                docNo: nos.Length > 100 ? nos[..100] : nos);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "[AP] Could not write the POST_DEFERRED_JV audit row for document {DocId}", docId);
        }

        return Ok(new
        {
            ok = results.Count == entries.Count && results.All(r => r.Ok),
            postingDate = postingDate.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture),
            results = results.Select(r => new { reference = r.Reference, ok = r.Ok, accountingDocument = r.AccountingDocument, message = r.Message }),
            notSent = entries.Skip(results.Count).Select(e => e.Reference),
        });
    }

    [HttpPost("api/documents/{docId:int}/reopen-deleted-ap-invoice")]
    public async Task<IActionResult> ReopenDeletedApInvoice(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var sapDocNo = body.GetStr("sapDocNo").Trim();
        if (sapDocNo.Length == 0) throw new HttpApiException(400, "Enter the SAP invoice number that was deleted");

        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "This action is only available for AP supplier invoices");
        if (doc.GetStr("status") is not ("POSTED" or "PARTIAL"))
            throw new HttpApiException(400, "This AP document is already open for editing");

        var user = await ActorAsync();
        var docT = DocumentTables.For(module).Doc;
        await using (var conn = await GetDbAsync())
        await using (var tx = await conn.BeginTransactionAsync())
        {
            // Only the explicitly named successful SAP invoice is made eligible for retry.
            // Its original PostLog row remains for history but is deactivated for duplicate
            // protection. The audit log below records the user's confirmation. Other supplier
            // invoices stay successful and will be skipped by the existing duplicate protection.
            // Several numbers may be given at once ("5105600246, 5105600247") — a bundle whose
            // invoices were all deleted is reopened in one go. Each one must be this document's own.
            var numbers = System.Text.RegularExpressions.Regex.Split(sapDocNo, @"[\s,;/]+")
                .Select(n => n.Trim()).Where(n => n.Length > 0).Distinct().ToList();
            var notFound = new List<string>();
            foreach (var no in numbers)
            {
                var changed = await conn.ExecuteAsync("""
                    ;WITH target AS (
                        SELECT TOP (1) * FROM ocr.PostLog
                         WHERE DocId=@docId AND Module=@module AND SapDocNo=@no AND Success=1
                         ORDER BY LogId DESC
                    )
                    UPDATE target SET Success=0
                    """, new { docId, module, no }, tx);
                if (changed == 0) notFound.Add(no);
            }
            if (notFound.Count == numbers.Count)
            {
                var known = await conn.QueryAsync<string>(
                    "SELECT SapDocNo FROM ocr.PostLog WHERE DocId=@docId AND Module IN ('AP','II') AND Success=1 AND ISNULL(SapDocNo,'')<>'' ORDER BY LogId",
                    new { docId }, tx);
                throw new HttpApiException(404,
                    $"SAP invoice {string.Join(", ", notFound)} was not found in this document's submission history"
                    + (known.Any() ? $" — this document's invoices are: {string.Join(", ", known.Distinct())}" : ""));
            }

            var remainingSapDocNo = await conn.ExecuteScalarAsync<string?>("""
                SELECT TOP (1) SapDocNo FROM ocr.PostLog
                 WHERE DocId=@docId AND Module IN ('AP','II') AND Success=1 AND ISNULL(SapDocNo,'')<>''
                 ORDER BY LogId
                """, new { docId }, tx);
            await conn.ExecuteAsync($"""
                UPDATE {docT}
                   SET Status='MAPPED', SapDocNo=@remainingSapDocNo,
                       PostedAt=NULL, PostedBy=NULL, UpdatedAt=SYSDATETIME()
                 WHERE DocId=@docId
                """, new { docId, remainingSapDocNo }, tx);
            await tx.CommitAsync();
        }

        await repo.LogAuditAsync(docId, module, "REOPEN_AP_INVOICE", user,
            detail: $"User confirmed SAP invoice(s) {sapDocNo} were deleted; enabled retry for those supplier invoices only");
        var reopened = await repo.GetDocumentAsync(docId);
        await using (var conn = await GetDbAsync())
        {
            var numbers = await conn.QueryAsync<string>(
                "SELECT SapDocNo FROM ocr.PostLog WHERE DocId=@docId AND Module IN ('AP','II') AND Success=1 AND ISNULL(SapDocNo,'')<>'' ORDER BY LogId",
                new { docId });
            reopened["sapDocNos"] = numbers.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        }
        return Ok(reopened);
    }

    [HttpPost("api/documents/{docId:int}/category")]
    public async Task<IActionResult> SetDocCategory(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var cat = (body.GetStr("apDocCategory")).Trim().ToUpperInvariant();
        if (cat.Length > 0 && !ApDocCategories.Any(c => c.Id == cat)) throw new HttpApiException(400, "Invalid document type");
        var docT = DocumentTables.ForId(docId).Doc;

        // Changing the document type has to move the document between the two invoice modules, not
        // just relabel it — they validate completely differently. EXPENSE lines are service charges
        // (STORAGE CHARGE, TRUCKING, ...) posted against G/L accounts, so they belong to II (FB60)
        // and must NOT be matched against the material master; the goods/asset categories are
        // matched line by line against materials in AP (MIRO). Before this, the category was stored
        // but the module never moved, so picking "Expense" on an already-uploaded document left it
        // in AP and it kept demanding a Material for every cost line. Same rule as the upload path.
        var current = await repo.GetDocumentAsync(docId);
        var currentModule = current.GetStr("module");
        var newModule = currentModule;
        if (currentModule is "AP" or "II" && cat.Length > 0)
            newModule = cat == "EXPENSE"
                ? "II"
                : ((Dictionary<string, object?>)current["header"]!).GetStr("poRef").Trim().Length > 0 ? "AP" : "II";

        await using (var conn = await GetDbAsync())
            await conn.ExecuteAsync(
                $"UPDATE {docT} SET ApDocCategory=@cat, Module=@mod WHERE DocId=@docId",
                new { cat = cat.Length > 0 ? cat : null, mod = newModule, docId });

        var doc = await repo.GetDocumentAsync(docId);
        var moved = !string.Equals(newModule, currentModule, StringComparison.Ordinal)
            ? $" (moved {currentModule} -> {newModule})"
            : "";
        await repo.LogAuditAsync(docId, doc.GetStr("module"), "UPDATE", await ActorAsync(),
            detail: "Changed document type to: " + (cat.Length > 0 ? cat : "-") + moved, fileName: doc.GetStr("fileName"));
        return Ok(doc);
    }

    [HttpDelete("api/documents/{docId:int}")]
    public async Task<IActionResult> DeleteDocument(int docId)
    {
        var actor = await currentUser.RequireAsync();
        var user = actor.AuditName;
        var doc = await repo.GetDocumentAsync(docId);
        var docStatus = doc.GetStr("status");
        // Being sent right now -> never (the send would record its result on a deleted document).
        if (docStatus == "POSTING")
            throw new HttpApiException(400, "This document is being sent right now — wait for it to finish, then try again");
        // Already in SAP/Zoho (all or some of its Sales Orders): only an Admin may delete it (15 Oct
        // 2026), e.g. to clear test data. The list hides the checkbox for everyone else; this stops a
        // direct API call too. Deleting here does NOT cancel anything in SAP / Zoho.
        var wasPosted = docStatus is "POSTED" or "PARTIAL";
        if (wasPosted && !CompanyScope.SeesEveryCompany(actor))
            throw new HttpApiException(403, "This document has been posted (fully or partly) — only an Admin can delete it");
        var module = doc.GetStr("module");
        var docT = DocumentTables.For(module).Doc;
        dynamic? fileRow = await GetDbInstance().QueryOneAsync($"SELECT StoredPath FROM {docT} WHERE DocId=@docId", new { docId });
        string storedPath = (string?)fileRow?.StoredPath ?? "";
        await using (var conn = await GetDbAsync())
            await conn.ExecuteAsync($"DELETE FROM {docT} WHERE DocId=@docId", new { docId });
        // Only modules listed in Archive:CleanupModules (default SO) lose their file with the document.
        var fileNote = config.CleansModule(module) ? await DeleteStoredFileIfUnusedAsync(storedPath) : "";
        var header = (Dictionary<string, object?>)doc["header"]!;
        var docNo = header.GetStr("invoiceNo") is { Length: > 0 } inv ? inv : header.GetStr("poNo");
        var postedNote = wasPosted
            ? $" — it had been posted ({(doc.GetStr("sapDocNo") is { Length: > 0 } posted ? posted : docStatus)}); the document in SAP/Zoho was NOT deleted"
            : "";
        await repo.LogAuditAsync(docId, module, "DELETE", user, detail: "Deleted document" + fileNote + postedNote, docNo: docNo, fileName: doc.GetStr("fileName"));
        return Ok(new { ok = true });
    }

    // Deleting a document now removes its uploaded file too (before, only the DB row went and the
    // file stayed in uploads forever). Kept when: another document still uses it (split parent /
    // children share one file), an OCR job is still waiting on it, it isn't under THIS installation's
    // uploads folder (dev PC and server share the database), or it is already gone. Best effort:
    // the document is already deleted, a file that can't be removed is only logged.
    private async Task<string> DeleteStoredFileIfUnusedAsync(string storedPath)
    {
        if (string.IsNullOrWhiteSpace(storedPath)) return "";
        try
        {
            if (await archive.IsFileInUseAsync(storedPath)) return " (file kept: still used by another document)";
            var full = Path.GetFullPath(storedPath, config.UploadDir);
            var root = Path.GetFullPath(config.UploadDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) return " (file kept: not in this server's uploads folder)";
            if (!System.IO.File.Exists(full)) return "";
            System.IO.File.Delete(full);
            return " and its uploaded file";
        }
        catch (Exception e)
        {
            HttpContext.RequestServices.GetRequiredService<ILogger<DocumentsController>>()
                .LogWarning(e, "Document deleted but its file {Path} could not be removed", storedPath);
            return " (file could not be removed: " + e.Message + ")";
        }
    }

    [HttpPost("api/documents/{docId:int}/reocr")]
    public async Task<IActionResult> ReocrDocument(int docId, [FromBody] Dictionary<string, object?>? rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody ?? new());
        var docT = DocumentTables.ForId(docId).Doc;
        dynamic? row = await GetDbInstance().QueryOneAsync($"SELECT Module, StoredPath, FileName, FileExpiredAt FROM {docT} WHERE DocId=@docId", new { docId });
        if (row == null) throw new HttpApiException(404, "Document not found");
        string storedPath = row.StoredPath ?? ""; string module = row.Module;
        object? fileExpiredAt = row.FileExpiredAt;

        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("status") is "POSTED" or "PARTIAL" or "POSTING") throw new HttpApiException(400, "This document has been posted (fully or partly), or is being sent right now, and cannot be re-read");
        if (doc.GetStr("status") == "SPLIT") throw new HttpApiException(400, "This document has already been split and cannot be re-read (kept as a reference for the split documents)");
        if (doc.Get("sourceDocId") != null) throw new HttpApiException(400, "This document is a split part of another document and cannot be re-read (it would overwrite the split lines with the full document data)");
        if (fileExpiredAt is DateTime) throw new HttpApiException(400, MissingFileMessage(fileExpiredAt) + " - it cannot be re-read");
        if (storedPath.Length == 0 || !System.IO.File.Exists(storedPath)) throw new HttpApiException(400, "Original file not found (this document may have been created from a sample set)");

        var t0 = DateTime.UtcNow;
        var reocrPw = body.GetStr("password") is { Length: > 0 } rp ? rp : null;
        if (Path.GetExtension(storedPath).Equals(".pdf", StringComparison.OrdinalIgnoreCase))
        {
            var pdfStatus = PdfExtraction.CheckPassword(storedPath, reocrPw);
            if (pdfStatus != PdfExtraction.PdfOpenStatus.Ok)
                throw new HttpApiException(400, pdfStatus == PdfExtraction.PdfOpenStatus.PasswordRequired ? "PDF_PASSWORD_REQUIRED" : "PDF_PASSWORD_WRONG");
        }
        // AP invoices may be re-read with ChatGPT Vision. Keep the existing Gemini-only behavior
        // for Sales Orders and other modules, regardless of a client-supplied engine.
        var requestedEngine = body.GetStr("ocr");
        var reocrEngine = module is "AP" or "II"
            ? Services.DocumentIngestService.UploadEngineFor(module, requestedEngine)
            : "gemini";
        // Re-reading follows the company the document is already filed under, so a second read
        // never silently swaps MGT's rules for GLC's (CompanyRules treats an empty value as GLC).
<<<<<<< HEAD
        var salesOrg = await repo.GetCompanyAsync(docId);
        // ocr.JobLog: a re-read is a NEW run of this document, so it opens its own JobNumber —
        // the first read's tokens are already billed and must not be merged into this one.
        var reocrJobNumber = await jobLog.NextJobNumberAsync();
        var reocrJob = await jobLog.StartAsync(reocrJobNumber, "OCR", docId: docId, module: module,
            provider: reocrEngine, fileName: fileNameOnDisk, performedBy: await ActorAsync());
        // Page memory (AP/II): reference pictures in, this read's page map out (saved below).
        var pageMemory = HttpContext.RequestServices.GetRequiredService<MgtOcr.Api.Services.PageMemoryStore>();
        var pageHint = await pageMemory.LoadReadHintAsync(module, doc.GetStr("apDocCategory"));
        ParsedDocument pd;
        try
        {
            pd = await ocr.ExtractAsync(storedPath, module, reocrEngine, reocrPw, salesOrg,
                doc.GetStr("apDocCategory"), pageHint);
        }
        catch (Exception ex)
        {
            await jobLog.FinishAsync(reocrJob, "FAILED", message: ex.Message);
            throw;
        }
=======
        var docCompany = await repo.GetCompanyAsync(docId);
        var pd = await ocr.ExtractAsync(storedPath, module, reocrEngine, reocrPw, docCompany);
>>>>>>> develop-mgt
        var durationMs = (int)(DateTime.UtcNow - t0).TotalMilliseconds;
        await jobLog.FinishAsync(reocrJob, "SUCCESS", tokensIn: pd.TokensIn, tokensOut: pd.TokensOut,
            cost: pd.Cost, costCurrency: pd.CostCurrency, provider: pd.Provider);
        var filled = await repo.ApplyVendorMemoryAsync(module, pd.Header);
        if (module is "AP" or "II")
            await HttpContext.RequestServices.GetRequiredService<MgtOcr.Api.Services.WhtVendorRules>()
                .ApplyAsync(pd, salesOrg);
        if (filled.Count > 0)
        {
            var note = "Filled from a previously confirmed partner (not read directly from this document): " + string.Join(", ", filled);
            pd.ConfidenceNote = pd.ConfidenceNote.Length > 0 ? $"{pd.ConfidenceNote} / {note}" : note;
        }
        // Preserve the old posting date for documents that use an independent posting date.
        var previousHeader = (Dictionary<string, object?>)doc["header"]!;
        var keptPosting = previousHeader.GetStr("postingDate");
        if (previousHeader.GetStr("shippingPostingDateOverride") is { Length: > 0 } shippingOverride)
            pd.Header["shippingPostingDateOverride"] = shippingOverride;
        DocumentRepository.StampPostingDate(module, pd.Header,
            DateTime.TryParseExact(keptPosting, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out var kp) ? kp : DateTime.Today,
            salesOrg, doc.GetStr("apDocCategory"));
        DocumentRepository.DefaultTaxDates(module, pd.Header);
        var dn = DocumentRepository.Denorm(module, pd.Header);
        var rawText = pd.RawText.Length > 20000 ? pd.RawText[..20000] : pd.RawText;
        await using (var conn = await GetDbAsync())
        {
            await conn.ExecuteAsync($"""
                UPDATE {docT} SET OcrProvider=@provider, OcrConfidence=@confidence, OcrConfidenceNote=@confidenceNote,
                    OcrTokensIn=@tokensIn, OcrTokensOut=@tokensOut, OcrCost=@cost, OcrInputCost=@costIn, OcrOutputCost=@costOut,
                    OcrCostCurrency=@costCurrency, OcrDurationMs=@durationMs, OcrPageCount=@pages,
                    HeaderJson=@headerJson, RawText=@rawText,
                    DocNo=@docNo, DocDate=@docDate, PostingDate=@postingDate, PartnerName=@partnerName, PartnerTaxId=@partnerTaxId,
                    Currency=@currency, SubTotal=@subTotal, VatRate=@vatRate, VatAmount=@vatAmount, WhtAmount=@whtAmount,
                    TotalAmount=@totalAmount, Status='NEW', MapStatus=NULL, MapMessage=NULL, PartnerCode=NULL, ShipToCode=NULL,
                    SapPartnerCode=NULL, SapShipToCode=NULL, UpdatedAt=SYSDATETIME()
                  WHERE DocId=@docId
                """, new
            {
                provider = pd.Provider, confidence = pd.Confidence, confidenceNote = DocumentRepository.NoteFits(pd.ConfidenceNote),
                tokensIn = pd.TokensIn, tokensOut = pd.TokensOut, cost = pd.Cost, costIn = pd.CostIn, costOut = pd.CostOut,
                costCurrency = pd.CostCurrency, durationMs, pages = pd.Pages,
                headerJson = JsonSerializer.Serialize(pd.Header, PyJson.Options), rawText,
                docNo = dn.Get("DocNo"), docDate = dn.Get("DocDate"), postingDate = dn.Get("PostingDate"),
                partnerName = dn.Get("PartnerName"), partnerTaxId = dn.Get("PartnerTaxId"), currency = dn.Get("Currency"),
                subTotal = dn.Get("SubTotal"), vatRate = dn.Get("VatRate"), vatAmount = dn.Get("VatAmount"),
                whtAmount = dn.Get("WhtAmount"), totalAmount = dn.Get("TotalAmount"), docId,
            });
        }
<<<<<<< HEAD
        await repo.SaveLinesAsync(module, docId, pd.Lines.Select(l => ExtConversion.ToLineDict(l, pd.Header.GetValueOrDefault("deliveryDate") as string)).ToList());
        await pageMemory.SaveReadAsync(docId, module, doc.GetStr("apDocCategory"), pd);
        await repo.LogAuditAsync(docId, module, "REOCR", await ActorAsync(),
            detail: "Re-read document", fileName: fileNameOnDisk, ocrProvider: pd.Provider);
=======
        var ocrItemNote = ExtConversion.OcrPrefillsItemNote(module, config, docCompany);
        await repo.SaveLinesAsync(module, docId, pd.Lines.Select(l => ExtConversion.ToLineDict(l, pd.Header.GetValueOrDefault("deliveryDate") as string, ocrItemNote)).ToList());
>>>>>>> develop-mgt
        var outDoc = await repo.GetDocumentAsync(docId);
        outDoc["fileName"] = await SyncSoFileNameAsync(docId, module, outDoc);
        await repo.LogAuditAsync(docId, module, "REOCR", await ActorAsync(),
            detail: "Re-read document", fileName: outDoc.GetStr("fileName"), ocrProvider: pd.Provider);
        outDoc["ocrNote"] = pd.Note is { Length: > 0 } n ? n : $"Document re-read successfully ({pd.Provider})";
        return Ok(outDoc);
    }

    [HttpGet("api/documents/{docId:int}/chat")]
    public async Task<IActionResult> ReadChatHistory(int docId) => Ok(await repo.GetChatHistoryAsync(docId));

    [HttpGet("api/documents/{docId:int}/chat/{chatId:int}/image")]
    public async Task<IActionResult> ChatImage(int docId, int chatId)
    {

        var img = await repo.GetChatImageAsync(docId, chatId);
        if (img == null) throw new HttpApiException(404, "Image not found");
        return File(img.Value.Data, img.Value.Mime);

        var chatT = DocumentTables.ForId(docId).Chat;
        dynamic? r = await GetDbInstance().QueryOneAsync($"SELECT ImagePath FROM {chatT} WHERE DocId=@docId AND ChatId=@chatId", new { docId, chatId });
        string? path = r?.ImagePath;
        if (string.IsNullOrEmpty(path) || !System.IO.File.Exists(path)) throw new HttpApiException(404, "Image not found");
        // Same reason as DocumentFile: an <img> needs a real image media type, not octet-stream.
        return PhysicalFile(Path.GetFullPath(path), MediaTypeForFile(path));

    }

    [HttpPost("api/documents/{docId:int}/chat-fix")]
    public async Task<IActionResult> ChatFixDocument(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var message = body.GetStr("message").Trim();
        var imageDataUrl = body.GetStr("image").Trim();
        var user = await ActorAsync();
        if (message.Length == 0 && imageDataUrl.Length == 0) throw new HttpApiException(400, "Please type a message or attach an image");
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("status") is "POSTED" or "PARTIAL" or "POSTING") throw new HttpApiException(400, "This document has been posted (fully or partly), or is being sent right now, and cannot be edited");
        if (doc.GetStr("status") == "SPLIT") throw new HttpApiException(400, "This document was split into separate documents and cannot be edited");

        string? imageB64 = null; var imageMediaType = "image/png"; byte[]? imageBytes = null;
        if (imageDataUrl.Length > 0)
        {
            var m = System.Text.RegularExpressions.Regex.Match(imageDataUrl, @"^data:(image/([a-zA-Z0-9.+-]+));base64,(.+)$", System.Text.RegularExpressions.RegexOptions.Singleline);
            if (!m.Success) throw new HttpApiException(400, "Invalid image format");
            imageMediaType = m.Groups[1].Value; imageB64 = m.Groups[3].Value;
            try { imageBytes = Convert.FromBase64String(imageB64); }
            catch { throw new HttpApiException(400, "Failed to decode image"); }
        }

        var provider = "gemini"; // Gemini only (Megachem, 7 Oct 2026)
        var history = await repo.GetChatHistoryAsync(docId);
        await repo.SaveChatMessageAsync(docId, "user", message, imageBytes, imageMediaType, user);

        var promptMessage = message.Length > 0 ? message : "Look at the attached image and correct the document data to match what is shown in the image";
        var module = doc.GetStr("module");
        var header = (Dictionary<string, object?>)doc["header"]!;
        var lines = (List<Dictionary<string, object?>>)doc["lines"]!;

        // SO documents can also have a line's Material changed, and the document's Ship-to selected,
        // straight from the chat -- give the AI real options to pick from instead of letting it
        // invent a code. AP/II have no per-line Material or Ship-to concept in mapping today, so both
        // stay empty there and the AI is never offered either option.
        var materialOptions = new List<(string Code, string Description, bool Mine)>();
        var shipToOptions = new List<(string Code, string Address)>();
        var accountOptions = new List<(string Code, string Description)>();
        // Hoisted so the read-only SAP lookup loop below (after this block) can use them.
        var isGlc = false;
        var authorizationGroup = "";
        if (module == "SO")
        {
            var salesOrg = await SalesOrgAsync(header, docId);
            var companyCode = CompanyCodeForSalesOrg(salesOrg);
            authorizationGroup = AuthorizationGroupForSalesOrg(salesOrg);
            var partnerCode = doc.GetStr("partnerCode");
            var masterData = MasterSchema.ForSalesOrg(await masters.LoadForMappingAsync(module, companyCode), companyCode);
            // GLC vs MGT follows the DOCUMENT's company, not the person chatting (an Admin of one
            // company working the other company's order used to get the wrong lookups / actions).
            isGlc = IsGlcSalesOrg(salesOrg);

            // Own CustomerMaterial rows first, then other customers' (same cross-customer set the
            // Material dropdown searches) -- covers the SAP send path (map.lines[i].code) directly.
            materialOptions = masterData.CustomerMaterials
                .Where(cm => cm.GetStr("SalesOrg") == companyCode && cm.GetStr("MaterialCodeSAP").Length > 0)
                .OrderBy(cm => cm.GetStr("CustomerCode") == partnerCode ? 0 : 1)
                .ThenBy(cm => cm.GetStr("MaterialCodeName"))
                .Take(400)
                .Select(cm => (cm.GetStr("MaterialCodeSAP"), cm.GetStr("MaterialCodeName"), cm.GetStr("CustomerCode") == partnerCode))
                .ToList();

            // A Zoho document additionally offers the currently-selected Deal's own Ordered Items --
            // that Deal is pure frontend state (which one is picked on the Deal card), so the frontend
            // sends it along as "dealItems" when one is selected. These are what the Zoho Sales Order
            // editor's line items actually match against, so a code picked from here is what makes the
            // chat-driven pick actually reach the Zoho POST, not just the Step 2 display.
            if (body.Get("dealItems") is List<object?> rawDealItems)
            {
                var seen = new HashSet<string>(materialOptions.Select(o => o.Code), StringComparer.OrdinalIgnoreCase);
                foreach (var raw in rawDealItems)
                {
                    if (raw is not Dictionary<string, object?> di) continue;
                    var code = di.GetStr("materialCode").Trim();
                    if (code.Length == 0 || !seen.Add(code)) continue;
                    materialOptions.Add((code, di.GetStr("materialName"), true));
                }
            }

            // Ship-to is always scoped to this document's own customer -- no cross-customer borrowing
            // concept the way Material has. Both SAP and Zoho resolve Ship-to from the same
            // ocr.ShipTo master (see buildZohoEdits' mappedShipTo fallback in DocumentPage.tsx), so
            // one option list covers both, before the SAP/GLC-only live search below adds to it.
            if (partnerCode.Length > 0)
                shipToOptions = masterData.ShipTos
                    .Where(s => s.GetStr("CustomerCode") == partnerCode)
                    .Select(s => (
                        Code: s.GetStr("SapShipToCode") is { Length: > 0 } sc ? sc : s.GetStr("ShipToCode"),
                        Address: s.GetStr("ShipToAddress") is { Length: > 0 } a ? a : s.GetStr("Address")))
                    .Where(x => x.Code.Length > 0)
                    .Take(200)
                    .ToList();

            // SAP/GLC only: also offer whatever Ship-to SAP itself already has on file for this
            // Sold-to (A_CustSalesPartnerFunc, PartnerFunction "SH") -- the exact same live lookup
            // the Ship-to card's own "Data from SAP" search panel runs
            // (SapShipToPanel/findSapPartnerFunctions in the frontend), so the chat can offer a
            // SAP-known Ship-to that just hasn't been saved to the local shiptos master yet, not only
            // what's already sitting in the local database. Needs the matched customer's real SAP
            // Business Partner code (Customers.SapCustomerCode -- a separate field from the internal
            // CustomerCode master key), so this is skipped quietly if the customer isn't matched yet
            // or has no SAP code on file. Never fatal to the rest of the chat fix.
            if (isGlc && partnerCode.Length > 0)
            {
                var soldToSapCode = masterData.Customers.FirstOrDefault(c => c.GetStr("CustomerCode") == partnerCode)?.GetStr("SapCustomerCode");
                if (!string.IsNullOrWhiteSpace(soldToSapCode))
                {
                    try
                    {
                        var links = await sapBp.FindPartnerFunctionsAsync(soldToSapCode, "SH", salesOrg, 50);
                        var seenShip = new HashSet<string>(shipToOptions.Select(o => o.Code), StringComparer.OrdinalIgnoreCase);
                        foreach (var link in links)
                        {
                            if (link.Partner == null || !seenShip.Add(link.PartnerCustomer)) continue;
                            var bp = link.Partner;
                            var addr = $"{bp.BusinessPartnerFullName ?? bp.BusinessPartnerName}" +
                                (string.IsNullOrWhiteSpace(bp.AddressStreet) && string.IsNullOrWhiteSpace(bp.AddressCity)
                                    ? "" : $" ({bp.AddressStreet} {bp.AddressCity})".Trim());
                            shipToOptions.Add((link.PartnerCustomer, addr));
                        }
                    }
                    catch
                    {
                        // SAP unreachable/misconfigured this turn -- the AI just goes with whatever
                        // local Ship-to rows it already has, same as an empty accountOptions; not fatal.
                    }
                }
            }

            // SAP/GLC SO documents can also have their Customer/Account re-searched straight from SAP --
            // for when the local match "feels wrong" and needs a live look-up, not just a locally-known
            // candidate. Zoho's own Account search is a separate, already-existing chat flow
            // (pendingMatch/sendMatchChat -> /api/compare), so this stays SAP-only. Runs a real SAP call
            // every chat turn on an SO document (bounded to `top`, same cost as opening the Customer
            // card's own live search panel), so failures here must never break the rest of the chat fix.
            if (isGlc)
            {
                var custName = header.GetStr("customerName").Trim();
                var custTaxId = header.GetStr("customerTaxId").Trim();
                if (custName.Length > 0 || custTaxId.Length > 0)
                {
                    try
                    {
                        var bpResults = custTaxId.Length > 0 ? await sapBp.FindByTaxIdAsync(custTaxId, authorizationGroup, 10) : [];
                        if (bpResults.Count == 0 && custName.Length > 0)
                            bpResults = await sapBp.FindByNameAsync(custName, authorizationGroup, 10);
                        accountOptions = bpResults
                            .Select(bp => (
                                bp.BusinessPartnerId,
                                $"{bp.BusinessPartnerFullName ?? bp.BusinessPartnerName}" +
                                (string.IsNullOrWhiteSpace(bp.AddressStreet) && string.IsNullOrWhiteSpace(bp.AddressCity)
                                    ? "" : $" ({bp.AddressStreet} {bp.AddressCity})".Trim())))
                            .ToList();
                    }
                    catch
                    {
                        // SAP unreachable/misconfigured this turn -- the AI just goes without live
                        // Account options, same as an empty materialOptions/shipToOptions; not fatal.
                    }
                }
            }
        }

        // Read-only SAP lookup loop: the AI may reply asking to search SAP for a material/customer it
        // wants to map (only on an SO + SAP/GLC document). We run just those read searches, add the
        // hits to the option lists (so its next pick still passes the anti-hallucination validation),
        // and re-invoke — bounded to a few rounds. The AI never gets a save/post tool here; only the
        // person's explicit Save/Post actions ever write anything.
        var lookupsEnabled = module == "SO" && isGlc;
        // MGT/Zoho SO documents: the AI can instead ask the screen to run its existing Zoho customer
        // search (read-only). GLC uses the backend SAP lookups above; MGT uses this on-screen action.
        var actionsEnabled = module == "SO" && !isGlc;
        const int maxRounds = 3; // rounds 0..1 may search; the last round forces a real answer
        var lookupLog = new System.Text.StringBuilder();
        ChatFixResult? result = null; string? chatFixErr = null;
        for (var iter = 0; iter < maxRounds; iter++)
        {
            // On the last round, turn lookups off so the AI must give a final edit/answer (using
            // whatever it has already found) instead of asking to search yet again.
            var enableThisRound = lookupsEnabled && iter < maxRounds - 1;
            (result, chatFixErr) = await ChatFix.ChatFixDocumentAsync(module, header, lines, history, promptMessage,
                imageB64, imageMediaType, provider, config, materialOptions, shipToOptions, accountOptions,
                enableThisRound, lookupLog.ToString(), actionsEnabled,
                // GLC: Item Note 1 is the CS's own entry -- the AI keeps its hands off it.
                protectItemNote1: module == "SO");
            if (result == null)
            {
                var (label, envVar) = ChatFixProviderLabel[provider];
                throw new HttpApiException(400, chatFixErr ?? $"Could not connect to {label}, or {envVar} is not set in .env");
            }
            if (!enableThisRound || result.Lookups.Count == 0) break; // AI gave its final answer

            // Execute each requested read-only search and fold the hits into the option lists, so the
            // AI's pick next round still passes the anti-hallucination validation. Found-or-not is
            // logged back so the AI can either choose or tell the user it couldn't find a match.
            foreach (var lk in result.Lookups)
            {
                try
                {
                    if (lk.Type == "material")
                    {
                        var seen = new HashSet<string>(materialOptions.Select(o => o.Code), StringComparer.OrdinalIgnoreCase);
                        var mats = await sapProduct.SearchByDescriptionAsync(lk.Query, null, 15);
                        var hits = 0;
                        foreach (var mt in mats)
                        {
                            if (mt.MaterialCode.Length == 0 || !seen.Add(mt.MaterialCode)) continue;
                            materialOptions.Add((mt.MaterialCode, mt.MaterialDescription, false));
                            hits++;
                        }
                        lookupLog.AppendLine(hits > 0
                            ? $"ค้น material '{lk.Query}' ใน SAP: พบ {hits} รายการ (เพิ่มเข้ารายการให้เลือกแล้ว)"
                            : $"ค้น material '{lk.Query}' ใน SAP: ไม่พบรายการที่ตรง");
                    }
                    else if (lk.Type == "customer")
                    {
                        var seen = new HashSet<string>(accountOptions.Select(o => o.Code), StringComparer.OrdinalIgnoreCase);
                        var digitsOnly = lk.Query.All(char.IsDigit);
                        var bps = digitsOnly
                            ? await sapBp.FindByTaxIdAsync(lk.Query, authorizationGroup, 10)
                            : await sapBp.FindByNameAsync(lk.Query, authorizationGroup, 10);
                        var hits = 0;
                        foreach (var bp in bps)
                        {
                            if (bp.BusinessPartnerId.Length == 0 || !seen.Add(bp.BusinessPartnerId)) continue;
                            var desc = $"{bp.BusinessPartnerFullName ?? bp.BusinessPartnerName}" +
                                (string.IsNullOrWhiteSpace(bp.AddressStreet) && string.IsNullOrWhiteSpace(bp.AddressCity)
                                    ? "" : $" ({bp.AddressStreet} {bp.AddressCity})".Trim());
                            accountOptions.Add((bp.BusinessPartnerId, desc));
                            hits++;
                        }
                        lookupLog.AppendLine(hits > 0
                            ? $"ค้นลูกค้า '{lk.Query}' ใน SAP: พบ {hits} รายการ (เพิ่มเข้ารายการให้เลือกแล้ว)"
                            : $"ค้นลูกค้า '{lk.Query}' ใน SAP: ไม่พบรายการที่ตรง");
                    }
                }
                catch
                {
                    // SAP unreachable/misconfigured this turn — record it so the AI can tell the user
                    // instead of silently looping. Never fatal to the rest of the chat.
                    lookupLog.AppendLine($"ค้น {lk.Type} '{lk.Query}' ใน SAP: เชื่อมต่อ SAP ไม่ได้ในตอนนี้");
                }
            }
        }
        if (result is null) throw new HttpApiException(500, "AI chat produced no result"); // unreachable: the loop always runs and assigns

        await repo.SaveChatMessageAsync(docId, "assistant", result.Reply, null, null, "AI");
        // A front-end action turn (e.g. "search Zoho") is NOT an edit: it must not write the document
        // or reset its mapping status. Only persist header/lines when the AI actually made an edit.
        if (result.Action is null)
        {
            // MERGE, never replace. The AI is given (and returns) only the extraction schema's own
            // header keys — invoice no, dates, vendor, totals. Everything the SAP tabs add lives in
            // the same header dictionary (taxItems, whtItems, glItems, taxReportingDate,
            // businessPlace, sapDocType, refDocType, …), so writing the AI's header straight over
            // the stored one silently erased the whole Tax / Withholding Tax / G/L tab — one chat
            // correction and the document had to be rebuilt by hand.
            var mergedHeader = new Dictionary<string, object?>(header);
            foreach (var kv in result.Header) mergedHeader[kv.Key] = kv.Value;
            await repo.UpdateHeaderAsync(docId, module, mergedHeader);
            await repo.SaveLinesAsync(module, docId, result.Lines);
            var docT = DocumentTables.For(module).Doc;
            await using (var conn = await GetDbAsync())
                await conn.ExecuteAsync($"UPDATE {docT} SET Status=CASE WHEN Status IN ('POSTED','SPLIT') THEN Status ELSE 'NEW' END, MapStatus=NULL, MapMessage=NULL WHERE DocId=@docId", new { docId });
            await repo.LogAuditAsync(docId, module, "UPDATE", user, detail: "Edited via AI chat: " + message[..Math.Min(200, message.Length)], fileName: doc.GetStr("fileName"));
        }
        var outDoc = await repo.GetDocumentAsync(docId);
        // materialCodes: line index -> Material code the AI picked for that line, if any.
        // shipToCode: the Ship-to code the AI picked for the whole document, if any.
        // customerCode: the Account/Business Partner code the AI picked from the live SAP search, if any.
        // None of these are persisted here -- the frontend applies each as a plain selection (see
        // sendChat()), same as picking manually; only an explicit save action creates/updates master
        // data.
        return Ok(new { reply = result.Reply, document = outDoc, materialCodes = result.MaterialCodes, shipToCode = result.ShipToCode, customerCode = result.CustomerCode,
            action = result.Action is null ? null : new { type = result.Action.Type, query = result.Action.Query } });
    }

    [HttpGet("api/documents/{docId:int}/rawtext")]
    public async Task<IActionResult> RawText(int docId)
    {
        var docT = DocumentTables.ForId(docId).Doc;
        dynamic? r = await GetDbInstance().QueryOneAsync($"SELECT RawText FROM {docT} WHERE DocId=@docId", new { docId });
        if (r == null) throw new HttpApiException(404, "Document not found");
        string text = r.RawText ?? "";
        return Ok(new { text });
    }

    [HttpGet("api/documents/{docId:int}/file")]
    public async Task<IActionResult> DocumentFile(int docId)
    {
        var docT = DocumentTables.ForId(docId).Doc;
        dynamic? d = await GetDbInstance().QueryOneAsync($"SELECT StoredPath, FileName, Module, FileExpiredAt FROM {docT} WHERE DocId=@docId", new { docId });
        string? path = d?.StoredPath;
        if (d == null || string.IsNullOrEmpty(path)) throw new HttpApiException(404, "Original file not found");
        object? expiredAt = d.FileExpiredAt;
        string fileName = d.FileName ?? "";
        string docModule = (string?)d.Module ?? "";
        if (!System.IO.File.Exists(path))
        {
            // Local copy is gone (removed after archiving) - stream it back from SharePoint if it was archived.
            var arch = await archive.FindAsync(path);
            var target = arch is { Status: "DONE", RemoteItemId: not null } ? graph.TargetFor(arch.CompanyCode, docModule) : null;
            if (arch?.RemoteItemId == null || target == null) throw new HttpApiException(404, MissingFileMessage(expiredAt));
            try
            {
                var res = await graph.OpenAsync(target, arch.RemoteItemId, HttpContext.RequestAborted);
                Response.RegisterForDispose(res);
                var stream = await res.Content.ReadAsStreamAsync(HttpContext.RequestAborted);
                // same inline / ?download=1 behaviour as the local file below
                return string.Equals(Request.Query["download"], "1", StringComparison.Ordinal)
                    ? File(stream, MediaTypeForFile(fileName), fileName)
                    : File(stream, MediaTypeForFile(fileName));
            }
            catch (Exception e) when (e is not HttpApiException)
            {
                logger.LogError(e,
                    "Could not retrieve archived source file for document {DocId} from SharePoint",
                    docId);
                throw new HttpApiException(502, "Original file is archived in SharePoint but could not be retrieved: " + e.Message);
            }
        }

        // Served INLINE, with the file's real media type. Passing a download name here (the third
        // PhysicalFile argument) makes ASP.NET send Content-Disposition: attachment, and that plus
        // "application/octet-stream" is why the "View document" modal's <iframe> came up blank —
        // the browser treated the response as a download instead of something to render.
        // ?download=1 still gets the attachment behaviour for a real Save-as.
        var download = string.Equals(Request.Query["download"], "1", StringComparison.Ordinal);
        var contentType = MediaTypeForFile(fileName);
        return download
            ? PhysicalFile(Path.GetFullPath(path), contentType, fileName)
            : PhysicalFile(Path.GetFullPath(path), contentType);
    }

    // POST /api/documents/123/read-region { field, page, box: [ymin,xmin,ymax,xmax] } → { value }.
    // A frame moved on "View document": the value is read again from inside it (one small Gemini
    // request) and returned; the screen puts it in the field, and Save keeps it (AP, 2026-11-18).
    [HttpPost("api/documents/{docId:int}/read-region")]
    public async Task<IActionResult> ReadRegion(int docId, [FromBody] Dictionary<string, object?> body)
    {
        var field = body.GetStr("field").Trim();
        var page = 0;
        // The body arrives as JSON elements: "box" is a JsonElement array, not a .NET list (casting
        // it to IEnumerable gave nothing and every request answered "field and box are required").
        static int Num(object? v) => v switch
        {
            System.Text.Json.JsonElement { ValueKind: System.Text.Json.JsonValueKind.Number } je => (int)Math.Round(je.GetDouble()),
            System.Text.Json.JsonElement je when double.TryParse(je.ToString(), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var d1) => (int)Math.Round(d1),
            null => -1,
            _ => double.TryParse(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var d2) ? (int)Math.Round(d2) : -1,
        };
        var rawBox = body.Get("box");
        var box = rawBox switch
        {
            System.Text.Json.JsonElement { ValueKind: System.Text.Json.JsonValueKind.Array } arr => arr.EnumerateArray().Select(e => Num(e)).ToArray(),
            System.Collections.IEnumerable list and not string => list.Cast<object?>().Select(Num).ToArray(),
            _ => [],
        };
        if (!int.TryParse(body.GetStr("page"), out page))
            page = Num(body.Get("page"));
        if (page < 1) throw new HttpApiException(400, "page is required");
        if (field.Length == 0 || box.Length != 4 || box.Any(v => v < 0)) throw new HttpApiException(400, "field and box are required");
        var path = await LocalFileOf(docId);
        var jpeg = MgtOcr.Ocr.PdfRasterizer.RenderRegionToJpeg(path, page - 1, box)
            ?? throw new HttpApiException(400, "The frame is outside the page or too small");
        const string module = "AP";
        var job = await jobLog.StartAsync(await jobLog.NextJobNumberAsync(), "OCR_REGION", docId: docId, module: module,
            provider: "gemini", fileName: field, performedBy: await ActorAsync());
        var (value, error, tin, tout) = await MgtOcr.Ocr.Providers.GeminiOcr.ReadRegionAsync(jpeg, field, config);
        await jobLog.FinishAsync(job, error == null ? "SUCCESS" : "FAILED", message: error, tokensIn: tin, tokensOut: tout, provider: "gemini");
        if (error != null) throw new HttpApiException(502, "อ่านค่าจากกรอบไม่ได้: " + error);
        return Ok(new { value = value ?? "" });
    }

    // GET /api/sap/po/2130000720/goods-receipts → the PO's goods receipts from SAP
    // (API_MATERIAL_DOCUMENT_SRV), one entry per material document, newest first, so the PO Reference
    // tab can fill Goods Receipt (Material Doc.) / Fiscal Year instead of asking for them by hand
    // (AP, 2026-11-18). A receipt cancelled by a 102 is returned with reversed = true.
    [HttpGet("api/sap/po/{po}/goods-receipts")]
    public async Task<IActionResult> PoGoodsReceipts(string po, [FromQuery] bool miroGoods = false)
    {
        po = (po ?? "").Trim();
        if (po.Length == 0) throw new HttpApiException(400, "PO is required");
        if (string.IsNullOrWhiteSpace(config.SapMaterialDocumentBaseUrl))
            return Ok(new { configured = false, receipts = Array.Empty<object>() });
        List<System.Text.Json.JsonElement> rows;
        try { rows = await sapPo.GoodsReceiptItemsAsync(po, includePostingDate: miroGoods); }
        catch (Exception ex) { throw new HttpApiException(502, $"อ่าน Goods Receipt ของ PO {po} จาก SAP ไม่ได้: {ex.Message}"); }

        static double N(System.Text.Json.JsonElement e, string n) =>
            double.TryParse(ReceiptValue(e, n), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : 0;

        var receipts = rows.Where(g => miroGoods ? IsMiroGoodsReceipt(g) : !IsReceiptReversal(g))
            .GroupBy(g => (Doc: ReceiptValue(g, "MaterialDocument"), Year: ReceiptValue(g, "MaterialDocumentYear")))
            .Where(g => g.Key.Doc.Length > 0)
            .Select(g => new
            {
                matDoc = g.Key.Doc,
                year = g.Key.Year,
                postingDate = GoodsReceiptPostingDate(g.First()),
                movementType = ReceiptValue(g.First(), "GoodsMovementType"),
                qty = Math.Round(g.Sum(x => N(x, "QuantityInEntryUnit")), 3),
                unit = ReceiptValue(g.First(), "EntryUnit"),
                poItems = g.Select(x => ReceiptValue(x, "PurchaseOrderItem").TrimStart('0')).Where(x => x.Length > 0).Distinct().ToList(),
                reversed = IsReceiptCancelled(rows, g.Key.Doc, g.Key.Year),
            })
            .OrderByDescending(r => r.year).ThenByDescending(r => r.matDoc)
            .ToList();
        return Ok(new { configured = true, receipts });
    }

    private static string ReceiptValue(JsonElement row, string name) =>
        row.ValueKind == JsonValueKind.Object && row.TryGetProperty(name, out var value) ? value.ToString().Trim() : "";

    private static bool IsReceiptReversal(JsonElement row) =>
        ReceiptValue(row, "DebitCreditCode").Equals("H", StringComparison.OrdinalIgnoreCase)
        || ReceiptValue(row, "GoodsMovementType") is "102" or "122" or "162";

    private static bool IsMiroGoodsReceipt(JsonElement row) =>
        ReceiptValue(row, "GoodsMovementType") == "101" && !IsReceiptReversal(row);

    private static bool IsReceiptCancelled(IEnumerable<JsonElement> rows, string document, string year) =>
        rows.Any(row => (ReceiptValue(row, "MaterialDocument") == document && ReceiptValue(row, "MaterialDocumentYear") == year
                && ReceiptValue(row, "GoodsMovementIsCancelled").ToUpperInvariant() is "TRUE" or "X")
            || (IsReceiptReversal(row) && ReceiptValue(row, "ReversedMaterialDocument") == document
                && ReceiptValue(row, "ReversedMaterialDocumentYear") == year));

    private static string GoodsReceiptPostingDate(JsonElement row)
    {
        var raw = row.TryGetProperty("to_MaterialDocumentHeader", out var header) ? ReceiptValue(header, "PostingDate") : "";
        if (raw.Length == 0) raw = ReceiptValue(row, "PostingDate");
        var culture = System.Globalization.CultureInfo.InvariantCulture;
        var match = System.Text.RegularExpressions.Regex.Match(raw, @"^/Date\((-?\d+)(?:[+-]\d{4})?\)/$");
        if (match.Success && long.TryParse(match.Groups[1].Value, out var ms)
            && ms is >= -62135596800000L and <= 253402300799999L)
            return DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime.ToString("yyyy-MM-dd", culture);
        return raw.Length >= 10 && DateOnly.TryParseExact(raw[..10], "yyyy-MM-dd", culture,
            System.Globalization.DateTimeStyles.None, out var date) ? date.ToString("yyyy-MM-dd", culture) : "";
    }

    private static bool UsesMiroGoodsPostingDate(Dictionary<string, object?> doc) =>
        doc.GetStr("module") == "AP"
        && Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc)
        && (doc.Get("header") as Dictionary<string, object?>).GetStr("refDocType").Trim() is not ("2" or "3");

    // GET /api/documents/123/pages → { count, isPdf }. The "View document" frames are drawn over
    // page pictures, not over the browser's PDF viewer, so the screen needs to know how many there are.
    [HttpGet("api/documents/{docId:int}/pages")]
    public async Task<IActionResult> DocumentPages(int docId)
    {
        var path = await LocalFileOf(docId);
        var isPdf = path.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase);
        return Ok(new { count = isPdf ? MgtOcr.Ocr.PdfRasterizer.PageCount(path) : 1, isPdf });
    }

    // GET /api/documents/123/page/4 → that page of the original file as a JPEG (1-based). Rendered on
    // request at 110 dpi: enough to read on screen, small enough to load page by page.
    [HttpGet("api/documents/{docId:int}/page/{page:int}")]
    public async Task<IActionResult> DocumentPage(int docId, int page)
    {
        var path = await LocalFileOf(docId);
        if (!path.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
            return PhysicalFile(Path.GetFullPath(path), MediaTypeForFile(path));
        var bytes = MgtOcr.Ocr.PdfRasterizer.RenderPageToJpeg(path, page - 1, 110, 80)
            ?? throw new HttpApiException(404, $"Page {page} could not be rendered");
        return File(bytes, "image/jpeg");
    }

    private async Task<string> LocalFileOf(int docId)
    {
        var docT = DocumentTables.ForId(docId).Doc;
        dynamic? d = await GetDbInstance().QueryOneAsync($"SELECT StoredPath FROM {docT} WHERE DocId=@docId", new { docId });
        string? path = d?.StoredPath;
        if (string.IsNullOrEmpty(path) || !System.IO.File.Exists(path))
            throw new HttpApiException(404, "The original file is not on this server (archived) — page pictures are not available");
        return path;
    }

    // Media type from the file's extension. Only the types this app actually stores are listed;
    // anything else falls back to octet-stream, which the browser offers as a download.
    private static string MediaTypeForFile(string fileName) =>
        (Path.GetExtension(fileName ?? "") ?? "").ToLowerInvariant() switch
        {
            ".pdf" => "application/pdf",
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".bmp" => "image/bmp",
            ".tif" or ".tiff" => "image/tiff",
            ".txt" => "text/plain",
            _ => "application/octet-stream",
        };

    // GET /api/documents/123/export/input-vat
    // The Input VAT workbook Finance uploads into SAP — one row per tax invoice found in the
    // bundle, laid out like 2000_Input Vat Template 1.xlsx. Reads what is on screen in the Tax tab,
    // so whatever the person corrected there is what comes out.
    [HttpGet("api/documents/{docId:int}/export/input-vat")]
    public async Task<IActionResult> ExportInputVat(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "The input-VAT file is only produced for supplier invoices");

        var header = (Dictionary<string, object?>)doc["header"]!;
        // Supplier invoices used to be GLC's alone, and the company code was pinned to GLC here.
        // MGT files them now too, so it comes from the document's own SalesOrg; a document with no
        // company stamped on it (anything imported before that column existed) still falls back to
        // GLC, which is what every one of those rows actually was.
        var company = await ExportCompanyAsync(docId);
        var bytes = Export.InputVatExcel.Build(
            doc,
            companyName: config.ExportCompanyName,
            companyCode: company?.CompanyCode ?? "2000",
            accounts: new Export.InputVatExcel.Accounts(config.InputVatLine1Account, config.InputVatLine2Account));

        await repo.LogAuditAsync(docId, module, "EXPORT", await ActorAsync(),
            detail: "Exported the input-VAT file", fileName: doc.GetStr("fileName"));

        var invoiceNo = new string(header.GetStr("invoiceNo").Where(char.IsLetterOrDigit).ToArray());
        var name = $"InputVat_{docId}{(invoiceNo.Length > 0 ? "_" + invoiceNo : "")}.xlsx";
        return File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name);
    }

    // GET /api/documents/123/export/journal-voucher
    // The Journal Voucher workbook (Control Sheet + one voucher sheet), built from the G/L Account
    // Items table on screen. The running number starts at Export:JournalVoucher:StartRunning and
    // is offset by the document id so two documents never collide; Finance renumbers when they
    // merge files, which is why it is a plain configurable base rather than a stored counter.
    [HttpGet("api/documents/{docId:int}/export/journal-voucher")]
    public async Task<IActionResult> ExportJournalVoucher(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "The journal-voucher file is only produced for supplier invoices");

        var company = await ExportCompanyAsync(docId);
        var bytes = Export.JournalVoucherExcel.Build(
            doc,
            companyName: config.ExportCompanyName,
            companyCode: company?.CompanyCode ?? "2000",
            runningNumber: config.JournalVoucherStartRunning + docId);

        await repo.LogAuditAsync(docId, module, "EXPORT", await ActorAsync(),
            detail: "Exported the journal-voucher file", fileName: doc.GetStr("fileName"));

        return File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            $"JournalVoucher_{docId}.xlsx");
    }

    // GET /api/documents/123/export/journal-entry
    // The second half of the process: once the supplier's tax invoice has arrived, the VAT this
    // document parked in deferred input tax moves to the claimable account. SAP takes that as a
    // general journal entry, in the "Upload General Journal Entry" workbook — one file per
    // document, two lines per tax invoice.
    [HttpGet("api/documents/{docId:int}/export/journal-entry")]
    public async Task<IActionResult> ExportJournalEntry(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "The journal-entry file is only produced for supplier invoices");

        var company = await ExportCompanyAsync(docId);
        if (Export.SupplierInvoicePayload.UsesVxForDeliveryCosts(doc, (company?.CompanyCode ?? "").Trim()))
            return BadRequest(new { detail = Export.SupplierInvoicePayload.VxDeferredVatMessage });
        await ApplyShortNamesAsync(doc);
        var bytes = Export.JournalEntryAccruedExcel.Build(
            doc,
            companyCode: company?.CompanyCode ?? "2000",
            // The reversal is posted on the day it is made, not on the invoice's own date: the tax
            // invoice arrived in this period, which is the whole point of the entry.
            postingDate: DateTime.Today);
        // "Nothing to reverse" is an ordinary answer, not a fault: returned rather than thrown, so
        // it does not stop the debugger on every click during testing.
        if (bytes is null)
            return BadRequest(new
            {
                detail = "This document has no deferred input tax to reverse — the journal entry is only "
                    + "produced when the Tax tab holds a row marked Deferred (Input Tax Type = Deferred, "
                    + "or a tax code starting with D)",
            });

        await repo.LogAuditAsync(docId, module, "EXPORT", await ActorAsync(),
            detail: "Exported the journal-entry file (deferred VAT reversal)", fileName: doc.GetStr("fileName"));

        return File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            $"JournalEntry_{docId}.xlsx");
    }

    // GET /api/documents/123/export/sap-import
    // The workbook the SAP Fiori app "Import Supplier Invoices" takes. Same data the direct post
    // would send, but as a file, so Finance can read it before anything reaches SAP — the two
    // routes the user asked for (review-by-Excel, or post straight through the API).
    [HttpGet("api/documents/{docId:int}/export/sap-import")]
    public async Task<IActionResult> ExportSapImport(int docId, [FromQuery] string? vendor = null)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        if (module is not ("AP" or "II"))
            throw new HttpApiException(400, "The SAP import file is only produced for supplier invoices");

        var company = await ExportCompanyAsync(docId);
        await ApplyShortNamesAsync(doc);
        var bytes = Export.SapImportSupplierInvoiceExcel.Build(
            doc,
            // A bundle can carry costs from several suppliers, and one SAP supplier invoice takes
            // exactly one; the export splits them and numbers the invoices inside the file itself.
            companyCode: company?.CompanyCode ?? "2000",
            // The document says payment terms in words ("30 days"); SAP wants the key (5004). The
            // company's own list is the only place that mapping exists.
            paymentTerms: await PaymentTermsMasterAsync(),
            // Supplier code -> name, so each invoice in the file carries the name of ITS own
            // supplier in the item text (the customs rows are not the shipping agent's).
            vendorNames: await VendorNamesAsync(),
            // The screen's "Vendor in this document" selection. Left null the file holds every
            // supplier in the bundle, numbered as separate invoices inside it — which is what
            // came back when the dropdown was still frontend-only and never reached here.
            vendorFilter: vendor);

        await repo.LogAuditAsync(docId, module, "EXPORT", await ActorAsync(),
            detail: string.IsNullOrWhiteSpace(vendor)
                ? "Exported the SAP import file"
                : $"Exported the SAP import file for vendor {vendor.Trim()}",
            fileName: doc.GetStr("fileName"));

        return File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            string.IsNullOrWhiteSpace(vendor)
                ? $"SapImportSupplierInvoice_{docId}.xlsx"
                : $"SapImportSupplierInvoice_{docId}_{vendor.Trim()}.xlsx");
    }

    /// <summary>The Excel exports have no mapping run behind them, so the abbreviations
    /// (ocr.Vendor.ShortName) are put on the header here, by the document's own supplier code.</summary>
    private async Task ApplyShortNamesAsync(Dictionary<string, object?> doc)
    {
        try
        {
            if (doc.Get("header") is not Dictionary<string, object?> header) return;
            var all = await masters.LoadAllAsync();
            if (!all.TryGetValue("vendors", out var rows)) return;
            var vendors = MgtOcr.Core.DynamicRow.ToDictList(rows);
            var code = doc.GetStr("partnerCode").Trim() is { Length: > 0 } pc ? pc : header.GetStr("vendorCode").Trim();
            var main = vendors.FirstOrDefault(v =>
                string.Equals(v.GetStr("VendorCode").Trim(), code, StringComparison.OrdinalIgnoreCase)
                || string.Equals(v.GetStr("SapVendorCode").Trim(), code, StringComparison.OrdinalIgnoreCase));
            Export.SupplierShortNames.Apply(header, vendors, main);
            Export.SupplierShortNames.RewriteGeneratedTexts(header);
        }
        catch { /* the file is still worth producing with the first-word fallback */ }
    }

    /// <summary>Supplier code -> supplier name, both the internal code and the SAP one, so a row
    /// resolves whichever of the two the read put on it.</summary>
    private async Task<Dictionary<string, string>> VendorNamesAsync()
    {
        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var all = await masters.LoadAllAsync();
            if (!all.TryGetValue("vendors", out var vendors)) return names;
            foreach (var v in MgtOcr.Core.DynamicRow.ToDictList(vendors))
            {
                var name = v.GetStr("VendorName").Trim();
                if (name.Length == 0) continue;
                foreach (var key in new[] { v.GetStr("VendorCode").Trim(), v.GetStr("SapVendorCode").Trim() })
                    if (key.Length > 0) names[key] = name;
            }
        }
        catch { /* the file is still worth producing without the names */ }
        return names;
    }

    // The payment-terms code/text list from dbo.SysDataMapping, in the shape the export wants.
    // Absent table or empty list is fine: nothing resolves, and the column is simply left blank.
    private async Task<Export.SapImportSupplierInvoiceExcel.PaymentTerms> PaymentTermsMasterAsync()
    {
        var all = await masters.LoadAllAsync();
        var rows = new List<(string, string)>();
        if (all.TryGetValue("paymentterms", out var list) && list is System.Collections.IEnumerable items)
        {
            foreach (var item in items)
            {
                if (item is null) continue;
                var d = DynamicRow.ToDict(item);
                var code = d.GetStr("Code");
                if (code.Length > 0) rows.Add((code, d.GetStr("Text")));
            }
        }
        return new Export.SapImportSupplierInvoiceExcel.PaymentTerms(rows);
    }

    [HttpPost("api/documents/{docId:int}/map")]
    public async Task<IActionResult> MapDocument(int docId, [FromBody] Dictionary<string, object?>? rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody ?? new());
        var doc = await repo.GetDocumentAsync(docId);
        var manual = body.Get("manual") as Dictionary<string, object?> ?? new();
        var newHeader = body.Get("header") as Dictionary<string, object?>;
        var newLines = body.Get("lines") as List<object?>;
        var oldHeader = (Dictionary<string, object?>)doc["header"]!;
        var oldLines = (List<Dictionary<string, object?>>)doc["lines"]!;
        var edited = manual.Count > 0 ||
            (newHeader != null && !DictEquals(newHeader, oldHeader)) ||
            (newLines != null && !ListEquals(newLines, oldLines));

        var module = doc.GetStr("module");
        var docT = DocumentTables.For(module).Doc; var lineT = DocumentTables.For(module).Line;

        // A posted (or split-parent) document is read-only: mapping may still run so the page can
        // show the result, but nothing is written back - otherwise reopening it after posting would
        // silently replace the customer / ship-to / materials that were actually sent.
        var locked = doc.GetStr("status") is "POSTED" or "SPLIT" or "PARTIAL" or "POSTING";

        // Keep the customer / ship-to saved on the document (the person's earlier pick) unless this
        // call picks a new one or the header text itself was edited. Without this, a reload re-ran
        // the automatic match and, when two customer codes share one Tax ID, jumped back to the
        // first code.
        // The per-SO-Group ship-to picks (header.soGroupShipTos) and the GLC VAT mode
        // (header.vatMode) are not document text: choosing one must not count as "the header was
        // edited", or the saved customer / ship-to would be dropped and re-matched automatically.
        var headerEdited = newHeader != null && !DictEquals(WithoutGroupShipTos(newHeader), WithoutGroupShipTos(oldHeader));
        if (module == "SO" && (locked || !headerEdited))
        {
            if (manual.Get("header") is not Dictionary<string, object?> mh) { mh = new(); manual["header"] = mh; }
            if (string.IsNullOrEmpty(mh.Get("customer")?.ToString()) && doc.GetStr("partnerCode") is { Length: > 0 } savedP)
                mh["savedCustomer"] = savedP;
            if (string.IsNullOrEmpty(mh.Get("shipTo")?.ToString()) && doc.GetStr("shipToCode") is { Length: > 0 } savedS)
                mh["savedShipTo"] = savedS;
        }

        var header = oldHeader; var lines = oldLines;
        if (locked) { newHeader = null; newLines = null; }
        if (newHeader != null) { await repo.UpdateHeaderAsync(docId, module, newHeader); header = newHeader; }
        if (newLines != null)
        {
            await repo.SaveLinesAsync(module, docId, newLines.OfType<Dictionary<string, object?>>().ToList());
            lines = (List<Dictionary<string, object?>>)(await repo.GetDocumentAsync(docId))["lines"]!;
        }

        if (module == "SO" && !locked)
        {
            header["salesOrg"] = await SalesOrgAsync(header, docId);
            await repo.UpdateHeaderAsync(docId, module, header);
        }

        // Keep each line's earlier material pick (12 Oct 2026). The page starts every visit with no
        // manual picks, so a reload re-ran the automatic match and silently replaced a material the
        // person had corrected. A line whose stored result was a manual pick ("manual") and whose own
        // text (code / description) is unchanged passes that pick on as "saved:{itemNo}"; the engine
        // keeps it unless the person picks again (see MappingEngine.RunMapping).
        if (module == "SO")
        {
            if (manual.Get("lines") is not Dictionary<string, object?> ml) { ml = new(); manual["lines"] = ml; }
            var oldByItem = oldLines
                .GroupBy(l => l.Get("itemNo")?.ToString() ?? "")
                .ToDictionary(g => g.Key, g => g.First());
            foreach (var l in lines)
            {
                var itemNo = l.Get("itemNo")?.ToString() ?? "";
                if (itemNo.Length == 0 || !oldByItem.TryGetValue(itemNo, out var old)) continue;
                if (old.GetStr("mapStatus") != "manual" || old.GetStr("materialCode").Length == 0) continue;
                if (old.GetStr("extCode") != l.GetStr("extCode") || old.GetStr("desc") != l.GetStr("desc")) continue;
                ml["saved:" + itemNo] = old.GetStr("materialCode");
            }
        }
        var companyCode = module == "SO" ? CompanyCodeForSalesOrg(header.GetStr("salesOrg")) : null;
        var masterData = await masters.LoadForMappingAsync(module, companyCode);
        var res = MappingEngine.RunMapping(module, header, lines, masterData, manual, companyCode,
            module == "SO" && IsGlcSalesOrg(header.GetStr("salesOrg")),
            doc.GetStr("apDocCategory"));
        var resLines = (List<Dictionary<string, object?>>)res["lines"]!;
        var resHeader = (Dictionary<string, object?>)res["header"]!;

        // What the document does not print, the matched master supplies. A shipping bundle is
        // headed by the FORM SHIPPING EXPENSE sheet, an internal cost summary that carries no tax
        // id and no branch, so those fields came back empty and the person had to type in what
        // the system already knows — the vendor has just been matched, and its master row holds
        // the number Finance registered. Only empty fields are filled, so anything actually read
        // off the document always wins, and nothing is invented: a field with no master value
        // stays empty.
        if (!locked && module is "AP" or "II"
            && resHeader.Get("vendor") is Dictionary<string, object?> venRes
            && venRes.GetStr("status") is "ok" or "manual"
            && masterData.Vendors.FirstOrDefault(x => x.GetStr("VendorCode") == venRes.GetStr("code")) is { } venMaster)
        {
            var filled = new List<string>();
            void FillFromMaster(string headerField, string masterField)
            {
                if (header.GetStr(headerField).Trim().Length > 0) return;
                var value = venMaster.GetStr(masterField).Trim();
                if (value.Length == 0) return;
                header[headerField] = value;
                filled.Add(headerField);
            }
            FillFromMaster("vendorTaxId", "TaxId");
            FillFromMaster("branch", "Branch");
            FillFromMaster("paymentTerms", "PaymentTerms");
            if (filled.Count > 0) await repo.UpdateHeaderAsync(docId, module, header);
        }

        if (locked)
        {
            res["document"] = doc;
            return Ok(res);
        }

        await using (var conn = await GetDbAsync())
        await using (var tx = await conn.BeginTransactionAsync())
        {
            for (var i = 0; i < lines.Count; i++)
            {
                var r = resLines[i];
                var u = r.Get("uom") as Dictionary<string, object?> ?? new();
                var uStatus = u.GetStr("status");
                await conn.ExecuteAsync($"""
                    UPDATE {lineT} SET MaterialCode=@materialCode, MapStatus=@status, MapMethod=@method,
                        SapQty=@sapQty, SapUom=@sapUom, UomFactor=@uomFactor, SapMaterialCode=@sapMaterialCode, SapUomIso=@sapUomIso
                    WHERE DocId=@docId AND ItemNo=@itemNo
                    """, new
                {
                    materialCode = r.GetStr("code") is { Length: > 0 } c ? c : null, status = r.Get("status"),
                    // MapMethod is nvarchar(100): cut a long explanation instead of failing the whole save.
                    method = r.GetStr("method") is { Length: > 100 } longMethod ? longMethod[..100] : r.Get("method"),
                    sapQty = uStatus is "ok" or "convert" ? u.Get("sapQty") : null, sapUom = u.GetStr("sapUom") is { Length: > 0 } su ? su : null,
                    uomFactor = uStatus is "ok" or "convert" ? u.Get("factor") : null,
                    sapMaterialCode = r.GetStr("sapCode") is { Length: > 0 } sc ? sc : null, sapUomIso = u.GetStr("iso") is { Length: > 0 } iso ? iso : null,
                    docId, itemNo = lines[i].Get("itemNo"),
                }, tx);
            }
            var partnerRow = (resHeader.Get("customer") ?? resHeader.Get("vendor")) as Dictionary<string, object?>;
            var shipToRow = resHeader.Get("shipTo") as Dictionary<string, object?>;
            var partner = partnerRow.GetStr("code") is { Length: > 0 } pc ? pc : null;
            var shipTo = shipToRow.GetStr("code") is { Length: > 0 } stc ? stc : null;
            var sapPartner = partnerRow.GetStr("sapCode") is { Length: > 0 } spc ? spc : null;
            var sapShipTo = shipToRow.GetStr("sapCode") is { Length: > 0 } sstc ? sstc : null;
            var pass = res.Get("pass") is true;
            await conn.ExecuteAsync($"""
                UPDATE {docT} SET SapPartnerCode=@sapPartner, SapShipToCode=@sapShipTo,
                    PartnerCode=@partner, ShipToCode=@shipTo, MapStatus=@mapStatus, MapMessage=@mapMessage,
                    Status=CASE WHEN Status='POSTED' THEN 'POSTED' WHEN Status='SPLIT' THEN 'SPLIT' WHEN @pass=1 THEN 'MAPPED' ELSE 'INCOMPLETE' END,
                    UpdatedAt=SYSDATETIME() WHERE DocId=@docId
                """, new
            {
                sapPartner, sapShipTo, partner, shipTo, mapStatus = pass ? "PASS" : "FAIL",
                mapMessage = JsonSerializer.Serialize(new { errors = res["errors"], warns = res["warns"] }, PyJson.Options),
                pass = pass ? 1 : 0, docId,
            }, tx);
            await tx.CommitAsync();
        }

        if (res.Get("pass") is true) await repo.SaveVendorMemoryAsync(module, header);
        if (edited) await repo.LogAuditAsync(docId, module, "UPDATE", await ActorAsync(),
            detail: "Edited document data / Mapping", fileName: doc.GetStr("fileName"));
        res["document"] = await repo.GetDocumentAsync(docId);
        return Ok(res);
    }

    [HttpPost("api/documents/{docId:int}/learn")]
    public async Task<IActionResult> LearnMapping(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var doc = await repo.GetDocumentAsync(docId);
        var partner = body.GetStr("partnerCode") is { Length: > 0 } p ? p : doc.GetStr("partnerCode");
        var extCode = body.Get("extCode"); var extDesc = body.Get("extDesc"); var mat = body.GetStr("materialCode");
        if (string.IsNullOrEmpty(partner) || mat.Length == 0) throw new HttpApiException(400, "Partner and Material are required");
        await using var conn = await GetDbAsync();
        if (doc.GetStr("module") == "SO")
        {
            // Learn only for this document's own customer -- the code comes from the request body.
            if (doc.GetStr("partnerCode") is { Length: > 0 } docPartner && docPartner != partner)
                throw new HttpApiException(400, "The customer doesn't match this document's customer — run Data Mapping again first");
            var salesOrg = CompanyCodeForSalesOrg(await SalesOrgAsync((Dictionary<string, object?>)doc["header"]!, docId));
            var code = (extCode?.ToString() ?? "").Trim();
            var name = (extDesc?.ToString() ?? "").Trim();
            if (code.Length == 0 && name.Length == 0)
                throw new HttpApiException(400, "This line has neither a customer item code nor a description to remember");
            // A PO without customer item codes is remembered by its DESCRIPTION. Keying it on the
            // empty code made every such learn overwrite the same row, so the customer kept only the
            // last item learned. The stored name is kept when this line has none.
            await conn.ExecuteAsync("""
                IF EXISTS(SELECT 1 FROM ocr.CustomerMaterial WHERE SalesOrg=@salesOrg AND CustomerCode=@partner
                          AND ((@code<>'' AND MaterialCodeCode=@code)
                            OR (@code='' AND ISNULL(MaterialCodeCode,'')='' AND MaterialCodeName=@name)))
                  UPDATE ocr.CustomerMaterial SET MaterialCodeName=COALESCE(NULLIF(@name,''), MaterialCodeName),
                         MaterialCodeSAP=@mat, Isactive=1, UpdatedAt=SYSDATETIME()
                  WHERE SalesOrg=@salesOrg AND CustomerCode=@partner
                    AND ((@code<>'' AND MaterialCodeCode=@code)
                      OR (@code='' AND ISNULL(MaterialCodeCode,'')='' AND MaterialCodeName=@name))
                ELSE
                  INSERT ocr.CustomerMaterial(SalesOrg,CustomerCode,MaterialCodeCode,MaterialCodeName,MaterialCodeSAP,Isactive)
                  VALUES(@salesOrg,@partner,@code,NULLIF(@name,''),@mat,1)
                """, new { salesOrg, partner, code, name, mat });
        }
        else
            await conn.ExecuteAsync("""
                IF NOT EXISTS(SELECT 1 FROM ocr.VendorMaterial WHERE VendorCode=@partner AND ExtCode=@extCode)
                  INSERT ocr.VendorMaterial(VendorCode,ExtCode,ExtDesc,MaterialCode) VALUES(@partner,@extCode,@extDesc,@mat)
                """, new { partner, extCode, extDesc, mat });
        return Ok(new { ok = true });
    }

    [HttpPost("api/documents/{docId:int}/split")]
    public async Task<IActionResult> SplitDocument(int docId, [FromBody] Dictionary<string, object?> rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody);
        var (source, created) = await SplitCoreAsync(docId, body.GetStr("mode") == "vendor",
            body.Get("assign") as Dictionary<string, object?> ?? new(), await ActorAsync());
        return Ok(new { source, created });
    }

    // Shared by the endpoint and by Upload's automatic vendor split.
    private async Task<(Dictionary<string, object?> Source, List<Dictionary<string, object?>> Created)> SplitCoreAsync(
        int docId, bool byVendor, Dictionary<string, object?> assign, string user)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var module = doc.GetStr("module");
        // "vendor" mode splits a shipping bundle by the FORM's VENDOR column — one MIRO / FB60
        // document per vendor code, since SAP posts one document to one vendor. The manual
        // group-assignment mode stays Sales-Order-only.
        if (byVendor)
        {
            if (module is not ("AP" or "II"))
                throw new HttpApiException(400, "Splitting by vendor is only available for Supplier Invoice / Incoming Invoice documents");
        }
        else
        {
            // Sales Orders are no longer split into child documents (12 Oct 2026): the CS sets an
            // "SO Group" per line instead, and Send creates one Sales Order per SO Group + delivery
            // date from this same document (SoDeliveryGroups) -- one way to cut an order, so a line
            // can never end up in two Sales Orders.
            throw new HttpApiException(400, module == "SO"
                ? "Splitting a Sales Order into separate documents is no longer used — set the SO Group on each line instead; Send creates one Sales Order per SO Group and delivery date"
                : "Split is only available for Sales Order documents");
        }
        if (doc.GetStr("status") is "POSTED" or "SPLIT" or "PARTIAL") throw new HttpApiException(400, "This document has been posted (fully or partly) or already split");
        if (doc.Get("sourceDocId") != null) throw new HttpApiException(400, "A document split from another cannot be split again");

        var lines = (List<Dictionary<string, object?>>)doc["lines"]!;
        var groups = new SortedDictionary<int, List<Dictionary<string, object?>>>();
        var groupVendor = new Dictionary<int, string>();
        if (byVendor)
        {
            // Tax rows (WHT / VAT) belong to the document's own vendor, which is the one carrying
            // the largest cost total — the shipping agent that re-bills everything else — unless
            // the row names a vendor itself: the import VAT on a customs receipt is paid to the
            // Customs Department and has to be posted on that vendor's own document.
            static string VendorOf(Dictionary<string, object?> l) =>
                ((l.Get("extra") as Dictionary<string, object?>)?.GetStr("vendorCode") ?? "").Trim();
            static bool IsTaxRow(Dictionary<string, object?> l) =>
                l.GetStr("extCode") is "WHT" or "VAT";

            var byCode = lines.Where(l => !IsTaxRow(l) && VendorOf(l).Length > 0)
                              .GroupBy(VendorOf)
                              .OrderByDescending(g => g.Sum(l => Num(l.Get("amount"))))
                              .ToList();
            if (byCode.Count < 2) throw new HttpApiException(400, "This document's lines carry fewer than 2 vendor codes, so there is nothing to split");
            var mainVendor = byCode[0].Key;
            var vendorsWithCosts = byCode.Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
            var gNo = 0;
            foreach (var g in byCode.OrderBy(g => g.Key, StringComparer.Ordinal))
            {
                gNo++;
                groupVendor[gNo] = g.Key;
                var list = g.ToList();
                // A tax row follows its own vendor code when that vendor is one of the groups;
                // a row with no code, or with one that has no costs of its own to be posted
                // against, stays with the main vendor.
                list.AddRange(lines.Where(IsTaxRow).Where(l =>
                {
                    var v = VendorOf(l);
                    return v.Length > 0 && vendorsWithCosts.Contains(v) ? v == g.Key : g.Key == mainVendor;
                }));
                groups[gNo] = list;
            }
            var orphans = lines.Where(l => !IsTaxRow(l) && VendorOf(l).Length == 0).ToList();
            if (orphans.Count > 0)
            {
                var mainNo = groupVendor.First(kv => kv.Value == mainVendor).Key;
                groups[mainNo].AddRange(orphans); // no vendor code read — keep them with the main vendor
            }
        }
        else
        {
            foreach (var l in lines)
            {
                var itemNo = l.Get("itemNo")?.ToString() ?? "";
                var g = (int)Num(assign.Get(itemNo));
                if (g <= 0) continue;
                if (!groups.TryGetValue(g, out var list)) groups[g] = list = [];
                list.Add(l);
            }
            if (groups.Count < 2) throw new HttpApiException(400, "At least 2 groups are required to split");
        }

        var docT = DocumentTables.For(module).Doc;
        dynamic? src = await GetDbInstance().QueryOneAsync($"SELECT StoredPath, FileSize, RawText FROM {docT} WHERE DocId=@docId", new { docId });
        var header = (Dictionary<string, object?>)doc["header"]!;
        var created = new List<Dictionary<string, object?>>();
        foreach (var (gNo, gLines) in groups)
        {
            var gHeader = new Dictionary<string, object?>(header);
            var costTotal = gLines.Where(l => l.GetStr("extCode") is not ("WHT" or "VAT")).Sum(l => Num(l.Get("amount")));
            var gVat = gLines.Where(l => l.GetStr("extCode") == "VAT").Sum(l => Num(l.Get("amount")));
            var gWht = gLines.Where(l => l.GetStr("extCode") == "WHT").Sum(l => Num(l.Get("amount")));
            if (byVendor)
            {
                gHeader["subTotal"] = costTotal;
                gHeader["vatAmount"] = gVat;
                gHeader["whtAmount"] = gWht;
                gHeader["totalAmount"] = costTotal + gVat;
                gHeader["vendorCode"] = groupVendor.GetValueOrDefault(gNo, "");
                // only the main vendor keeps the tax tabs' seeded rows; the rest start clean
                if (gVat <= 0) gHeader.Remove("taxItems");
                if (gWht <= 0) gHeader.Remove("whtItems");
                gHeader.Remove("glItems");
            }
            else
            {
                var gTotal = gLines.Sum(l => Num(l.Get("amount")));
                gHeader["totalAmount"] = gTotal; gHeader["subTotal"] = gTotal;
                if (gHeader.GetStr("poNo").Length > 0) gHeader["poNo"] = $"{gHeader.GetStr("poNo")}-{gNo}";
                // Requested Delivery Date follows the group's own lines: after "split by delivery
                // date" every line in a child ships on one date, but the child used to keep the
                // PARENT's header date (e.g. 24/07 on the 24/08 child). When the group's lines agree
                // on one date, that date becomes the child's header date; mixed/blank keeps the old one.
                var gDates = gLines
                    .Select(l => (l.Get("extra") as Dictionary<string, object?>).GetStr("deliveryDate").Trim())
                    .Where(x => x.Length > 0).Distinct().ToList();
                if (gDates.Count == 1) gHeader["deliveryDate"] = gDates[0];
            }
            var d = DocumentRepository.Denorm(module, gHeader);
            var newId = await GetDbInstance().InsertReturningIdAsync($"""
                INSERT {docT}(Module,FileName,StoredPath,FileSize,OcrProvider,OcrConfidence,OcrConfidenceNote,Status,
                      DocNo,DocDate,PostingDate,PartnerName,PartnerTaxId,Currency,SubTotal,VatRate,VatAmount,
                      WhtAmount,TotalAmount,HeaderJson,RawText,CreatedBy,SourceDocId)
                VALUES(@module,@fileName,@storedPath,@fileSize,@provider,@confidence,@confidenceNote,'NEW',
                      @docNo,@docDate,@postingDate,@partnerName,@partnerTaxId,@currency,@subTotal,@vatRate,@vatAmount,
                      @whtAmount,@totalAmount,@headerJson,@rawText,@user,@sourceDocId);
                SELECT SCOPE_IDENTITY();
                """, new
            {
                module, fileName = doc.GetStr("fileName"), storedPath = (string?)src?.StoredPath, fileSize = (int?)src?.FileSize,
                provider = doc.Get("provider"), confidence = doc.Get("confidence"), confidenceNote = doc.GetStr("confidenceNote"),
                docNo = d.Get("DocNo"), docDate = d.Get("DocDate"), postingDate = d.Get("PostingDate"),
                partnerName = d.Get("PartnerName"), partnerTaxId = d.Get("PartnerTaxId"), currency = d.Get("Currency"),
                subTotal = d.Get("SubTotal"), vatRate = d.Get("VatRate"), vatAmount = d.Get("VatAmount"),
                whtAmount = d.Get("WhtAmount"), totalAmount = d.Get("TotalAmount"),
                headerJson = JsonSerializer.Serialize(gHeader, PyJson.Options), rawText = (string?)src?.RawText, user, sourceDocId = docId,
            });
            await repo.SaveLinesAsync(module, newId, gLines.Select(l => new Dictionary<string, object?>
            {
                ["extCode"] = l.Get("extCode"), ["desc"] = l.Get("desc"), ["qty"] = l.Get("qty"), ["uom"] = l.Get("uom"),
                ["price"] = l.Get("price"), ["amount"] = l.Get("amount"), ["materialCode"] = l.Get("materialCode"), ["extra"] = l.Get("extra"),
            }).ToList());
            await repo.LogAuditAsync(newId, module, "CREATE", user, detail: $"Split from document #{docId}", docNo: d.GetStr("DocNo"), fileName: doc.GetStr("fileName"));
            created.Add(await repo.GetDocumentAsync(newId));
        }

        await using (var conn = await GetDbAsync())
            await conn.ExecuteAsync($"UPDATE {docT} SET Status='SPLIT', UpdatedAt=SYSDATETIME() WHERE DocId=@docId", new { docId });
        await repo.LogAuditAsync(docId, module, "UPDATE", user,
            detail: $"Split into {groups.Count} document(s){(byVendor ? " by vendor" : "")}: {string.Join(", ", created.Select(c => c["docId"]))}", fileName: doc.GetStr("fileName"));
        return (await repo.GetDocumentAsync(docId), created);
    }

    /// <param name="forPost">True only on the route that actually creates the document in SAP.
    /// A purchase-order lookup that fails then stops the post; on the preview route it does not,
    /// so the screen can still show what would be sent (and say which items are unmatched) while
    /// the gateway authorization for API_PURCHASEORDER_PROCESS_SRV is still missing.</param>
    private async Task<(List<Dictionary<string, object?>> Payloads, Dictionary<string, object?> Res)> PayloadForAsync(Dictionary<string, object?> doc, Dictionary<string, object?>? manual = null, bool forPost = false)
    {
        var module = doc.GetStr("module");
        var header = (Dictionary<string, object?>)doc["header"]!;
        // Every tax invoice needs its issuer's Tax ID before anything goes to SAP (Accounting,
        // 2026-11-12). The preview still opens so the person can see what is missing.
        if (forPost && !Export.GoodsInvoiceTax.Applies(doc) && module is "AP" or "II"
            && Export.DeferredVatReversal.MissingTaxIds(doc) is { Count: > 0 } noTaxId)
            throw new HttpApiException(400, Export.DeferredVatReversal.MissingTaxIdMessage(noTaxId));
        var companyCode = module == "SO"
            ? CompanyCodeForSalesOrg(await SalesOrgAsync(header, DocIdOf(doc)))
            : null;
        var masterData = await masters.LoadForMappingAsync(module, companyCode);
        var lines = (List<Dictionary<string, object?>>)doc["lines"]!;
        if (module == "SO")
        {
            header["salesOrg"] = await SalesOrgAsync(header, DocIdOf(doc));
            masterData = MasterSchema.ForSalesOrg(masterData, CompanyCodeForSalesOrg(header.GetStr("salesOrg")));
        }
        var res = MappingEngine.RunMapping(module, header, lines, masterData, manual ?? StoredManual(doc), companyCode,
            module == "SO" && IsGlcSalesOrg(header.GetStr("salesOrg")),
            doc.GetStr("apDocCategory"));
        var resHeader = (Dictionary<string, object?>)res["header"]!;
        Dictionary<string, object?>? pm;
        if (module == "SO")
        {
            var custCode = (resHeader.Get("customer") as Dictionary<string, object?>).GetStr("code");
            pm = masterData.Customers.FirstOrDefault(c => c.GetStr("CustomerCode") == custCode);
        }
        else
        {
            var venCode = (resHeader.Get("vendor") as Dictionary<string, object?>).GetStr("code");
            pm = masterData.Vendors.FirstOrDefault(v => v.GetStr("VendorCode") == venCode);
        }
        if (module is "AP" or "II")
        {
            // The supplier's abbreviation (Vendor card, ocr.Vendor.ShortName) leads every
            // "<abbr>,INV.<no>" text. The user types it; a supplier without one cannot be sent
            // (AP, 2026-11-12). Restored for MGT, same as GLC (AP, 2026-11-17).
            var abbr = Export.SupplierShortNames.Apply(header, masterData.Vendors, pm);
            if (forPost && pm != null && abbr.Length == 0)
                throw new HttpApiException(400,
                    $"ผู้ขาย {pm.GetStr("VendorCode")} {pm.GetStr("VendorName")} ยังไม่มีอักษรย่อ — "
                    + "เพิ่มอักษรย่อที่การ์ด Vendor / Supplier ใน Step 2 ก่อนส่งเข้า SAP");
            Export.SupplierShortNames.RewriteGeneratedTexts(header);
        }
        var source = new Dictionary<string, object?>
        {
            ["docId"] = doc.Get("docId"), ["file"] = doc.Get("fileName"), ["ocrProvider"] = doc.Get("provider"), ["confidence"] = doc.Get("confidence"),
        };
<<<<<<< HEAD
        if (module is "AP" or "II")
        {
            // MIRO goes through its own builder, which shares its rows with the Excel exporter so
            // the two routes can never post different documents. The purchase order is read from
            // SAP first: only SAP knows its item numbers (10, 40, 50, 60 — numbered with gaps).
            var poRef = Export.SupplierInvoicePayload.PoNumber(header);
            var poItems = new List<MgtOcr.Sap.SapPurchaseOrderItem>();
            var goodsReceiptItems = new List<System.Text.Json.JsonElement>();
            var apCompany = (await ExportCompanyAsync(Convert.ToInt32(doc.Get("docId") ?? 0)))?.CompanyCode
                ?? config.SapCompanyCode;
            if (forPost && DocumentRepository.UsesShippingInvoiceDate(module, apCompany, doc.GetStr("apDocCategory"), header))
            {
                if (SapPayloadBuilder.ODataDate(header.Get("invoiceDate")) == null)
                    throw new HttpApiException(400, "Enter a valid Shipping Invoice Date before sending to SAP.");
                if (!DateOnly.TryParseExact(DocumentRepository.ShippingPostingDate(header), "yyyy-MM-dd",
                    System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out _))
                    throw new HttpApiException(400, "Enter a valid Shipping Posting Date (yyyy-MM-dd) before sending to SAP.");
            }
            var requireMiroReceipt = UsesMiroGoodsPostingDate(doc) && doc.GetStr("status") != "POSTED";
            // The lookup is skipped entirely once every goods line already names its PO item:
            // the person assigned them on the PO Reference tab, and those numbers are what the
            // payload uses anyway. That also keeps the flow working while the communication
            // arrangement for API_PURCHASEORDER_PROCESS_SRV is still missing -- SAP answers that
            // lookup with 403 "You do not have start authorization for R3TR IWSV
            // API_PURCHASEORDER_PROCESS_SRV", which says nothing about the invoice itself.
            var assignedByHand = Export.SupplierInvoicePayload.AllItemsAssignedByHand(doc);
            // A planned-delivery-cost document (Reference Document Category 2 or 3) needs the PO
            // too: its charges are spread over the PO items that accrued each condition, and only
            // the purchase order says which items those are.
            var isDeliveryCostDoc = header.GetStr("refDocType").Trim() is "2" or "3";
            // Goods keyed against the PO read the PO even when the items were assigned by hand:
            // the PO's unit is needed (the line's own "Gram" was refused: "Property
            // 'PurchaseOrderQuantityUnit' has invalid value 'Gram'") and so is the GR-based IV flag
            // (M8/375 when it is set and the GR reference is missing, M8/376 when it is NOT set and
            // the reference is sent). For hand-assigned items a failed read is not fatal -- the
            // numbers are the person's, and the reference goes as before.
            var lookupOptional = assignedByHand && !isDeliveryCostDoc;
            if (poRef.Length > 0 && sapPo.Configured
                && (Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc) || isDeliveryCostDoc))
            {
                try { poItems = await sapPo.ItemsAsync(poRef); }
                catch (Exception ex) when (!forPost || lookupOptional)
                {
                    // Preview only: show what there is. The item numbers come back empty and the
                    // screen says so, which is more useful than an error page.
                    logger.LogWarning(ex, "[AP] Purchase-order lookup failed for {Po} (preview)", poRef);
                }
                catch (Exception ex)
                {
                    // Posting against item numbers nobody checked is worse than not posting.
                    throw new HttpApiException(502,
                        $"Could not read purchase order {poRef} from SAP, so the invoice cannot name its "
                        + "PO items -- assign them by hand on the PO Reference tab, or have Basis add "
                        + "API_PURCHASEORDER_PROCESS_SRV (communication scenario SAP_COM_0053) to this "
                        + $"user's communication arrangement: {ex.Message}");
                }
            }
            // Planned-delivery-cost lines must only be assigned to PO items that have a net goods
            // receipt. Read GRs from SAP before building the payload; fail closed on submit so a
            // missing API authorization can never send costs to unreceived PO items.
            // Goods keyed against the PO: the goods receipt names the material document, year and
            // GR item SAP wants on every PO line of a GR-based invoice (M8/375). Best effort — the
            // screen's MatDoc number still stands in when SAP cannot be read.
            if (requireMiroReceipt)
            {
                var matDoc = header.GetStr("refMatDoc").Trim();
                var year = header.GetStr("refMatDocYear").Trim();
                if (poRef.Length == 0 || matDoc.Length == 0)
                    throw new HttpApiException(400, "Select a Goods Receipt (Material Doc.) for the PO in PO Reference.");
                if (string.IsNullOrWhiteSpace(config.SapMaterialDocumentBaseUrl))
                    throw new HttpApiException(502, "SAP Material Document API is not configured.");
                try { goodsReceiptItems = await sapPo.GoodsReceiptItemsAsync(poRef, includePostingDate: true); }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "[AP] MIRO goods-receipt lookup failed for PO {Po}", poRef);
                    throw new HttpApiException(502, $"Could not verify Goods Receipt {matDoc} for PO {poRef} in SAP. Please retry.");
                }
                var matches = goodsReceiptItems.Where(r => IsMiroGoodsReceipt(r)
                    && ReceiptValue(r, "MaterialDocument") == matDoc
                    && (year.Length == 0 || ReceiptValue(r, "MaterialDocumentYear") == year))
                    .GroupBy(r => ReceiptValue(r, "MaterialDocumentYear")).ToList();
                if (matches.Count != 1 || matches[0].Key.Length == 0)
                    throw new HttpApiException(400, $"Check the Material Doc. and Fiscal Year for Goods Receipt {matDoc} on PO {poRef}.");
                year = matches[0].Key;
                if (IsReceiptCancelled(goodsReceiptItems, matDoc, year))
                    throw new HttpApiException(400, $"Goods Receipt {matDoc}/{year} has been reversed. Check PO Reference.");
                var postingDate = GoodsReceiptPostingDate(matches[0].First());
                if (postingDate.Length == 0)
                    throw new HttpApiException(400, $"SAP did not return a valid Posting Date for Goods Receipt {matDoc}/{year}.");
                header["postingDate"] = postingDate;
                header["refMatDocYear"] = year;
                goodsReceiptItems = matches[0].ToList();
            }
            else if (poRef.Length > 0 && !isDeliveryCostDoc && sapPo.Configured
                && !string.IsNullOrWhiteSpace(config.SapMaterialDocumentBaseUrl)
                && Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc))
            {
                try { goodsReceiptItems = await sapPo.GoodsReceiptItemsAsync(poRef); }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "[AP] Goods-receipt lookup failed for {Po} (PO-keyed goods)", poRef);
                }
            }
            if (poRef.Length > 0 && isDeliveryCostDoc)
            {
                // GoodsReceiptItemsAsync deliberately returns an empty list when its endpoint is
                // not configured. Do not let that look like proof that the PO has no GR: SAP's PO
                // History can show receipts while this optional API is simply absent.
                if (string.IsNullOrWhiteSpace(config.SapMaterialDocumentBaseUrl))
                    throw new HttpApiException(502,
                        $"ตรวจสอบ Goods Receipt ของ PO {poRef} จาก SAP ไม่ได้ — ยังไม่ได้ตั้งค่า "
                        + "Sap:MaterialDocument:BaseUrl_{Dev|Prod} "
                        + "สำหรับ API_MATERIAL_DOCUMENT_SRV (SAP_COM_0108). "
                        + "ระบบจึงยังยืนยันรายการ GR สุทธิไม่ได้; กรุณาตั้งค่า endpoint/สิทธิ์ API ก่อนส่งเอกสารอีกครั้ง");
                try
                {
                    if (!sapPo.Configured)
                        throw new InvalidOperationException("Sap:PurchaseOrder is not configured");
                    goodsReceiptItems = await sapPo.GoodsReceiptItemsAsync(poRef);
                }
                catch (Exception ex) when (!forPost)
                {
                    logger.LogWarning(ex, "[AP] Goods-receipt lookup failed for {Po} (preview)", poRef);
                }
                catch (Exception ex)
                {
                    throw new HttpApiException(502,
                        $"Could not read goods receipts for PO {poRef} from SAP. Planned delivery costs "
                        + $"cannot be sent safely until API_MATERIAL_DOCUMENT_SRV is configured and authorized: {ex.Message}");
                }
            }
            // One shipping bundle for several purchase orders (one FORM SHIPPING EXPENSE per PO,
            // e.g. 2230000511 / 604 / 605 on PILOT INCI26080148): each PO's items and receipts are
            // read so every PO's charges settle that PO's own accrual (PRD 5100001207/1208/1209).
            var poList = Export.SupplierInvoicePayload.PoNumbers(header);
            Dictionary<string, Export.SupplierInvoicePayload.PoData>? perPo = null;
            if (poList.Count > 1 && isDeliveryCostDoc && !Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc))
            {
                perPo = new Dictionary<string, Export.SupplierInvoicePayload.PoData>(StringComparer.OrdinalIgnoreCase);
                foreach (var po in poList)
                {
                    try
                    {
                        if (!sapPo.Configured) throw new InvalidOperationException("Sap:PurchaseOrder is not configured");
                        var items = await sapPo.ItemsAsync(po);
                        var receipts = await sapPo.GoodsReceiptItemsAsync(po);
                        perPo[po] = new Export.SupplierInvoicePayload.PoData(items, receipts);
                    }
                    catch (Exception ex) when (!forPost)
                    {
                        logger.LogWarning(ex, "[AP] PO {Po} of a multi-PO bundle could not be read (preview)", po);
                        perPo[po] = new Export.SupplierInvoicePayload.PoData([], []);
                    }
                    catch (Exception ex)
                    {
                        throw new HttpApiException(502,
                            $"อ่าน PO {po} หรือ Goods Receipt ของ PO นี้จาก SAP ไม่ได้ จึงยังส่งชุดหลาย PO ไม่ได้: {ex.Message}");
                    }
                }
            }
            var party = doc.GetStr("partnerCode") is { Length: > 0 } pc ? pc : header.GetStr("vendorCode");
            // The payment-terms KEY the invoice needs when the purchase order carries none
            // (M8_2/169). The words on the document ("60 Days After B/L Date") are run through
            // the same master the Excel export uses (dbo.SysDataMapping, Subject='Payment_Terms')
            // to get the key; the vendor master's own term stands in when that finds nothing.
            var apTerms = (await PaymentTermsMasterAsync()).Resolve(header.GetStr("paymentTerms"));
            if (apTerms.Length == 0) apTerms = pm.GetStr("PaymentTerms").Trim();

            // One SAP document per supplier. A shipping bundle is one piece of paper carrying the
            // agent's, the port authority's and the broker's invoices at once, and SAP takes one
            // invoicing party per document — so the bundle is split here rather than posting
            // everybody's costs against whichever supplier happened to be on the header.
            // Codes the vendor map sends to the same SAP supplier count as one supplier.
            string SameParty(string code) =>
                config.SapSupplierInvoiceVendorMap.TryGetValue(code.Trim(), out var to) ? to : code.Trim();
            if (party.Length > 0 && Export.SupplierInvoicePayload.SingleMgtLocalHandlingLine(doc, apCompany) is { } localCharge)
            {
                var extra = (Dictionary<string, object?>)localCharge["extra"]!;
                var chargeVendor = extra.GetStr("vendorCode").Trim();
                string VendorTaxId(string code) => new string(masterData.Vendors.FirstOrDefault(v =>
                    SameParty(v.GetStr("VendorCode")) == SameParty(code)).GetStr("TaxId").Where(char.IsDigit).ToArray());
                var mainTaxId = new string(header.GetStr("vendorTaxId").Where(char.IsDigit).ToArray());
                if (mainTaxId.Length != 13) mainTaxId = VendorTaxId(party);
                var chargeTaxId = chargeVendor.Length > 0 ? VendorTaxId(chargeVendor) : "";
                if (chargeTaxId.Length == 13 && mainTaxId.Length == 13 && chargeTaxId != mainTaxId)
                    throw new HttpApiException(400, $"Local Handling vendor {chargeVendor} has a different Tax ID from invoice vendor {party}. Check the vendor mapping before sending to SAP.");

                // A single Local Handling bill owns its supporting VAT, WHT and manual G/L rows.
                // Their issuer identities stay on the tax rows. They do not create another supplier invoice.
                var localLine = new Dictionary<string, object?>(localCharge)
                {
                    ["extra"] = new Dictionary<string, object?>(extra) { ["vendorCode"] = party },
                };
                var localHeader = new Dictionary<string, object?>(header)
                {
                    ["_invoiceRef"] = extra.GetStr("sapRef").Trim() is { Length: > 0 } editedRef
                        ? editedRef : header.GetStr("invoiceNo").Trim(),
                };
                var localDoc = new Dictionary<string, object?>(doc)
                {
                    ["header"] = localHeader,
                    ["lines"] = lines.Select(line => ReferenceEquals(line, localCharge) ? localLine : line).ToList(),
                };
                // Pass an invoice party filter so gross is calculated from this draft's lines, not the bundle total.
                var localPayload = Export.SupplierInvoicePayload.Build(localDoc, apCompany, party, poItems, source,
                    apTerms, party, goodsReceiptItems, config.SapSupplierInvoiceTaxBaseClearingAccount, _ => party, perPo);
                if (MappingHelpers.Num(localPayload.Get("InvoiceGrossAmount")) <= 0)
                    throw new HttpApiException(400, "The Local Handling invoice total must be positive. Review the PO and G/L amounts before sending to SAP.");
                return (TestReference([MapVendors(localPayload)], doc), res);
            }
            var vendors = Export.SupplierInvoicePayload.VendorsOf(doc, SameParty);
            // MGT (AP, 2026-11-16): one document per supplier INVOICE — FLS's Freight and Local
            // Handling invoices go as two documents (PRD 5100000595 / 596).
            // Two documents of one supplier need two References: a row with no supplier invoice
            // number is stopped before anything reaches SAP (M8/804 would refuse the second).
            List<Dictionary<string, object?>> PerInvoice(string v)
            {
                var docs = Export.SupplierInvoicePayload.DocsPerInvoice(doc, v, SameParty);
                // Only documents that would end up with the SAME Reference are a problem (M8/804
                // refuses the second): those with no invoice number of their own all fall back to
                // the document's number. An insurance document takes the PO and one such document
                // alone is fine (AP, 2026-11-16, #840: Local Handling | Insurance | Import Duty).
                var missingInv = docs.Count > 1
                    ? docs.Select(d => d.Get("header") as Dictionary<string, object?>)
                        .Where(hh => hh.GetStr("_needsInvoiceNo").Length > 0 && hh?.Get("_insuranceOnly") is not true)
                        .Select(hh => hh.GetStr("_needsInvoiceNo")).ToList()
                    : [];
                if (forPost && missingInv.Count > 1)
                    throw new HttpApiException(400,
                        $"ผู้ขาย {v} มีหลายรายการที่ต้องแยกเป็นคนละใบ แต่ยังไม่มีเลขใบแจ้งหนี้ (จะได้ Reference ซ้ำกัน): {string.Join(" | ", missingInv)} "
                        + "— ใส่ Reference ของแต่ละใบในแท็บของใบนั้นที่ Basic Data (ช่อง Reference → SAP) หรือกรอกคอลัมน์ Supplier Inv. No. ในตาราง DETAIL แล้ว Save และส่งใหม่");
                return docs;
            }
            if (vendors.Count <= 1 && PerInvoice(party) is { Count: > 1 } perInvoice)
            {
                var docs = new List<Dictionary<string, object?>>();
                foreach (var vd in perInvoice)
                    docs.AddRange(Export.SupplierInvoicePayload.SplitByTaxCode(Export.SupplierInvoicePayload.Build(
                        vd, apCompany, party, poItems, source, apTerms, party, goodsReceiptItems,
                        config.SapSupplierInvoiceTaxBaseClearingAccount, SameParty, perPo)).Select(MapVendors));
                return (TestReference(docs, doc), res);
            }
            if (vendors.Count <= 1)
            {
                var goodsTax = await ResolveGoodsTaxAsync(doc, party, forPost);
                if (goodsTax.Issue.Length > 0) throw new HttpApiException(400, goodsTax.Issue);
                var only = Export.SupplierInvoicePayload.Build(
                    Export.SupplierInvoicePayload.DocsPerInvoice(doc, party, SameParty)[0], apCompany, party, poItems, source, apTerms, goodsReceiptItems: goodsReceiptItems,
                    taxBaseClearingAccount: config.SapSupplierInvoiceTaxBaseClearingAccount, sameParty: SameParty,
                    perPo: perPo, requireMiroReceipt: requireMiroReceipt, goodsTax: goodsTax);
                // One condition billed under two tax codes on a PO with one item for it cannot be one
                // SAP document (M8/321 / FF812) — it goes as one document per tax code.
                return (TestReference(Export.SupplierInvoicePayload.SplitByTaxCode(only).Select(p => MapVendors(p, requireMiroReceipt)).ToList(), doc), res);
            }
            // A supplier whose invoice SAP cannot take yet (customs import VAT larger than the fee it
            // sits on) is held back, and the rest of the bundle — the agent's Local costs — goes now.
            // The document stays open, so once accounting has settled the customs part (clearing
            // account or JV) Step 3 again sends only what is still missing.
            var split = new List<Dictionary<string, object?>>();
            var heldBack = new List<Dictionary<string, object?>>();
            foreach (var v in vendors)
            {
                try
                {
                    if (perPo != null && Export.SupplierInvoicePayload.IsOverseasOnly(doc, v, SameParty))
                    {
                        // The goods supplier's Overseas charge: one document per PO, in the PO
                        // condition's own currency, Reference = the PO (PRD 5100001099).
                        foreach (var po in poList)
                        {
                            var data = perPo.TryGetValue(po, out var d) ? d : new Export.SupplierInvoicePayload.PoData([], []);
                            var ccy = data.Items.SelectMany(i => i.Conditions)
                                .FirstOrDefault(c => string.Equals(c.ConditionType.Trim(), "ZOVS", StringComparison.OrdinalIgnoreCase))
                                ?.RateCurrency ?? "";
                            var poDoc = Export.SupplierInvoicePayload.DocForPo(doc, po, ccy);
                            if (!Export.SupplierInvoicePayload.IsOverseasOnly(poDoc, v, SameParty)) continue;
                            split.AddRange(Export.SupplierInvoicePayload.SplitByTaxCode(Export.SupplierInvoicePayload.Build(
                                poDoc, apCompany, v, data.Items, source, apTerms, v, data.GoodsReceipts,
                                config.SapSupplierInvoiceTaxBaseClearingAccount, SameParty)).Select(MapVendors));
                        }
                        continue;
                    }
                    foreach (var vd in PerInvoice(v))
                        split.AddRange(Export.SupplierInvoicePayload.SplitByTaxCode(Export.SupplierInvoicePayload.Build(
                            vd, apCompany, v, poItems, source, apTerms, v, goodsReceiptItems,
                            config.SapSupplierInvoiceTaxBaseClearingAccount, SameParty, perPo)).Select(MapVendors));
                }
                catch (Export.TaxOverBaseException ex)
                {
                    heldBack.Add(new Dictionary<string, object?> { ["vendor"] = v, ["message"] = ex.Detail });
                }
            }
            if (split.Count == 0 && heldBack.Count > 0)
                throw new HttpApiException(400, string.Join(" | ", heldBack.Select(h => h.GetStr("message"))));
            if (heldBack.Count > 0) res["heldBack"] = heldBack;
            return (TestReference(split, doc), res);
        }

        var payload = SapPayloadBuilder.BuildPayload(config, module, header, lines, res, pm, source);
        return ([payload], res);
    }

    /// <summary>Moves the unit of PO-reference lines from PurchaseOrderQuantityUnit, which SAP converts through the
    /// unit's ISO code, to PurchaseOrderQtyUnitSAPCode, which it takes as is. Quantities stay.
    /// Returns how many lines changed.</summary>
    private static int UseSapUnitCode(Dictionary<string, object?> payload)
    {
        var raw = payload.GetValueOrDefault("to_SuplrInvcItemPurOrdRef");
        if (raw is Dictionary<string, object?> wrap) raw = wrap.GetValueOrDefault("results");
        if (raw is not System.Collections.IEnumerable items || raw is string) return 0;
        var n = 0;
        foreach (var o in items)
            if (o is Dictionary<string, object?> it
                && (it.GetValueOrDefault("PurchaseOrderQuantityUnit")?.ToString() ?? "").Trim() is { Length: > 0 } unit)
            {
                // The unit stays where it was: removing it left the line with NO unit, and SAP
                // answered that blank with the same BM/034 "ISO code SPACE".
                it["PurchaseOrderQtyUnitSAPCode"] = unit;
                n++;
            }
        return n;
    }

    /// <summary>TEST tenant only (Sap:SupplierInvoice:Environment = dev): the Reference gets
    /// "-T{docId}" on the end. The same real bundle is uploaded and sent to TEST again and again, and
    /// SAP's duplicate check (M8/804: company + invoicing party + reference + invoice date — not the
    /// PO) refuses every send after the first. Tagged with the OCR document's id, a new upload is a
    /// new reference while re-sending the same document keeps its own, so the already-created check
    /// still holds. PRD sends the reference exactly as printed on the invoice.</summary>
    private List<Dictionary<string, object?>> TestReference(List<Dictionary<string, object?>> payloads, Dictionary<string, object?> doc)
    {
        if (!config.SapSupplierInvoiceTestReferenceSuffix
            || !string.Equals(config.SapSupplierInvoiceEnvironment, "dev", StringComparison.OrdinalIgnoreCase)) return payloads;
        var tag = $"-T{Convert.ToInt32(doc.Get("docId") ?? 0)}";
        foreach (var p in payloads)
        {
            var reference = p.GetStr("SupplierInvoiceIDByInvcgParty");
            if (reference.Length == 0 || reference.Contains(tag, StringComparison.OrdinalIgnoreCase)) continue;
            // A bundle split by tax code sends "PI-2608011", "PI-2608011-2", … Cutting "-2" off to
            // make room for the tag gave part 2 the same reference as part 1 once SAP's duplicate
            // check had dropped the special characters (M8/804 against the part just created).
            // So the part number goes after the tag as a letter: -T878, -T878B, -T878C.
            var part = "";
            var m = System.Text.RegularExpressions.Regex.Match(reference, @"^(.*)-(\d{1,2})$");
            if (m.Success && int.TryParse(m.Groups[2].Value, out var n) && n >= 2 && n <= 26)
            {
                reference = m.Groups[1].Value;
                part = ((char)('A' + n - 1)).ToString();
            }
            var room = 16 - tag.Length - part.Length;
            p["SupplierInvoiceIDByInvcgParty"] = (reference.Length > room ? reference[..room] : reference) + tag + part;
        }
        return payloads;
    }

    /// <summary>Swaps vendor codes and goods-receipt material documents for the ones the target
    /// SAP tenant uses (Sap:SupplierInvoice:VendorMap_ / MatDocMap_{Dev|Prod}): the invoicing
    /// party, every delivery-cost line's FreightSupplier and every PO line's ReferenceDocument.
    /// The document itself is left alone: re-coding its lines detaches the Tax tab rows, which are
    /// keyed on the original code.</summary>
    private Dictionary<string, object?> MapVendors(Dictionary<string, object?> payload) => MapVendors(payload, false);

    private Dictionary<string, object?> MapVendors(Dictionary<string, object?> payload, bool preserveGoodsReceipt)
    {
        var matDocs = config.SapSupplierInvoiceMatDocMap;
        if (!preserveGoodsReceipt && matDocs.Count > 0
            && payload.GetValueOrDefault("to_SuplrInvcItemPurOrdRef") is System.Collections.IEnumerable grLines)
            foreach (var it in grLines)
                if (it is Dictionary<string, object?> row && row.GetValueOrDefault("ReferenceDocument") is string md
                    && matDocs.TryGetValue(md.Trim(), out var testMd))
                    row["ReferenceDocument"] = testMd;

        var map = config.SapSupplierInvoiceVendorMap;
        if (map.Count == 0) return payload;
        string To(string code) => map.TryGetValue(code.Trim(), out var v) ? v : code;
        if (payload.GetValueOrDefault("InvoicingParty") is string party && party.Length > 0)
            payload["InvoicingParty"] = To(party);
        if (payload.GetValueOrDefault("to_SuplrInvcItemPurOrdRef") is System.Collections.IEnumerable items)
            foreach (var it in items)
                if (it is Dictionary<string, object?> row && row.GetValueOrDefault("FreightSupplier") is string fs && fs.Length > 0)
                {
                    var mapped = To(fs);
                    // A freight supplier that maps onto the invoicing party is the ordinary case and
                    // is left out, exactly as the builder does for an unmapped one.
                    row["FreightSupplier"] = string.Equals(mapped, payload.GetValueOrDefault("InvoicingParty") as string,
                        StringComparison.OrdinalIgnoreCase) ? null : mapped;
                }
        return payload;
    }

    private sealed class PostedBefore
    {
        public string? PayloadJson { get; set; }
        public string? SapDocNo { get; set; }
    }

    /// <summary>Whether a supplier invoice we logged as created is still there in SAP. AP deletes a
    /// parked draft that came out wrong and the document is sent again — the log still named it, so
    /// Step 3 skipped it as "already created" and nothing was sent. A deleted draft (status 2) or one
    /// SAP no longer finds is not a reason to skip; anything else, including SAP not answering, is
    /// treated as still there so a real duplicate is never sent.</summary>
    private async Task<bool> StillInSapAsync(string sapDocNo, string fiscalYear)
    {
        if (string.IsNullOrWhiteSpace(sapDocNo)) return true;
        var (ok, body) = await sap.GetSupplierInvoiceAsync(sapDocNo.Split('/')[0].Trim(), fiscalYear);
        if (!ok)
            return !(body.Contains("not found", StringComparison.OrdinalIgnoreCase)
                     || body.Contains("does not exist", StringComparison.OrdinalIgnoreCase)
                     || body.Contains("\"code\":\"/IWBEP/CM_MGW_RT/020\"", StringComparison.OrdinalIgnoreCase));
        try
        {
            using var j = JsonDocument.Parse(body);
            var d = j.RootElement.TryGetProperty("d", out var dd) ? dd : j.RootElement;
            var status = d.TryGetProperty("SupplierInvoiceStatus", out var st) ? st.ToString().Trim() : "";
            if (status == "2") return false;
            // A posted invoice that was cancelled in SAP (Manage Supplier Invoices → Cancel) is still
            // there, but reversed — it no longer stands for the costs, so it is sent again.
            if (d.TryGetProperty("ReverseDocument", out var rev) && rev.ValueKind == JsonValueKind.String
                && !string.IsNullOrWhiteSpace(rev.GetString())) return false;
            if (d.TryGetProperty("SupplierInvoiceIsReversed", out var isRev) && isRev.ValueKind == JsonValueKind.True) return false;
            return true;
        }
        catch (JsonException) { return true; }
    }

    private static string PostedKey(string party, string reference) =>
        $"{party.Trim()}|{reference.Trim()}";

    private static object DescribeSapInvoice(PostedBefore entry)
    {
        var payload = new Dictionary<string, object?>();
        try
        {
            payload = JsonBodyHelpers.Unwrap(
                JsonSerializer.Deserialize<Dictionary<string, object?>>(entry.PayloadJson ?? "{}") ?? new());
        }
        catch (JsonException) { /* Keep the SAP number visible for old log entries. */ }

        var purchaseItems = payload.Get("to_SuplrInvcItemPurOrdRef");
        var rows = (purchaseItems as List<object?>
            ?? (purchaseItems as Dictionary<string, object?>).Get("results") as List<object?>
            ?? []).OfType<Dictionary<string, object?>>().ToArray();
        var conditions = rows.Select(row => row.GetStr("SuplrInvcDeliveryCostCndnType").Trim()).ToArray();
        return new
        {
            sapDocNo = entry.SapDocNo,
            vendor = payload.GetStr("InvoicingParty"),
            reference = payload.GetStr("SupplierInvoiceIDByInvcgParty"),
            amount = payload.GetStr("InvoiceGrossAmount"),
            currency = payload.GetStr("DocumentCurrency"),
            parked = payload.GetStr("SupplierInvoiceStatus") == "A",
            conditions = conditions.Where(code => code.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(),
            hasGoodsItems = conditions.Any(code => code.Length == 0),
        };
    }

    private static string InvoiceKey(Dictionary<string, object?> payload) =>
        PostedKey(payload.GetStr("InvoicingParty"), payload.GetStr("SupplierInvoiceIDByInvcgParty"));

    private static bool CanSelectShippingInvoice(Dictionary<string, object?> doc) =>
        doc.GetStr("module") == "AP"
        && (doc.Get("header") as Dictionary<string, object?>).GetStr("refDocType").Trim() is "2" or "3"
        && !Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc);

    private async Task<Dictionary<string, (string Number, string Year)>> CreatedInvoicesAsync(int docId)
    {
        await using var conn = await GetDbAsync();
        var rows = await conn.QueryAsync<PostedBefore>(
            "SELECT PayloadJson, SapDocNo FROM ocr.PostLog WHERE DocId=@docId AND Success=1 AND ISNULL(SapDocNo,'')<>'' ORDER BY LogId DESC",
            new { docId });
        var created = new Dictionary<string, (string Number, string Year)>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in rows)
        {
            try
            {
                using var json = JsonDocument.Parse(row.PayloadJson ?? "{}");
                var root = json.RootElement;
                if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("InvoicingParty", out var party)
                    || !root.TryGetProperty("SupplierInvoiceIDByInvcgParty", out var reference)) continue;
                var year = root.TryGetProperty("_supplierInvoiceFiscalYear", out var fiscalYear) ? fiscalYear.ToString() : "";
                if (year.Length == 0 && root.TryGetProperty("PostingDate", out var postingDate))
                {
                    var date = SapClient.SapDateIso(postingDate.ToString());
                    if (date.Length >= 4) year = date[..4];
                }
                created.TryAdd(PostedKey(party.ToString(), reference.ToString()),
                    (row.SapDocNo ?? "", year.Length > 0 ? year : DateTime.Today.Year.ToString(System.Globalization.CultureInfo.InvariantCulture)));
            }
            catch (JsonException) { /* Older logs may have no readable payload. */ }
        }
        return created;
=======
        var payload = SapPayloadBuilder.BuildPayload(config, module, header, lines, res, pm, source,
            module == "SO" ? await DivisionsByPersonIdAsync() : null);
        return (payload, res);
>>>>>>> develop-mgt
    }

    // stored_manual(): reconstructs the manual-override shape from what's already confirmed in the
    // DB (partnerCode/shipToCode/materialCode per line), so payload/post reflect what the user last saw.
    private static Dictionary<string, object?> StoredManual(Dictionary<string, object?> doc)
    {
        var m = new Dictionary<string, object?> { ["header"] = new Dictionary<string, object?>(), ["lines"] = new Dictionary<string, object?>() };
        var mHeader = (Dictionary<string, object?>)m["header"]!;
        var mLines = (Dictionary<string, object?>)m["lines"]!;
        if (doc.GetStr("module") == "SO")
        {
            if (doc.GetStr("partnerCode").Length > 0) mHeader["customer"] = doc.Get("partnerCode");
            if (doc.GetStr("shipToCode").Length > 0) mHeader["shipTo"] = doc.Get("shipToCode");
        }
        else if (doc.GetStr("partnerCode").Length > 0) mHeader["vendor"] = doc.Get("partnerCode");
        var lines = (List<Dictionary<string, object?>>)doc["lines"]!;
        for (var i = 0; i < lines.Count; i++)
            if (lines[i].GetStr("materialCode").Length > 0) mLines[i.ToString()] = lines[i].Get("materialCode");
        return m;
    }

    [HttpPost("api/documents/{docId:int}/goods-tax")]
    public async Task<IActionResult> PreviewGoodsTax(int docId, [FromBody] Dictionary<string, object?> body)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var draft = JsonBodyHelpers.Unwrap(body);
        if (doc.GetStr("module") != "AP" || !Export.SapImportSupplierInvoiceExcel.IsPoKeyed(doc)
            || draft.Get("header") is not Dictionary<string, object?> header || draft.Get("lines") is not List<object?> lines)
            throw new HttpApiException(400, "Provide the header and lines of an AP Goods document.");
        doc["header"] = header;
        doc["lines"] = lines.OfType<Dictionary<string, object?>>().ToList();
        return Ok(await ResolveGoodsTaxAsync(doc, draft.GetStr("vendorCode")));
    }

    private async Task<Export.GoodsInvoiceTaxDecision> ResolveGoodsTaxAsync(
        Dictionary<string, object?> doc, string party, bool forPost = false)
    {
        if (!Export.GoodsInvoiceTax.Applies(doc) || doc.GetStr("status") == "POSTED") return new();
        if (string.IsNullOrWhiteSpace(party)) return new(Issue: "Match the goods supplier before checking its SAP tax details.");
        var code = config.SapSupplierInvoiceVendorMap.TryGetValue(party.Trim(), out var mapped) ? mapped : party.Trim();
        var user = await currentUser.RequireAsync();
        var group = config.CompanyForUser(user.PrimaryCompany?.CompanyCode, user.SalesOrganization)?.AuthorizationGroup;
        if (string.IsNullOrWhiteSpace(group))
            return new(Issue: "No SAP Business Partner authorization group is configured for this company.");
        try
        {
            var key = ("AP Goods Supplier Tax", group, code);
            if (forPost || !cache.TryGetValue<SapSupplierTaxProfile>(key, out var profile))
            {
                profile = await sapBp.FindSupplierTaxProfileAsync(code, group);
                if (profile != null) cache.Set(key, profile, TimeSpan.FromMinutes(2));
            }
            return profile is null ? new(Issue: $"SAP Vendor Master did not return supplier {code}. Check the matched vendor.")
                : Export.GoodsInvoiceTax.Resolve(doc, party, profile);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "[AP] SAP vendor tax lookup failed for {Vendor}", code);
            return new(Issue: $"Could not check vendor {code} in SAP Vendor Master. Retry the check before sending.");
        }
    }

    [HttpGet("api/documents/{docId:int}/payload")]
    public async Task<IActionResult> PreviewPayload(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        var (payloads, res) = await PayloadForAsync(doc);
        var selectable = CanSelectShippingInvoice(doc);
        var postedNumbers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (selectable)
        {
            var created = await CreatedInvoicesAsync(docId);
            foreach (var key in payloads.Select(InvoiceKey).Distinct(StringComparer.OrdinalIgnoreCase))
                if (created.TryGetValue(key, out var invoice) && await StillInSapAsync(invoice.Number, invoice.Year))
                    postedNumbers[key] = invoice.Number;
        }
        // One payload stays one object, so the existing viewer is unchanged; a bundle that splits
        // into several supplier invoices shows them all.
        return Ok(new
        {
            payload = payloads.Count == 1 ? payloads[0] : (object)payloads,
            invoiceReview = doc.GetStr("module") == "AP"
                ? payloads.Select(p => Export.SupplierInvoicePayload.ReviewTotals(p,
                    postedNumbers.GetValueOrDefault(InvoiceKey(p)))).ToArray() : [],
            selectableInvoices = selectable,
            pass = res.Get("pass"),
            errors = res["errors"],
        });
    }

    [HttpGet("api/documents/{docId:int}/supplier-invoice-payment")]
    public async Task<IActionResult> ReadSupplierInvoicePayment(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("module") != "AP")
            throw new HttpApiException(400, "Payment readback only applies to supplier invoices.");

        await using var conn = await GetDbAsync();
        var posted = await conn.QueryAsync<PostedBefore>(
            "SELECT PayloadJson, SapDocNo FROM ocr.PostLog WHERE DocId=@docId AND Module='AP' AND Success=1 AND ISNULL(SapDocNo,'')<>'' ORDER BY LogId DESC",
            new { docId });
        var payments = new List<object>();
        foreach (var row in posted.DistinctBy(p => p.SapDocNo))
        {
            try
            {
                using var sent = JsonDocument.Parse(row.PayloadJson ?? "{}");
                var reference = row.SapDocNo!.Split('/', 2, StringSplitOptions.TrimEntries);
                var year = reference.Length == 2 ? reference[1] : JsonString(sent.RootElement, "_supplierInvoiceFiscalYear");
                if (year.Length == 0)
                {
                    var postingDate = SapClient.SapDateIso(JsonString(sent.RootElement, "PostingDate"));
                    if (postingDate.Length == 0) continue;
                    year = postingDate[..4];
                }

                var (ok, body) = await sap.GetSupplierInvoiceAsync(reference[0], year);
                if (!ok) continue;
                using var response = JsonDocument.Parse(body);
                var header = response.RootElement.TryGetProperty("d", out var d) ? d : response.RootElement;
                if (JsonString(header, "SupplierInvoiceStatus") == "2" || JsonString(header, "ReverseDocument").Length > 0
                    || (header.ValueKind == JsonValueKind.Object && header.TryGetProperty("SupplierInvoiceIsReversed", out var reversed)
                        && reversed.ValueKind == JsonValueKind.True)) continue;
                var dueDate = SapClient.SapDateIso(JsonString(header, "NetDueDate"));
                var dueDates = dueDate.Length > 0 ? new[] { dueDate } :
                    await sap.GetSupplierInvoiceDueDatesAsync(reference[0], year, JsonString(header, "CompanyCode"));
                payments.Add(new
                {
                    supplierInvoice = reference[0],
                    paymentTerms = JsonString(header, "PaymentTerms"),
                    baselineDate = SapClient.SapDateIso(JsonString(header, "DueCalculationBaseDate")),
                    dueDates,
                });
            }
            catch (JsonException) { /* A bad log or response cannot confirm payment details. */ }
        }
        return Ok(new { payments });

        static string JsonString(JsonElement element, string field) =>
            element.ValueKind == JsonValueKind.Object && element.TryGetProperty(field, out var value)
                && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";
    }

    // GET /api/documents/123/sap-check
    // Reconciliation: what this document sends to SAP (the same payload Step 3 would post now) set
    // against what SAP holds —
    //   goods     : quantity and amount per PO line vs the PO item (OrderQuantity × NetPrice)
    //   shipping  : each delivery-cost line (PO item + condition) vs that condition on the PO,
    //               plus a total per condition
    //   invoices  : every supplier invoice already created for this document, read back from SAP
    //               (status, gross, sum of PO lines) vs the payload that created it
    //   sapConditionsRaw : the PO's delivery-cost rows exactly as SAP returns them
    // Read-only: nothing is posted, nothing in the document changes.
    [HttpGet("api/documents/{docId:int}/sap-check")]
    public async Task<IActionResult> SapCheck(int docId)
    {
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        static double D(object? v) =>
            v is null ? 0 : double.TryParse(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture),
                System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : 0;
        static double J(JsonElement el, string name) =>
            el.TryGetProperty(name, out var p)
                ? p.ValueKind == JsonValueKind.Number ? p.GetDouble()
                : p.ValueKind == JsonValueKind.String && double.TryParse(p.GetString(), System.Globalization.NumberStyles.Any,
                    System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : 0
                : 0;
        static int ItemNo(string s) => int.TryParse((s ?? "").Trim(), out var n) ? n : -1;
        const double lineTolerance = 0.01, conditionTolerance = 1.00;

        var doc = await repo.GetDocumentAsync(docId);
        var header = doc.Get("header") as Dictionary<string, object?> ?? new Dictionary<string, object?>();
        var po = Export.SupplierInvoicePayload.PoNumber(header);

        // ---- SAP side: the purchase order ----
        List<MgtOcr.Sap.SapPurchaseOrderItem> poItems = [];
        List<Dictionary<string, string?>> conditionsRaw = [];
        string? poError = null;
        if (po.Length == 0) poError = "This document names no purchase order";
        else if (!sapPo.Configured) poError = "Sap:PurchaseOrder is not configured";
        else
        {
            try
            {
                poItems = await sapPo.ItemsAsync(po);
                conditionsRaw = await sapPo.PricingRawAsync(po);
            }
            catch (Exception ex) { poError = ex.Message; }
        }
        var rate = (double)MgtOcr.Sap.SapPurchaseOrderClient.RateOf(poItems);

        // ---- Our side: exactly what Step 3 would send now ----
        List<Dictionary<string, object?>> payloads = [];
        string? payloadError = null;
        try { (payloads, _) = await PayloadForAsync(doc); }
        catch (Exception ex) { payloadError = ex.Message; }

        var goods = new List<object>();
        var shipping = new List<Dictionary<string, object?>>();
        foreach (var p in payloads)
        {
            var vendor = p.GetStr("InvoicingParty");
            if (p.GetValueOrDefault("to_SuplrInvcItemPurOrdRef") is not System.Collections.IEnumerable rows) continue;
            foreach (var o in rows)
            {
                if (o is not Dictionary<string, object?> r) continue;
                var item = r.GetStr("PurchaseOrderItem");
                var poItem = poItems.FirstOrDefault(i => ItemNo(i.Item) == ItemNo(item));
                var amount = Math.Round(D(r.Get("SupplierInvoiceItemAmount")), 2);
                var currency = r.GetStr("DocumentCurrency");

                if (r.GetValueOrDefault("_deliveryCost") is true)
                {
                    var cond = r.GetStr("SuplrInvcDeliveryCostCndnType");
                    var c = poItem?.Conditions.FirstOrDefault(x =>
                        string.Equals(x.ConditionType, cond, StringComparison.OrdinalIgnoreCase));
                    // SAP keeps the condition in the PO currency (Amount, 410.39 USD); the invoice is
                    // in baht, so the SAP figure is brought over at the PO's own rate — the rate the
                    // goods receipt accrued at.
                    double? sapInDocCurrency = c is null ? null
                        : string.Equals(c.AmountCurrency, currency, StringComparison.OrdinalIgnoreCase) ? (double)c.Amount
                        : rate > 0 ? Math.Round((double)c.Amount * rate, 2)
                        : null;
                    shipping.Add(new Dictionary<string, object?>
                    {
                        ["vendor"] = vendor, ["poItem"] = item, ["condition"] = cond,
                        ["sentAmount"] = amount, ["currency"] = currency,
                        ["sapConditionAmount"] = c?.Amount, ["sapConditionCurrency"] = c?.AmountCurrency,
                        ["sapRateValue"] = c?.RateValue, ["sapRateCurrency"] = c?.RateCurrency,
                        ["sapInDocCurrency"] = sapInDocCurrency,
                        ["diff"] = sapInDocCurrency is null ? null : Math.Round(amount - sapInDocCurrency.Value, 2),
                        ["status"] = poItem is null ? "PO_ITEM_NOT_FOUND"
                            : c is null ? "CONDITION_NOT_ON_PO_ITEM"
                            : sapInDocCurrency is null ? "NO_RATE_TO_COMPARE"
                            : Math.Abs(amount - sapInDocCurrency.Value) <= conditionTolerance ? "MATCH" : "DIFFERENT",
                    });
                }
                else
                {
                    var qty = D(r.Get("QuantityInPurchaseOrderUnit"));
                    double? sapQty = poItem is null ? null : (double)poItem.Quantity;
                    double? sapAmount = poItem is null ? null : Math.Round((double)(poItem.Quantity * poItem.NetPrice), 2);
                    var qtyOk = sapQty is not null && Math.Abs(qty - sapQty.Value) <= 0.001;
                    var amtOk = sapAmount is not null
                        && string.Equals(poItem!.Currency, currency, StringComparison.OrdinalIgnoreCase)
                        && Math.Abs(amount - sapAmount.Value) <= lineTolerance;
                    goods.Add(new
                    {
                        vendor, poItem = item, material = poItem?.Material, text = poItem?.Text,
                        sentQty = qty, sapQty, unit = poItem?.Unit, qtyDiff = sapQty is null ? (double?)null : Math.Round(qty - sapQty.Value, 3),
                        sentAmount = amount, currency, sapAmount, sapCurrency = poItem?.Currency,
                        amountDiff = sapAmount is null ? (double?)null : Math.Round(amount - sapAmount.Value, 2),
                        status = poItem is null ? "PO_ITEM_NOT_FOUND" : qtyOk && amtOk ? "MATCH" : !qtyOk ? "QTY_DIFFERENT" : "AMOUNT_DIFFERENT",
                    });
                }
            }
        }

        // Totals per condition: what we send in all vs what the PO accrued for that condition.
        var shippingByCondition = shipping
            .GroupBy(s => s["condition"] as string ?? "")
            .Select(g =>
            {
                var sent = Math.Round(g.Sum(s => D(s["sentAmount"])), 2);
                var sapAll = poItems.SelectMany(i => i.Conditions)
                    .Where(c => string.Equals(c.ConditionType, g.Key, StringComparison.OrdinalIgnoreCase)).ToList();
                double? sap = sapAll.Count == 0 ? null
                    : rate > 0 ? Math.Round(sapAll.Sum(c => (double)c.Amount) * rate, 2) : null;
                return new
                {
                    condition = g.Key, sentTotal = sent,
                    sapTotalPoCurrency = sapAll.Sum(c => c.Amount), sapTotalInDocCurrency = sap, poRate = rate,
                    diff = sap is null ? (double?)null : Math.Round(sent - sap.Value, 2),
                    status = sap is null ? "NOT_COMPARABLE" : Math.Abs(sent - sap.Value) <= conditionTolerance ? "MATCH" : "DIFFERENT",
                };
            })
            .ToList();

        // ---- Invoices already created: read each back from SAP ----
        var invoices = new List<object>();
        await using (var conn = await GetDbAsync())
        {
            var posted = await conn.QueryAsync<PostedBefore>(
                "SELECT PayloadJson, SapDocNo FROM ocr.PostLog WHERE DocId=@docId AND Success=1 AND ISNULL(SapDocNo,'')<>''",
                new { docId });
            foreach (var row in posted)
            {
                double sentGross = 0, sentLines = 0;
                string sentStatus = "", year = DateTime.Today.Year.ToString(inv);
                try
                {
                    using var pj = JsonDocument.Parse(row.PayloadJson ?? "{}");
                    var root = pj.RootElement;
                    sentGross = J(root, "InvoiceGrossAmount");
                    sentStatus = root.TryGetProperty("SupplierInvoiceStatus", out var ss) ? ss.ToString() : "";
                    if (root.TryGetProperty("to_SuplrInvcItemPurOrdRef", out var lines) && lines.ValueKind == JsonValueKind.Array)
                        foreach (var l in lines.EnumerateArray()) sentLines += J(l, "SupplierInvoiceItemAmount");
                    // PostingDate went out as /Date(ms)/ — its year is the invoice's fiscal year here.
                    if (root.TryGetProperty("PostingDate", out var pd) && pd.ValueKind == JsonValueKind.String
                        && System.Text.RegularExpressions.Regex.Match(pd.GetString() ?? "", @"\d+") is { Success: true } m
                        && long.TryParse(m.Value, out var ms))
                        year = DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime.Year.ToString(inv);
                }
                catch (JsonException) { /* an unreadable log row still gets its SAP side reported */ }

                var (ok, body) = await sap.GetSupplierInvoiceAsync(row.SapDocNo ?? "", year);
                object sapSide;
                if (!ok) sapSide = new { error = body.Length > 500 ? body[..500] : body };
                else
                {
                    using var sj = JsonDocument.Parse(body);
                    var d = sj.RootElement.TryGetProperty("d", out var dd) ? dd : sj.RootElement;
                    double sapLines = 0;
                    if (d.TryGetProperty("to_SuplrInvcItemPurOrdRef", out var node)
                        && node.ValueKind == JsonValueKind.Object && node.TryGetProperty("results", out var res)
                        && res.ValueKind == JsonValueKind.Array)
                        foreach (var l in res.EnumerateArray()) sapLines += J(l, "SupplierInvoiceItemAmount");
                    sapSide = new
                    {
                        status = d.TryGetProperty("SupplierInvoiceStatus", out var st) ? st.ToString() : null,
                        gross = J(d, "InvoiceGrossAmount"),
                        poLinesTotal = Math.Round(sapLines, 2),
                        currency = d.TryGetProperty("DocumentCurrency", out var cu) ? cu.ToString() : null,
                        invoicingParty = d.TryGetProperty("InvoicingParty", out var ip) ? ip.ToString() : null,
                        reference = d.TryGetProperty("SupplierInvoiceIDByInvcgParty", out var rf) ? rf.ToString() : null,
                    };
                }
                invoices.Add(new
                {
                    supplierInvoice = row.SapDocNo, fiscalYear = year,
                    sent = new { status = sentStatus, gross = Math.Round(sentGross, 2), poLinesTotal = Math.Round(sentLines, 2) },
                    sap = sapSide,
                });
            }
        }

        return Ok(new
        {
            docId, purchaseOrder = po, poRate = rate, poError, payloadError,
            summary = new
            {
                goodsLines = goods.Count,
                goodsMismatches = goods.Count(g => (string)g.GetType().GetProperty("status")!.GetValue(g)! != "MATCH"),
                shippingLines = shipping.Count,
                shippingMismatches = shipping.Count(s => (s["status"] as string) != "MATCH"),
                conditionsDifferent = shippingByCondition.Count(c => c.status != "MATCH"),
                invoicesCreated = invoices.Count,
            },
            goods, shipping, shippingByCondition, invoices,
            sapConditionsRaw = conditionsRaw,
        });
    }

    // ---- Step 3 send queue (sql/32_sap_post_queue.sql) ------------------------------------------
    // Status: 1 Pending → 0 In process → 2 Completed | 9 Error. SapPostQueueWorker sends one document
    // at a time, oldest first, through PostDocument below — same rules, same logs.

    // POST /api/documents/{id}/post-queue — put the document in the queue (or return the row it is
    // already waiting in). The same checks as the direct send run first, so a document that cannot
    // be sent is refused here instead of waiting in line to fail.
    [HttpPost("api/documents/{docId:int}/post-queue")]
    [HttpPost("api/documents/{docId:int}/post-queue/selected-invoice")]
    public async Task<IActionResult> EnqueuePost(int docId, [FromBody] Dictionary<string, object?>? rawBody)
    {
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("status") == "POSTED") throw new HttpApiException(400, $"This document has already been posted to SAP ({doc.GetStr("sapDocNo")})");
        if (doc.GetStr("status") != "MAPPED" || doc.GetStr("mapStatus") != "PASS") throw new HttpApiException(400, "Mapping must pass before posting to SAP");
        var user = await currentUser.RequireAsync();
        var body = JsonBodyHelpers.Unwrap(rawBody ?? new());
        var requiresSelection = Request.Path.Value?.EndsWith("/selected-invoice", StringComparison.OrdinalIgnoreCase) == true;
        var selection = ReadInvoiceSelection(body, requiresSelection);
        if (selection != null && !CanSelectShippingInvoice(doc))
            throw new HttpApiException(400, "Only AP shipping invoices can be sent individually.");
        var context = JsonSerializer.SerializeToNode(user, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        if (selection != null) context["selection"] = JsonSerializer.SerializeToNode(selection);
        var queueId = await postQueue.EnqueueAsync(docId, doc.GetStr("module"), user.AuditName,
            context.ToJsonString());
        if (!await postQueue.MatchesSelectionAsync(queueId, context["selection"]?.ToJsonString()))
            throw new HttpApiException(409, "This document already has a queued request for a different invoice.");
        return Ok(await postQueue.GetAsync(queueId));
    }

    private static Dictionary<string, object?>? ReadInvoiceSelection(Dictionary<string, object?> body, bool required = false)
    {
        if (body.Get("selection") is null && !required) return null;
        if (body.Get("selection") is not Dictionary<string, object?> selection
            || new[] { "vendor", "reference", "currency" }.Any(key => string.IsNullOrWhiteSpace(selection.GetStr(key)))
            || !decimal.TryParse(selection.GetStr("amount"), System.Globalization.NumberStyles.Number,
                System.Globalization.CultureInfo.InvariantCulture, out var amount) || amount <= 0)
            throw new HttpApiException(400, "Select a shipping invoice again before sending.");
        return new()
        {
            ["vendor"] = selection.GetStr("vendor"),
            ["reference"] = selection.GetStr("reference"),
            ["currency"] = selection.GetStr("currency"),
            ["amount"] = amount.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture),
        };
    }

    // GET /api/documents/{id}/post-queue — the latest queue row of this document (null when never queued).
    [HttpGet("api/documents/{docId:int}/post-queue")]
    public async Task<IActionResult> PostQueueStatus(int docId, [FromQuery] int? queueId)
    {
        if (queueId is null) return Ok(await postQueue.LatestForDocAsync(docId));
        var entry = await postQueue.GetAsync(queueId.Value);
        return Ok(entry?.DocId == docId ? entry : null);
    }

    // GET /api/sap-post-queue — the whole queue: in process, pending in order, then the latest finished.
    [HttpGet("api/sap-post-queue")]
    public async Task<IActionResult> PostQueueList([FromQuery] int top = 50) =>
        Ok(await postQueue.ListAsync(Math.Clamp(top, 1, 500)));

    // One send per document at a time (AP, 2026-11-16): a second press while the first is still
    // running — a double click, or pressing again after the proxy answered 504 while the API kept
    // working — is refused instead of creating the invoices twice. SQL Server application lock,
    // so it holds across requests and is released by itself if the API process dies.
    [HttpPost("api/documents/{docId:int}/post")]
    public Task<IActionResult> PostDocument(int docId, [FromBody] Dictionary<string, object?>? rawBody) =>
        WithDocLockAsync("POST", docId,
            "เอกสารนี้กำลังส่งเข้า SAP อยู่ — รอให้เสร็จ (2–5 นาที) แล้วรีเฟรชหน้า ห้ามกดส่งซ้ำ",
            () => PostDocumentCore(docId, rawBody));

    private async Task<IActionResult> PostDocumentCore(int docId, Dictionary<string, object?>? rawBody)
    {
        var body = JsonBodyHelpers.Unwrap(rawBody ?? new());
        var doc = await repo.GetDocumentAsync(docId);
        // Sales Orders are sent per SO Group + delivery date (post-so / Zoho); this single-payload
        // path would skip that and could race with it.
        if (doc.GetStr("module") == "SO") throw new HttpApiException(400, "Sales Orders are sent from Step 3 (one Sales Order per group), not from this endpoint");
        if (doc.GetStr("status") == "POSTED") throw new HttpApiException(400, $"This document has already been posted to SAP ({doc.GetStr("sapDocNo")})");
        if (doc.GetStr("status") != "MAPPED" || doc.GetStr("mapStatus") != "PASS") throw new HttpApiException(400, "Mapping must pass before posting to SAP");
        var selection = ReadInvoiceSelection(body);
        if (selection != null && !CanSelectShippingInvoice(doc))
            throw new HttpApiException(400, "Only AP shipping invoices can be sent individually.");
        var (allPayloads, res) = await PayloadForAsync(doc, forPost: true);
        var payloads = allPayloads;
        if (selection != null)
        {
            var key = PostedKey(selection.GetStr("vendor"), selection.GetStr("reference"));
            payloads = allPayloads.Where(p => InvoiceKey(p).Equals(key, StringComparison.OrdinalIgnoreCase)).ToList();
            if (payloads.Count != 1 || payloads[0].GetStr("DocumentCurrency") != selection.GetStr("currency")
                || payloads[0].GetStr("InvoiceGrossAmount") != selection.GetStr("amount"))
                throw new HttpApiException(400, "The selected invoice reference, currency, or amount has changed. Review the invoices again.");
        }
        if (payloads.Count == 0) throw new HttpApiException(400, "There are no supplier invoices to send.");
        if (res.Get("pass") is not true)
            throw new HttpApiException(400, $"Mapping has not passed — {((List<Dictionary<string, object?>>)res["errors"]!).Count} missing item(s)");

        var user = await ActorAsync();
        var module = doc.GetStr("module");
        // A supplier invoice is an accounting document. With no service URL configured, SapClient
        // falls back to simulation and answers with an INVENTED number ("51" + six digits), which
        // the screen then shows as "Sent to SAP successfully" — and the number exists nowhere.
        // That is fine for the Sales Order flow in development; it is not fine here, so this route
        // says plainly that it is not configured instead of pretending.
        if (module is "AP" or "II" && string.IsNullOrWhiteSpace(config.SapSupplierInvoiceBaseUrl))
        {
            throw new HttpApiException(400,
                "ยังไม่ได้ตั้งค่าปลายทางของ Supplier Invoice (Sap:SupplierInvoice:BaseUrl_Dev ใน appsettings.json) "
                + "— ถ้าส่งตอนนี้ระบบจะสร้างเลขเอกสารปลอมที่ไม่มีอยู่จริงใน SAP");
        }
        var docT = DocumentTables.For(module).Doc;
<<<<<<< HEAD
        var companyCode = await CompanyNameForPostAsync(module, (Dictionary<string, object?>)doc["header"]!);
        // One POST per supplier, in order, each logged on its own. They are NOT one transaction in
        // SAP — a bundle whose second supplier is refused leaves the first one posted, which is
        // why every attempt gets its own PostLog row and the message below names what went where.
        var results = new List<(Dictionary<string, object?> Payload, MgtOcr.Sap.SapPostResult Result)>();
        // ocr.JobLog: one row for the whole send, grouped under the run that read this document,
        // so the timeline reads "started reading 09:14, posted to SAP 16:48" on one line. The
        // per-supplier detail stays in ocr.PostLog, which already has a row per attempt.
        var postJobNumber = await jobLog.JobNumberForDocumentAsync(docId);
        var postJob = await jobLog.StartAsync(postJobNumber, "SAP_POST", docId: docId, module: module,
            provider: "sap", fileName: doc.GetStr("fileName"), performedBy: user);
        // A bundle that failed half way already has some suppliers' invoices in SAP. Pressing
        // Step 3 again must not send those again — SAP would refuse them as duplicates (M8/804)
        // and, since the loop stops at the first refusal, the suppliers after them would never be
        // reached. So every supplier invoice already logged as created for this document (same
        // invoicing party + same reference) is skipped and reported with its SAP number.
        var alreadyCreated = module is "AP" or "II" ? await CreatedInvoicesAsync(docId) : new();
        // The Invoice Date is SAP's DocumentDate and mandatory. A read that found none (#855: the
        // scanned form carries no date of its own) sent every document without it and SAP refused
        // the first with MM_IV_SI_API/010 "Fill in mandatory field 'DocumentDate'". Stopped here,
        // before anything is created, with what to do.
        if ((module is "AP" or "II") && payloads.Any(pl => pl.GetValueOrDefault("DocumentDate") is null))
            throw new HttpApiException(400,
                "ยังไม่มี Invoice Date (วันที่ใบแจ้งหนี้) — กรอกช่อง Invoice Date ในส่วน HEADER "
                + "(ใช้วันที่ในใบแจ้งหนี้ของผู้ขาย) แล้ว Save และส่งใหม่");
        var skipped = new HashSet<Dictionary<string, object?>>();
        foreach (var p in payloads)
        {
            var doneKey = InvoiceKey(p);
            if (alreadyCreated.TryGetValue(doneKey, out var done)
                && await StillInSapAsync(done.Number, done.Year))
            {
                skipped.Add(p);
                results.Add((p, new MgtOcr.Sap.SapPostResult(true, false, done.Number, "",
                    $"Already created earlier as {done.Number}")));
                continue;
            }
            // Stop at the first refusal: posting the rest would scatter half a bundle across SAP
            // and leave the person reconciling it by hand.
            var one = await sap.PostAsync(module, p);
            // BM/034 "No measurement unit is assigned to ISO code SPACE": the PO's unit (DR, drum, on
            // MGT PO 2130000029) has no ISO code in the tenant, and PurchaseOrderQuantityUnit is
            // converted through ISO. Sent again once with the unit in PurchaseOrderQtyUnitSAPCode —
            // SAP's own code, no ISO conversion — and the quantity kept. NOT without the quantity:
            // that was tried and SAP parked 5105600321 with 0 DR on every line, "Price too high",
            // "Order item … will be ignored" and "Balance in currency THB, currency type 30".
            if (!one.Success && one.Message.Contains("BM/034", StringComparison.OrdinalIgnoreCase)
                && UseSapUnitCode(p) > 0)
            {
                logger.LogWarning("[AP] BM/034 on {Ref} — retrying with the SAP unit code", p.GetStr("SupplierInvoiceIDByInvcgParty"));
                one = await sap.PostAsync(module, p);
                if (!one.Success)
                    one = one with { Message = "หน่วยใน PO ไม่มีรหัส ISO ใน SAP (BM/034) — ลองส่งด้วยรหัสหน่วยของ SAP แล้วยังไม่ผ่าน: "
                        + one.Message + " · ให้ทีม SAP กำหนด ISO code ให้หน่วยนี้ (เช่น DR = drum) แล้วส่งใหม่" };
            }
            // The posted journal entry leaves Assignment / Text EMPTY on the lines SAP builds itself
            // (the GR/IR delivery-cost line, Purchase Variance) -- the invoice API has no field for
            // the one and drops the other (5100000129). Filled right after with Journal Entry -
            // Change (SAP_COM_0002), only where empty: the vendor line, the D1 lines and the customs
            // receipt keep what they were posted with. Best effort -- the invoice is already in SAP,
            // so whatever happens here only lands in the message (and ocr.PostLog).
            if (one.Success && !one.Simulated && module is "AP" or "II" && one.SapDocNo.Length > 0)
            {
                var year = "";
                if (one.Raw is System.Text.Json.JsonElement raw && raw.ValueKind == System.Text.Json.JsonValueKind.Object
                    && raw.TryGetProperty("FiscalYear", out var fy) && fy.ValueKind == System.Text.Json.JsonValueKind.String)
                    year = fy.GetString() ?? "";
                if (year.Length > 0) p["_supplierInvoiceFiscalYear"] = year;
                if (year.Length == 0) year = DateTime.Today.Year.ToString(System.Globalization.CultureInfo.InvariantCulture);
                var fill = await sap.FillJournalEntryTextsAsync(one.SapDocNo, year,
                    p.GetStr("CompanyCode"), p.GetStr("SupplierPostingLineItemText"),
                    p.GetStr("_lineAssignment") is { Length: > 0 } lineAsg ? lineAsg : p.GetStr("AssignmentReference"));
                logger.LogInformation("[AP] Journal entry text fill for {Inv}/{Year}: {Ok} {Msg}", one.SapDocNo, year, fill.Ok, fill.Message);
                one = one with { Message = $"{one.Message} · Assignment/Text: {(fill.Ok ? "" : "NOT DONE — ")}{fill.Message}" };
            }
            results.Add((p, one));
            if (!one.Success) break;
        }
        // Rollback (AP, 2026-11-16): a bundle goes in whole or not at all. When one supplier's
        // invoice is refused, the ones THIS send created are cancelled again (posted: Cancel on the
        // original posting date; parked: deleted), last first. Invoices left from an earlier send
        // are not touched. What could not be undone is named in the message and the document stays
        // PARTIAL so nobody misses it.
        var rolledBack = new HashSet<Dictionary<string, object?>>();
        var rollbackNotes = new List<string>();
        if (module is "AP" or "II" && results.Any(x => !x.Result.Success))
        {
            for (var i = results.Count - 1; i >= 0; i--)
            {
                var (rp, ro) = results[i];
                if (!ro.Success || ro.Simulated || skipped.Contains(rp) || ro.SapDocNo.Length == 0) continue;
                var fiscalYear = "";
                var parked = rp.GetStr("SupplierInvoiceStatus") == "A";
                if (ro.Raw is JsonElement raw && raw.ValueKind == JsonValueKind.Object)
                {
                    if (raw.TryGetProperty("FiscalYear", out var fy) && fy.ValueKind == JsonValueKind.String) fiscalYear = fy.GetString() ?? "";
                    if (raw.TryGetProperty("SupplierInvoiceStatus", out var st) && st.ValueKind == JsonValueKind.String)
                        parked = st.GetString() == "A";
                }
                var postingDate = DateTime.Today;
                if (System.Text.RegularExpressions.Regex.Match(rp.GetStr("PostingDate"), @"-?\d+") is { Success: true } pm
                    && long.TryParse(pm.Value, out var pms))
                    postingDate = DateTimeOffset.FromUnixTimeMilliseconds(pms).UtcDateTime.Date;
                if (fiscalYear.Length == 0) fiscalYear = postingDate.Year.ToString(System.Globalization.CultureInfo.InvariantCulture);
                var rb = await sap.RollbackSupplierInvoiceAsync(ro.SapDocNo, fiscalYear, postingDate, parked);
                logger.LogInformation("[AP] Rollback of {Inv}/{Year} (document {DocId}): {Ok} {Msg}", ro.SapDocNo, fiscalYear, docId, rb.Ok, rb.Message);
                if (rb.Ok)
                {
                    rolledBack.Add(rp);
                    rollbackNotes.Add($"{ro.SapDocNo} {rb.Message}");
                    results[i] = (rp, ro with { Message = $"{ro.Message} · ROLLED BACK: {rb.Message}" });
                }
                else
                {
                    rollbackNotes.Add($"{ro.SapDocNo} ยกเลิกไม่สำเร็จ ({rb.Message}) — ต้องยกเลิกเองใน SAP");
                    results[i] = (rp, ro with { Message = $"{ro.Message} · ROLLBACK FAILED: {rb.Message}" });
                }
            }
        }
        var r = results.LastOrDefault(x => !x.Result.Success).Result ?? results[^1].Result;
        var heldBack = res.GetValueOrDefault("heldBack") as List<Dictionary<string, object?>> ?? [];
        // Held-back suppliers keep the document open (not POSTED) even when everything sent went in.
        var sentOk = results.Count == payloads.Count && results.All(x => x.Result.Success);
        var allOk = sentOk && heldBack.Count == 0;
        var documentComplete = allOk;
        if (selection != null && allOk)
        {
            foreach (var remaining in allPayloads.Where(p => !ReferenceEquals(p, payloads[0])))
            {
                if (alreadyCreated.TryGetValue(InvoiceKey(remaining), out var prior)
                    && await StillInSapAsync(prior.Number, prior.Year)) continue;
                documentComplete = false;
                break;
            }
        }
        var sapDocNos = string.Join(", ", results.Where(x => x.Result.Success && !rolledBack.Contains(x.Payload))
            .Select(x => x.Result.SapDocNo).Where(n => !string.IsNullOrWhiteSpace(n)));
        var ownCompany = await OwnCompanyAsync() is { Length: > 0 } own ? own : null;
        // Closed before the database work below: what is being timed is the round trip to SAP, not
        // how long our own bookkeeping took afterwards.
        await jobLog.FinishAsync(postJob, (selection != null ? sentOk : allOk) ? "SUCCESS" : "FAILED",
            sapDocNo: Cut50(sapDocNos) is { Length: > 0 } sdn ? sdn : null,
            message: (selection != null ? sentOk : allOk) ? null : r.Message);

=======
        var companyCode = await CompanyNameForPostAsync(module, (Dictionary<string, object?>)doc["header"]!, docId);
        var r = await sap.PostAsync(module, payload);
>>>>>>> develop-mgt
        await using (var conn = await GetDbAsync())
        await using (var tx = await conn.BeginTransactionAsync())
        {
            foreach (var (p, one) in results)
            {
<<<<<<< HEAD
                if (skipped.Contains(p)) continue;   // logged when it was actually created
                await conn.ExecuteAsync("""
                    INSERT ocr.PostLog(DocId,Module,SapDocNo,Endpoint,PayloadJson,Success,Message,PostedBy,SalesOrg)
                    VALUES(@docId,@module,@sapDocNo,@endpoint,@payloadJson,@success,@message,@user,@salesOrg)
                    """, new
                {
                    docId, module, sapDocNo = one.SapDocNo, endpoint = one.Endpoint,
                    payloadJson = JsonSerializer.Serialize(p, PyJson.Options),
                    // A rolled-back invoice is logged as NOT created (AP, 2026-11-16, 5105600313): logged
                    // as created, the next send skipped it as "already created" and the bundle was
                    // marked posted with that supplier invoice missing from SAP.
                    success = one.Success && !rolledBack.Contains(p) ? 1 : 0, message = one.Message, user,
                    // Which company's submission history this belongs to — the poster's own, Admin
                    // included, for the same reason a document is filed under the importer's company.
                    salesOrg = ownCompany,
                }, tx);
            }
            // POSTED only when every supplier's invoice was taken: a partly posted bundle stays
            // open so the person can see it is not finished.
            if (documentComplete)
            {
                // AP/II can produce one SAP invoice per supplier, but Document.SapDocNo is a
                // short single-document field. Keep the first SAP key there; every supplier's
                // full key is already stored in its own PostLog row and returned in the response.
                // The shared SO flow keeps its existing joined-number behavior unchanged.
                var documentSapDocNo = module is "AP" or "II"
                    ? results.Select(x => x.Result.SapDocNo).FirstOrDefault(n => !string.IsNullOrWhiteSpace(n)) ?? ""
                    : Cut50(sapDocNos);
                if (UsesMiroGoodsPostingDate(doc))
                {
                    var goodsHeader = (Dictionary<string, object?>)doc["header"]!;
                    await conn.ExecuteAsync($"""
                        UPDATE {docT} SET PostingDate=CONVERT(date, @postingDate, 23),
                            HeaderJson=JSON_MODIFY(JSON_MODIFY(HeaderJson, '$.postingDate', @postingDate), '$.refMatDocYear', @year)
                        WHERE DocId=@docId
                        """, new { docId, postingDate = goodsHeader.GetStr("postingDate"), year = goodsHeader.GetStr("refMatDocYear") }, tx);
                }
                else if (doc.Get("header") is Dictionary<string, object?> shippingHeader
                    && DocumentRepository.UsesShippingInvoiceDate(module, results[0].Payload.GetStr("CompanyCode"),
                        doc.GetStr("apDocCategory"), shippingHeader))
                {
                    var postingDate = SapClient.SapDateIso(results[0].Payload.GetStr("PostingDate"));
                    await conn.ExecuteAsync($"""
                        UPDATE {docT} SET PostingDate=CONVERT(date, @postingDate, 23),
                            HeaderJson=JSON_MODIFY(HeaderJson, '$.postingDate', @postingDate)
                        WHERE DocId=@docId
                        """, new { docId, postingDate }, tx);
                }
                await conn.ExecuteAsync($"UPDATE {docT} SET Status='POSTED', SapDocNo=@sapDocNo, CompanyCode=@companyCode, PostedAt=SYSDATETIME(), PostedBy=@user, UpdatedAt=SYSDATETIME() WHERE DocId=@docId",
                    new { sapDocNo = documentSapDocNo, companyCode, user, docId }, tx);
            }
=======
                docId, module, sapDocNo = r.SapDocNo, endpoint = r.Endpoint,
                payloadJson = JsonSerializer.Serialize(payload, PyJson.Options), success = r.Success ? 1 : 0, message = r.Message, user,
                // Which company's submission history this belongs to — the poster's own, Admin
                // included, for the same reason a document is filed under the importer's company.
                salesOrg = await OwnCompanyAsync() is { Length: > 0 } own ? own : null,
            }, tx);
            if (r.Success)
                await conn.ExecuteAsync($"UPDATE {docT} SET Status='POSTED', SapDocNo=@sapDocNo, CompanyCode=@companyCode, PostedAt=SYSDATETIME(), {DocumentRepository.JobTaskTimeMsSet}, PostedBy=@user, UpdatedAt=SYSDATETIME() WHERE DocId=@docId",
                    new { sapDocNo = r.SapDocNo, companyCode, user, docId }, tx);
>>>>>>> develop-mgt
            await tx.CommitAsync();
        }
        // Queue the source file for SharePoint (real posts only, not simulation). Best effort:
        // the post is already committed above. Waits in the queue until a target covers it.
        if (documentComplete && !r.Simulated)
        {
            try
            {
                // GLC Sales Order: folder "{CustomerCode}_{CustomerName}" (the GLC target puts year/month
                // in front of it - DateFirst). Other GLC documents keep the default {Company}/{Module}.
                string? subPath = null;
                if (module == "SO" && companyCode == "GLC")
                {
                    var code = doc.GetStr("partnerCode");
                    var hdr = (Dictionary<string, object?>)doc["header"]!;
                    dynamic? cust = code.Length == 0 ? null : await GetDbInstance().QueryOneAsync(
                        "SELECT TOP 1 CompanyNameSAP, CompanyName FROM ocr.Customer WHERE ComcompyCodeSAP=@code " +
                        "ORDER BY CASE WHEN SalesOrg=@org THEN 0 ELSE 1 END", new { code, org = hdr.GetStr("salesOrg") });
                    string name = (string?)cust?.CompanyNameSAP is { Length: > 0 } en ? en
                        : (string?)cust?.CompanyName is { Length: > 0 } th ? th : hdr.GetStr("customerName");
                    subPath = MgtOcr.Api.Services.ZohoArchiveFolder.Build(null, code, name).Customer;
                }
                await archive.EnqueueAsync(docId, docT, companyCode ?? "", module, subPath);
            }
            catch (Exception e)
            {
                logger.LogWarning(e,
                    "Could not queue doc {DocId} for SharePoint (run sql/27 + sql/29?)",
                    docId);
            }
        }
        // What actually happened, supplier by supplier, so a bundle that posted two of three
        // invoices says so instead of reporting only the last attempt.
        var perVendor = results.Select(x => new
        {
            vendor = x.Payload.GetStr("InvoicingParty"),
            invoiceNo = x.Payload.GetStr("SupplierInvoiceIDByInvcgParty"),
            amount = x.Payload.GetStr("InvoiceGrossAmount"),
            success = x.Result.Success && !rolledBack.Contains(x.Payload),
            sapDocNo = rolledBack.Contains(x.Payload) ? "" : x.Result.SapDocNo,
            message = x.Result.Message,
            heldBack = false,
        }).Concat(heldBack.Select(h => new
        {
            vendor = h.GetStr("vendor"), invoiceNo = "", amount = "", success = false,
            sapDocNo = "", message = h.GetStr("message"), heldBack = true,
        })).ToList();
        var summary = payloads.Count > 1
            ? $"{results.Count(x => x.Result.Success)} of {payloads.Count} supplier invoice(s) created"
                + (sapDocNos.Length > 0 ? $": {sapDocNos}" : "")
                + (sentOk ? "" : $" — {r.Message}")
            : r.Message;
        // Lines whose accrual could not be read (a delivery cost the PO holds in USD): say so, so AP
        // sets them to the PO history's figure before posting instead of finding Stock in Trade later.
        var accrualNotes = payloads
            .SelectMany(p => p.GetValueOrDefault("to_SuplrInvcItemPurOrdRef") as System.Collections.IEnumerable is { } list
                ? list.OfType<Dictionary<string, object?>>() : [])
            .Select(l => l.GetValueOrDefault("_accrualUnknown") as string)
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .Distinct()
            .ToList();
        if (accrualNotes.Count > 0) summary += " · ⚠ " + string.Join(" · ", accrualNotes);
        if (rollbackNotes.Count > 0)
            summary += " · ยกเลิกใบที่สร้างไปแล้วในรอบนี้ (Rollback): " + string.Join(", ", rollbackNotes);
        if (heldBack.Count > 0)
            summary = (sentOk && sapDocNos.Length > 0 ? $"ส่งเข้า SAP แล้ว: {sapDocNos}" : summary)
                + " · ยังไม่ส่ง (ข้ามไว้ก่อน): "
                + string.Join(" | ", heldBack.Select(h => $"ผู้ขาย {h.GetStr("vendor")} — {h.GetStr("message")}"));
        // Shipping documents go in PARKED (SupplierInvoicePayload sets SupplierInvoiceStatus "A"):
        // say so, so nobody reads "created" as "posted".
        if (allOk && payloads.Any(p => p.GetStr("SupplierInvoiceStatus") == "A"))
            summary = $"สร้าง Draft (Parked) ใน SAP แล้ว: {sapDocNos} — ยังไม่ Post / Simulate รอ AP ตรวจและ Post เอง";

        var resultDocument = await repo.GetDocumentAsync(docId);
        if (module is "AP" or "II")
            resultDocument["sapDocNos"] = results.Where(x => x.Result.Success && !rolledBack.Contains(x.Payload))
                .Select(x => x.Result.SapDocNo).Where(n => !string.IsNullOrWhiteSpace(n))
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        return Ok(new
        {
            success = selection != null ? sentOk : allOk,
            simulated = r.Simulated,
            sapDocNo = sapDocNos.Length > 0 ? sapDocNos : r.SapDocNo,
            endpoint = r.Endpoint,
            message = summary,
            vendors = perVendor,
            document = resultDocument,
        });
    }

    /// <summary>SapDocNo is a short column; several document numbers joined together can outgrow
    /// it, and the full list is in ocr.PostLog either way.</summary>
    private static string Cut50(string value) => value.Length <= 50 ? value : value[..50];

    // ===================================================================================
    // Sales Order: one document -> one Sales Order PER DELIVERY DATE, sent from the same page
    // (replaces "split into child documents", 5 Oct 2026). Lines are grouped by their delivery date
    // (SoDeliveryGroups); each group is posted as its own SAP Sales Order with the document's own
    // Customer PO number. Each line records the SO it went into (ocr.SalesOrderLine.PostedSoNo,
    // sql/31), so a retry re-sends only the groups whose lines are not posted yet.
    // Status: all groups posted -> POSTED, some -> PARTIAL, none -> MAPPED.
    // PostDocument above is left untouched (AP/II, and SO documents from before this change).
    // ===================================================================================

    // Same mapping context PayloadForAsync builds, without building one payload for the whole document.
    private async Task<(Dictionary<string, object?> Header, List<Dictionary<string, object?>> Lines,
        Dictionary<string, object?> Res, Dictionary<string, object?>? Pm, Dictionary<string, object?> Source)> SoMappingAsync(Dictionary<string, object?> doc)
    {
        var header = (Dictionary<string, object?>)doc["header"]!;
        header["salesOrg"] = await SalesOrgAsync(header, DocIdOf(doc));
        var companyCode = CompanyCodeForSalesOrg(header.GetStr("salesOrg"));
        var masterData = MasterSchema.ForSalesOrg(await masters.LoadForMappingAsync("SO", companyCode), companyCode);
        var lines = (List<Dictionary<string, object?>>)doc["lines"]!;
        await DivisionsByPersonIdAsync(); // loaded here so the sync SoGroupPayload can use it
        var res = MappingEngine.RunMapping("SO", header, lines, masterData, StoredManual(doc), companyCode,
            IsGlcSalesOrg(header.GetStr("salesOrg")));
        var custCode = ((Dictionary<string, object?>)res["header"]!).Get("customer") is Dictionary<string, object?> cr ? cr.GetStr("code") : "";
        var pm = masterData.Customers.FirstOrDefault(c => c.GetStr("CustomerCode") == custCode);
        var source = new Dictionary<string, object?>
        {
            ["docId"] = doc.Get("docId"), ["file"] = doc.Get("fileName"), ["ocrProvider"] = doc.Get("provider"), ["confidence"] = doc.Get("confidence"),
        };
        return (header, lines, res, pm, source);
    }

    // The SAP payload of ONE delivery-date group: the group's lines + their own mapping rows; the
    // header date is set to the group's date (the builder prefers the lines' common date anyway).
    // freight = this Sales Order's share of the document's shipping charge (SoCharges.FreightByGroup).
    private Dictionary<string, object?> SoGroupPayload(SoGroup g, Dictionary<string, object?> header,
        List<Dictionary<string, object?>> lines, Dictionary<string, object?> res, Dictionary<string, object?>? pm,
        Dictionary<string, object?> source, double freight = 0)
    {
        var resLines = (List<Dictionary<string, object?>>)res["lines"]!;
        var gHeader = new Dictionary<string, object?>(header);
        if (g.Date.Length > 0) gHeader["deliveryDate"] = g.Date;
        // Ship-to chosen for this SO Group (header.soGroupShipTos) replaces the document's mapped
        // ship-to for this Sales Order only -- SapPayloadBuilder sends it as the SH partner.
        var gResHeader = new Dictionary<string, object?>((Dictionary<string, object?>)res["header"]!);
        if (SoDeliveryGroups.ShipToFor(header, g.SoGroupNo) is { } groupShipTo
            && groupShipTo.GetStr("code").Trim() is { Length: > 0 } groupShipToCode)
        {
            gResHeader["shipTo"] = new Dictionary<string, object?>
            {
                ["status"] = "manual", ["code"] = groupShipToCode, ["sapCode"] = groupShipToCode,
                ["text"] = groupShipTo.GetStr("name"), ["method"] = $"SO Group {g.SoGroupNo} ship-to",
            };
        }
        var gRes = new Dictionary<string, object?>(res)
        {
            ["header"] = gResHeader,
            ["lines"] = g.Indexes.Select(i => resLines[i]).ToList(),
        };
        return SapPayloadBuilder.BuildPayload(config, "SO", gHeader, g.Indexes.Select(i => lines[i]).ToList(), gRes, pm, source,
            _divisionsByPersonId, freight);
    }

    // PersonID -> Ms_User.Division, for the Sales Order header SalesGroup (Division of the first
    // line's Sales Employee — see SapPayloadBuilder). Loaded once per request. Best-effort: if the
    // user database can't be read, the payload just falls back to header.salesGroup as before.
    private IReadOnlyDictionary<string, string>? _divisionsByPersonId;
    private async Task<IReadOnlyDictionary<string, string>?> DivisionsByPersonIdAsync()
    {
        if (_divisionsByPersonId != null) return _divisionsByPersonId;
        try { _divisionsByPersonId = await users.GetDivisionsByPersonIdAsync(); }
        catch (Exception ex) { logger.LogWarning(ex, "Could not load Ms_User divisions for Sales Group"); }
        return _divisionsByPersonId;
    }

    // GET /api/documents/{id}/so-posts -- the delivery-date groups of this Sales Order and the send
    // state of each (posted SO no. / last error) for the Step 3 panel. Before sql/31 is run the
    // columns don't exist yet: groups come back with no state rather than failing the page.
    [HttpGet("api/documents/{docId:int}/so-posts")]
    public async Task<IActionResult> SoPostList(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("module") != "SO") throw new HttpApiException(400, "Only Sales Order documents have delivery-date groups");
        var docHeader = (Dictionary<string, object?>)doc["header"]!;
        // GLC leaves the freight line out of the groups (it is not an item of any Sales Order).
        var glc = IsGlcSalesOrg(await SalesOrgAsync(docHeader, docId));
        var groups = SoDeliveryGroups.Build(docHeader, (List<Dictionary<string, object?>>)doc["lines"]!, skipCharges: glc);
        List<SoGroupState> states;
        try
        {
            states = await soPosts.GroupStatesAsync(docId, groups);
        }
        catch (Microsoft.Data.SqlClient.SqlException ex)
        {
            logger.LogWarning(ex,
                "Could not load Sales Order post states for document {DocId}; returning empty states",
                docId);
            states = groups
                .Select(g => new SoGroupState(g.Key, g.ItemNos, false, null, null, null))
                .ToList();
        }
        return Ok(new { groups = states });
    }

    // GET /api/documents/{id}/payload-so -- View Payload: one SAP payload per delivery-date group.
    [HttpGet("api/documents/{docId:int}/payload-so")]
    public async Task<IActionResult> SoPayloadPreview(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("module") != "SO") throw new HttpApiException(400, "Only Sales Order documents");
        var (header, lines, res, pm, source) = await SoMappingAsync(doc);
        var glc = IsGlcSalesOrg(header.GetStr("salesOrg"));
        var groups = SoDeliveryGroups.Build(header, lines, skipCharges: glc);
        var freight = glc ? SoCharges.FreightByGroup(header, lines, groups) : new Dictionary<string, double>();
        return Ok(new
        {
            pass = res.Get("pass"), errors = res["errors"],
            freightTotal = glc ? SoCharges.TotalFreight(lines) : 0,
            payloads = groups.Select(g => new
            {
                key = g.Key, soGroup = g.SoGroupNo, deliveryDate = g.Date, itemNos = g.ItemNos,
                freight = freight.GetValueOrDefault(g.Key),
                payload = SoGroupPayload(g, header, lines, res, pm, source, freight.GetValueOrDefault(g.Key)),
            }),
        });
    }

    // POST /api/documents/{id}/post-so -- GLC: send every delivery-date group that has not been
    // posted yet as its own SAP Sales Order. Groups already posted are skipped (no duplicates);
    // every group is attempted even if an earlier one fails, and each result is recorded.
    [HttpPost("api/documents/{docId:int}/post-so")]
    public async Task<IActionResult> PostSalesOrderGroups(int docId)
    {
        var doc = await repo.GetDocumentAsync(docId);
        if (doc.GetStr("module") != "SO") throw new HttpApiException(400, "Only Sales Order documents");
        var status = doc.GetStr("status");
        if (status == "POSTED") throw new HttpApiException(400, $"This document has already been posted to SAP ({doc.GetStr("sapDocNo")})");
        if (status == "SPLIT") throw new HttpApiException(400, "This document was split into separate documents — send those instead");
        if (status != "PARTIAL" && (status != "MAPPED" || doc.GetStr("mapStatus") != "PASS"))
            throw new HttpApiException(400, "Mapping must pass before posting to SAP");
        // Only GLC Sales Orders go to SAP; MGT's go to Zoho CRM (ZohoSalesOrderController).
        if (!IsGlcSalesOrg(await SalesOrgAsync((Dictionary<string, object?>)doc["header"]!, docId)))
            throw new HttpApiException(400, "This Sales Order belongs to MGT — it is sent to Zoho CRM, not SAP");

        var (header, lines, res, pm, source) = await SoMappingAsync(doc);
        if (res.Get("pass") is not true)
            throw new HttpApiException(400, $"Mapping has not passed — {((List<Dictionary<string, object?>>)res["errors"]!).Count} missing item(s)");

        // GLC: every line carries its own Sales Employee (SAP item field YY1_SDSalesEmployeeI_SDI),
        // and the header Sales Group comes from the first line's -- so each line must have one.
        var noSalesEmployee = lines
            .Where(l => l.GetStr("extCode") is not ("WHT" or "VAT")
                        && !SoCharges.IsFreight(l) // a freight charge is not an item, it has no Sales Employee
                        && (l.Get("extra") as Dictionary<string, object?>).GetStr("salesEmployee").Trim().Length == 0)
            .Select(l => l.Get("itemNo")?.ToString() ?? "?").ToList();
        if (noSalesEmployee.Count > 0)
            throw new HttpApiException(400, $"Pick the Sales Employee for item {string.Join(", ", noSalesEmployee)} — it is required for SAP");

        var user = await ActorAsync();
        var companyCode = await CompanyNameForPostAsync("SO", header, docId);
        var salesOrg = DeploymentCompany.SalesOrg(config); // this site's company (DeploymentCompany)
        var groups = SoDeliveryGroups.Build(header, lines, skipCharges: true); // this endpoint is GLC only
        var freightByGroup = SoCharges.FreightByGroup(header, lines, groups);
        if (groups.Count == 0)
            throw new HttpApiException(400, "This document has no items to send — only a freight charge");

        // One send at a time per document (double click, second tab): see TryClaimAsync.
        var previousStatus = await soPosts.TryClaimAsync(docId)
            ?? throw new HttpApiException(409, "This Sales Order is being sent right now — wait a moment, then refresh the page");
        try
        {
            var states = (await soPosts.GroupStatesAsync(docId, groups)).ToDictionary(x => x.Key);
            var alreadyRecorded = states.Values.Where(s => s.Posted && !string.IsNullOrEmpty(s.DocNo)).Select(s => s.DocNo!).ToHashSet();
            var results = new List<object>();
            foreach (var g in groups)
            {
                var hasState = states.TryGetValue(g.Key, out var done);
                if (hasState && done!.Posted)
                {
                    results.Add(new { key = g.Key, itemNos = g.ItemNos, success = true, skipped = true, docNo = done.DocNo, message = "Already posted" });
                    continue;
                }
                var payload = SoGroupPayload(g, header, lines, res, pm, source, freightByGroup.GetValueOrDefault(g.Key));
                SapPostResult r;

                // The previous attempt of this group failed. A timeout can fail AFTER SAP created the
                // order, so look for it before sending again (same sold-to, customer PO, delivery date
                // and materials, created in the last 7 days, not recorded on this document yet).
                string? existing = null;
                var po = payload.GetStr("PurchaseOrderByCustomer");
                if (hasState && !string.IsNullOrEmpty(done!.Error) && po.Trim() is { Length: > 0 } and not "-")
                {
                    var materials = (payload.Get("to_Item") as IEnumerable<object>)?
                        .OfType<Dictionary<string, object?>>().Select(i => i.GetStr("Material")).ToList() ?? [];
                    existing = await HttpContext.RequestServices.GetRequiredService<SapSalesOrderClient>()
                        .FindExistingOrderAsync(payload.GetStr("SoldToParty"), po, g.Date.Length > 0 ? g.Date : null,
                            materials, DateTime.UtcNow.AddDays(-7), alreadyRecorded);
                }
                if (existing is not null)
                {
                    r = new SapPostResult(true, false, existing, SapPayloadBuilder.SoEndpoint,
                        $"Already in SAP as {existing} (created by an earlier attempt that reported an error) — not sent again");
                }
                else
                {
                    try
                    {
                        r = await sap.PostAsync("SO", payload);
                    }
                    catch (Exception ex)
                    {
                        logger.LogError(ex,
                            "SAP Sales Order post failed for document {DocId}, group {Group}, items {ItemNos}",
                            docId, g.Key, string.Join(",", g.ItemNos));
                        r = new SapPostResult(false, false, "", SapPayloadBuilder.SoEndpoint, ex.Message);
                    }
                }
                if (r.Success && !string.IsNullOrEmpty(r.SapDocNo)) alreadyRecorded.Add(r.SapDocNo);
                await soPosts.RecordAsync(docId, "SO", g.ItemNos, r.Success, r.SapDocNo, r.Message,
                    r.Endpoint, JsonSerializer.Serialize(payload, PyJson.Options), user, salesOrg);
                results.Add(new { key = g.Key, itemNos = g.ItemNos, success = r.Success, skipped = false, docNo = r.SapDocNo, message = r.Message, simulated = false });
            }
            var newStatus = await soPosts.FinalizeAsync(docId, groups, companyCode, user);
            // Release before reading the document back so the response never shows POSTING.
            await soPosts.ReleaseAsync(docId, previousStatus);
            if (newStatus == "POSTED") await EnqueueSoArchiveAsync(docId, doc, header, companyCode);
            return Ok(new { status = newStatus, simulated = false, results, document = await repo.GetDocumentAsync(docId) });
        }
        finally
        {
            await soPosts.ReleaseAsync(docId, previousStatus);
        }
    }

    // Queue the source file for SharePoint once every group is posted (same folder rule as PostDocument).
    private async Task EnqueueSoArchiveAsync(int docId, Dictionary<string, object?> doc, Dictionary<string, object?> hdr, string? companyCode)
    {
        try
        {
            string? subPath = null;
            if (companyCode == "GLC")
            {
                var code = doc.GetStr("partnerCode");
                dynamic? cust = code.Length == 0 ? null : await GetDbInstance().QueryOneAsync(
                    "SELECT TOP 1 CompanyNameSAP, CompanyName FROM ocr.Customer WHERE ComcompyCodeSAP=@code " +
                    "ORDER BY CASE WHEN SalesOrg=@org THEN 0 ELSE 1 END", new { code, org = hdr.GetStr("salesOrg") });
                string name = (string?)cust?.CompanyNameSAP is { Length: > 0 } en ? en
                    : (string?)cust?.CompanyName is { Length: > 0 } th ? th : hdr.GetStr("customerName");
                subPath = MgtOcr.Api.Services.ZohoArchiveFolder.Build(null, code, name).Customer;
            }
            await archive.EnqueueAsync(docId, DocumentTables.For("SO").Doc, companyCode ?? "", "SO", subPath);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Could not queue doc {DocId} for SharePoint (run sql/27 + sql/29?)", docId);
        }
    }

    // ---- small local helpers (avoid threading Db through every method signature) ----
    private Db GetDbInstance() => HttpContext.RequestServices.GetRequiredService<Db>();
    private Task<Microsoft.Data.SqlClient.SqlConnection> GetDbAsync() => GetDbInstance().OpenAsync();

    /// <summary>Runs <paramref name="run"/> holding an exclusive SQL Server application lock for this
    /// document and kind ("POST", "JV"); a second caller while it is held gets 409 at once.</summary>
    private async Task<IActionResult> WithDocLockAsync(string kind, int docId, string busyMessage, Func<Task<IActionResult>> run)
    {
        var resource = $"MgtOcr:{kind}:{docId}";
        await using var lockConn = await GetDbAsync();
        var rc = await lockConn.ExecuteScalarAsync<int>("""
            DECLARE @r int;
            EXEC @r = sp_getapplock @Resource=@resource, @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=0;
            SELECT @r;
            """, new { resource });
        if (rc < 0) throw new HttpApiException(409, busyMessage);
        try
        {
            return await run();
        }
        finally
        {
            try
            {
                await lockConn.ExecuteAsync("EXEC sp_releaseapplock @Resource=@resource, @LockOwner='Session'", new { resource });
            }
            catch (Exception e)
            {
                logger.LogWarning(e, "[Lock] Could not release {Resource}; it goes with the connection", resource);
            }
        }
    }

    private static bool DictEquals(Dictionary<string, object?> a, Dictionary<string, object?> b) =>
        JsonSerializer.Serialize(a) == JsonSerializer.Serialize(b);
    private static Dictionary<string, object?> WithoutGroupShipTos(Dictionary<string, object?> h)
    {
        var copy = new Dictionary<string, object?>(h);
        copy.Remove("soGroupShipTos");
        copy.Remove("vatMode");
        // Picking / changing the Requested Delivery Date isn't a customer or ship-to edit either -
        // it must not drop the customer / ship-to the person already chose (15 Oct 2026).
        copy.Remove("deliveryDate");
        copy.Remove("poDate");
        copy.Remove("soGroupFreight"); // Step 3 freight split per Sales Order
        return copy;
    }
    private static bool ListEquals(List<object?> a, List<Dictionary<string, object?>> b) =>
        JsonSerializer.Serialize(a) == JsonSerializer.Serialize(b);
}
