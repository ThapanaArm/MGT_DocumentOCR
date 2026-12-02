using MgtOcr.Api.Auth;
using MgtOcr.Core;
using MgtOcr.Core.Auth;
using MgtOcr.Data;
using Microsoft.AspNetCore.Mvc;

namespace MgtOcr.Api.Controllers;

// Called by the SPA right after a fresh sign-in (password, Microsoft redirect, or silent SSO on a
// new device): makes THIS browser the user's only active device. See SingleSession.cs.
//
// A Microsoft sign-in is also written to ocr.LoginLog here (a password sign-in is logged by
// POST /api/auth/login). The person is resolved from OCR's copy only (ocr.AppUser).
[ApiController]
public class SessionController(ICurrentUserAccessor current, SingleSessionService sessions,
    LoginLogRepository loginLog, ILogger<SessionController> log) : ControllerBase
{
    [HttpPost("api/session/claim")]
    public async Task<IActionResult> Claim(CancellationToken ct)
    {
        var microsoft = User.Identity?.IsAuthenticated == true && CurrentUserAccessor.IsMicrosoftToken(User);
        var email = microsoft ? CurrentUserAccessor.EmailFromClaims(User) : null;
        var source = PasswordService.SourceLocal;

        CurrentUser u;
        try
        {
            u = await current.RequireAsync(ct);
        }
        catch (HttpApiException) when (microsoft)
        {
            await WriteLogAsync(null, email, false, "Not an active user of this company", source);
            throw;
        }

        var sid = SingleSessionService.ReadHeader(HttpContext)
                  ?? throw new HttpApiException(400, "Missing X-Session-Id header");
        await sessions.ClaimAsync(u.UserId, sid, HttpContext);
        if (microsoft) await WriteLogAsync(u.UserId, email ?? u.Email, true, null, source);
        return Ok(new { ok = true });
    }

    private async Task WriteLogAsync(string? userId, string? name, bool ok, string? reason, string source)
    {
        try
        {
            await loginLog.WriteAsync(new LoginLogRepository.Entry(
                userId, name, LoginLogRepository.Microsoft, ok, reason, source,
                HttpContext.Connection.RemoteIpAddress?.ToString(), Request.Headers.UserAgent.ToString()));
        }
        catch (Exception ex) { log.LogWarning(ex, "Could not write ocr.LoginLog"); }
    }
}
