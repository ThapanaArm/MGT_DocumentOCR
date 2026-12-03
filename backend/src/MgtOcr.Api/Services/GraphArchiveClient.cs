using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using MgtOcr.Core.Config;

namespace MgtOcr.Api.Services;

public record GraphUploadResult(string ItemId, string RemotePath, string? WebUrl);

// One step of the admin connection test (token -> library -> upload -> delete).
public record ArchiveTestStep(string Step, bool Ok, string Detail);

// Minimal Microsoft Graph client for the SharePoint archive: app-only (client-credentials) token
// per target, upload to a document library (drive) and download by item id. Nothing here runs
// unless Archive:Enabled=true and a target is configured (see AppConfig.ArchiveTargets).
public class GraphArchiveClient(AppConfig config, IHttpClientFactory httpFactory, ILogger<GraphArchiveClient> log)
{
    private const int SmallLimit = 4 * 1024 * 1024;          // Graph simple upload limit
    private const int ChunkSize = 320 * 1024 * 16;            // must be a multiple of 320 KiB

    private readonly Dictionary<string, (string Token, DateTime Expires)> _tokens = new();
    private readonly SemaphoreSlim _tokenLock = new(1, 1);

    // Most specific usable target wins: company+module, company+"*", "*"+module, then "*"+"*".
    // Null = this company/module is not archived (yet) - callers skip it, they never mark it failed.
    public SharePointTarget? TargetFor(string companyCode, string module)
    {
        static bool Eq(string a, string b) => string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
        var usable = config.ArchiveTargets.Where(t => t.IsUsable).ToList();
        return usable.FirstOrDefault(t => Eq(t.Company, companyCode) && Eq(t.Module, module))
            ?? usable.FirstOrDefault(t => Eq(t.Company, companyCode) && t.Module.Trim() == "*")
            ?? usable.FirstOrDefault(t => t.Company.Trim() == "*" && Eq(t.Module, module))
            ?? usable.FirstOrDefault(t => t.Company.Trim() == "*" && t.Module.Trim() == "*");
    }

    private HttpClient Http() => httpFactory.CreateClient(nameof(GraphArchiveClient));

