using MgtOcr.Api.Auth;
using MgtOcr.Core.Auth;
using MgtOcr.Core.Json;
using MgtOcr.Core.Config;
using MgtOcr.Data;
using MgtOcr.Ocr;

var builder = WebApplication.CreateBuilder(args);
// User Secrets (right-click project > Manage User Secrets) are normally loaded only when the
// environment is "Development". Load them always, so a secret such as
// Archive:Targets:0:ClientSecret works however the app is started on this machine. On a server
// without a secrets.json this does nothing; environment variables still override it.
builder.Configuration.AddUserSecrets(typeof(Program).Assembly, optional: true);
builder.Configuration.AddEnvironmentVariables();

// Configuration now comes from appsettings.json (+ appsettings.{Environment}.json and
// environment variables, merged by the .NET config system — env vars use "__" for nesting,
// e.g. Database__Password, and override the JSON for production/secret injection).
// repoRoot is still used for the uploads folder, the bundled tessdata, and webfront/dist.
var cfg = builder.Configuration;
var repoRoot = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "..", ".."));

string Get(string key, string fallback = "") => (cfg[key] ?? fallback).Trim();
bool GetBool(string key, bool fallback) => bool.TryParse(Get(key), out var b) ? b : fallback;
int GetInt(string key, int fallback) => int.TryParse(Get(key), out var n) ? n : fallback;
// "dev" -> "Dev", "prod" -> "Prod" — matches the BaseUrl_Dev/BaseUrl_Prod key casing regardless
// of how the environment name is cased in config.
string Cap(string s) => s.Length == 0 ? s : char.ToUpperInvariant(s[0]) + s[1..].ToLowerInvariant();

// AddMgtOcrAuth() has to report what it enabled (or loudly warn that it did not) before the host
// exists, so it gets its own short-lived logger rather than writing to Console directly.
using var startupLoggerFactory = LoggerFactory.Create(b => b.AddConsole());
var startupLog = startupLoggerFactory.CreateLogger("MgtOcr.Startup");

// Blank TenantId entries are kept rather than filtered here — AppConfig.ConfiguredTenants does the
// filtering, so appsettings.json can carry a placeholder row for the company that is not live yet.
var authTenants = cfg.GetSection("AzureAd:Tenants").Get<AuthTenant[]>() ?? [];

// Auto-detection: if Ocr:TesseractCmd / Ocr:TessdataPrefix aren't set explicitly, fall back to
// the well-known local install path this project already ships with.
var defaultTesseractCmd = @"C:\Program Files\Tesseract-OCR\tesseract.exe";
var tesseractCmd = Get("Ocr:TesseractCmd");
if (tesseractCmd == "" && File.Exists(defaultTesseractCmd)) tesseractCmd = defaultTesseractCmd;
// Where uploaded documents are kept. On a developer machine this is the repo's own uploads
// folder, which is why it was hard-coded — but a deployment publishes the app somewhere else
// entirely and that folder does not travel with it, so a published site would quietly write the
// files under whatever ..\..\.. happens to resolve to and lose them. Storage:UploadDir in
// appsettings (or Storage__UploadDir in the environment) now names a real, backed-up folder on
// the server; the repo folder stays the fallback so nothing changes for local work.
var uploadDir = Get("Storage:UploadDir");
uploadDir = uploadDir.Length > 0 ? Path.GetFullPath(uploadDir) : Path.Combine(repoRoot, "uploads");

var defaultTessdata = Path.Combine(repoRoot, "tessdata");
var tessdataPrefix = Get("Ocr:TessdataPrefix");
if (tessdataPrefix == "" && Directory.Exists(defaultTessdata)) tessdataPrefix = defaultTessdata;

