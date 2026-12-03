using MgtOcr.Core;
using MgtOcr.Core.Auth;
using MgtOcr.Core.Config;
using MgtOcr.Zoho;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace MgtOcr.Api.Controllers;

// Zoho-side counterpart to SapBusinessPartnerController — used for the MGT-side Sales Order
// flow (Green Leaf keeps matching against SAP). Same taxId-first, name-fallback shape.
// GET /api/zoho/account?taxId=0105536003404   (preferred — exact match)
// GET /api/zoho/account?name=oriental          (fallback — contains match)
[ApiController]
[Route("api/zoho")]
public class ZohoAccountController(ZohoAccountClient client, ZohoClient zoho, ZohoDealClient deals, ZohoQuoteClient quotes, ZohoMaterialClient materials, ZohoLastPriceClient lastPrices,
    ICurrentUserAccessor currentUser, AppConfig config, MgtOcr.Data.UserRepository userRepo) : ControllerBase, IAsyncActionFilter
{
    // Zoho CRM is MGT's system (12 Oct 2026): a user of another company (GLC) gets 403 here instead
    // of MGT's accounts and deals. Admin and a user with no company on file are left unfiltered,
    // the same way CompanyScope treats them everywhere else.
    [NonAction]
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var user = await currentUser.RequireAsync(context.HttpContext.RequestAborted);
        var scope = CompanyScope.For(user, config);
        if (scope.Length > 0
            && !string.Equals(config.CompanyForSalesOrg(scope)?.Name, "MGT", StringComparison.OrdinalIgnoreCase))
            throw new HttpApiException(403, "Zoho CRM lookups are available to MGT users only");
        await next();
    }

    // GET /api/zoho/sales — the Sales list for the owner of a NEW Deal (12 Nov 2026): active users of
    // Sales Organization 1000 (MGT) from OCR's copy of the users (ocr.AppUser, synced from
    // MGT_Datawarehouse.dbo.Ms_User at 23:30 / Admin Sync), English name (FullName) +
    // Email. On Send the Zoho user is found by Email, then by name (ZohoSalesOrderController).
    public const string MgtSalesOrg = "1000";

    [HttpGet("sales")]
    public async Task<IActionResult> Sales()
    {
        var sales = await userRepo.GetSalesUsersAsync(MgtSalesOrg, HttpContext.RequestAborted);
        return Ok(new { count = sales.Count, sales });
    }

    [HttpGet("account/by-code/{code}")]
    public async Task<IActionResult> FindByCode(string code)
    {
        var account = await client.FindByAccountCodeAsync(code);
        return account == null ? NotFound(new { detail = "No unique Zoho account matches this Account Code" }) : Ok(account);
    }

    [HttpGet("account")]
    public async Task<IActionResult> Find([FromQuery] string? name, [FromQuery] string? taxId, [FromQuery] string? code, [FromQuery] int top = 20)
    {
        if (string.IsNullOrWhiteSpace(name) && string.IsNullOrWhiteSpace(taxId) && string.IsNullOrWhiteSpace(code))
            return BadRequest(new { detail = "Provide 'taxId', 'code' and/or 'name'" });

        // Same cascade as the SAP side: exact Tax ID → Account_Code (substring) → fuzzy name.
        var results = new List<ZohoAccount>();
        if (!string.IsNullOrWhiteSpace(taxId))
            results = await client.FindByTaxIdAsync(taxId, top);
        if (results.Count == 0 && !string.IsNullOrWhiteSpace(code))
            results = await client.FindByAccountCodeContainsAsync(code, top);
        // A Ship-to code typed in the Ship-to search (16 Nov 2026): the Account carrying that Ship-to Code.
        if (results.Count == 0 && !string.IsNullOrWhiteSpace(code))
            results = await client.FindByShipToCodeContainsAsync(code, top);
        if (results.Count == 0 && !string.IsNullOrWhiteSpace(name))
            results = await client.FindByNameAsync(name, top);

        return Ok(new { count = results.Count, results });
    }

    // GET /api/zoho/account/{id}/full — every populated field Zoho has for this Account, for
    // the "Compare with AI" popup. See ZohoAccountClient.GetFullAccountFieldsAsync for why this
    // is a generic record fetch rather than another hand-picked field list.
    [HttpGet("account/{id}/full")]
    public async Task<IActionResult> GetFull(string id)
    {
        var fields = await client.GetFullAccountFieldsAsync(id);
        return Ok(new { fields = fields.Select(f => new { label = f.Label, value = f.Value }) });
    }

    // GET /api/zoho/account/{id}/shipto — single best Ship-to address for this Account (not a
    // separate search): the Account's own inline fields if present, else the first record from
    // Megachem's separate Ship-to Module. See ZohoAccountClient.GetShipToInfoAsync.
    [HttpGet("account/{id}/shipto")]
    public async Task<IActionResult> GetShipTo(string id)
    {
        var info = await client.GetShipToInfoAsync(id);
        return Ok(info);
    }

    // GET /api/zoho/account/{id}/shiptos — EVERY Ship-to on file for this Account, plus whether
    // the "Ship to มากกว่า 1" (Ship_to_1) checkbox is ticked: the inline Account fields (if any)
    // and, when that checkbox is set, every record from Megachem's separate Ship-to Module too.
    // See ZohoAccountClient.GetAllShipTosAsync.
    [HttpGet("account/{id}/shiptos")]
    public async Task<IActionResult> GetShipTos(string id)
    {
        var result = await client.GetAllShipTosAsync(id);
        return Ok(new { count = result.ShipTos.Count, hasMultipleShipTos = result.HasMultipleShipTos, shipTos = result.ShipTos });
    }

    // GET /api/zoho/account/{id}/soldto — the customer's own (billing) address off this same
    // Account, shown alongside a search result. See ZohoAccountClient.GetSoldToInfoAsync.
    [HttpGet("account/{id}/soldto")]
    public async Task<IActionResult> GetSoldTo(string id)
    {
        var info = await client.GetSoldToInfoAsync(id);
        return Ok(info);
    }

    // GET /api/zoho/modules — diagnostic: lists every module in this Zoho org (real api_name +
    // display labels), so we can check whether a separate "Ship To" module exists instead of
    // guessing. See ZohoClient.GetModulesAsync.
    [HttpGet("modules")]
    public async Task<IActionResult> GetModules()
    {
        var modules = await zoho.GetModulesAsync();
        var simplified = modules.Select(m => new
        {
            apiName = m?["api_name"]?.ToString(),
            pluralLabel = m?["plural_label"]?.ToString(),
            singularLabel = m?["singular_label"]?.ToString(),
        });
        return Ok(new { count = modules.Count, modules = simplified });
    }

    // GET /api/zoho/related-lists — diagnostic: lists Accounts' configured related lists (real
    // api_name + display label). ZohoAccountClient.GetShipToInfoAsync already picks one of these
    // automatically (whichever's label contains "ship") when the Account's own "Ship to ..."
    // sub-fields come up empty — this endpoint is just the manual escape hatch, for checking
    // what it saw or confirming the real api_name if the auto-pick guesses wrong.
    [HttpGet("related-lists")]
    public async Task<IActionResult> GetRelatedLists()
    {
        var lists = await zoho.GetRelatedListsAsync("Accounts");
        var simplified = lists.Select(r => new
        {
            apiName = r?["api_name"]?.ToString(),
            displayLabel = r?["display_label"]?.ToString(),
            name = r?["name"]?.ToString(),
            module = r?["module"]?["api_name"]?.ToString(),
        });
        return Ok(new { count = lists.Count, relatedLists = simplified });
    }

    // GET /api/zoho/account/{id}/deals — every OPEN Deal linked to this Account (Stage not
    // Closed Won/Lost of any kind), each with its Deal Items subform. See
    // GET /api/zoho/deals/by-account-code/{code} — every open Deal whose own Account_Code field
    // matches this customer code (see ZohoDealClient.FindOpenDealsByAccountCodeAsync for why this
    // is queried by Account_Code and not Zoho's internal Account id: no Zoho account link/id
    // needs to exist for this to work, unlike account/{id}/shipto|soldto|full above). Deliberately
    // returns every candidate rather than picking "the" match; Megachem wants the person (with
    // the OCR AI-compare tool if they want it) to choose which Deal a document belongs to.
    // ?materials=A,B,C (19 Nov 2026): the PO's material codes -- only the Deals holding one of them are
    // read in full (with items); the rest come back as header only (itemsLoaded=false). Much faster for a
    // customer with many open Deals.
    [HttpGet("deals/by-account-code/{code}")]
    public async Task<IActionResult> GetDealsByAccountCode(string code, [FromQuery] string? materials = null)
    {
        var codes = (materials ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var found = await deals.FindOpenDealsByAccountCodeAsync(code, onlyOpenDraft: true, materialCodes: codes);
        return Ok(new { count = found.Count, deals = found });
    }

    // GET /api/zoho/deals/search?q=... — manual fallback shown by the Deal card when the
    // Account_Code lookup above comes up empty. Searches by Deal Name only, with no
    // account-code or stage filter, so a Deal that was missed because its Account link (and so
    // its Account_Code) is wrong/blank, or because it's already Closed, still turns up -- see
    // ZohoDealClient.SearchByNameAsync.
    [HttpGet("deals/search")]
    public async Task<IActionResult> SearchDeals([FromQuery] string q, [FromQuery] int top = 20)
    {
        if (string.IsNullOrWhiteSpace(q))
            return BadRequest(new { detail = "Provide 'q'" });
        var found = await deals.SearchByNameAsync(q, top);
        return Ok(new { count = found.Count, deals = found });
    }

    // GET /api/zoho/quotes/by-no/{no} — one Quote by its Quote No. (e.g. 1QT0000266) with its Deal's
    // id: a customer PO may quote Megachem's own Quote No., which then tells the page which Deal the
    // PO belongs to (27 Oct 2026).
    [HttpGet("quotes/by-no/{no}")]
    public async Task<IActionResult> GetQuoteByNo(string no)
    {
        var q = await quotes.FindByNoAsync(no);
        return q is { } x
            ? Ok(new { id = x.Id, quoteNo = x.QuoteNo, stage = x.Stage, dealId = x.DealId })
            : NotFound(new { detail = "No single Zoho Quote has this Quote No." });
    }

    // GET /api/zoho/materials/search?q=... — Zoho Materials by code or name, for a line of a document
    // with no Deal or a non-WCD Deal (27 Oct 2026).
    [HttpGet("materials/search")]
    public async Task<IActionResult> SearchMaterials([FromQuery] string q, [FromQuery] int top = 30)
    {
        if (string.IsNullOrWhiteSpace(q))
            return BadRequest(new { detail = "Provide 'q'" });
        var found = await materials.SearchAsync(q, Math.Clamp(top, 1, 100));
        return Ok(new { count = found.Count, materials = found });
    }

    // POST /api/zoho/materials/names { codes: [...] } -> { names: { code: Material Name } } — Zoho
    // Material Names for the Unit Conversion master's Material dropdown (MGT, 12 Nov 2026).
    public record MaterialNamesRequest(List<string>? Codes);

    [HttpPost("materials/names")]
    public async Task<IActionResult> MaterialNames([FromBody] MaterialNamesRequest body)
    {
        var codes = (body?.Codes ?? []).Take(2000).ToList();
        if (codes.Count == 0) return Ok(new { names = new Dictionary<string, string>() });
        var names = await materials.GetNamesByCodesAsync(codes);
        return Ok(new { names });
    }

    // GET /api/zoho/last-prices?account=1000939&codes=A,B — this customer's last price per Material
    // Code from Zoho's Last Prices module, for the Material card (29 Oct 2026).
    [HttpGet("last-prices")]
    public async Task<IActionResult> GetLastPrices([FromQuery] string account, [FromQuery] string codes)
    {
        if (string.IsNullOrWhiteSpace(account) || string.IsNullOrWhiteSpace(codes))
            return BadRequest(new { detail = "Provide 'account' and 'codes'" });
        var list = codes.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(50);
        var found = await lastPrices.FindForAccountAsync(account, list);
        return Ok(new { prices = found.Values });
    }

    // GET /api/zoho/web-links — where a Deal opens in the Zoho CRM web screens (27 Oct 2026):
    // dealBase + the Deal's record id. Deals are the "Potentials" tab in Zoho's own URLs.
    [HttpGet("web-links")]
    public async Task<IActionResult> GetWebLinks()
    {
        var baseUrl = await zoho.GetWebBaseUrlAsync();
        return Ok(new { dealBase = $"{baseUrl}/tab/Potentials/" });
    }

    // GET /api/zoho/deals/{id}/detail — every filled field of one Deal (Zoho's own labels) plus its
    // Deal Items table, for the Deal detail popup (29 Oct 2026).
    [HttpGet("deals/{id}/detail")]
    public async Task<IActionResult> GetDealDetail(string id)
    {
        var detail = await deals.GetDetailAsync(id);
        return detail is null ? NotFound(new { detail = "Deal not found" }) : Ok(detail);
    }

    // GET /api/zoho/deals/{id} — one Deal by its Zoho record id (with Deal Items), used to
    // re-fetch full details after the person picks a result from the manual search above.
    [HttpGet("deals/{id}")]
    public async Task<IActionResult> GetDealById(string id)
    {
        var deal = await deals.GetByIdAsync(id);
        return deal is null ? NotFound(new { detail = "Deal not found" }) : Ok(deal);
    }
}