    private async Task<string> TokenAsync(SharePointTarget t, CancellationToken ct)
    {
        var key = $"{t.TenantId}|{t.ClientId}";
        await _tokenLock.WaitAsync(ct);
        try
        {
            if (_tokens.TryGetValue(key, out var c) && c.Expires > DateTime.UtcNow.AddMinutes(2)) return c.Token;
            using var res = await Http().PostAsync(
                $"https://login.microsoftonline.com/{t.TenantId}/oauth2/v2.0/token",
                new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["client_id"] = t.ClientId, ["client_secret"] = t.ClientSecret,
                    ["scope"] = "https://graph.microsoft.com/.default", ["grant_type"] = "client_credentials",
                }), ct);
            var body = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Graph token request failed ({(int)res.StatusCode}): {Trim(body)}");
            using var doc = JsonDocument.Parse(body);
            var token = doc.RootElement.GetProperty("access_token").GetString()!;
            var secs = doc.RootElement.TryGetProperty("expires_in", out var e) ? e.GetInt32() : 3000;
            _tokens[key] = (token, DateTime.UtcNow.AddSeconds(secs));
            return token;
        }
        finally { _tokenLock.Release(); }
    }

    private static string Trim(string s) => s.Length > 400 ? s[..400] : s;
    private static string Seg(string s) => Uri.EscapeDataString(s);
    // One SharePoint folder/file name: no \" * : < > ? / \ | # %, no leading/trailing spaces or
    // trailing dots, at most 120 characters. A customer called "A/B Co" becomes "A_B Co".
    public static string SafeName(string s)
    {
        foreach (var ch in "\"*:<>?/\\|#%\t\r\n") s = s.Replace(ch, '_');
        s = s.Trim().TrimEnd('.').Trim();
        if (s.Length > 120) s = s[..120].Trim().TrimEnd('.');
        return s;
    }

    /// <summary>Builds a folder path from separate parts, each made safe on its own, so a "/" inside
    /// a name never creates an extra folder. Blank parts become "_Unknown".</summary>
    public static string JoinFolder(params string?[] parts) =>
        string.Join('/', parts.Select(p => SafeName(p ?? "")).Select(p => p == "" ? "_Unknown" : p));

    /// <summary>Folder layout: {RootFolder}/{subPath}/{year}/{MM}/{file} - or, for a DateFirst target
    /// (GLC), {RootFolder}/{yyyy}/{MM}/{subPath}/{file} - where subPath is what the post decided
    /// (MGT Sales Order: "{Sales}/{Code}_{Customer}", GLC Sales Order: "{Code}_{Customer}") or, when none was stored,
    /// "{Company}/{Module}". Uses the supplied archive filename when present, otherwise the
    /// unique on-disk filename.</summary>
    public static string BuildRemotePath(SharePointTarget t, string company, string module, DateTime? postedAt, string localPath, string? subPath = null,
        string? remoteFileName = null)
    {
        var d = postedAt ?? DateTime.Now;
        var parts = new List<string>();
        foreach (var p in t.RootFolder.Split('/', StringSplitOptions.RemoveEmptyEntries)) parts.Add(SafeName(p));
        // The year folder follows the target's YearFolder template ("{yyyy}" or e.g. "PO.{yyyy}");
        // the month folder can be switched off (MonthFolder=false).
        var dateParts = new List<string>();
        var year = SafeName(t.YearFolderOrDefault
            .Replace("{yyyy}", d.ToString("yyyy", System.Globalization.CultureInfo.InvariantCulture)));
        dateParts.Add(year == "" ? d.ToString("yyyy", System.Globalization.CultureInfo.InvariantCulture) : year);
        if (t.MonthFolderOrDefault) dateParts.Add(d.ToString("MM", System.Globalization.CultureInfo.InvariantCulture));
        if (t.DateFirst) parts.AddRange(dateParts);
        if (!string.IsNullOrWhiteSpace(subPath))
            parts.AddRange(subPath.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(SafeName).Where(p => p != ""));
        else
        {
            parts.Add(SafeName(company));
            if (!string.IsNullOrWhiteSpace(module)) parts.Add(SafeName(module.Trim().ToUpperInvariant()));
        }
        if (!t.DateFirst) parts.AddRange(dateParts);
        parts.Add(SafeName(Path.GetFileName(string.IsNullOrWhiteSpace(remoteFileName) ? localPath : remoteFileName)));
        return string.Join('/', parts);
    }

    /// <summary>The customer code of a "{Code}_{Name}" folder name: the part before the first "_",
    /// or the whole name when it has no "_". Blank when there is nothing usable.</summary>
    public static string CodeOfCustomerFolder(string folderName)
    {
        var s = (folderName ?? "").Trim();
        var i = s.IndexOf('_');
        return (i >= 0 ? s[..i] : s).Trim();
    }

    // Codes compare case-insensitively; an all-digit code also matches with or without leading zeros
    // (SAP may show 0001001050 where the folder says 1001050).
    private static bool SameCode(string a, string b)
    {
        a = a.Trim(); b = b.Trim();
        if (a == "" || b == "") return false;
        if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase)) return true;
        return a.All(char.IsAsciiDigit) && b.All(char.IsAsciiDigit) && a.TrimStart('0') == b.TrimStart('0');
    }

    /// <summary>Megachem, 2 Dec 2026: the customer folder in SharePoint is found by its CODE, not its name.
    /// The folders are named "{Code}_{Name}", and the name written there by hand (or by an older post)
    /// often differs from today's Zoho / SAP name, which used to create a second folder for the same
    /// customer. This lists the folder that holds the customer folders and, when one of them carries the
    /// same code ("{Code}" or "{Code}_..."), puts its real name into <paramref name="remotePath"/>.
    /// No such folder, or the parent folder does not exist yet -> the path is returned unchanged and the
    /// upload creates "{Code}_{Name}". Any other Graph error is thrown, so the upload is retried later
    /// instead of creating a duplicate folder.</summary>
    public async Task<string> UseExistingCustomerFolderAsync(SharePointTarget t, string remotePath, string customerFolder, CancellationToken ct)
    {
        var parts = remotePath.Split('/').ToList();
        var segment = SafeName(customerFolder ?? "");
        // The customer folder is never the file name (last part); take its last occurrence before it.
        var idx = parts.Count > 1 ? parts.LastIndexOf(segment, parts.Count - 2) : -1;
        var code = CodeOfCustomerFolder(segment);
        if (idx < 0 || code == "" || code == "_Unknown") return remotePath;

        var parent = string.Join('/', parts.Take(idx).Select(Seg));
        var token = await TokenAsync(t, ct);
        var http = Http();
        var url = parent == ""
            ? $"https://graph.microsoft.com/v1.0/drives/{t.DriveId}/root/children?$select=name,folder&$top=999"
            : $"https://graph.microsoft.com/v1.0/drives/{t.DriveId}/root:/{parent}:/children?$select=name,folder&$top=999";

        var matches = new List<string>();
        while (!string.IsNullOrEmpty(url))
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var res = await http.SendAsync(req, ct);
            var body = await res.Content.ReadAsStringAsync(ct);
            if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return remotePath;   // parent not created yet
            if (!res.IsSuccessStatusCode)
                throw new InvalidOperationException($"Graph folder lookup failed ({(int)res.StatusCode}): {Trim(body)}");
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("value", out var items))
                foreach (var it in items.EnumerateArray())
                {
                    if (!it.TryGetProperty("folder", out _)) continue;   // files are not customer folders
                    var name = it.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "";
                    if (SameCode(CodeOfCustomerFolder(name), code)) matches.Add(name);
                }
            url = doc.RootElement.TryGetProperty("@odata.nextLink", out var next) ? next.GetString() : null;
        }

        if (matches.Count == 0) return remotePath;
        // Same name as built -> nothing to change. Several folders with one code -> the oldest-looking
        // (alphabetical first) is used, and it is logged so someone can merge them by hand.
        var pick = matches.FirstOrDefault(m => string.Equals(m, segment, StringComparison.OrdinalIgnoreCase))
            ?? matches.OrderBy(m => m, StringComparer.OrdinalIgnoreCase).First();
        if (matches.Count > 1)
            log.LogWarning("SharePoint has {Count} folders for customer code {Code} under {Parent}: {Names} - using {Pick}",
                matches.Count, code, string.Join('/', parts.Take(idx)), string.Join(" | ", matches), pick);
        if (!string.Equals(pick, segment, StringComparison.Ordinal))
            log.LogInformation("Customer folder by code {Code}: using existing \"{Pick}\" instead of \"{Built}\"", code, pick, segment);
        parts[idx] = pick;
        return string.Join('/', parts);
    }

    public async Task<GraphUploadResult> UploadAsync(SharePointTarget t, string localPath, string remotePath, CancellationToken ct)
    {
        var fi = new FileInfo(localPath);
        if (!fi.Exists) throw new FileNotFoundException("Local file not found", localPath);
        var token = await TokenAsync(t, ct);
        var encoded = string.Join('/', remotePath.Split('/').Select(Seg));
        var baseUrl = $"https://graph.microsoft.com/v1.0/drives/{t.DriveId}/root:/{encoded}:";
        var http = Http();

        string body;
        if (fi.Length <= SmallLimit)
        {
            using var req = new HttpRequestMessage(HttpMethod.Put, baseUrl + "/content?@microsoft.graph.conflictBehavior=replace");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            await using var fs = File.OpenRead(localPath);
            req.Content = new StreamContent(fs);
            req.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            using var res = await http.SendAsync(req, ct);
            body = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Graph upload failed ({(int)res.StatusCode}): {Trim(body)}");
        }
        else
        {
            string uploadUrl;
            using (var req = new HttpRequestMessage(HttpMethod.Post, baseUrl + "/createUploadSession"))
            {
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                req.Content = new StringContent("{\"item\":{\"@microsoft.graph.conflictBehavior\":\"replace\"}}", Encoding.UTF8, "application/json");
                using var res = await http.SendAsync(req, ct);
                var s = await res.Content.ReadAsStringAsync(ct);
                if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Graph createUploadSession failed ({(int)res.StatusCode}): {Trim(s)}");
                using var d = JsonDocument.Parse(s);
                uploadUrl = d.RootElement.GetProperty("uploadUrl").GetString()!;
            }

            body = "";
            await using var fs = File.OpenRead(localPath);
            var buf = new byte[ChunkSize];
            long sent = 0;
            while (sent < fi.Length)
            {
                var n = await fs.ReadAsync(buf.AsMemory(0, (int)Math.Min(ChunkSize, fi.Length - sent)), ct);
                if (n <= 0) break;
                using var chunk = new HttpRequestMessage(HttpMethod.Put, uploadUrl);   // no auth header on the session URL
                chunk.Content = new ByteArrayContent(buf, 0, n);
                chunk.Content.Headers.ContentRange = new ContentRangeHeaderValue(sent, sent + n - 1, fi.Length);
                using var res = await http.SendAsync(chunk, ct);
                var s = await res.Content.ReadAsStringAsync(ct);
                if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Graph chunk upload failed ({(int)res.StatusCode}): {Trim(s)}");
                sent += n;
                if (sent >= fi.Length) body = s;
            }
            if (body == "") throw new InvalidOperationException("Graph upload session ended without an item response");
        }

        using var doc = JsonDocument.Parse(body);
        var id = doc.RootElement.GetProperty("id").GetString()!;
        var webUrl = doc.RootElement.TryGetProperty("webUrl", out var w) ? w.GetString() : null;

        // Verify size before the caller is allowed to delete anything locally.
        if (doc.RootElement.TryGetProperty("size", out var sz) && sz.GetInt64() != fi.Length)
            throw new InvalidOperationException($"Uploaded size {sz.GetInt64()} != local size {fi.Length}");

        log.LogInformation("Archived {Local} -> {Remote}", localPath, remotePath);
        return new GraphUploadResult(id, remotePath, webUrl);
    }

    /// <summary>Admin connection test: gets a token, reads the library, uploads a tiny text file into
    /// {RootFolder}/_connection-test/ and deletes it again. Stops at the first failing step and says
    /// what that status code usually means, so the admin page can show it without reading logs.</summary>
    public async Task<List<ArchiveTestStep>> TestAsync(SharePointTarget t, CancellationToken ct)
    {
        var steps = new List<ArchiveTestStep>();
        string token;
        try { token = await TokenAsync(t, ct); steps.Add(new("Get app token", true, "OK")); }
        catch (Exception e) { steps.Add(new("Get app token", false, e.Message + " - check TenantId / ClientId / ClientSecret (use the secret VALUE, not the Secret ID, and check it has not expired)")); return steps; }

        var http = Http();
        async Task<(int Code, string Body)> Send(HttpMethod m, string url, HttpContent? content = null)
        {
            using var req = new HttpRequestMessage(m, url) { Content = content };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var res = await http.SendAsync(req, ct);
            return ((int)res.StatusCode, await res.Content.ReadAsStringAsync(ct));
        }
        static string Hint(int code) => code switch
        {
            401 => " - token rejected",
            403 => " - the app has no access to this site: a SharePoint admin must grant it WRITE on the site (Grant-PnPAzureADAppSitePermission)",
            404 => " - library not found: check DriveId",
            _ => "",
        };

        var lib = await Send(HttpMethod.Get, $"https://graph.microsoft.com/v1.0/drives/{Seg(t.DriveId)}?$select=id,name,webUrl");
        if (lib.Code is < 200 or > 299) { steps.Add(new("Open document library", false, $"HTTP {lib.Code}{Hint(lib.Code)}: {Trim(lib.Body)}")); return steps; }
        using (var d = JsonDocument.Parse(lib.Body))
            steps.Add(new("Open document library", true,
                $"{(d.RootElement.TryGetProperty("name", out var n) ? n.GetString() : "?")} - {(d.RootElement.TryGetProperty("webUrl", out var w) ? w.GetString() : "")}"));

        var parts = t.RootFolder.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(SafeName).ToList();
        parts.Add("_connection-test"); parts.Add($"test-{DateTime.Now:yyyyMMdd-HHmmss}.txt");
        var path = string.Join('/', parts.Select(Seg));
        var up = await Send(HttpMethod.Put, $"https://graph.microsoft.com/v1.0/drives/{Seg(t.DriveId)}/root:/{path}:/content",
            new StringContent($"MGT OCR SharePoint connection test {DateTime.Now:yyyy-MM-dd HH:mm:ss}", Encoding.UTF8, "text/plain"));
        if (up.Code is < 200 or > 299) { steps.Add(new("Upload test file", false, $"HTTP {up.Code}{Hint(up.Code)}: {Trim(up.Body)}")); return steps; }
        string itemId;
        using (var d = JsonDocument.Parse(up.Body))
        {
            itemId = d.RootElement.GetProperty("id").GetString()!;
            steps.Add(new("Upload test file", true, string.Join('/', parts)));
        }

        var del = await Send(HttpMethod.Delete, $"https://graph.microsoft.com/v1.0/drives/{Seg(t.DriveId)}/items/{Seg(itemId)}");
        steps.Add(del.Code is >= 200 and <= 299
            ? new("Delete test file", true, "OK (the empty _connection-test folder can be removed by hand)")
            : new("Delete test file", false, $"HTTP {del.Code}{Hint(del.Code)} - upload works, remove the test file by hand"));
        return steps;
    }

    /// <summary>Opens the archived file for streaming back to the browser. Caller disposes the response.</summary>
    public async Task<HttpResponseMessage> OpenAsync(SharePointTarget t, string itemId, CancellationToken ct)
    {
        var token = await TokenAsync(t, ct);
        var req = new HttpRequestMessage(HttpMethod.Get, $"https://graph.microsoft.com/v1.0/drives/{t.DriveId}/items/{Seg(itemId)}/content");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        // Graph answers 302 to a pre-authenticated download URL; HttpClient follows it (and drops the auth header cross-host).
        var res = await Http().SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!res.IsSuccessStatusCode) { var c = (int)res.StatusCode; res.Dispose(); throw new InvalidOperationException($"Graph download failed ({c})"); }
        return res;
    }
}