// Sap:BusinessPartner, Sap:SalesOrder, Sap:Product and ZohoConfig each carry a "dev"/"prod"
// (Sap) or "sandbox"/"prod" (Zoho) pair of value sets plus their own switch key, so flipping ONE
// value in appsettings.json (or an env-var override, e.g. Sap__ActiveEnvironment=prod) moves
// every SAP integration's target environment together without editing URLs/secrets in place.
var sapBpEnv = Get("Sap:ActiveEnvironment", "dev");
// Writes can target a different tenant from reads: Sap:WriteEnvironment overrides
// Sap:ActiveEnvironment for the POST path only (see AppConfig.SapWriteBaseUrl). Leave it unset
// and writes go wherever reads go, which is how this behaved before the split.
var sapWriteEnv = Get("Sap:WriteEnvironment", sapBpEnv);
// Supplier-invoice posting and the PO lookup that feeds it keep their own environment keys, both
// defaulting to dev. Everything else can be switched to prod together without those two following
// along: this is the pair that would create documents in the live tenant.
var sapSupplierInvoiceEnv = Get("Sap:SupplierInvoice:ActiveEnvironment", "dev");
var sapPurchaseOrderEnv = Get("Sap:PurchaseOrder:ActiveEnvironment", sapSupplierInvoiceEnv);
var zohoEnv = Get("ZohoConfig:ActiveEnvironment", "sandbox");
startupLog.LogInformation("[CONFIG] Sap active environment (BusinessPartner/SalesOrder/Product/Billing) = {Env}", sapBpEnv);
startupLog.LogInformation("[CONFIG] Sap SupplierInvoice environment (documents CREATED in SAP) = {Env}", sapSupplierInvoiceEnv);
startupLog.LogInformation("[CONFIG] Sap WRITE environment (documents posted to SAP) = {Env}{Note}",
    sapWriteEnv,
    string.Equals(sapWriteEnv, sapBpEnv, StringComparison.OrdinalIgnoreCase)
        ? ""
        : $"  <-- reads come from '{sapBpEnv}', nothing is created there");
startupLog.LogInformation("[CONFIG] ZohoConfig active environment = {Env}", zohoEnv);

