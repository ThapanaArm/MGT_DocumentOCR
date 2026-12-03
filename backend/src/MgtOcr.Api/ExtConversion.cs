using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using MgtOcr.Ocr;

namespace MgtOcr.Api;

// Bridges MgtOcr.Ocr's typed ParsedDocument/LineItem to the plain Dictionary<string,object?> "ext"
// shape DocumentRepository/MappingEngine work with (matching Python's untyped dict throughout) —
// lives in the API project since MgtOcr.Data intentionally has no reference to MgtOcr.Ocr.
public static partial class ExtConversion
{
    // ocrItemNote: false drops the OCR-read per-line note so extra.itemNote1 starts empty — see
    // OcrPrefillsItemNote for which documents that applies to.
    public static Dictionary<string, object?> ToExtDict(ParsedDocument pd, bool ocrItemNote = false) => new()
    {
        ["header"] = pd.Header,
        ["lines"] = pd.Lines.Select(l => ToLineDict(l, HeaderDeliveryDate(pd.Header), ocrItemNote)).ToList(),
        ["provider"] = pd.Provider,
        ["confidence"] = pd.Confidence,
        ["confidenceNote"] = pd.ConfidenceNote,
        ["tokensIn"] = pd.TokensIn,
        ["tokensOut"] = pd.TokensOut,
        ["pages"] = pd.Pages,
        ["cost"] = pd.Cost,
        ["costIn"] = pd.CostIn,
        ["costOut"] = pd.CostOut,
        ["costCurrency"] = pd.CostCurrency,
        ["rawText"] = pd.RawText,
        ["sampleName"] = pd.SampleName,
        ["_note"] = pd.Note,
    };

