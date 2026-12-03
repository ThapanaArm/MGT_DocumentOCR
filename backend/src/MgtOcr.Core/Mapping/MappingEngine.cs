using System.Globalization;
using static MgtOcr.Core.Mapping.MappingHelpers;

namespace MgtOcr.Core.Mapping;

// Ported function-for-function from app/mapping.py (438 lines) per the approved migration plan —
// same thresholds, same match order, same output shape. Header/lines/manual are plain
// Dictionary<string,object?> trees (as produced by JsonBodyHelpers.Unwrap or loaded from stored
// HeaderJson/ExtraJson), mirroring Python's untyped dict handling exactly.
public static class MappingEngine
{
    public const double ThAuto = 0.82;
    public const double ThMatScope = 0.85;
    public const double ThMatMaster = 0.93;
    public const double ThShipTo = 0.70;
    public const double ThSuggest = 0.45;

    private static readonly Dictionary<string, string> UomIso = new()
    {
        ["KG"] = "KGM", ["G"] = "GRM", ["TON"] = "TNE", ["L"] = "LTR", ["ML"] = "MLT", ["M"] = "MTR",
        ["EA"] = "PCE", ["PC"] = "PCE", ["PCS"] = "PCE", ["BOX"] = "BX", ["BAG"] = "BG", ["DRUM"] = "DR", ["AU"] = "ACT",
    };

    private static string Dash(string? s) => string.IsNullOrEmpty(s) ? "-" : s;
    private static string Money(double v) => v.ToString("#,##0.00", CultureInfo.InvariantCulture);
    private static string Qty3(double v) => TrimTrailingZeros(v.ToString("#,##0.000", CultureInfo.InvariantCulture));

    private static string TrimTrailingZeros(string s) => s.TrimEnd('0').TrimEnd('.');

    private static string FormatG(double d)
    {
        if (d == 0) return "0";
        return d.ToString("G6", CultureInfo.InvariantCulture).Replace("E", "e");
    }

    private static Dictionary<string, object?> R(string status, string code = "", string text = "", string method = "", List<string>? cands = null) =>
        new()
        {
            ["status"] = status, ["code"] = code, ["text"] = text ?? "", ["sapCode"] = "",
            ["method"] = method ?? "", ["cands"] = cands ?? new List<string>(),
            ["doc"] = new List<object>(), ["sap"] = new List<object>(),
        };

    private static Dictionary<string, object?> Fld(string label, object? value, bool? match = null) =>
        new() { ["label"] = label, ["value"] = value?.ToString() ?? "", ["match"] = match };

    // Every confirmed address sub-field on a matched Customer/ShipTo master row, as individual
    // Fld() rows -- added 2026-09-22 so the persisted "main table" (SideList) shows the same
    // level of detail as the live SAP/Zoho search panels, instead of one collapsed "Address"
    // string (Ship-to) or nothing at all (Customer/Sold-to, which never showed an address here).
    // Field order/labels mirror the frontend's AddressFieldRows(). Empty sub-fields are skipped
    // entirely (not shown as blank rows) -- same behavior as AddressFieldRows on the frontend.
    private static List<object> AddressFlds(Dictionary<string, object?>? row)
    {
        if (row == null) return new List<object>();
        var pairs = new (string Label, string Col)[]
        {
            ("House Number", "HouseNumber"), ("Street", "Street"), ("Street 2", "Street2"),
            ("Street 3", "Street3"), ("Street 4", "Street4"), ("Street 5", "Street5"),
            ("District", "District"), ("City", "City"), ("Difference City", "DifferenceCity"),
            ("Post Code", "PostCode"), ("Country / Reg", "CountryReg"),
        };
        var result = new List<object>();
        foreach (var (label, col) in pairs)
        {
            var v = row.GetStr(col);
            if (!string.IsNullOrWhiteSpace(v)) result.Add(Fld(label, v));
        }
        return result;
    }

    private static string SapKey(Dictionary<string, object?>? rec, string field) => (rec.Get(field) ?? "").ToString()?.Trim() ?? "";

    private static bool Same(object? a, object? b)
    {
        var sa = a?.ToString(); var sb = b?.ToString();
        return !string.IsNullOrEmpty(sa) && !string.IsNullOrEmpty(sb) && Norm(sa) == Norm(sb);
    }

    // _like(): flexible name compare — very similar => tick, else no symbol at all (None), never a red X.
    private static bool? Like(object? a, object? b)
    {
        var sa = a?.ToString(); var sb = b?.ToString();
        return !string.IsNullOrEmpty(sa) && !string.IsNullOrEmpty(sb) && Sim(sa, sb) >= 0.85 ? true : null;
    }

    private static bool SameTax(object? a, object? b)
    {
        var da = Digits(a);
        return da.Length > 0 && da == Digits(b);
    }

    /// <summary>A landed-cost line on a supplier invoice: freight, customs clearance, storage,
    /// EDI transmission, permit fees and the like. In SAP these are the PO's <i>planned delivery
    /// costs</i> (Reference Document Category 2 / 3), not goods — they have no material of their
    /// own, so they must never be matched against the material master.
    ///
    /// Three signals, in order of reliability:
    /// 1. extCode "COST" — the read tags every row it took from the FORM SHIPPING EXPENSE cost
    ///    table with this. That sheet IS the list of charges, so the tag is exact and needs no
    ///    guessing. This is the signal to rely on for documents read after 2026-09-25.
    /// 2. A description starting with "OTHER :" — the form's own prefix for its miscellaneous
    ///    charges ("OTHER : EDI", "OTHER : FDA", "OTHER : CUSTOMS FEE").
    /// 3. A wording match, for documents read before the tag existed. Kept deliberately broad;
    ///    it only applies to lines that carry no item code of their own.
    /// </summary>
    private static readonly string[] DeliveryCostWords =
    [
        "freight", "shipping", "trucking", "transport", "storage", "warehous", "customs", "clearance",
        "handling", "port", "terminal", "demurrage", "detention", "lift on", "lift off", "liftoff",
        "wharfage", "d/o", "delivery order", "courier", "insurance", "surcharge", "oversea",
        // Document / permit charges that ride along with an import
        "edi", "fda", "permit", "licence", "license", "certificate", "inspection", "document fee",
        "service charge", "fee",
        "ค่าขนส่ง", "ค่าระวาง", "ค่าเก็บรักษา", "ค่าคลังสินค้า", "พิธีการ", "ศุลกากร", "ค่าดำเนินการ", "ค่าประกันภัย",
        "อ.ย.", "อย.", "ใบอนุญาต", "ค่าธรรมเนียม", "ค่าเอกสาร",
    ];

