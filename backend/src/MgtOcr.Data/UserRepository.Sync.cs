namespace MgtOcr.Data;

// Copies users from MGT_Datawarehouse (source of truth) into this OCR database (sql/50_user_sync.sql).
// Only called by the full sync (nightly 23:30 + Admin button) — the one place OCR reads the
// Datawarehouse. The single-user scope (uid / emailKey) is kept in the SQL but not used any more.
//
// Only people who belong to this installation's company (Ms_UserCompany.CompanyID = CompanyId) are
// copied. Each sync also deactivates (IsActive = 0) the OCR copy of anyone in its scope who is no
// longer in that set — left the company, removed from Ms_User — so they can no longer sign in.
// Ms_User.IsActive is copied as is. The plaintext Ms_User.Password is never copied; PasswordHash is.
//
// Same SQL Server instance as MGT_Document_OCR / GLC_Document_OCR, so the copy is one statement
// batch over the existing connection (three-part names), run in a transaction.
public partial class UserRepository
{
    public sealed record SyncResult(int Inserted, int Updated, int Deactivated, int Total, DateTime SyncedAt);

    // Everyone in this company — the Admin "Sync" button.
    public Task<SyncResult> SyncAllFromSourceAsync(CancellationToken ct = default) =>
        SyncFromSourceAsync(null, null, ct);