    // headerDeliveryDate: the document-level delivery date, used as the per-line default so the DETAIL
    // table's "Delivery Date" column is never blank when the PO only states one date for the whole
    // order. A per-line date the OCR actually read (LineItem.DueDate) always wins over it.
    public static Dictionary<string, object?> ToLineDict(LineItem l, string? headerDeliveryDate = null, bool ocrItemNote = false)
    {
        var d = new Dictionary<string, object?>
        {
            ["extCode"] = l.ExtCode, ["desc"] = l.Desc, ["qty"] = l.Qty, ["uom"] = l.Uom,
            ["price"] = l.Price, ["amount"] = l.Amount,
        };
        // OCR-prefilled fields ride in the line's extra bag (same bag the CS-edited
        // salesEmployee/deliveryDate/itemNote1 use); persisted as ExtraJson and read back by
        // SapPayloadBuilder (itemNote1 -> to_Text; deliveryDate -> per-line RequestedDeliveryDate and
        // the split-by-delivery-date grouping). Only added when the OCR found a value.
        var extra = new Dictionary<string, object?>();
        if (ocrItemNote && !string.IsNullOrWhiteSpace(l.ItemNote)) extra["itemNote1"] = l.ItemNote;
        // Per-line delivery date: the OCR-read line date if present, otherwise the header date so the
        // column shows a value and same-date lines group into one Sales Order.
        var lineDate = !string.IsNullOrWhiteSpace(l.DueDate) ? l.DueDate.Trim() : headerDeliveryDate?.Trim();
        if (!string.IsNullOrWhiteSpace(lineDate)) extra["deliveryDate"] = lineDate;
        // Vendor code per line (FORM SHIPPING EXPENSE); read back by the vendor split and shown
        // in the DETAIL table's Vendor column.
        if (!string.IsNullOrWhiteSpace(l.VendorCode)) extra["vendorCode"] = l.VendorCode.Trim();
        // The PO's own item number, shown as "<PO> / <item>" on the PO Reference tab.
        if (!string.IsNullOrWhiteSpace(l.PoItem)) extra["poItem"] = l.PoItem.Trim();
        // The form's COSTS heading — Local / Insurance / Fee / Overseas — which decides the G/L
        // account the cost posts to in the SAP import file.
        if (!string.IsNullOrWhiteSpace(l.CostType)) extra["costType"] = l.CostType.Trim();
        // The PO of the form the row came from, on a bundle for several purchase orders.
        if (!string.IsNullOrWhiteSpace(l.PoRef)) extra["poRef"] = l.PoRef.Trim();
        // The supplier invoice that bills the row (MGT: one SAP document per invoice).
        if (!string.IsNullOrWhiteSpace(l.InvoiceNo)) extra["invoiceNo"] = l.InvoiceNo.Trim();
        // Where the row was read (page:box) — the frame drawn on "View document".
        if (!string.IsNullOrWhiteSpace(l.SourceBox)) extra["_box"] = l.SourceBox.Trim();
        // INPUT / DEFERRED for a VAT row — drives the input-VAT report vs ภาษีซื้อรอเรียกเก็บ.
        if (!string.IsNullOrWhiteSpace(l.TaxKind)) extra["taxKind"] = l.TaxKind.Trim();
        // Identity of the tax invoice behind a VAT row — one row per invoice in the Input VAT file
        // Finance sends to SAP, so these travel with the line rather than the document header.
        if (!string.IsNullOrWhiteSpace(l.TaxDocNo)) extra["taxDocNo"] = l.TaxDocNo.Trim();
        if (!string.IsNullOrWhiteSpace(l.TaxDocDate)) extra["taxDocDate"] = l.TaxDocDate.Trim();
        if (!string.IsNullOrWhiteSpace(l.IssuerName)) extra["issuerName"] = l.IssuerName.Trim();
        if (!string.IsNullOrWhiteSpace(l.IssuerTaxId)) extra["issuerTaxId"] = l.IssuerTaxId.Trim();
        if (!string.IsNullOrWhiteSpace(l.IssuerBranch)) extra["issuerBranch"] = l.IssuerBranch.Trim();
        if (l.BaseAmount != 0) extra["baseAmount"] = l.BaseAmount;
        // Non VAT / Before VAT / VAT of a form cost row — the DETAIL table's three columns. Written
        // together, or not at all, so the screen can tell "not split" from "split, VAT 0".
        if (l.NonVatAmount != 0 || l.BeforeVatAmount != 0 || l.VatAmount != 0)
        {
            extra["nonVat"] = Math.Round(l.NonVatAmount, 2).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
            // Before VAT is the WHOLE figure before VAT — non-VAT part + VAT-able part — the way
            // Finance reads an invoice summary (PROMPT: 3,590.64 + 1,500.00); Non VAT is shown as
            // the part of it that carries no tax. Amount (AP) = Before VAT + VAT.
            extra["beforeVat"] = Math.Round(l.NonVatAmount + l.BeforeVatAmount, 2).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
            extra["vat"] = Math.Round(l.VatAmount, 2).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
        }
        if (extra.Count > 0) d["extra"] = extra;
        return d;
    }

    // Sales Order Item Note 1 is entered by the user for both Zoho and SAP, never prefilled by OCR.
    public static bool OcrPrefillsItemNote(string module, MgtOcr.Core.Config.AppConfig config, string? salesOrg) =>
        !string.Equals(module, "SO", StringComparison.OrdinalIgnoreCase);

    private static string? HeaderDeliveryDate(Dictionary<string, object?> header) =>
        header.TryGetValue("deliveryDate", out var v) ? v as string : null;

    // safe_name(): mirrors app/main.py's safe_name() — NFC-normalize, replace anything outside
    // word chars/Thai block/dot/dash/space with "_", trim, cap at 120 chars.
    [GeneratedRegex(@"[^\w฀-๿.\- ]")]
    private static partial Regex UnsafeChars();
    [GeneratedRegex(@"\.{2,}")]
    private static partial Regex DotRuns();

    public static string SafeName(string? name)
    {
        var n = (name ?? "file").Normalize(NormalizationForm.FormC);
        n = UnsafeChars().Replace(n, "_").Trim();
        // "a..pdf" -> "a.pdf": a stored path never contains "..", so GeminiOcr's path guard
        // (path.Contains("..") -> Invalid file path) can never reject a real upload.
        n = DotRuns().Replace(n, ".");
        if (n.Length == 0) n = "file";
        return n.Length > 120 ? n[..120] : n;
    }
}
