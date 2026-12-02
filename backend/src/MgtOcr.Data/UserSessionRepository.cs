namespace MgtOcr.Data;

// ocr.UserSession — the one browser/device each user may use in OCR (sql/50_user_sync.sql).
// "Newest device wins": ClaimAsync overwrites. Lives in this OCR database since 2 Dec 2026; before
// that it was MGT_Datawarehouse.dbo.Ms_UserSession (AppName = 'OCR'), which OCR no longer reads.
// Still one device per user PER SYSTEM: the Dashboard keeps its own sessions, so signing in to one
// never kicks the other.
public class UserSessionRepository(Db db)
{
    private static int Uid(string userId) => int.TryParse(userId, out var id)
        ? id
        : throw new InvalidOperationException($"UserID is not an int: '{userId}'");

    // Take over: this browser becomes the user's only allowed device for OCR.
    public Task<int> ClaimAsync(string userId, string sessionId, string? userAgent, string? ip) =>
        db.ExecuteAsync("""
            MERGE ocr.UserSession WITH (HOLDLOCK) AS t
            USING (SELECT @uid AS UserID) AS s ON t.UserID = s.UserID
            WHEN MATCHED THEN UPDATE SET SessionId=@sessionId, UserAgent=@userAgent, IpAddress=@ip, ClaimedAt=SYSDATETIME()
            WHEN NOT MATCHED THEN INSERT(UserID,SessionId,UserAgent,IpAddress) VALUES(@uid,@sessionId,@userAgent,@ip);
            """, new { uid = Uid(userId), sessionId, userAgent = Trunc(userAgent, 400), ip = Trunc(ip, 64) });

    // The user's active OCR session id. No row yet (first request after this shipped) → the caller's
    // session is registered and returned, so nobody gets kicked by the rollout.
    public async Task<string> GetOrRegisterAsync(string userId, string sessionId, string? userAgent, string? ip)
    {
        await using var conn = await db.OpenAsync();
        return await Dapper.SqlMapper.ExecuteScalarAsync<string>(conn, """
            IF NOT EXISTS(SELECT 1 FROM ocr.UserSession WITH (UPDLOCK, HOLDLOCK) WHERE UserID=@uid)
                INSERT ocr.UserSession(UserID,SessionId,UserAgent,IpAddress) VALUES(@uid,@sessionId,@userAgent,@ip);
            SELECT SessionId FROM ocr.UserSession WHERE UserID=@uid;
            """, new { uid = Uid(userId), sessionId, userAgent = Trunc(userAgent, 400), ip = Trunc(ip, 64) }) ?? sessionId;
    }

    private static string? Trunc(string? s, int n) => s is null ? null : (s.Length <= n ? s : s[..n]);
}
