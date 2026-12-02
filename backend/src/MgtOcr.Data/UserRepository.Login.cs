using System.Security.Cryptography;
using System.Text;

namespace MgtOcr.Data;

// Password sign-in (reads OCR's copy, ocr.AppUser) and the two MGT_Datawarehouse calls the user SYNC
// makes for passwords (FindUnhashedPasswordsAsync / SetPasswordHashIfMissingAsync). Kept separate
// from the SSO lookup so the distinction stays obvious: SSO never needs PasswordHash.
public partial class UserRepository
{
    // Ms_User.Password is the hand-maintained plaintext (new users are still INSERTed by hand); OCR
    // never copies it. The sync hashes it into Ms_User.PasswordHash, which is what ocr.AppUser holds.
    public sealed record LoginRow(
        string UserId, string Username, string Email, string FullName, string Role,
        bool IsActive, string TokenVersion, string? Password, string? PasswordHash);

    // Case-SENSITIVE (2 Dec 2026): the username / e-mail typed on the sign-in form must match exactly,
    // upper/lower case included (only leading/trailing spaces are ignored). The server's default
    // collation is case-insensitive, hence the explicit COLLATE. The password itself was always
    // case-sensitive. Microsoft SSO is NOT affected — it matches the token's e-mail case-insensitively
    // (FindByEmailAsync), because nobody types it and Microsoft may return a different case.
    private const string CaseSensitive = "Latin1_General_100_CS_AS";

    // Password sign-in reads OCR's copy only (ocr.AppUser) — never MGT_Datawarehouse (2 Dec 2026).
    // It never has a plaintext Password (the sync copies PasswordHash only), and only holds this
    // installation's company.
    public async Task<LoginRow?> FindLocalLoginRowAsync(string usernameOrEmail, CancellationToken ct = default)
    {
        var key = (usernameOrEmail ?? "").Trim();
        if (key.Length == 0) return null;
        var lower = key.ToLowerInvariant();

        // The lower-case *Key columns narrow it down through their index, then the real column must
        // match exactly (case-sensitive, see CaseSensitive above).
        var row = await db.QueryOneAsync($@"
            SELECT TOP 1 a.UserID, a.Username, a.FullName, a.UserRole, a.Email, a.TokenEmail,
                         a.IsActive, a.TokenVersion, a.PasswordHash
            FROM ocr.AppUser a
            WHERE ((a.UsernameKey = @lower AND LTRIM(RTRIM(a.Username)) COLLATE {CaseSensitive} = @key)
                OR (a.EmailKey = @lower AND LTRIM(RTRIM(a.Email)) COLLATE {CaseSensitive} = @key)
                OR (a.TokenEmailKey = @lower AND LTRIM(RTRIM(a.TokenEmail)) COLLATE {CaseSensitive} = @key))
              AND EXISTS (SELECT 1 FROM ocr.AppUserCompany c WHERE c.UserID = a.UserID AND c.CompanyID = @cid)
            ORDER BY CASE WHEN a.UsernameKey = @lower THEN 0 ELSE 1 END, a.UserID",
            new { key, lower, cid = CompanyId }, ct);
        if (row is null) return null;

        var u = (IDictionary<string, object?>)row;
        string? Raw(string c) => u.TryGetValue(c, out var v) && v is not null ? v.ToString() : null;
        var email = Str(u, "Email");
        if (email.Length == 0) email = Str(u, "TokenEmail");

        return new LoginRow(
            Str(u, "UserID"), Str(u, "Username"), email, Str(u, "FullName"), Str(u, "UserRole"),
            Bool(u, "IsActive"), Str(u, "TokenVersion"), null, Raw("PasswordHash"));
    }

    // Active users of this company who have a plaintext Password but no PasswordHash yet — the nightly
    // / manual full sync hashes them (UserSyncService) so OCR's copy can sign them in even when
    // MGT_Datawarehouse is down. The plaintext only lives in memory for that one run.
    public sealed record UnhashedRow(string UserId, string Password);

    public async Task<IReadOnlyList<UnhashedRow>> FindUnhashedPasswordsAsync(CancellationToken ct = default)
    {
        var rows = await db.QueryAsync($@"
            SELECT u.UserID, CAST(u.Password AS nvarchar(4000)) AS Password
            FROM {UserDb}.dbo.Ms_User u
            WHERE u.IsActive = 1
              AND u.Password IS NOT NULL AND LTRIM(RTRIM(CAST(u.Password AS nvarchar(4000)))) <> ''
              AND (u.PasswordHash IS NULL OR LTRIM(RTRIM(CAST(u.PasswordHash AS nvarchar(256)))) = '')
              AND EXISTS (SELECT 1 FROM {UserDb}.dbo.Ms_UserCompany uc
                          WHERE uc.UserID = u.UserID AND CAST(uc.CompanyID AS nvarchar(20)) = @cid)",
            new { cid = CompanyId }, ct);
        var list = new List<UnhashedRow>();
        foreach (var r in rows)
        {
            var d = (IDictionary<string, object?>)r;
            var pw = d.TryGetValue("Password", out var v) && v is not null ? v.ToString() : null;
            if (!string.IsNullOrEmpty(pw)) list.Add(new UnhashedRow(Str(d, "UserID"), pw!));
        }
        return list;
    }

    // Only fills an EMPTY Ms_User.PasswordHash — never overwrites one the Dashboard wrote. Never touches
    // the plaintext Password other systems still read. Returns true when it wrote.
    public async Task<bool> SetPasswordHashIfMissingAsync(string userId, string hash, CancellationToken ct = default) =>
        await db.ExecuteAsync($@"
            UPDATE {UserDb}.dbo.Ms_User SET PasswordHash = @hash
            WHERE UserID = @userId
              AND (PasswordHash IS NULL OR LTRIM(RTRIM(CAST(PasswordHash AS nvarchar(256)))) = '')",
            new { hash, userId }, ct) > 0;
}
