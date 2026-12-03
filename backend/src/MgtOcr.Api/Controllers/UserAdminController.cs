using MgtOcr.Api.Auth;
using MgtOcr.Api.Services;
using MgtOcr.Core;
using MgtOcr.Core.Auth;
using MgtOcr.Data;
using Microsoft.AspNetCore.Mvc;

namespace MgtOcr.Api.Controllers;

// Admin page "Users": OCR's own copy of the users (ocr.AppUser), the button that refreshes it from
// MGT_Datawarehouse, the nightly schedule and the last full sync (ocr.UserSyncRun), and the latest
// sign-ins (ocr.LoginLog). Admin (UserRole = Admin) only. See sql/50_user_sync.sql, 51_user_sync_run.sql.
[ApiController]
public class UserAdminController(UserRepository users, UserSyncService sync, LoginLogRepository loginLog,
    UserSyncSchedule schedule, ICurrentUserAccessor current) : ControllerBase
{
    private async Task<CurrentUser> RequireAdminAsync(CancellationToken ct)
    {
        var u = await current.RequireAsync(ct);
        if (!DepartmentAccess.IsAdmin(u)) throw new HttpApiException(403, "Admin only");
        return u;
    }

    [HttpGet("api/admin/users")]
    public async Task<IActionResult> List(CancellationToken ct)
    {
        await RequireAdminAsync(ct);
        var summary = await users.GetLocalSummaryAsync(ct);
        var rows = await users.ListLocalUsersAsync(ct);
        object? lastRun = null;
        try { lastRun = await users.LastRunAsync(ct); }
        catch (Exception) { /* sql/51_user_sync_run.sql not run yet — the page just shows no history */ }
        return Ok(new
        {
            companyId = users.CompanyId,
            total = summary.Total,
            active = summary.Active,
            lastSyncedAt = summary.LastSyncedAt,
            autoSync = new
            {
                enabled = schedule.Enabled,
                time = schedule.TimeOfDay.ToString(@"hh\:mm"),
                // local wall-clock time of the schedule's zone, same "yyyy-MM-ddTHH:mm:ss" shape as the DB dates
                nextRunAt = schedule.Enabled
                    ? schedule.ToLocal(schedule.NextSlotUtc(DateTime.UtcNow)).ToString("yyyy-MM-dd'T'HH:mm:ss")
                    : null,
            },
            lastRun,
            users = rows,
        });
    }

    [HttpPost("api/admin/users/sync")]
    public async Task<IActionResult> Sync(CancellationToken ct)
    {
        var admin = await RequireAdminAsync(ct);
        UserSyncService.FullSyncResult full;
        try { full = await sync.SyncAllAsync(UserRepository.TriggerManual, admin.AuditName, ct); }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            throw new HttpApiException(502, "Could not read users from the Datawarehouse: " + ex.Message);
        }
        var r = full.Sync;
        return Ok(new
        {
            hashed = full.Hashed,
            hashFailed = full.HashFailed,
            inserted = r.Inserted,
            updated = r.Updated,
            deactivated = r.Deactivated,
            total = r.Total,
            syncedAt = r.SyncedAt,
        });
    }

    [HttpGet("api/admin/login-log")]
    public async Task<IActionResult> LoginLog([FromQuery] int take = 100, CancellationToken ct = default)
    {
        await RequireAdminAsync(ct);
        return Ok(await loginLog.RecentAsync(take, ct));
    }
}
