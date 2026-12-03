using MgtOcr.Api.Auth;
using MgtOcr.Core.Config;
using MgtOcr.Data;

namespace MgtOcr.Api.Services;

// When the nightly user sync is due. Default: every day at 23:30 Thai time (Users:AutoSyncTime,
// Users:AutoSyncTimeZone). Shared by the worker and the Admin "Users" page ("next run").
public sealed class UserSyncSchedule
{
    public bool Enabled { get; }
    public TimeSpan TimeOfDay { get; }
    public TimeZoneInfo Zone { get; }

    public UserSyncSchedule(AppConfig config, ILogger<UserSyncSchedule> log)
    {
        Enabled = config.UserAutoSyncEnabled;
        if (!TimeSpan.TryParse(config.UserAutoSyncTime, out var t) || t < TimeSpan.Zero || t >= TimeSpan.FromDays(1))
        {
            log.LogWarning("Users:AutoSyncTime '{Time}' is not a valid HH:mm — using 23:30", config.UserAutoSyncTime);
            t = new TimeSpan(23, 30, 0);
        }
        TimeOfDay = t;
        Zone = FindZone(config.UserAutoSyncTimeZone, log);
    }

    // Asia/Bangkok works on Windows too (.NET with ICU); "SE Asia Standard Time" is the Windows id.
    private static TimeZoneInfo FindZone(string id, ILogger log)
    {
        foreach (var candidate in new[] { id, "Asia/Bangkok", "SE Asia Standard Time" })
        {
            if (string.IsNullOrWhiteSpace(candidate)) continue;
            try { return TimeZoneInfo.FindSystemTimeZoneById(candidate.Trim()); }
            catch (Exception) { /* try the next id */ }
        }
        log.LogWarning("Time zone '{Zone}' not found — the nightly user sync uses the server's local time", id);
        return TimeZoneInfo.Local;
    }

    // The most recent scheduled moment at or before nowUtc (UTC).
    public DateTime LastSlotUtc(DateTime nowUtc)
    {
        var local = TimeZoneInfo.ConvertTimeFromUtc(nowUtc, Zone);
        var slot = local.Date + TimeOfDay;
        if (slot > local) slot = slot.AddDays(-1);
        return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(slot, DateTimeKind.Unspecified), Zone);
    }

    public DateTime NextSlotUtc(DateTime nowUtc) => LastSlotUtc(nowUtc).AddDays(1);

    public DateTime ToLocal(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(utc, Zone);
}

// Nightly full sync of this company's users from MGT_Datawarehouse into ocr.AppUser (+ hashing the
// passwords of people who have none yet) — see UserSyncService.
//
// Robust to restarts / IIS app-pool recycles: it does not count from start-up. It wakes at least
// once an hour and runs whenever the last SUCCESSFUL full sync (ocr.UserSyncRun, manual ones count
// too) started before the latest scheduled 23:30. So:
//   - normal night: runs at 23:30;
//   - the app was stopped at 23:30: runs as soon as it is back (and only once);
//   - a failed run: retried an hour later until one succeeds.
// If the IIS app pool is stopped by its idle timeout, nothing runs until the next request starts
// the app — set the pool to Start Mode = AlwaysRunning, Idle Time-out = 0 to run on time.
public class UserAutoSyncWorker(UserSyncSchedule schedule, UserSyncService sync, UserRepository users,
    ILogger<UserAutoSyncWorker> log) : BackgroundService
{
    private static readonly TimeSpan MaxSleep = TimeSpan.FromHours(1);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        if (!schedule.Enabled) { log.LogInformation("Nightly user sync is disabled (Users:AutoSyncEnabled=false)"); return; }
        log.LogInformation("Nightly user sync: every day at {Time:hh\\:mm} ({Zone})", schedule.TimeOfDay, schedule.Zone.Id);

        // Let the app finish starting before touching the database.
        try { await Task.Delay(TimeSpan.FromMinutes(1), ct); } catch (OperationCanceledException) { return; }

        while (!ct.IsCancellationRequested)
        {
            var now = DateTime.UtcNow;
            try
            {
                var due = schedule.LastSlotUtc(now);
                var last = await users.LastSuccessfulRunStartUtcAsync(ct);
                if (last is null || last < due)
                {
                    log.LogInformation("Nightly user sync due (scheduled {Due:yyyy-MM-dd HH:mm}, last successful {Last})",
                        schedule.ToLocal(due), last is null ? "never" : schedule.ToLocal(last.Value).ToString("yyyy-MM-dd HH:mm"));
                    await sync.SyncAllAsync(UserRepository.TriggerAuto, null, ct);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                // Most likely MGT_Datawarehouse unreachable, or sql/51_user_sync_run.sql not run yet.
                log.LogWarning(ex, "Nightly user sync failed — will try again within the hour");
            }

            var untilNext = schedule.NextSlotUtc(DateTime.UtcNow) - DateTime.UtcNow;
            var sleep = untilNext < MaxSleep ? untilNext : MaxSleep;
            if (sleep < TimeSpan.FromSeconds(5)) sleep = TimeSpan.FromSeconds(5);
            try { await Task.Delay(sleep, ct); } catch (OperationCanceledException) { break; }
        }
    }
}
