using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using MgtOcr.Data;

namespace MgtOcr.Api.Auth;

// Verifies a username/password against OCR's own copy of the users (ocr.AppUser) — never
// MGT_Datawarehouse (2 Dec 2026: OCR reads the Datawarehouse only while syncing users).
//
// ocr.AppUser.PasswordHash is copied from Ms_User.PasswordHash by the sync (nightly 23:30 + Admin
// button), which also hashes, beforehand, the plaintext of anyone who has no hash yet. So:
//   - a new user, or a password changed in Ms_User / the Dashboard, works after the next sync;
//   - a user is checked only if they are active and in this installation's company.
//
// PasswordHasher<T> is part of the ASP.NET Core shared framework (PBKDF2, salted, self-describing) —
// the same format the Dashboard writes, so both systems read each other's hashes.
public sealed class PasswordService(UserRepository users)
{
    private static readonly PasswordHasher<object> Hasher = new();
    private static readonly object Subject = new();

    public const string SourceLocal = "LOCAL";

    // Reason is for ocr.LoginLog only — the caller always shows the same message to the person.
    public sealed record Result(bool Ok, UserRepository.LoginRow? Row, string Source, string? Reason, string? UserId);

    public async Task<Result> VerifyAsync(string usernameOrEmail, string password, CancellationToken ct = default)
    {
        var row = await users.FindLocalLoginRowAsync(usernameOrEmail, ct);
        if (row is null) return new(false, null, SourceLocal, "Unknown user", null);
        if (!row.IsActive) return new(false, null, SourceLocal, "Inactive", row.UserId);
        if (string.IsNullOrEmpty(row.PasswordHash))
            return new(false, null, SourceLocal, "No password hash yet (sync)", row.UserId);
        if (Hasher.VerifyHashedPassword(Subject, row.PasswordHash!, password) == PasswordVerificationResult.Failed)
            return new(false, null, SourceLocal, "Wrong password", row.UserId);
        return new(true, row, SourceLocal, null, row.UserId);
    }

    // Same algorithm/format as the Dashboard: used by the full sync to hash people who have no hash yet.
    public static string Hash(string password) => Hasher.HashPassword(Subject, password);
}