var appConfig = new AppConfig
{
    DbServer = Get("Database:Server", @"1P69044\SQLEXPRESS"),
    DbName = Get("Database:Name", "MGT_Document_OCR"),
    DbUser = Get("Database:User", "sa"),
    DbPassword = cfg["Database:Password"] ?? "", // not trimmed — a password may contain spaces
    DbDriver = Get("Database:Driver", "ODBC Driver 17 for SQL Server"),
    // Prefer a full ConnectionStrings entry (ConnectionStrings:Default, then dbDW) if present.
    DbConnectionString = (cfg.GetConnectionString("Default") ?? cfg.GetConnectionString("dbDW") ?? "").Trim(),
    AppHost = Get("App:Host", "0.0.0.0"),
    AppPort = int.TryParse(Get("App:Port", "8091"), out var p) ? p : 8091,
    OwnCompanyKeywords = Get("App:OwnCompanyKeywords", "MEGACHEM").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries),
    OwnTaxId = Get("App:OwnTaxId"),
    OcrProvider = Get("Ocr:Provider", "auto"),
    TesseractCmd = tesseractCmd,
    TessdataPrefix = tessdataPrefix,
    AzureDiEndpoint = Get("Ocr:AzureDiEndpoint"),
    AzureDiKey = Get("Ocr:AzureDiKey"),
    AnthropicApiKey = Get("Ocr:AnthropicApiKey"),
    AnthropicModel = Get("Ocr:AnthropicModel", "claude-sonnet-5"),
    TyphoonApiKey = Get("Ocr:TyphoonApiKey"),
    TyphoonModel = Get("Ocr:TyphoonModel", "typhoon-ocr"),
    GeminiApiKey = Get("Ocr:GeminiApiKey"),
    GeminiModel = Get("Ocr:GeminiModel", "gemini-2.5-flash"),
    OcrRecordPositions = GetBool("Ocr:Positions:Enabled", true),
    OcrChunkParallelism = GetInt("Ocr:ChunkParallelism", 3),
    OcrPageMemoryMode = Get("Ocr:PageMemory:Mode", "on").ToLowerInvariant(),
    OcrPageMemoryMinPages = GetInt("Ocr:PageMemory:MinPages", 2),
    OcrPageMemoryModel = Get("Ocr:PageMemory:Model"),
    OcrPageMemoryBackfill = GetBool("Ocr:PageMemory:Backfill", false),
    OcrPageMemoryBackfillClassify = GetInt("Ocr:PageMemory:BackfillClassify", 0),
    DuplicateCopyUnchecked = GetBool("Ocr:Duplicate:CopyUnchecked", false),
    OcrPositionHints = GetBool("Ocr:PositionHints:Enabled", true),
    OcrThinkingBudget = int.TryParse(Get("Ocr:ThinkingBudget"), out var thinkBudget) ? thinkBudget : null,
    OcrThinkingLevel = Get("Ocr:ThinkingLevel"),
    OpenAiApiKey = Get("Ocr:OpenAiApiKey"),
    OpenAiModel = Get("Ocr:OpenAiModel", "gpt-4o"),
    PaddleOcrCmd = Get("Ocr:PaddleOcrCmd"),
    PaddleOcrLang = Get("Ocr:PaddleOcrLang", "th"),
    PaddleOcrDevice = Get("Ocr:PaddleOcrDevice"),
    PaddleOcrMaxPages = int.TryParse(Get("Ocr:PaddleOcrMaxPages", "10"), out var pdMax) ? pdMax : 10,
    PaddleOcrTimeoutSec = int.TryParse(Get("Ocr:PaddleOcrTimeoutSec", "300"), out var pdTo) ? pdTo : 300,
    SapBaseUrl = Get("Sap:BaseUrl"),
    SapUser = Get("Sap:User"),
    SapPassword = cfg["Sap:Password"] ?? "",
    SapClient = Get("Sap:Client", "100"),
    SapCompanyCode = Get("Sap:CompanyCode", "1000"),
    SapDefaultPlant = Get("Sap:DefaultPlant", "1000"),
    // "BaseUrl_Dev"/"BaseUrl_Prod" per sapBpEnv above, falling back to the old flat "BaseUrl"
    // key so an appsettings.json that hasn't been split into Dev/Prod yet still works.
    SapBusinessPartnerBaseUrl = Get($"Sap:BusinessPartner:BaseUrl_{Cap(sapBpEnv)}", Get("Sap:BusinessPartner:BaseUrl")),
    SapSupplierInvoiceBusinessPartnerBaseUrl = Get($"Sap:BusinessPartner:BaseUrl_{Cap(sapSupplierInvoiceEnv)}",
        string.Equals(sapSupplierInvoiceEnv, sapBpEnv, StringComparison.OrdinalIgnoreCase) ? Get("Sap:BusinessPartner:BaseUrl") : ""),
    SapBusinessPartnerAuthHeader = Get("Sap:BusinessPartner:AuthHeader"),
    SapSalesOrderBaseUrl = Get($"Sap:SalesOrder:BaseUrl_{Cap(sapBpEnv)}", Get("Sap:SalesOrder:BaseUrl")),
    // Same keys, resolved against the write environment — used only by SapClient.PostAsync.
    ExportCompanyName = Get("Export:CompanyName", "GREEN LEAF CHEMICAL CO., LTD."),
    InputVatLine1Account = Get("Export:InputVat:Line1Account", "11720000"),
    InputVatLine2Account = Get("Export:InputVat:Line2Account", "11730000"),
    JournalVoucherStartRunning = long.TryParse(Get("Export:JournalVoucher:StartRunning", "1000000"), out var jvRun) ? jvRun : 1000000,
    SapWriteEnvironment = sapWriteEnv,
    SapWriteBaseUrl = Get($"Sap:BaseUrl_{Cap(sapWriteEnv)}", Get("Sap:BaseUrl")),
    SapSalesOrderWriteBaseUrl = Get($"Sap:SalesOrder:BaseUrl_{Cap(sapWriteEnv)}", Get("Sap:SalesOrder:BaseUrl")),
    SapSalesOrderAuthHeader = Get("Sap:SalesOrder:AuthHeader"),
    SapSalesOrderPriceConditionType = Get("Sap:SalesOrder:PriceConditionType", "ZPR0"),
    SapSalesOrderFreightConditionType = Get("Sap:SalesOrder:FreightConditionType", "ZFHD"),
    SapSalesOrderItemNoteTextId = Get("Sap:SalesOrder:ItemNoteTextId", "ZI01"),
    SapSalesOrderItemNoteLanguages = Get("Sap:SalesOrder:ItemNoteLanguages", "TH,EN"),
    SapProductBaseUrl = Get($"Sap:Product:BaseUrl_{Cap(sapBpEnv)}", Get("Sap:Product:BaseUrl")),
    SapProductAuthHeader = Get("Sap:Product:AuthHeader"),
    SapBillingBaseUrl = Get($"Sap:Billing:BaseUrl_{Cap(sapBpEnv)}", Get("Sap:Billing:BaseUrl")),
    SapBillingAuthHeader = Get("Sap:Billing:AuthHeader"),
    SapSupplierInvoiceBaseUrl = Get($"Sap:SupplierInvoice:BaseUrl_{Cap(sapSupplierInvoiceEnv)}"),
    SapSupplierInvoiceAuthHeader = Get("Sap:SupplierInvoice:AuthHeader", Get("Sap:BusinessPartner:AuthHeader")),
    SapSupplierInvoiceVendorMap = cfg.GetSection($"Sap:SupplierInvoice:VendorMap_{Cap(sapSupplierInvoiceEnv)}")
        .GetChildren()
        .Where(c => !string.IsNullOrWhiteSpace(c.Value))
        .ToDictionary(c => c.Key.Trim(), c => c.Value!.Trim(), StringComparer.OrdinalIgnoreCase),
    SapSupplierInvoiceTaxBaseClearingAccount = Get("Sap:SupplierInvoice:TaxBaseClearingAccount"),
    SapSupplierInvoiceTestReferenceSuffix = string.Equals(Get("Sap:SupplierInvoice:TestReferenceSuffix"), "true", StringComparison.OrdinalIgnoreCase),
    SapSupplierInvoiceMatDocMap = cfg.GetSection($"Sap:SupplierInvoice:MatDocMap_{Cap(sapSupplierInvoiceEnv)}")
        .GetChildren()
        .Where(c => !string.IsNullOrWhiteSpace(c.Value))
        .ToDictionary(c => c.Key.Trim(), c => c.Value!.Trim(), StringComparer.OrdinalIgnoreCase),
    SapPurchaseOrderBaseUrl = Get($"Sap:PurchaseOrder:BaseUrl_{Cap(sapPurchaseOrderEnv)}"),
    SapMaterialDocumentBaseUrl = Get($"Sap:MaterialDocument:BaseUrl_{Cap(sapPurchaseOrderEnv)}"),
    SapMaterialDocumentAuthHeader = Get("Sap:MaterialDocument:AuthHeader", Get("Sap:PurchaseOrder:AuthHeader")),
    SapJournalEntryAuthHeader = Get("Sap:JournalEntry:AuthHeader",
        Get("Sap:SupplierInvoice:AuthHeader", Get("Sap:BusinessPartner:AuthHeader"))),
    SapJournalEntryTaxConditionType = cfg.GetSection("Sap:JournalEntry:TaxConditionType").GetChildren()
        .Where(c => !string.IsNullOrWhiteSpace(c.Value))
        .ToDictionary(c => c.Key, c => c.Value!.Trim(), StringComparer.OrdinalIgnoreCase),
    SapJournalEntryTaxItemClassification = cfg.GetSection("Sap:JournalEntry:TaxItemClassification").GetChildren()
        .Where(c => !string.IsNullOrWhiteSpace(c.Value))
        .ToDictionary(c => c.Key, c => c.Value!.Trim(), StringComparer.OrdinalIgnoreCase),
    SapSupplierInvoiceEnvironment = sapSupplierInvoiceEnv,
    SapPurchaseOrderAuthHeader = Get("Sap:PurchaseOrder:AuthHeader", Get("Sap:BusinessPartner:AuthHeader")),
    // MGT/GLC: SalesOrganization/CompanyCode/DefaultPlant per company (see CompanyProfile).
    // Defaults match what was already hardcoded per-module before this existed, so an
    // appsettings.json without these sections still behaves exactly as before.
    Companies =
    [
        new CompanyProfile("MGT", Get("MGT:SalesOrganization", "1000"), Get("MGT:CompanyCode", "1000"), Get("MGT:DefaultPlant", "1100"), Get("MGT:AuthorizationGroup", "0001")),
        new CompanyProfile("GLC", Get("GLC:SalesOrganization", "2000"), Get("GLC:CompanyCode", "2000"), Get("GLC:DefaultPlant", "2100"), Get("GLC:AuthorizationGroup", "0002")),
    ],
    ZohoAccountsUrl = Get($"ZohoConfig:{zohoEnv}:AccountsUrl", "https://accounts.zoho.com"),
    ZohoApiDomain = Get($"ZohoConfig:{zohoEnv}:ApiDomain", "https://www.zohoapis.com"),
    ZohoWebUrl = Get($"ZohoConfig:{zohoEnv}:WebUrl"),
    ZohoClientId = Get($"ZohoConfig:{zohoEnv}:ClientId"),
    ZohoClientSecret = cfg[$"ZohoConfig:{zohoEnv}:ClientSecret"] ?? "", // not trimmed — a secret may (rarely) matter byte-for-byte
    ZohoRefreshToken = Get($"ZohoConfig:{zohoEnv}:RefreshToken"),
    AuthTenants = authTenants,
    AuthAudience = Get("AzureAd:Audience"),
    AuthRequiredScope = Get("AzureAd:RequiredScope", "access_as_user"),
    UserDatabase = Get("AzureAd:UserDatabase", "MGT_Datawarehouse"),
    DevFallbackEmail = Get("AzureAd:DevFallbackEmail"),
    LocalAuthSigningKey = Get("Auth:JwtSigningKey"),
    LocalAuthIssuer = Get("Auth:Issuer", "mgtocr"),
    LocalAuthAudience = Get("Auth:Audience", "mgtocr"),
    LocalAuthLifetimeMinutes = int.TryParse(Get("Auth:LifetimeMinutes", "480"), out var lm) ? lm : 480,
    UploadDir = uploadDir,
    ArchiveEnabled = GetBool("Archive:Enabled", false),
    ArchiveIntervalSeconds = GetInt("Archive:IntervalSeconds", 60),
    ArchiveBatchSize = GetInt("Archive:BatchSize", 20),
    ArchiveMaxAttempts = GetInt("Archive:MaxAttempts", 5),
    ArchiveTargets = cfg.GetSection("Archive:Targets").Get<SharePointTarget[]>() ?? [],
    CompressEnabled = GetBool("Archive:CompressEnabled", false),
    CompressDpi = GetInt("Archive:CompressDpi", 150),
    CompressQuality = GetInt("Archive:CompressQuality", 75),
    CompressImageMaxPx = GetInt("Archive:CompressImageMaxPx", 2000),
    CompressMinAgeMinutes = GetInt("Archive:CompressMinAgeMinutes", 0),
    CompressMinBytes = GetInt("Archive:CompressMinBytes", 150000),
    CompressMinSavingPercent = GetInt("Archive:CompressMinSavingPercent", 15),
    CleanupEnabled = GetBool("Archive:CleanupEnabled", false),
    CleanupDryRun = GetBool("Archive:CleanupDryRun", true),
    CleanupIntervalMinutes = GetInt("Archive:CleanupIntervalMinutes", 60),
    CleanupGraceHours = GetInt("Archive:CleanupGraceHours", 24),
    CleanupDraftDays = GetInt("Archive:CleanupDraftDays", 30),
    CleanupDraftHours = GetInt("Archive:CleanupDraftHours", 0),
    CleanupGraceMinutes = GetInt("Archive:CleanupGraceMinutes", 0),
    CleanupDraftMinutes = GetInt("Archive:CleanupDraftMinutes", 0),
    CleanupModules = Get("Archive:CleanupModules", "SO")
        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
        .Select(s => s.ToUpperInvariant()).ToArray(),
    CleanupFailedDays = GetInt("Archive:CleanupFailedDays", 7),
    CleanupOrphanDays = GetInt("Archive:CleanupOrphanDays", 0),
};
Directory.CreateDirectory(appConfig.UploadDir);
startupLog.LogInformation("Uploaded documents are stored in {UploadDir}", appConfig.UploadDir);

