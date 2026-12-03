using System.Text.RegularExpressions;
using MgtOcr.Core.Auth;
using MgtOcr.Core.Config;

namespace MgtOcr.Data;

// Users who may sign in to OCR.
//
// Since sql/50_user_sync.sql (2 Dec 2026) OCR keeps its OWN copy of them in this OCR database:
//   ocr.AppUser        — the person, their role and whether they may still sign in
//   ocr.AppUserCompany — which company (or companies) they belong to
// copied from the shared user master that other internal systems also use (source of truth):
//   MGT_Datawarehouse.dbo.Ms_User / Ms_UserCompany / Ms_Company
// RULE (2 Dec 2026): OCR reads MGT_Datawarehouse ONLY while syncing users — the nightly 23:30 run and
// the Admin "Sync" button (UserRepository.Sync.cs, FindUnhashedPasswordsAsync). Sign-in, the current
// user, the Sales Employee lists and the MGT Deal-owner Sales list all read OCR's copy.
// Each OCR database only receives the users of its own company (CompanyId below), so every row in
// ocr.AppUser belongs to this installation's company.
//
// Two ways to resolve the current user (both read the OCR copy):
//   FindByEmailAsync  — for Microsoft SSO, whose token only carries an e-mail.
//   FindByUserIdAsync — for password login, where identity is the row that was just password-verified
//                       (UserID), so it works even for accounts that have no e-mail on file.
/// <summary>A Sales person (MGT new-Deal owner picker): UserID, English name (FullName), Email.</summary>
public record SalesUser(string UserId, string Name, string? Email, string? Department);

public partial class UserRepository(Db db, AppConfig config)
{
    // A database name is an identifier, not a value, so it cannot be passed as a SQL parameter.
    // It comes from configuration, but is validated against a plain-identifier pattern before being
    // interpolated, so a bad config value fails loudly here instead of becoming an injection point.
    private string UserDb => SafeIdentifier().IsMatch(config.UserDatabase)
        ? config.UserDatabase
        : throw new InvalidOperationException(
            $"Auth:UserDatabase is not a valid SQL identifier: '{config.UserDatabase}'");

    [GeneratedRegex(@"^[A-Za-z0-9_]{1,128}$")]
    private static partial Regex SafeIdentifier();

    // Ms_Company.CompanyID of this installation: 1 = MGT, 2 = Green Leaf (GLC).
    public string CompanyId => string.IsNullOrWhiteSpace(config.UserCompanyId)
        ? (DeploymentCompany.IsMgt ? "1" : "2")
        : config.UserCompanyId.Trim();

    private const string LocalColumns =
        "UserID, Username, FullName, UserRole, Email, TokenEmail, " +
        "Department, Position, SalesOrganization, Division, Tier, TokenVersion";

