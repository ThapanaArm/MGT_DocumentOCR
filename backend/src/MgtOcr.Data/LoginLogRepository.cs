namespace MgtOcr.Data;

// ocr.LoginLog — one row per sign-in attempt (sql/50_user_sync.sql). Never stores a password.
public class LoginLogRepository(Db db)
{
    public const string Password = "PASSWORD";
    public const string Microsoft = "MICROSOFT";

    public sealed record Entry(
        string? UserId, string? LoginName, string Method, bool Success, string? Reason, string? Source,
        string? IpAddress, string? UserAgent);

    // Also stamps ocr.AppUser.LastLoginAt on success.
    public Task<int> WriteAsync(Entry e, CancellationToken ct = default) =>
        db.ExecuteAsync("""
            INSERT ocr.LoginLog (UserID, LoginName, Method, Success, Reason, Source, IpAddress, UserAgent)
            VALUES (@uid, @loginName, @method, @success, @reason, @source, @ip, @ua);
            IF @success = 1 AND @uid IS NOT NULL
                UPDATE ocr.AppUser SET LastLoginAt = SYSDATETIME() WHERE UserID = @uid;
            """, new
            {
                uid = int.TryParse(e.UserId, out var id) ? id : (int?)null,
                loginName = Trunc(e.LoginName, 256),
                method = e.Method,
                success = e.Success,
                reason = Trunc(e.Reason, 200),
                source = Trunc(e.Source, 10),
                ip = Trunc(e.IpAddress, 64),
                ua = Trunc(e.UserAgent, 400),
            }, ct);

    public Task<IEnumerable<dynamic>> RecentAsync(int take, CancellationToken ct = default) =>
        db.QueryAsync("""
            SELECT TOP (@take) l.LogId, l.LoggedAt, l.UserID, l.LoginName, a.FullName, l.Method,
                   l.Success, l.Reason, l.Source, l.IpAddress
            FROM ocr.LoginLog l
            LEFT JOIN ocr.AppUser a ON a.UserID = l.UserID
            ORDER BY l.LoggedAt DESC, l.LogId DESC
            """, new { take = Math.Clamp(take, 1, 500) }, ct);

    private static string? Trunc(string? s, int n) => s is null ? null : (s.Length <= n ? s : s[..n]);
}