builder.Services.AddSingleton(appConfig);
builder.Services.AddSingleton<DbConnectionFactory>();
builder.Services.AddSingleton<Db>();
builder.Services.AddSingleton<MasterRepository>();
builder.Services.AddSingleton<OcrEngine>();
builder.Services.AddSingleton(sp => new DocumentRepository(sp.GetRequiredService<Db>()));
builder.Services.AddSingleton<UserSessionRepository>();
builder.Services.AddSingleton<MgtOcr.Api.Auth.SingleSessionService>();
// Batch OCR queue: a job table + background worker that reads uploaded files off the main request
// thread (many files at once would otherwise time out the upload request and hit the OCR rate limit).
builder.Services.AddSingleton<OcrJobRepository>();
builder.Services.AddSingleton<JobLogRepository>();
builder.Services.AddHttpClient(nameof(MgtOcr.Api.Services.SapUsdThbWorker));
builder.Services.AddHostedService<MgtOcr.Api.Services.SapUsdThbWorker>();
// Page memory for AP bundles (sql/43_page_memory.sql): which page of a bundle is what.
builder.Services.AddSingleton<MgtOcr.Api.Services.PageMemoryStore>();
builder.Services.AddSingleton<MgtOcr.Api.Services.WhtVendorRules>();
// Same file uploaded again (sql/44_file_hash.sql): copy the checked earlier document, warn on a re-post.
builder.Services.AddSingleton<MgtOcr.Api.Services.FileDuplicateStore>();
// Off unless Ocr:PageMemory:Backfill=true: fills ocr.DocPageMap for documents read before it existed.
builder.Services.AddHostedService<MgtOcr.Api.Services.PageMemoryBackfillWorker>();
builder.Services.AddSingleton<MgtOcr.Api.Services.DocumentIngestService>();
builder.Services.AddHostedService<MgtOcr.Api.Services.OcrQueueWorker>();
// Step 3 send queue (sql/32_sap_post_queue.sql): one document to SAP at a time, first come first served.
builder.Services.AddSingleton<SapPostQueueRepository>();
builder.Services.AddHostedService<MgtOcr.Api.Services.SapPostQueueWorker>();
// Upload lifecycle: archive posted documents' files to SharePoint, then remove the local copy.
// Both workers exit immediately unless Archive:Enabled / Archive:CleanupEnabled are true.
builder.Services.AddHttpClient(nameof(MgtOcr.Api.Services.GraphArchiveClient));
builder.Services.AddSingleton<FileArchiveRepository>();
// Per-delivery-date Sales Order posting results (sql/31_so_post_group.sql).
builder.Services.AddSingleton<SalesOrderPostRepository>();
builder.Services.AddSingleton<MgtOcr.Api.Services.GraphArchiveClient>();
builder.Services.AddSingleton<MgtOcr.Api.Services.CompressionState>();
builder.Services.AddHostedService<MgtOcr.Api.Services.FileCompressWorker>();
builder.Services.AddHostedService<MgtOcr.Api.Services.FileArchiveWorker>();
builder.Services.AddHostedService<MgtOcr.Api.Services.FileCleanupWorker>();
builder.Services.AddScoped<MgtOcr.Api.Auth.DepartmentAccessFilter>();
builder.Services.AddHttpClient<MgtOcr.Sap.SapClient>();
builder.Services.AddHttpClient<MgtOcr.Sap.SapBusinessPartnerClient>();
builder.Services.AddHttpClient<MgtOcr.Sap.SapProductClient>();
builder.Services.AddHttpClient<MgtOcr.Sap.SapBillingClient>();
builder.Services.AddHttpClient<MgtOcr.Sap.SapSalesOrderClient>();
// Read-only purchase-order lookup, so a supplier invoice posted against a PO can name the PO's
// real item numbers instead of a guess.
builder.Services.AddHttpClient<MgtOcr.Sap.SapPurchaseOrderClient>();
// Singleton (not AddHttpClient<T>, unlike the SAP clients above) so its in-memory OAuth
// access-token cache is shared across requests instead of being torn down each call.
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoAccountClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoDealClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoSalesOrderClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoQuoteClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoMaterialClient>();
builder.Services.AddSingleton<MgtOcr.Zoho.ZohoLastPriceClient>();