    private static bool IsDeliveryCost(Dictionary<string, object?> line)
    {
        var extCode = (line.GetStr("extCode") ?? "").Trim();
        // 1. Tagged by the read as a row off the FORM SHIPPING EXPENSE cost table.
        if (extCode.Equals("COST", StringComparison.OrdinalIgnoreCase)) return true;

        var desc = (line.GetStr("desc") ?? "").Trim();
        // 2. The form's own prefix for a miscellaneous charge.
        if (desc.StartsWith("OTHER", StringComparison.OrdinalIgnoreCase)
            && desc.Contains(':', StringComparison.Ordinal)) return true;

        // 2b. Filed under a COSTS heading of the form (Local / Insurance / Fee / Overseas).
        if ((line.Get("extra") as Dictionary<string, object?>)?.GetStr("costType") is { } ct
            && ct.Trim().Length > 0) return true;

        // 3. Wording, but only for a line with no item code of its own — a line that carries the
        //    vendor's item code is something ordered, not a charge.
        if (extCode.Length > 0) return false;
        // The form's DO row is just "DO" — too short for the word list, and "do" inside a
        // product name must not count, so it is matched as the whole description.
        if (System.Text.RegularExpressions.Regex.IsMatch(desc, @"^\s*(D\s*/?\s*O|DO\s+FEE)\s*$",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return true;
        var d = desc.ToLowerInvariant();
        return d.Length > 0 && DeliveryCostWords.Any(w => d.Contains(w, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>A line the read appended as a tax/duty record rather than something bought:
    /// extCode "WHT" (withholding tax), "VAT" (one row per tax invoice) or "DUTY" (customs
    /// charges). These belong to the Tax / Withholding Tax tabs and are never matched against the
    /// material master.</summary>
    private static bool IsTaxRow(Dictionary<string, object?> line) =>
        (line.GetStr("extCode") ?? "").Trim().ToUpperInvariant() is "WHT" or "VAT" or "DUTY";

    /// <summary>Method value MatchPartner returns when the name matches several partner codes about
    /// equally well — the caller should ask the person to choose (Cands holds those codes).</summary>
    public const string AmbiguousNameMethod = "AMBIGUOUS_NAME";

    public static (Dictionary<string, object?>? Hit, string Method, double Score, List<string> Cands) MatchPartner(
        List<Dictionary<string, object?>> rows, object? taxId, object? name, string codeKey, string[] nameKeys,
        string? primaryNameKey = null)
    {
        var t = Digits(taxId);
        if (t.Length >= 10)
        {
            var byTax = rows.FirstOrDefault(r => Digits(r.Get("TaxId")) == t);
            if (byTax != null) return (byTax, "Tax Registration No (Tax ID)", 1.0, new List<string>());
        }
        // Customer (SO) name match, 7 Oct 2026: the document-side name (CompanyName — how the
        // customer writes its own name on POs, Thai or English per branch) decides FIRST; the SAP
        // name is only a fallback when no CompanyName matches. Both steps refuse to guess when the
        // best score is shared by several codes (e.g. MILOTT 1001050 / 1001407): they hand back
        // those codes as candidates with AmbiguousNameMethod instead of silently taking the first.
        if (primaryNameKey != null)
        {
            foreach (var keys in new[] { new[] { primaryNameKey }, nameKeys })
            {
                var (pHit, pScore, pTie) = BestByName(rows, name, codeKey, keys);
                if (pHit != null)
                    return (pHit, $"Name ({(int)Math.Round(pScore * 100)}%){(keys.Length == 1 ? "" : " — SAP name")}", pScore, new List<string>());
                if (pTie.Count > 1) return (null, AmbiguousNameMethod, pScore, pTie);
            }
        }
        Dictionary<string, object?>? best = null; var bs = 0.0;
        foreach (var r in rows)
        {
            var sc = nameKeys.Max(k => Sim(name, r.Get(k)));
            if (sc > bs) { best = r; bs = sc; }
        }
        if (best != null && bs >= ThAuto)
            return (best, $"Name ({(int)Math.Round(bs * 100)}%)", bs, new List<string>());
        var scored = rows.Select(r => (Score: nameKeys.Max(k => Sim(name, r.Get(k))), Row: r))
            .OrderByDescending(x => x.Score).ToList();
        var cands = scored.Where(x => x.Score >= ThSuggest).Take(3).Select(x => x.Row.GetStr(codeKey)).ToList();
        return (null, "", bs, cands);
    }

    /// <summary>Best row by name similarity over <paramref name="keys"/> (≥ ThAuto). When rows of
    /// two or more DIFFERENT codes score within 0.05 of the best, there is no clear winner: Hit is
    /// null and Tie lists those codes (best first).</summary>
    private static (Dictionary<string, object?>? Hit, double Score, List<string> Tie) BestByName(
        List<Dictionary<string, object?>> rows, object? name, string codeKey, string[] keys)
    {
        var scored = rows.Select(r => (Row: r, Score: keys.Max(k => Sim(name, r.Get(k)))))
            .Where(x => x.Score >= ThAuto)
            .OrderByDescending(x => x.Score).ToList();
        if (scored.Count == 0) return (null, 0, new List<string>());
        var top = scored[0].Score;
        var near = scored.Where(x => top - x.Score < 0.05)
            .Select(x => x.Row.GetStr(codeKey)).Where(c => c.Length > 0).Distinct().ToList();
        return near.Count <= 1 ? (scored[0].Row, top, new List<string>()) : (null, top, near);
    }

    /// <summary>The Customer master row for a customer code. One SAP/Zoho code can sit on several
    /// rows (branches, duplicates, or a row mapped to the wrong code), so the row whose Tax ID
    /// matches the document is preferred; only then the first row in master order. Without this
    /// the card showed whichever row happened to sort first — e.g. another company's name.</summary>
    public static Dictionary<string, object?>? CustomerRow(MasterData masters, string? code, object? docTaxId)
    {
        if (string.IsNullOrEmpty(code)) return null;
        var rows = masters.Customers.Where(x => x.GetStr("CustomerCode") == code).ToList();
        var t = Digits(docTaxId);
        return (t.Length >= 10 ? rows.FirstOrDefault(x => Digits(x.Get("TaxId")) == t) : null)
            ?? rows.FirstOrDefault();
    }

    public record CustomerTaxPick(Dictionary<string, object?>? Hit, string Method, List<string> Codes);

    /// <summary>
    /// Sales Order customer match when the document's Tax ID is on master rows of MORE THAN ONE
    /// customer code (master data mistakes, or a company with several accounts). Instead of taking
    /// whichever row sorts first, every candidate code is scored:
    ///   1. Consistency (50%) — a code whose master rows all carry this same Tax ID scores 1; a code
    ///      also used by rows of a DIFFERENT Tax ID (i.e. shared with another company) scores 0.
    ///   2. Ship-to (35%) — best name/address similarity between the document's ship-to and the
    ///      Ship-to masters under that code.
    ///   3. Name (15%) — best similarity of the document's customer name to that code's rows.
    /// The top code wins only with a clear lead (≥ 0.15); otherwise Hit is null and the caller asks
    /// the person to choose. Returns null when the Tax ID is missing or on at most one code (the
    /// normal path in MatchPartner handles that).
    /// </summary>
    public static CustomerTaxPick? PickCustomerByTax(MasterData masters, Dictionary<string, object?> header)
    {
        var t = Digits(header.Get("customerTaxId"));
        if (t.Length < 10) return null;
        var taxRows = masters.Customers.Where(x => Digits(x.Get("TaxId")) == t).ToList();
        var codes = taxRows.Select(x => x.GetStr("CustomerCode")).Where(c => c.Length > 0).Distinct().ToList();
        if (codes.Count <= 1) return null;

        var docName = header.Get("customerName");
        // Name first (7 Oct 2026): if exactly one of the codes carries the document's own customer
        // name in CompanyName (the document-side name, not the SAP name), that code is the one — a
        // branch that writes its name in English vs. one that writes it in Thai is told apart here.
        var byDocName = codes.Select(code =>
            {
                var row = taxRows.Where(x => x.GetStr("CustomerCode") == code)
                    .OrderByDescending(x => Sim(docName, x.Get("NameTh"))).First();
                return (Code: code, Row: row, Score: Sim(docName, row.Get("NameTh")));
            })
            .OrderByDescending(x => x.Score).ToList();
        if (byDocName[0].Score >= ThAuto && byDocName[0].Score - byDocName[1].Score >= 0.05)
            return new(byDocName[0].Row,
                $"Tax ID (matched {codes.Count} codes; chose {byDocName[0].Code}: document name {(int)Math.Round(byDocName[0].Score * 100)}%)",
                codes);
        var stName = header.Get("shipToName"); var stAddr = header.Get("shipToAddress");
        var hasShipTo = !string.IsNullOrWhiteSpace(stName?.ToString()) || !string.IsNullOrWhiteSpace(stAddr?.ToString());

        var scored = codes.Select(code =>
        {
            var all = masters.Customers.Where(x => x.GetStr("CustomerCode") == code).ToList();
            var consistent = all.All(x => { var d = Digits(x.Get("TaxId")); return d.Length == 0 || d == t; }) ? 1.0 : 0.0;
            var shipTo = !hasShipTo ? 0.0 : masters.ShipTos.Where(x => x.GetStr("CustomerCode") == code)
                .Select(x => Math.Max(Sim(stName, x.Get("ShipToName")), Sim(stAddr, x.Get("Address"))))
                .DefaultIfEmpty(0.0).Max();
            var mine = taxRows.Where(x => x.GetStr("CustomerCode") == code).ToList();
            var row = mine.OrderByDescending(x => Math.Max(Sim(docName, x.Get("NameTh")), Sim(docName, x.Get("NameEn")))).First();
            var name = Math.Max(Sim(docName, row.Get("NameTh")), Sim(docName, row.Get("NameEn")));
            return (Code: code, Row: row, Score: 0.5 * consistent + 0.35 * shipTo + 0.15 * name, Consistent: consistent, ShipTo: shipTo);
        }).OrderByDescending(x => x.Score).ToList();

        var best = scored[0]; var second = scored[1];
        if (best.Score - second.Score >= 0.15)
        {
            var why = new List<string>();
            if (best.Consistent > second.Consistent) why.Add("code not shared with another Tax ID");
            if (best.ShipTo > 0 && best.ShipTo > second.ShipTo) why.Add($"ship-to {(int)Math.Round(best.ShipTo * 100)}%");
            if (why.Count == 0) why.Add("closest name");
            return new(best.Row, $"Tax ID (matched {codes.Count} codes; chose {best.Code}: {string.Join(", ", why)})", codes);
        }
        return new(null, "", scored.Select(x => x.Code).ToList());
    }

    /// <summary>Sales Order matching (12 Oct 2026): a name that merely CONTAINS the other no longer
    /// scores a flat 0.92 -- "CAUSTIC SODA" against "CAUSTIC SODA FLAKE 99%" and "CAUSTIC SODA LIQUID
    /// 50%" both scored 0.92 and the first row won silently. The containment score now scales with how
    /// much of the longer name is covered (0.60 .. 0.92), so a short partial name drops to a suggestion.
    /// Kept separate from Sim so Supplier Invoice matching is unchanged.</summary>
    public static double SimStrict(object? a, object? b)
    {
        var na = Norm(a); var nb = Norm(b);
        if (na.Length == 0 || nb.Length == 0) return 0.0;
        if (na == nb) return 1.0;
        var sim = Sim(a, b);
        if (na.Contains(nb) || nb.Contains(na))
        {
            var ratio = (double)Math.Min(na.Length, nb.Length) / Math.Max(na.Length, nb.Length);
            return 0.60 + 0.32 * ratio;
        }
        return sim;
    }

    /// <summary>Two candidates closer than this are a tie: nothing is picked automatically.</summary>
    public const double TieMargin = 0.03;

    public static (string Code, string Method, List<string> Cands) MatchMaterial(
        string? partnerCode, object? extCode, object? extDesc,
        List<Dictionary<string, object?>> mapRows, string keyField, List<Dictionary<string, object?>> materials,
        bool strict = false)
    {
        var scope = mapRows.Where(m => m.GetStr(keyField) == partnerCode).ToList();
        var ec = (extCode?.ToString() ?? "").Trim().ToUpperInvariant();
        if (ec.Length > 0)
        {
            var hit = scope.FirstOrDefault(m => m.GetStr("ExtCode").Trim().ToUpperInvariant() == ec);
            if (hit != null) return (hit.GetStr("MaterialCode"), "Partner Material Code", new List<string>());
        }
        Func<object?, object?, double> sim = strict ? SimStrict : Sim;
        Dictionary<string, object?>? best = null; var bs = 0.0;
        foreach (var m in scope)
        {
            var sc = sim(extDesc, m.Get("ExtDesc"));
            if (sc > bs) { best = m; bs = sc; }
        }
        if (strict && best != null && bs >= ThMatScope)
        {
            // Strict (Sales Order): a near-tie with ANOTHER material is not a match -- the person picks.
            var bestCode = best.GetStr("MaterialCode");
            var rivals = scope
                .Where(m => m.GetStr("MaterialCode") != bestCode && bs - sim(extDesc, m.Get("ExtDesc")) < TieMargin)
                .Select(m => m.GetStr("MaterialCode")).Distinct().ToList();
            if (rivals.Count > 0)
                return ("", "", new List<string> { bestCode }.Concat(rivals).Take(3).ToList());
        }
        if (best != null && bs >= ThMatScope)
            return (best.GetStr("MaterialCode"), $"Partner Material Name ({(int)Math.Round(bs * 100)}%)", new List<string>());

        Dictionary<string, object?>? b2 = null; var s2 = 0.0;
        foreach (var m in materials)
        {
            var sc = Math.Max(Sim(extDesc, m.Get("Description")), Sim(extCode, m.Get("MaterialCode")));
            if (sc > s2) { b2 = m; s2 = sc; }
        }
        if (b2 != null && s2 >= ThMatMaster)
            return (b2.GetStr("MaterialCode"), $"Material master ({(int)Math.Round(s2 * 100)}%)", new List<string>());

        var cands = scope.Where(m => sim(extDesc, m.Get("ExtDesc")) >= ThSuggest)
            .OrderByDescending(m => sim(extDesc, m.Get("ExtDesc"))).Select(m => m.GetStr("MaterialCode")).Distinct().ToList();
        foreach (var m in materials)
        {
            var code = m.GetStr("MaterialCode");
            if (Sim(extDesc, m.Get("Description")) >= ThSuggest && !cands.Contains(code)) cands.Add(code);
        }
        return ("", "", cands.Take(3).ToList());
    }

    public static Dictionary<string, object?> ConvertUom(string materialCode, object? docUom, object? qty,
        List<Dictionary<string, object?>> materials, List<Dictionary<string, object?>> uomRules,
        bool noConversion = false)
    {
        var mat = materials.FirstOrDefault(m => m.GetStr("MaterialCode") == materialCode);
        var baseUom = mat.GetStr("Uom").Trim();
        var du = (docUom?.ToString() ?? "").Trim();
        var q = Num(qty);

        // GLC Sales Order (Megachem rule 1, 6 Oct 2026): no unit conversion -- the line is sent in the
        // unit on the line (the CS picks the SAP unit per line in the Detail table), factor 1. A UoM rule
        // must never turn 2 DRUM into 400 KG here: the price on the line is per the line's own unit, so
        // converting only the quantity sent a price 200x too high.
        if (noConversion)
        {
            var unit = du.Length > 0 ? du : baseUom;
            if (unit.Length == 0)
                return new() { ["status"] = "fail", ["sapUom"] = "", ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = "No unit on the line — pick the SAP unit in the Detail table" };
            if (unit.Contains(' ') || unit.Contains('/') || unit.Contains('\\'))
                return new() { ["status"] = "fail", ["sapUom"] = unit, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = $"Unit '{unit}' isn't a valid code — pick the SAP unit in the Detail table" };
            return new() { ["status"] = "ok", ["sapUom"] = unit, ["iso"] = UomIso.GetValueOrDefault(unit.ToUpperInvariant(), ""), ["factor"] = 1.0, ["sapQty"] = q, ["method"] = "Unit sent as on the line (no conversion for GLC)" };
        }

        if (du.Length == 0 && baseUom.Length > 0)
            return new() { ["status"] = "ok", ["sapUom"] = baseUom, ["factor"] = 1.0, ["sapQty"] = q, ["method"] = "No unit in document; using Material's base unit" };
        if (baseUom.Length > 0 && du.Equals(baseUom, StringComparison.OrdinalIgnoreCase))
            return new() { ["status"] = "ok", ["sapUom"] = baseUom, ["factor"] = 1.0, ["sapQty"] = q, ["method"] = "Unit matches Material" };

        // uomRules is already limited to this company's rules + all-company rules (SalesOrg blank),
        // by MasterSchema.ForSalesOrg. So a row with a non-empty SalesOrg here IS this company's.
        // Resolve most-specific first: company+material > any+material > company+general > any+general.
        bool ext(Dictionary<string, object?> x) => x.GetStr("ExtUom").Equals(du, StringComparison.OrdinalIgnoreCase);
        bool forMat(Dictionary<string, object?> x) => x.GetStr("MaterialCode") == materialCode;
        bool general(Dictionary<string, object?> x) => string.IsNullOrEmpty(x.GetStr("MaterialCode"));
        bool forCompany(Dictionary<string, object?> x) => !string.IsNullOrEmpty(x.GetStr("SalesOrg"));
        var rule = uomRules.FirstOrDefault(x => ext(x) && forMat(x) && forCompany(x))
                ?? uomRules.FirstOrDefault(x => ext(x) && forMat(x))
                ?? uomRules.FirstOrDefault(x => ext(x) && general(x) && forCompany(x))
                ?? uomRules.FirstOrDefault(x => ext(x) && general(x));
        var scope = rule == null ? ""
            : (general(rule) ? "general rule" : "product-specific rule") + (forCompany(rule) ? " (this company)" : "");

        if (rule != null)
        {
            var f = Num(rule.Get("Factor"));
            var sapUom = rule.GetStr("SapUom");
            if (baseUom.Length > 0 && !sapUom.Equals(baseUom, StringComparison.OrdinalIgnoreCase))
                return new() { ["status"] = "fail", ["sapUom"] = baseUom, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = $"Rule converts to {sapUom} but Material uses unit {baseUom}" };
            if (f <= 0 || string.IsNullOrWhiteSpace(sapUom))
                return new() { ["status"] = "fail", ["sapUom"] = baseUom, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = "Factor must be greater than 0" };
            // The resolved unit is what goes onto the SAP/Zoho order line. A composite label like
            // "KG/PC" is exactly what SAP rejects with RequestedQuantityUnit invalid, so stop it here
            // even if an old rule still carries one (the master screen now prevents new ones).
            if (sapUom.Contains(' ') || sapUom.Contains('/') || sapUom.Contains('\\'))
                return new() { ["status"] = "fail", ["sapUom"] = sapUom, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = $"Order unit '{sapUom}' isn't a valid code (no spaces or '/'). Fix it in Master → Unit Conversion" };
            return new()
            {
                ["status"] = "convert", ["sapUom"] = sapUom, ["factor"] = f, ["sapQty"] = Math.Round(q * f, 3),
                ["iso"] = rule.GetStr("SapUomIso").Trim(),
                ["method"] = $"{scope}: 1 {du} = {FormatG(f)} {sapUom}",
            };
        }

        // CustomerMaterial intentionally has no dependency on the legacy Material table. When no UoM
        // rule was configured, forward the document unit as-is — but only if it already looks like a
        // clean code. A composite/garbage label (has a space or '/') is the KG/PC bug, so fail with a
        // clear ask to add a rule rather than posting an invalid unit to SAP.
        if (baseUom.Length == 0 && du.Length > 0)
        {
            if (du.Contains(' ') || du.Contains('/') || du.Contains('\\'))
                return new() { ["status"] = "fail", ["sapUom"] = du, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = $"No unit rule, and the document unit '{du}' isn't a valid code — add a rule in Master → Unit Conversion" };
            return new() { ["status"] = "ok", ["sapUom"] = du, ["iso"] = UomIso.GetValueOrDefault(du.ToUpperInvariant(), ""), ["factor"] = 1.0, ["sapQty"] = q, ["method"] = "Using document unit" };
        }

        return new() { ["status"] = "fail", ["sapUom"] = baseUom, ["factor"] = 0, ["sapQty"] = 0, ["method"] = "", ["detail"] = "No unit-conversion rule yet" };
    }

    /// <summary>The Document Type that keys an inventory invoice against the purchase order rather
    /// than against the delivery. Spelled out here rather than taken from VisionPrompt, which sits
    /// in the OCR project and is not referenced from Core.</summary>
    private const string InventoryPoCategory = "INVENTORY_PO";

    public static Dictionary<string, object?> RunMapping(string module, Dictionary<string, object?> header,
        List<Dictionary<string, object?>> lines, MasterData masters, Dictionary<string, object?>? manual,
        string? companyCode = null, bool shipToOptional = false, string apDocCategory = "")
    {
        // Keyed against the purchase order, the goods are not looked up in a material master at
        // all: posting references the PO and SAP takes the items from it (MIRO fills Purchasing
        // Document References from the PO number). A line with no VendorMaterial rule is therefore
        // not a defect, and failing all eleven of them blocked a document that had nothing wrong
        // with it.
        var poKeyed = module != "SO"
            && string.Equals((apDocCategory ?? "").Trim(), InventoryPoCategory, StringComparison.OrdinalIgnoreCase);
        if (module == "SO") masters = MasterSchema.ForSalesOrg(
            masters, string.IsNullOrEmpty(companyCode) ? header.GetStr("salesOrg") : companyCode);
        manual ??= new();
        var mHead = manual.Get("header") as Dictionary<string, object?> ?? new();
        var mLineRaw = manual.Get("lines") as Dictionary<string, object?> ?? new();

        var matDesc = masters.Materials.ToDictionary(m => m.GetStr("MaterialCode"), m => (object?)m.GetStr("Description"));
        var resHeader = new Dictionary<string, object?>();
        var resLines = new List<Dictionary<string, object?>>();
        var errors = new List<Dictionary<string, object?>>();
        var warns = new List<string>();
        var res = new Dictionary<string, object?> { ["header"] = resHeader, ["lines"] = resLines, ["errors"] = errors, ["warns"] = warns };

        string? partner; List<Dictionary<string, object?>> mapRows; string keyField; string partnerLabel;

        if (module == "SO")
        {
            var manualCust = mHead.Get("customer")?.ToString();
            // What was saved on the document last time (DocumentsController adds these): a person's
            // earlier pick survives a reload instead of being replaced by the automatic match, which
            // matters when two customer codes share one Tax ID.
            var savedCust = mHead.Get("savedCustomer")?.ToString();
            var savedShipTo = mHead.Get("savedShipTo")?.ToString();
            if (!string.IsNullOrEmpty(manualCust))
            {
                var c = CustomerRow(masters, manualCust, header.Get("customerTaxId"));
                resHeader["customer"] = c != null ? R("manual", c.GetStr("CustomerCode"), c.GetStr("NameTh"), "manually selected") : R("fail");
            }
            else
            {
                var (hit, method, _, cands) = MatchPartner(masters.Customers, header.Get("customerTaxId"), header.Get("customerName"), "CustomerCode", ["NameTh", "NameEn"], "NameTh");
                // One Tax ID on several customer codes: score the codes instead of taking the first.
                var taxPick = PickCustomerByTax(masters, header);
                if (taxPick != null) { hit = taxPick.Hit; method = taxPick.Method; cands = taxPick.Codes; }
                var saved = CustomerRow(masters, savedCust, header.Get("customerTaxId"));
                if (saved != null && saved.GetStr("CustomerCode") != hit?.GetStr("CustomerCode"))
                    resHeader["customer"] = R("manual", saved.GetStr("CustomerCode"), saved.GetStr("NameTh"), "previously selected");
                else if (hit != null)
                    // Auto-picked from several codes (same Tax ID): the OTHER codes ride along in
                    // cands so the card can offer them as suggestions ("switch to …") without
                    // blocking the match.
                    resHeader["customer"] = R("ok", hit.GetStr("CustomerCode"), hit.GetStr("NameTh"), method,
                        (cands ?? new List<string>()).Where(x => x != hit.GetStr("CustomerCode")).ToList());
                else if (taxPick != null)
                {
                    resHeader["customer"] = R("fail", cands: cands);
                    errors.Add(new()
                    {
                        ["field"] = "Customer",
                        ["msg"] = $"Tax ID {Dash(header.GetStr("customerTaxId"))} belongs to {cands.Count} customer codes ({string.Join(", ", cands)}) and none is clearly the right one",
                        ["fix"] = "Pick the right one from the list below — or Search SAP / Select master mapping if none is right (or fix the duplicate codes in Master Mapping → Customer)",
                    });
                }
                else if (method == AmbiguousNameMethod)
                {
                    resHeader["customer"] = R("fail", cands: cands);
                    errors.Add(new()
                    {
                        ["field"] = "Customer",
                        ["msg"] = $"Name \"{Dash(header.GetStr("customerName"))}\" matches {cands.Count} customer codes ({string.Join(", ", cands)}) equally well",
                        ["fix"] = "Pick the right one from the list below — or Search SAP / Select master mapping if none is right",
                    });
                }
                else
                {
                    resHeader["customer"] = R("fail", cands: cands);
                    errors.Add(new()
                    {
                        ["field"] = "Customer",
                        ["msg"] = $"No customer matches Tax ID {Dash(header.GetStr("customerTaxId"))} or name \"{Dash(header.GetStr("customerName"))}\"",
                        ["fix"] = "Pick the customer in the Customer card below, or add it in Master Mapping → Customer",
                    });
                }
            }
            var cust = ((Dictionary<string, object?>)resHeader["customer"]!).GetStr("code");

            var manualShipTo = mHead.Get("shipTo")?.ToString();
            if (!string.IsNullOrEmpty(manualShipTo))
            {
                var s = masters.ShipTos.FirstOrDefault(x => x.GetStr("CustomerCode") == cust && x.GetStr("SapShipToCode") == manualShipTo);
                resHeader["shipTo"] = s != null ? R("manual", s.GetStr("SapShipToCode"), s.GetStr("ShipToName"), "manually selected") : R("fail");
            }
            else if (string.IsNullOrEmpty(cust))
            {
                resHeader["shipTo"] = R("fail");
                errors.Add(new() { ["field"] = "Ship-to", ["msg"] = "Ship-to cannot be determined yet because the customer is unknown", ["fix"] = "Specify the correct customer first" });
            }
            else
            {
                var scope = masters.ShipTos.Where(x => x.GetStr("CustomerCode") == cust).ToList();
                Dictionary<string, object?>? best = null; var bs = 0.0;
                double ShipScore(Dictionary<string, object?> x) =>
                    Math.Max(SimStrict(header.Get("shipToName"), x.Get("ShipToName")), SimStrict(header.Get("shipToAddress"), x.Get("Address")));
                foreach (var x in scope)
                {
                    var sc = ShipScore(x);
                    if (sc > bs) { best = x; bs = sc; }
                }
                // Two different ship-tos scoring within TieMargin of each other: don't guess.
                if (best != null && bs >= ThShipTo && scope.Any(x =>
                        x.GetStr("SapShipToCode") != best.GetStr("SapShipToCode") && bs - ShipScore(x) < TieMargin))
                    bs = 0.0;
                var savedSt = string.IsNullOrEmpty(savedShipTo) || cust != savedCust ? null
                    : scope.FirstOrDefault(x => x.GetStr("SapShipToCode") == savedShipTo);
                if (savedSt != null && savedSt.GetStr("SapShipToCode") != (bs >= ThShipTo ? best?.GetStr("SapShipToCode") : null))
                    resHeader["shipTo"] = R("manual", savedSt.GetStr("SapShipToCode"), savedSt.GetStr("ShipToName"), "previously selected");
                else if (best != null && bs >= ThShipTo)
                    resHeader["shipTo"] = R("ok", best.GetStr("SapShipToCode"), best.GetStr("ShipToName"), $"Name/Address ({(int)Math.Round(bs * 100)}%)");
                else if (shipToOptional)
                {
                    // GLC: a ship-to is optional, but the choice must be EXPLICIT (per Megachem). When
                    // no ship-to is matched, the person must actively pick one of two fallbacks via
                    // mHead["shipToFallback"] (or select/search a real ship-to instead). BOTH fallbacks
                    // send the SAME payload -- no SH partner, so SAP fills ship-to = sold-to (a SAP SO
                    // always needs a ship-to; the API just doesn't have to supply it). They differ
                    // only in the label. Until a choice is made this is a BLOCKING "needchoice" (an
                    // error), so no order is ever sent without a deliberate ship-to decision.
                    var fallback = (mHead.Get("shipToFallback")?.ToString() ?? "").Trim().ToLowerInvariant();
                    if (fallback == "soldto")
                    {
                        resHeader["shipTo"] = R("skip", "", "", "Sold-to used as ship-to");
                        warns.Add("Ship-to: user chose to use the sold-to party as the receiver (no SH sent; SAP defaults to sold-to).");
                    }
                    else if (fallback is "omit" or "none")
                    {
                        resHeader["shipTo"] = R("skip", "", "", "No ship-to (not sent to SAP)");
                        warns.Add("Ship-to: user chose to omit the ship-to (no SH sent; SAP defaults to sold-to).");
                    }
                    else
                    {
                        // GLC default (Megachem): no ship-to matched and the user made no explicit
                        // choice, so fall back to the sold-to party automatically instead of blocking
                        // — GLC orders usually ship to the sold-to. Non-blocking: surfaced as a warning,
                        // not an error, so the mapping still passes. No SH is sent; SAP fills ship-to =
                        // sold-to. The user can still override via the buttons (omit / pick a ship-to).
                        var hadShipTo = !string.IsNullOrWhiteSpace(header.GetStr("shipToName"))
                                     || !string.IsNullOrWhiteSpace(header.GetStr("shipToAddress"));
                        resHeader["shipTo"] = R("skip", "", "", "Sold-to used as ship-to (automatic)");
                        warns.Add(hadShipTo
                            ? $"Ship-to: the document's ship-to \"{Dash(header.GetStr("shipToName"))}\" didn't match any master, so the sold-to party is used as the receiver. Add it in Master → Ship-to if it should route elsewhere."
                            : "Ship-to: none on the document — the sold-to party is used as the receiver (no SH sent; SAP defaults to sold-to).");
                    }
                }
                else
                {
                    resHeader["shipTo"] = R("fail", cands: scope.Select(x => x.GetStr("SapShipToCode")).Take(3).ToList());
                    errors.Add(new()
                    {
                        ["field"] = "Ship-to",
                        ["msg"] = string.IsNullOrWhiteSpace(header.GetStr("shipToName"))
                            ? "The document has no Ship-to, and none is set for this customer yet"
                            : $"Ship-to location not found \"{header.GetStr("shipToName")}\" for this customer",
                        ["fix"] = "Pick the Ship-to in the Ship-to card below, or add it in Master Mapping → Ship-to",
                    });
                }
            }
            var selectedCustomer = CustomerRow(masters, cust, header.Get("customerTaxId"));
            partner = cust;
            mapRows = masters.CustomerMaterials.Where(x => x.GetStr("CustomerCode") == cust
                && x.GetStr("SalesOrg") == selectedCustomer.GetStr("SalesOrg")).ToList();
            keyField = "CustomerCode"; partnerLabel = "Customer";
        }
        else
        {
            var manualVendor = mHead.Get("vendor")?.ToString();
            if (!string.IsNullOrEmpty(manualVendor))
            {
                var v = masters.Vendors.FirstOrDefault(x => x.GetStr("VendorCode") == manualVendor);
                resHeader["vendor"] = v != null ? R("manual", v.GetStr("VendorCode"), v.GetStr("VendorName"), "manually selected") : R("fail");
            }
            else
            {
                var (hit, method, _, cands) = MatchPartner(masters.Vendors, header.Get("vendorTaxId"), header.Get("vendorName"), "VendorCode", ["VendorName"]);
                if (hit != null)
                    resHeader["vendor"] = R("ok", hit.GetStr("VendorCode"), hit.GetStr("VendorName"), method);
                else
                {
                    resHeader["vendor"] = R("fail", cands: cands);
                    errors.Add(new()
                    {
                        ["field"] = "Vendor / Supplier",
                        ["msg"] = $"No vendor matches Tax No {Dash(header.GetStr("vendorTaxId"))} or name \"{Dash(header.GetStr("vendorName"))}\"",
                        ["fix"] = "Create/edit in Master Mapping → Vendor",
                    });
                }
            }
            partner = ((Dictionary<string, object?>)resHeader["vendor"]!).GetStr("code");
            mapRows = masters.VendorMaterials; keyField = "VendorCode"; partnerLabel = "Vendor";

            var calc = Math.Round(Num(header.Get("subTotal")) * Num(header.Get("vatRate")) / 100, 2);
            if (Math.Abs(calc - Num(header.Get("vatAmount"))) > 1)
                warns.Add($"VAT read {Money(Num(header.Get("vatAmount")))} does not match calculated {Money(calc)} (base {Money(Num(header.Get("subTotal")))} x {FormatG(Num(header.Get("vatRate")))}%)");
        }

        var uomRules = masters.Uoms;
        for (var i = 0; i < lines.Count; i++)
        {
            var ln = lines[i];

            // Tax rows the read appends to a shipping bundle (extCode WHT / VAT / DUTY) are not
            // things we bought — they are the withholding tax, the VAT of each invoice, and the
            // customs duties, and they live in the Withholding Tax / Tax tabs. Matching them
            // against the material master is meaningless and actively dangerous: "VAT 7% CHEETAH
            // ..." has nothing in common with any product, so the fuzzy search happily offered
            // nine unrelated chemicals and one click would have posted a VAT amount as a material.
            // Skipped here, so they raise no error and get no Item card.
            if (IsTaxRow(ln))
            {
                resLines.Add(R("skip", "", "", "tax row — recorded in the Tax / Withholding Tax tab, not an item"));
                continue;
            }

<<<<<<< HEAD
            if (poKeyed)
            {
                resLines.Add(R("skip", "", "", "keyed against the purchase order — SAP takes the item from the PO"));
=======
            // GLC Sales Order: a shipping-charge line (SHIPPING / ค่าขนส่ง ...) is not an item - its
            // amount is sent as the freight condition on the Sales Order header (SoCharges). Status
            // "charge" (not "skip") so the page still shows it, with the choice to treat it as an item.
            if (module == "SO" && shipToOptional && SoCharges.IsFreight(ln))
            {
                // Kept short: the method is stored in ocr.SalesOrderLine.MapMethod (nvarchar(100)).
                var how = SoCharges.Choice(ln) == "freight" ? "marked by user" : "detected";
                resLines.Add(R("charge", "", "", $"Freight charge ({how}) - sent as Freight, not an item"));
>>>>>>> develop-mgt
                continue;
            }

            // Landed costs (freight, customs clearance, storage, ...) go onto the purchase order as
            // planned delivery costs, so there is no material to look up and no reason to block the
            // document. Supplier invoices only — a Sales Order always sells real goods.
            if (module != "SO" && IsDeliveryCost(ln))
            {
                resLines.Add(R("skip", "", "", "planned delivery cost — no item to match"));
                continue;
            }

            // The person's own pick for this line: keyed by item number ("item:10") so deleting a line
            // above it can't shift picks onto other lines; the old row-index key is still read for
            // older callers. "saved:10" = the pick stored on the document from an earlier session
            // (see MapDocument) -- kept unless the person picks again, like savedCustomer.
            var itemKey = ln.Get("itemNo")?.ToString() ?? "";
            var mv = itemKey.Length > 0 ? mLineRaw.Get("item:" + itemKey)?.ToString() : null;
            if (string.IsNullOrEmpty(mv)) mv = mLineRaw.Get(i.ToString())?.ToString();
            var savedMat = itemKey.Length > 0 ? mLineRaw.Get("saved:" + itemKey)?.ToString() : null;
            // MGT (Zoho) Sales Order: a Material picked from the Deal / Zoho Materials dropdown for THIS
            // document only (Megachem, 5 Nov 2026: changing a line that Master Mapping already matched
            // must not touch Master Mapping). Such a code has no CustomerMaterial row, which is fine --
            // Zoho checks it against the Deal / Zoho Materials at send time. GLC keeps the rule that a
            // pick must be a CustomerMaterial of this customer (its SAP checks rely on that row).
            var docOnlyOk = module == "SO" && !shipToOptional;
            var pickLabel = mLineRaw.Get("label:" + (itemKey.Length > 0 ? "item:" + itemKey : i.ToString()))?.ToString();
            Dictionary<string, object?> row;
            if (!string.IsNullOrEmpty(mv))
            {
                var inMaster = module != "SO" || mapRows.Any(x => x.GetStr("MaterialCode") == mv);
                row = !inMaster && !docOnlyOk
                    ? R("fail")
                    : !inMaster
                        ? R("manual", mv, string.IsNullOrWhiteSpace(pickLabel) ? mv : pickLabel, "selected for this document only")
                        : R("manual", mv, matDesc.TryGetValue(mv, out var d) ? d?.ToString() ?? mv : mv, "manually selected");
                if (row.GetStr("status") == "fail")
                    errors.Add(new() { ["field"] = $"Item line {i + 1}", ["msg"] = "This item is not active for this customer and SalesOrg", ["fix"] = "Select or add CustomerMaterial for this customer" });
            }
            else if (string.IsNullOrEmpty(partner))
            {
                row = R("fail");
                if (i == 0)
                    errors.Add(new()
                    {
                        ["field"] = "Item (all lines)",
                        ["msg"] = $"Items cannot be matched yet because the {partnerLabel} has not been set",
                        ["fix"] = $"Set the {partnerLabel} correctly first, then run Mapping again",
                    });
            }
            else
            {
                var (code, method, cands) = MatchMaterial(partner, ln.Get("extCode"), ln.Get("desc"), mapRows, keyField, module == "SO" ? [] : masters.Materials,
                    strict: module == "SO");
                if (module == "SO" && !string.IsNullOrEmpty(savedMat)
                    && mapRows.Any(x => x.GetStr(keyField) == partner && x.GetStr("MaterialCode") == savedMat))
                    row = R("manual", savedMat, matDesc.TryGetValue(savedMat, out var d3) ? d3?.ToString() ?? savedMat : savedMat, "previously selected");
                else if (docOnlyOk && !string.IsNullOrEmpty(savedMat))
                    row = R("manual", savedMat, savedMat, "previously selected for this document only");
                else if (!string.IsNullOrEmpty(code))
                    row = R("ok", code, matDesc.TryGetValue(code, out var d2) ? d2?.ToString() ?? code : code, method);
                else
                {
                    row = R("fail", cands: cands);
                    errors.Add(new()
                    {
                        ["field"] = $"Item line {i + 1}",
                        ["msg"] = $"Item not found {Dash(ln.GetStr("extCode"))} / \"{Dash(ln.GetStr("desc"))}\" in the item list of {partnerLabel}",
                        ["fix"] = $"Add in Master Mapping → items for {partnerLabel}",
                    });
                }
            }

            if (!string.IsNullOrEmpty(row.GetStr("code")))
            {
                var u = ConvertUom(row.GetStr("code"), ln.Get("uom"), ln.Get("qty"), masters.Materials, uomRules,
                    noConversion: module == "SO" && shipToOptional); // shipToOptional is set for GLC Sales Orders only
                row["uom"] = u;
                if (u.GetStr("status") == "fail")
                {
                    var mat = masters.Materials.FirstOrDefault(m => m.GetStr("MaterialCode") == row.GetStr("code"));
                    errors.Add(new()
                    {
                        ["field"] = $"Unit line {i + 1}",
                        ["msg"] = $"No unit conversion \"{Dash(ln.GetStr("uom"))}\" → \"{Dash(mat.GetStr("Uom"))}\" for product {row.GetStr("code")} ({u.GetStr("detail")})",
                        ["fix"] = "Add a rule in Master Mapping → 4. Material → Unit Conversion (UoM)",
                    });
                }
                else if (u.GetStr("status") == "convert")
                {
                    warns.Add($"line {i + 1} converts unit {Qty3(Num(ln.Get("qty")))} {ln.GetStr("uom")} → {Qty3(Convert.ToDouble(u.Get("sapQty")))} {u.GetStr("sapUom")} ({u.GetStr("method")})");
                }
            }
            else
            {
                row["uom"] = new Dictionary<string, object?> { ["status"] = "idle", ["sapUom"] = "", ["factor"] = 0, ["sapQty"] = 0, ["method"] = "" };
            }
            resLines.Add(row);
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var ln = lines[i];
            // A tax row carries an amount, not a sellable quantity/price — same reason as above.
            if (IsTaxRow(ln)) continue;
            if (module == "SO" && shipToOptional && SoCharges.IsFreight(ln)) continue; // freight: an amount, not goods
            if (Num(ln.Get("qty")) <= 0)
                errors.Add(new() { ["field"] = $"Quantity line {i + 1}", ["msg"] = "Quantity must be greater than 0", ["fix"] = "Edit the value in the Detail table" });
            if (Num(ln.Get("price")) <= 0)
                warns.Add($"line {i + 1} has a unit price of 0");
        }
        var total = lines.Sum(l => Num(l.Get("amount")));
        var baseAmt = Num(header.Get("subTotal"));
        if (baseAmt == 0) baseAmt = Num(header.Get("totalAmount"));
        if (Math.Abs(total - baseAmt) > 1)
            warns.Add($"Line total {Money(total)} does not match the header amount {Money(baseAmt)}");

        AttachSapKeys(module, masters, res);
        AttachCompare(module, header, lines, masters, res);
        // Incoming Invoice (FB60) and PO Down Payment do not post document lines as Materials.
        // Keep their mapping pass/fail scoped to the relevant header partner; material/UoM errors
        // produced by the shared legacy line mapper must not block these module-specific flows.
        if (module is "II" or "PODP")
            errors.RemoveAll(e =>
            {
                var field = e.GetStr("field");
                return field.StartsWith("Material", StringComparison.OrdinalIgnoreCase)
                    || field.StartsWith("Unit", StringComparison.OrdinalIgnoreCase)
                    || field.StartsWith("Quantity line", StringComparison.OrdinalIgnoreCase);
            });
        res["pass"] = errors.Count == 0;
        return res;
    }

    private static void AttachSapKeys(string module, MasterData masters, Dictionary<string, object?> res)
    {
        var errors = (List<Dictionary<string, object?>>)res["errors"]!;
        var resHeader = (Dictionary<string, object?>)res["header"]!;
        var resLines = (List<Dictionary<string, object?>>)res["lines"]!;

        void Need(Dictionary<string, object?>? row, Dictionary<string, object?>? rec, string field, string label, string noun, string fix)
        {
            if (row == null || string.IsNullOrEmpty(row.GetStr("code"))) return;
            var key = SapKey(rec, field);
            row["sapCode"] = key;
            if (string.IsNullOrEmpty(key))
                errors.Add(new()
                {
                    ["field"] = label,
                    ["msg"] = $"{noun} \"{(string.IsNullOrEmpty(row.GetStr("text")) ? row.GetStr("code") : row.GetStr("text"))}\" has no SAP code yet, so it cannot be posted to SAP",
                    ["fix"] = fix,
                });
        }

        if (module == "SO")
        {
            var custRow = resHeader.Get("customer") as Dictionary<string, object?>;
            var c = CustomerRow(masters, custRow.GetStr("code"), null); // only checks the code exists
            Need(custRow, c, "SapCustomerCode", "Customer SAP code", "Customer", "Fill 'External Code (Sold-to)' in Master Mapping → 2. Customer");
            var stRow = resHeader.Get("shipTo") as Dictionary<string, object?>;
            var st = masters.ShipTos.FirstOrDefault(x => x.GetStr("CustomerCode") == custRow.GetStr("code") && x.GetStr("SapShipToCode") == stRow.GetStr("code"));
            Need(stRow, st, "SapShipToCode", "Ship-to SAP code", "Ship-to Location", "Fill 'External Code (Ship-to)' in Master Mapping → 3. Ship-to");
        }
        else
        {
            var venRow = resHeader.Get("vendor") as Dictionary<string, object?>;
            var v = masters.Vendors.FirstOrDefault(x => x.GetStr("VendorCode") == venRow.GetStr("code"));
            Need(venRow, v, "SapVendorCode", "Vendor SAP code", "Vendor", "Fill 'SAP Code (Supplier)' in Master Mapping → 1. Vendor / Supplier");
        }

        for (var i = 0; i < resLines.Count; i++)
        {
            var row = resLines[i];
            var m = masters.Materials.FirstOrDefault(x => x.GetStr("MaterialCode") == row.GetStr("code"));
            Need(row, m, "SapMaterialCode", $"Material SAP code line {i + 1}", $"product {row.GetStr("code")}", "Fill 'SAP Code (Material)' in Master Mapping → 4. Material");
            var u = row.Get("uom") as Dictionary<string, object?>;
            if (u != null && (u.GetStr("status") == "ok" || u.GetStr("status") == "convert"))
            {
                var iso = u.GetStr("iso");
                if (string.IsNullOrEmpty(iso)) iso = UomIso.GetValueOrDefault(u.GetStr("sapUom").ToUpperInvariant(), "");
                u["iso"] = iso;
            }
        }
    }

    private static void AttachCompare(string module, Dictionary<string, object?> header, List<Dictionary<string, object?>> lines,
        MasterData masters, Dictionary<string, object?> res)
    {
        var resHeader = (Dictionary<string, object?>)res["header"]!;
        var resLines = (List<Dictionary<string, object?>>)res["lines"]!;

        if (module == "SO")
        {
            var r = (Dictionary<string, object?>)resHeader["customer"]!;
            var dn = header.Get("customerName"); var dt = header.Get("customerTaxId");
            r["doc"] = new List<object> { Fld("Customer Name", dn), Fld("Tax Registration No", dt) };
            var c = CustomerRow(masters, r.GetStr("code"), dt);
            // "SAP Code (Sold-to)" and "Customer Code (internal)" dropped from this list per
            // Megachem's request -- both are already redundant with the "SAP: ..." badge in the
            // card header (AttachSapKeys below), and the internal code isn't meaningful to a
            // person visually comparing document vs Zoho/SAP data.
            r["sap"] = c == null ? new List<object>() : new List<object>
            {
                Fld("Name from SAP / Zoho", c.GetStr("CompanyNameSAP"), Like(dn, c.Get("CompanyNameSAP"))),
                Fld("Tax Registration No", c.Get("TaxId"), SameTax(dt, c.Get("TaxId"))),
                Fld("Sales Org / Channel / Div", $"{Dash(c.GetStr("SalesOrg"))} / {Dash(c.GetStr("DistChannel"))} / {Dash(c.GetStr("Division"))}"),
                Fld("Payment Terms", c.Get("PaymentTerms")),
                Fld("Currency", c.Get("Currency")),
            }
            // Sold-to address rows added 2026-09-22 -- this card never showed an address at all
            // before (Zoho's live "Sold-to Address" sub-panel was the only place it appeared, and
            // only transiently/live, never persisted here for either SAP or Zoho). See AddressFlds.
            .Concat(AddressFlds(c))
            .ToList();

            r = (Dictionary<string, object?>)resHeader["shipTo"]!;
            var sn = header.Get("shipToName"); var sa = header.Get("shipToAddress");
            r["doc"] = new List<object> { Fld("Ship-to Location", sn), Fld("Delivery Address", sa) };
            var customerCode = (resHeader.Get("customer") as Dictionary<string, object?>).GetStr("code");
            var st = masters.ShipTos.FirstOrDefault(x => x.GetStr("CustomerCode") == customerCode && x.GetStr("SapShipToCode") == r.GetStr("code"));
            // "SAP Code (Ship-to)" and "Under Customer" dropped for the same reason as the
            // Customer section above.
            r["sap"] = st == null ? new List<object>() : new List<object>
            {
                Fld("ShipToCode", st.GetStr("SapShipToCode")),
                Fld("Location Name", st.GetStr("ShipToName"), Like(sn, st.GetStr("ShipToName"))),
            }
            // Address used to be one collapsed Fld("Address", ...) row here -- replaced
            // 2026-09-22 with the full per-field breakdown (see AddressFlds above). The
            // doc-vs-master similarity match (previously shown as a tick/x on that one row) still
            // runs against the same collapsed st.Get("Address") string; it just isn't rendered as
            // its own row anymore, since there's no single "sap side" address string left to pair
            // it with -- Like(sa, st.Get("Address")) is kept available on the underlying data for
            // any caller that still wants it, but no longer surfaced as a UI row here.
            .Concat(AddressFlds(st))
            .ToList();
        }
        else
        {
            var r = (Dictionary<string, object?>)resHeader["vendor"]!;
            var dn = header.Get("vendorName"); var dt = header.Get("vendorTaxId");
            r["doc"] = new List<object> { Fld("Vendor Name", dn), Fld("Tax Registration No", dt), Fld("Branch", header.Get("branch")) };
            var v = masters.Vendors.FirstOrDefault(x => x.GetStr("VendorCode") == r.GetStr("code"));
            r["sap"] = v == null ? new List<object>() : new List<object>
            {
                Fld("SAP Code (Supplier)", string.IsNullOrEmpty(v.GetStr("SapVendorCode")) ? "— not set —" : v.GetStr("SapVendorCode"), !string.IsNullOrEmpty(v.GetStr("SapVendorCode"))),
                Fld("Vendor Code (internal)", v.GetStr("VendorCode")),
                Fld("Name in SAP", v.GetStr("VendorName"), Like(dn, v.GetStr("VendorName"))),
                Fld("Tax Registration No", v.Get("TaxId"), SameTax(dt, v.Get("TaxId"))),
                Fld("Branch", v.Get("Branch")),
                Fld("Payment Terms", v.Get("PaymentTerms")),
                Fld("Recon. Account", v.Get("ReconAcct")),
                Fld("Withholding Tax", v.Get("WhtCode")),
            };
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var ln = lines[i];
            var r = resLines[i];
            var dq = Num(ln.Get("qty")); var du = ln.GetStr("uom");
            r["doc"] = new List<object>
            {
                Fld("Partner Item Code", ln.Get("extCode")),
                Fld("Item Name (from document)", ln.Get("desc")),
                Fld("Quantity", Qty3(dq)),
                Fld("Unit (from document)", du),
                Fld("Price/Unit", Money(Num(ln.Get("price")))),
                Fld("Amount", Money(Num(ln.Get("amount")))),
            };
            var m = masters.Materials.FirstOrDefault(x => x.GetStr("MaterialCode") == r.GetStr("code"));
            var u = r.Get("uom") as Dictionary<string, object?> ?? new();
            r["sap"] = m == null ? new List<object>() : new List<object>
            {
                Fld("SAP Code (Material)", string.IsNullOrEmpty(m.GetStr("SapMaterialCode")) ? "— not set —" : m.GetStr("SapMaterialCode"), !string.IsNullOrEmpty(m.GetStr("SapMaterialCode"))),
                Fld("Material Code (internal)", m.GetStr("MaterialCode")),
                Fld("Description", m.Get("Description"), Like(ln.Get("desc"), m.Get("Description"))),
                Fld("Base Unit in SAP", m.Get("Uom"), Same(du, m.GetStr("Uom")) ? true : (string.IsNullOrEmpty(du) ? (bool?)null : false)),
                Fld("Quantity to SAP", $"{Qty3(Num(u.Get("sapQty")))} {u.GetStr("sapUom")}", u.GetStr("status") is "ok" or "convert"),
                Fld("Plant", m.Get("Plant")),
                Fld("Material Group", m.Get("MatGroup")),
            };
            r["unit"] = new Dictionary<string, object?>
            {
                ["status"] = u.GetStr("status").Length > 0 ? u.GetStr("status") : "idle",
                ["doc"] = new List<object> { Fld("Quantity (from document)", Qty3(dq)), Fld("Unit (from document)", string.IsNullOrEmpty(du) ? "-" : du) },
                ["sap"] = new List<object>
                {
                    Fld("Quantity in SAP", u.GetStr("status") is "ok" or "convert" ? Qty3(Num(u.Get("sapQty"))) : "-"),
                    Fld("Unit in SAP", string.IsNullOrEmpty(u.GetStr("sapUom")) ? "-" : u.GetStr("sapUom")),
                    Fld("Factor", Num(u.Get("factor")) != 0 ? $"x {FormatG(Num(u.Get("factor")))}" : "-"),
                    Fld("ISO code", string.IsNullOrEmpty(u.GetStr("iso")) ? "-" : u.GetStr("iso")),
                    Fld("Rule source", !string.IsNullOrEmpty(u.GetStr("method")) ? u.GetStr("method") : (!string.IsNullOrEmpty(u.GetStr("detail")) ? u.GetStr("detail") : "-")),
                },
            };
        }
    }
}