    private async Task<SyncResult> SyncFromSourceAsync(int? uid, string? emailKey, CancellationToken ct)
    {
        // Scope of one run: everyone (both NULL), one UserID, or one e-mail. The same predicate is
        // applied to the source rows and to the OCR rows that may be deactivated.
        var sql = $@"
SET XACT_ABORT ON;
SET NOCOUNT ON;

DECLARE @src TABLE (
    UserID int NOT NULL PRIMARY KEY,
    Username nvarchar(100) NULL, FullName nvarchar(200) NULL, Email nvarchar(256) NULL,
    TokenEmail nvarchar(256) NULL, UserRole nvarchar(50) NULL, Department nvarchar(100) NULL,
    Position nvarchar(100) NULL, SalesOrganization nvarchar(20) NULL, Division nvarchar(50) NULL,
    Tier nvarchar(50) NULL, PersonID nvarchar(50) NULL, TokenVersion nvarchar(100) NULL,
    PasswordHash nvarchar(256) NULL, IsActive bit NOT NULL);

INSERT @src
SELECT u.UserID,
       NULLIF(LTRIM(RTRIM(CAST(u.Username AS nvarchar(100)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.FullName AS nvarchar(200)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.Email AS nvarchar(256)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.TokenEmail AS nvarchar(256)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.UserRole AS nvarchar(50)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.Department AS nvarchar(100)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.Position AS nvarchar(100)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.SalesOrganization AS nvarchar(20)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.Division AS nvarchar(50)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.Tier AS nvarchar(50)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.PersonID AS nvarchar(50)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.TokenVersion AS nvarchar(100)))), ''),
       NULLIF(LTRIM(RTRIM(CAST(u.PasswordHash AS nvarchar(256)))), ''),
       CAST(ISNULL(u.IsActive, 0) AS bit)
FROM {UserDb}.dbo.Ms_User u
WHERE EXISTS (SELECT 1 FROM {UserDb}.dbo.Ms_UserCompany uc
              WHERE uc.UserID = u.UserID AND CAST(uc.CompanyID AS nvarchar(20)) = @cid)
  AND (@uid IS NULL OR u.UserID = @uid)
  AND (@emailKey IS NULL
       OR LOWER(LTRIM(RTRIM(CAST(ISNULL(u.Email, '') AS nvarchar(256))))) = @emailKey
       OR LOWER(LTRIM(RTRIM(CAST(ISNULL(u.TokenEmail, '') AS nvarchar(256))))) = @emailKey);

DECLARE @act TABLE (Act nvarchar(10) NOT NULL);
DECLARE @deactivated int = 0;

BEGIN TRAN;

MERGE ocr.AppUser WITH (HOLDLOCK) AS t
USING @src AS s ON t.UserID = s.UserID
WHEN MATCHED THEN UPDATE SET
     Username = s.Username, FullName = s.FullName, Email = s.Email, TokenEmail = s.TokenEmail,
     UserRole = s.UserRole, Department = s.Department, Position = s.Position,
     SalesOrganization = s.SalesOrganization, Division = s.Division, Tier = s.Tier,
     PersonID = s.PersonID, TokenVersion = s.TokenVersion, PasswordHash = s.PasswordHash,
     IsActive = s.IsActive, SyncedAt = SYSDATETIME()
WHEN NOT MATCHED BY TARGET THEN INSERT
     (UserID, Username, FullName, Email, TokenEmail, UserRole, Department, Position,
      SalesOrganization, Division, Tier, PersonID, TokenVersion, PasswordHash, IsActive, SyncedAt)
     VALUES (s.UserID, s.Username, s.FullName, s.Email, s.TokenEmail, s.UserRole, s.Department, s.Position,
      s.SalesOrganization, s.Division, s.Tier, s.PersonID, s.TokenVersion, s.PasswordHash, s.IsActive, SYSDATETIME())
OUTPUT $action INTO @act (Act);

-- (No ISNULL(col, '') above on purpose: PersonID / Division / SalesOrganization may be numeric in
--  Ms_User, where ISNULL(NULL, '') would turn into 0. CAST(NULL) stays NULL.)

-- In scope but no longer in this company / no longer in Ms_User: cannot sign in any more.
UPDATE a SET IsActive = 0, SyncedAt = SYSDATETIME()
FROM ocr.AppUser a
WHERE a.IsActive = 1
  AND NOT EXISTS (SELECT 1 FROM @src s WHERE s.UserID = a.UserID)
  AND (@uid IS NULL OR a.UserID = @uid)
  AND (@emailKey IS NULL OR a.EmailKey = @emailKey OR a.TokenEmailKey = @emailKey);
SET @deactivated = @@ROWCOUNT;

-- Companies of the copied people: replaced as a whole from Ms_UserCompany + Ms_Company.
DELETE c FROM ocr.AppUserCompany c WHERE EXISTS (SELECT 1 FROM @src s WHERE s.UserID = c.UserID);
INSERT ocr.AppUserCompany (UserID, CompanyID, CompanyCode, CompanyName, IsPrimary)
SELECT uc.UserID,
       CAST(uc.CompanyID AS nvarchar(20)),
       MAX(NULLIF(LTRIM(RTRIM(CAST(co.CompanyCode AS nvarchar(50)))), '')),
       MAX(NULLIF(LTRIM(RTRIM(CAST(co.CompanyName AS nvarchar(200)))), '')),
       MAX(CASE WHEN CAST(ISNULL(uc.IsPrimary, 0) AS int) = 1 THEN 1 ELSE 0 END)
FROM {UserDb}.dbo.Ms_UserCompany uc
LEFT JOIN {UserDb}.dbo.Ms_Company co ON co.CompanyID = uc.CompanyID
WHERE EXISTS (SELECT 1 FROM @src s WHERE s.UserID = uc.UserID)
GROUP BY uc.UserID, CAST(uc.CompanyID AS nvarchar(20));

COMMIT;

SELECT SUM(CASE WHEN Act = 'INSERT' THEN 1 ELSE 0 END) AS Inserted,
       SUM(CASE WHEN Act = 'UPDATE' THEN 1 ELSE 0 END) AS Updated,
       @deactivated AS Deactivated,
       (SELECT COUNT(*) FROM @src) AS Total,
       SYSDATETIME() AS SyncedAt
FROM @act;";

        // A write: not auto-retried (Db.ExecuteAsync rule). One transaction, so a dropped connection
        // leaves the OCR copy as it was.
        var row = await db.QueryOneWriteAsync(sql, new { cid = CompanyId, uid, emailKey }, ct);
        var r = (IDictionary<string, object?>)row!;
        return new SyncResult(Int(r, "Inserted"), Int(r, "Updated"), Int(r, "Deactivated"), Int(r, "Total"),
            r.TryGetValue("SyncedAt", out var at) && at is DateTime d ? d : DateTime.Now);
    }