builder.Services.AddMgtOcrAuth(appConfig, builder.Environment, startupLog);

builder.Services.AddControllers().AddJsonOptions(o =>
{
    // /api/documents/* uses camelCase (hand-built dicts in Python); /api/masters/* returns raw
    // PascalCase SQL columns as dynamic objects, which bypass this policy entirely since Dapper's
    // dynamic rows serialize using their original property names regardless of naming policy.
    o.JsonSerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase;
    o.JsonSerializerOptions.Converters.Add(new PythonDateTimeConverter());
    o.JsonSerializerOptions.Converters.Add(new PythonDecimalConverter());
    o.JsonSerializerOptions.Converters.Add(new PythonDoubleConverter());
});
builder.Services.AddOpenApi();

// The React dev server (Vite, default :5173) runs as a separate process during development.
builder.Services.AddCors(o => o.AddPolicy("frontend", p => p
    .SetIsOriginAllowed(_ => true)
    .AllowAnyHeader()
    .AllowAnyMethod()));

builder.WebHost.UseUrls($"http://{appConfig.AppHost}:{appConfig.AppPort}");

var app = builder.Build();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

// Matches FastAPI/Starlette's default behavior for any exception that isn't an explicit
// HTTPException: a plain-text "Internal Server Error" body (content-type text/plain), NOT
// {"detail": ...} — verified directly against the live Python instance on :8090 (curl -i), which
// returns exactly `HTTP/1.1 500`, `content-type: text/plain; charset=utf-8`, body "Internal Server
// Error". Endpoints that raise their own HTTPException-equivalent (BadRequest/NotFound with a
// {detail} body) never reach this — it only catches genuinely unhandled exceptions, same as Python.
app.Use(async (context, next) =>
{
    try
    {
        await next(context);
    }
    catch (Exception ex)
    {
        var logger = context.RequestServices.GetRequiredService<ILoggerFactory>()
            .CreateLogger("MgtOcr.Api.UnhandledException");
        logger.LogError(ex,
            "Unhandled exception while processing {Method} {Path}; TraceId={TraceId}",
            context.Request.Method, context.Request.Path, context.TraceIdentifier);
        context.Response.Clear();
        context.Response.StatusCode = 500;
        context.Response.ContentType = "text/plain; charset=utf-8";
        await context.Response.WriteAsync("Internal Server Error");
    }
});

