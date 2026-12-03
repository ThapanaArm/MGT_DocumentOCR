using MgtOcr.Data;

namespace MgtOcr.Api.Auth;

// Refreshes OCR's own copy of the users (ocr.AppUser) from MGT_Datawarehouse — see
// UserRepository.Sync.cs and sql/50_user_sync.sql. This is the ONLY place OCR reads the
// Datawarehouse (2 Dec 2026); sign-in and everything else read the copy. When it runs:
//   - every night at 23:30        -> everyone in this company (UserAutoSyncWorker)
//   - Admin "Sync" button         -> everyone in this company (UserAdminController)
//
// A full sync (nightly / button) first hashes the passwords of active users of this company who
// have no Ms_User.PasswordHash yet — written back to Ms_User.PasswordHash only; the plaintext
// Password column is never changed — then copies everyone, so they can sign in to OCR.
// Each full sync is recorded in ocr.UserSyncRun (sql/51_user_sync_run.sql).
//
// Every sync bumps Version, which is part of CurrentUserAccessor's cache key, so a refreshed role /
// department / IsActive applies on the very next request instead of after the 60 s cache.
public sealed class UserSyncService(UserRepository users, ILogger<UserSyncService> log)
{
    private long _version;
    public long Version => Interlocked.Read(ref _version);

    // One full sync at a time (nightly run vs. the Admin button).
    private readonly SemaphoreSlim _fullSync = new(1, 1);

    public sealed record FullSyncResult(UserRepository.SyncResult Sync, int Hashed, int HashFailed);

    // trigger = UserRepository.TriggerAuto / TriggerManual; runBy = the Admin's name for MANUAL.
    public async Task<FullSyncResult> SyncAllAsync(string trigger, string? runBy, CancellationToken ct = default)
    {
        await _fullSync.WaitAsync(ct);
        try
        {
            var runId = await users.StartRunAsync(trigger, runBy, ct);
            var hashed = 0;
            var hashFailed = 0;
            try
            {
                (hashed, hashFailed) = await HashMissingPasswordsAsync(ct);
                var r = await users.SyncAllFromSourceAsync(ct);
                Interlocked.Increment(ref _version);
                await users.FinishRunAsync(runId, hashed, r, null, CancellationToken.None);
                log.LogInformation(
                    "User sync ({Trigger}) from Datawarehouse: {Total} in company, {Inserted} new, {Updated} updated, " +
                    "{Deactivated} deactivated, {Hashed} password(s) hashed{Failed}",
                    trigger, r.Total, r.Inserted, r.Updated, r.Deactivated, hashed,
                    hashFailed > 0 ? $", {hashFailed} could not be hashed" : "");
                return new FullSyncResult(r, hashed, hashFailed);
            }
            catch (Exception ex)
            {
                try { await users.FinishRunAsync(runId, hashed, null, ex.Message, CancellationToken.None); }
                catch (Exception ex2) { log.LogWarning(ex2, "Could not record the failed user sync run {RunId}", runId); }
                throw;
            }
        }
        finally { _fullSync.Release(); }
    }

    // PBKDF2 is deliberately slow (tens of ms per password), so a few in parallel. Only people with no
    // hash at all are done, so after the first night this is usually zero.
    private async Task<(int Hashed, int Failed)> HashMissingPasswordsAsync(CancellationToken ct)
    {
        var todo = await users.FindUnhashedPasswordsAsync(ct);
        if (todo.Count == 0) return (0, 0);

        var hashed = 0;
        var failed = 0;
        await Parallel.ForEachAsync(todo, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = ct },
            async (row, c) =>
            {
                try
                {
                    var hash = PasswordService.Hash(row.Password);
                    if (await users.SetPasswordHashIfMissingAsync(row.UserId, hash, c))
                        Interlocked.Increment(ref hashed);
                }
                catch (Exception ex) when (!c.IsCancellationRequested)
                {
                    Interlocked.Increment(ref failed);
                    log.LogWarning(ex, "Could not write PasswordHash for user {UserId}", row.UserId);
                }
            });
        return (hashed, failed);
    }
}