    // Matches on Email OR TokenEmail because the address people sign in to Microsoft 365 with is not
    // guaranteed to be the one kept in either single column. Trimmed, case-insensitive.
    public async Task<CurrentUser?> FindByEmailAsync(string email, CancellationToken ct = default)
    {
        var key = (email ?? "").Trim().ToLowerInvariant();
        if (key.Length == 0) return null;

        var row = await db.QueryOneAsync($@"
            SELECT TOP 1 {LocalColumns}
            FROM ocr.AppUser
            WHERE IsActive = 1 AND (EmailKey = @key OR TokenEmailKey = @key)
            ORDER BY UserID", new { key }, ct);

        return await BuildAsync(row, ct);
    }

    // Identity for the password path — no e-mail required.
    public async Task<CurrentUser?> FindByUserIdAsync(string userId, CancellationToken ct = default)
    {
        if (!int.TryParse((userId ?? "").Trim(), out var uid)) return null;

        var row = await db.QueryOneAsync($@"
            SELECT TOP 1 {LocalColumns}
            FROM ocr.AppUser
            WHERE IsActive = 1 AND UserID = @uid", new { uid }, ct);

        return await BuildAsync(row, ct);
    }

    // Sales Employee list for the GLC Sales Order per-line picker: every active user of this company
    // who has a SAP Person ID (Ms_User.PersonID, copied to ocr.AppUser by the sync). Code = PersonID
    // (the SAP custom value stamped on the SO item field YY1_SDSalesEmployeeI_SDI), Text = the
    // person's name. Someone IT gives a PersonID appears after the next sync (23:30 or the button).
    // Returns Code + Text rows, same shape the SysDataMapping-based lookups used before.
    public async Task<IEnumerable<dynamic>> GetSalesEmployeesAsync(CancellationToken ct = default) =>
        await db.QueryAsync(@"
            SELECT LTRIM(RTRIM(PersonID)) AS Code,
                   COALESCE(NULLIF(LTRIM(RTRIM(FullName)), ''), Username) AS [Text],
                   NULLIF(LTRIM(RTRIM(Division)), '') AS Division
            FROM ocr.AppUser
            WHERE IsActive = 1
              AND PersonID IS NOT NULL AND LTRIM(RTRIM(PersonID)) <> ''
            ORDER BY [Text]", new { }, ct);

    // PersonID -> Division (ocr.AppUser, copied from Ms_User) for every active user that has both. Used as the SAP Sales
    // Group of a GLC Sales Order: the header SalesGroup is the Division of the FIRST line's Sales
    // Employee (the person stamped on YY1_SDSalesEmployeeI_SDI).
    public async Task<Dictionary<string, string>> GetDivisionsByPersonIdAsync(CancellationToken ct = default)
    {
        var rows = await db.QueryAsync(@"
            SELECT LTRIM(RTRIM(PersonID)) AS PersonID, LTRIM(RTRIM(Division)) AS Division
            FROM ocr.AppUser
            WHERE IsActive = 1
              AND PersonID IS NOT NULL AND LTRIM(RTRIM(PersonID)) <> ''
              AND Division IS NOT NULL AND LTRIM(RTRIM(Division)) <> ''", new { }, ct);
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var r in rows)
        {
            string pid = r.PersonID, div = r.Division;
            map.TryAdd(pid, div);
        }
        return map;
    }

    // Sales list for the MGT new-Deal owner picker (12 Nov 2026): active users of one Sales
    // Organization (MGT = 1000) whose Department is "Sales" only. FullName is the person's English
    // name, as kept in Zoho CRM; the Zoho user is found by Email first, then by that name
    // (ZohoClient.FindActiveUserAsync). Reads OCR's copy (ocr.AppUser) — a new sales person appears
    // after the next user sync (23:30 or the Admin button).
    public async Task<List<SalesUser>> GetSalesUsersAsync(string salesOrg, CancellationToken ct = default) =>
        (await db.QueryAsync(SalesUserSql(""), new { salesOrg }, ct)).Select(ToSalesUser).ToList();

    public async Task<SalesUser?> FindSalesUserAsync(string userId, string salesOrg, CancellationToken ct = default)
    {
        var row = await db.QueryOneAsync(SalesUserSql("AND CAST(UserID AS NVARCHAR(50)) = @userId"),
            new { salesOrg, userId = (userId ?? "").Trim() }, ct);
        return row is null ? null : ToSalesUser((object)row);
    }

    private static string SalesUserSql(string extraWhere) => $@"
            SELECT CAST(UserID AS NVARCHAR(50)) AS UserId,
                   COALESCE(NULLIF(LTRIM(RTRIM(FullName)), ''), Username) AS Name,
                   NULLIF(LTRIM(RTRIM(Email)), '') AS Email,
                   NULLIF(LTRIM(RTRIM(Department)), '') AS Department
            FROM ocr.AppUser
            WHERE IsActive = 1
              AND LTRIM(RTRIM(ISNULL(SalesOrganization, ''))) = @salesOrg
              AND LTRIM(RTRIM(ISNULL(Department, ''))) = 'Sales'
              {extraWhere}
            ORDER BY Name";

    private static SalesUser ToSalesUser(object row)
    {
        var u = (IDictionary<string, object?>)row;
        var email = Str(u, "Email");
        var dept = Str(u, "Department");
        return new SalesUser(Str(u, "UserId"), Str(u, "Name"),
            string.IsNullOrWhiteSpace(email) ? null : email, string.IsNullOrWhiteSpace(dept) ? null : dept);
    }

    private async Task<CurrentUser?> BuildAsync(dynamic? row, CancellationToken ct)
    {
        if (row is null) return null;
        var u = (IDictionary<string, object?>)row;
        var userId = Str(u, "UserID");
        var uid = Int(u, "UserID");

        var companyRows = await db.QueryAsync(@"
            SELECT CompanyID, CompanyCode, CompanyName, IsPrimary
            FROM ocr.AppUserCompany
            WHERE UserID = @uid
            ORDER BY IsPrimary DESC, CompanyID", new { uid }, ct);

        var companies = new List<UserCompany>();
        foreach (var cr in companyRows)
        {
            var c = (IDictionary<string, object?>)cr;
            companies.Add(new UserCompany(
                Str(c, "CompanyID"), Str(c, "CompanyCode"), Str(c, "CompanyName"), Bool(c, "IsPrimary")));
        }

        // Only this installation's company may use it (the sync never copies anyone else, but a
        // person moved to the other company keeps an old row until the next sync — refuse them here).
        if (!companies.Any(c => c.CompanyId == CompanyId)) return null;

        // Real address from the row (Email, then TokenEmail) — may be empty for password-only accounts.
        var email = Str(u, "Email");
        if (email.Length == 0) email = Str(u, "TokenEmail");

        return new CurrentUser
        {
            UserId = userId,
            Username = Str(u, "Username"),
            Email = email,
            FullName = Str(u, "FullName"),
            Role = Str(u, "UserRole"),
            Department = Str(u, "Department"),
            Position = Str(u, "Position"),
            SalesOrganization = Str(u, "SalesOrganization"),
            Division = Str(u, "Division"),
            Tier = Str(u, "Tier"),
            TokenVersion = Str(u, "TokenVersion"),
            Companies = companies,
            // On this site the person works as this site's company, even if their primary company
            // in Ms_UserCompany is the other one.
            ActiveCompanyId = CompanyId,
        };
    }

    private static string Str(IDictionary<string, object?> r, string col) =>
        r.TryGetValue(col, out var v) && v is not null ? v.ToString()!.Trim() : "";

    private static int Int(IDictionary<string, object?> r, string col) =>
        r.TryGetValue(col, out var v) && v is not null ? Convert.ToInt32(v) : 0;

    private static bool Bool(IDictionary<string, object?> r, string col) =>
        r.TryGetValue(col, out var v) && v is not null && Convert.ToBoolean(v);
}