    // ---- Full-sync history (ocr.UserSyncRun, sql/51_user_sync_run.sql) ----

    public const string TriggerAuto = "AUTO";
    public const string TriggerManual = "MANUAL";

    public Task<int> StartRunAsync(string trigger, string? runBy, CancellationToken ct = default) =>
        db.InsertReturningIdAsync(
            "INSERT ocr.UserSyncRun ([Trigger], RunBy) VALUES (@trigger, @runBy); SELECT SCOPE_IDENTITY();",
            new { trigger, runBy = runBy is { Length: > 100 } ? runBy[..100] : runBy }, ct);

    public Task<int> FinishRunAsync(int runId, int hashed, SyncResult? r, string? error, CancellationToken ct = default) =>
        db.ExecuteAsync(@"
            UPDATE ocr.UserSyncRun
            SET FinishedAt = SYSDATETIME(), Hashed = @hashed, Inserted = @ins, Updated = @upd,
                Deactivated = @deact, Total = @total, Error = @error
            WHERE RunId = @runId", new
            {
                runId, hashed,
                ins = r?.Inserted, upd = r?.Updated, deact = r?.Deactivated, total = r?.Total,
                error = error is { Length: > 1000 } ? error[..1000] : error,
            }, ct);

    // When the last full sync that finished without error STARTED (UTC) — null if there is none.
    public async Task<DateTime?> LastSuccessfulRunStartUtcAsync(CancellationToken ct = default)
    {
        var row = await db.QueryOneAsync(@"
            SELECT MAX(StartedAtUtc) AS LastUtc FROM ocr.UserSyncRun
            WHERE FinishedAt IS NOT NULL AND Error IS NULL", null, ct);
        var r = (IDictionary<string, object?>)row!;
        return r.TryGetValue("LastUtc", out var v) && v is DateTime d ? DateTime.SpecifyKind(d, DateTimeKind.Utc) : null;
    }

    public Task<dynamic?> LastRunAsync(CancellationToken ct = default) =>
        db.QueryOneAsync(@"
            SELECT TOP 1 RunId, [Trigger], StartedAt, FinishedAt, Hashed, Inserted, Updated, Deactivated,
                   Total, Error, RunBy
            FROM ocr.UserSyncRun ORDER BY StartedAtUtc DESC, RunId DESC", null, ct);

    // ---- Admin page ----

    public sealed record LocalUserSummary(int Total, int Active, DateTime? LastSyncedAt);

    public async Task<LocalUserSummary> GetLocalSummaryAsync(CancellationToken ct = default)
    {
        var row = await db.QueryOneAsync(@"
            SELECT COUNT(*) AS Total,
                   SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS Active,
                   MAX(SyncedAt) AS LastSyncedAt
            FROM ocr.AppUser", null, ct);
        var r = (IDictionary<string, object?>)row!;
        return new LocalUserSummary(Int(r, "Total"), Int(r, "Active"),
            r.TryGetValue("LastSyncedAt", out var at) && at is DateTime d ? d : null);
    }

    public Task<IEnumerable<dynamic>> ListLocalUsersAsync(CancellationToken ct = default) =>
        db.QueryAsync(@"
            SELECT a.UserID, a.Username, a.FullName, a.Email, a.UserRole, a.Department, a.Position,
                   a.IsActive, CAST(CASE WHEN a.PasswordHash IS NULL THEN 0 ELSE 1 END AS bit) AS HasPassword,
                   a.SyncedAt, a.LastLoginAt,
                   STUFF((SELECT N', ' + ISNULL(c.CompanyCode, c.CompanyID)
                          FROM ocr.AppUserCompany c WHERE c.UserID = a.UserID
                          ORDER BY c.IsPrimary DESC, c.CompanyID
                          FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'') AS Companies
            FROM ocr.AppUser a
            ORDER BY a.IsActive DESC, a.FullName, a.Username", null, ct);
}