// Mirrors FastAPI's HTTPException handling: {"detail": ...} with the given status. Registered
// after the generic catch-all above so it runs closer to the endpoint and gets first chance to
// handle an HttpApiException — only exceptions it doesn't catch fall through to the generic one.
app.Use(async (context, next) =>
{
    try
    {
        await next(context);
    }
    catch (MgtOcr.Core.HttpApiException ex)
    {
        context.Response.Clear();
        context.Response.StatusCode = ex.Status;
        context.Response.ContentType = "application/json";
        await context.Response.WriteAsJsonAsync(new { detail = ex.Detail });
    }
});

// Serve the built React SPA (webfront/dist) as static files, same-origin.
// In development the Vite dev server (:5173) proxies /api here instead, so this
// path only matters for the production build — run `npm run build` in webfront/.
// Registered before routing so real asset files are served before the SPA fallback.
var publicDir = Path.Combine(repoRoot, "webfront", "dist");
Microsoft.Extensions.FileProviders.PhysicalFileProvider? spaFiles = null;
if (Directory.Exists(publicDir))
{
    spaFiles = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(publicDir);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = spaFiles });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = spaFiles });
}

app.UseCors("frontend");
app.UseAuthentication();
app.UseAuthorization();
app.UseMiddleware<MgtOcr.Api.Auth.SingleSessionMiddleware>();   // one device per user (sql/26)
app.MapControllers();

// SPA client-side routing fallback: any non-/api path that is not a real file
// returns index.html so React Router can handle it (e.g. /doc/5, /master, /list/AP).
// Lowest priority — never intercepts /api/* (matched by controllers) or static assets.
if (spaFiles != null)
{
    // /api/* must never reach the index.html fallback. It used to: a request to an endpoint this
    // build does not have (an old binary, a renamed route) fell through to the fallback and came
    // back as the SPA page with status 200 — so a file download happily saved an HTML page under
    // an .xlsx name, and Excel refused to open it. A route this specific outranks the catch-all
    // below, so an unknown API path now answers 404 and the caller sees a real error.
    app.MapFallback("api/{**rest}", (HttpContext ctx) =>
    {
        ctx.Response.StatusCode = 404;
        return Results.Json(new { error = "Endpoint not found" }, statusCode: 404);
    }).AllowAnonymous();

    // Anonymous on purpose: this returns index.html, and the browser has no token until the app
    // inside index.html has run and signed the user in. The API endpoints stay protected.
    app.MapFallbackToFile("index.html", new StaticFileOptions { FileProvider = spaFiles })
       .AllowAnonymous();
}

app.Run();
