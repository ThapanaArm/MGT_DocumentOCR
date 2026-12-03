using System.Text.Json;
using MgtOcr.Sap;

namespace MgtOcr.Api.Services;

/// <summary>What SAP holds for one supplier invoice right now, as one word the pages can act on.
/// Shared by the "Sent to SAP" box (invoices this document created) and the PO reconciliation card
/// (invoices found on the PO), so both say the same thing about the same invoice.</summary>
public static class SapInvoiceLiveStatus
{
    /// <summary>"A" = Parked (AP still has to post it), "5" = Posted, "DELETED" = a deleted draft or an
    /// invoice SAP no longer finds, "REVERSED" = posted and then cancelled (both no longer stand for the
    /// costs: the document has to be reopened and sent again). Any other SupplierInvoiceStatus comes back
    /// as SAP sent it. null = SAP did not answer or the answer could not be read — callers keep what they
    /// had instead of guessing.</summary>
    public static async Task<string?> ReadAsync(SapClient sap, string supplierInvoice, string fiscalYear,
        string? expectedReference = null, string? expectedCompany = null)
    {
        var (ok, body) = await sap.GetSupplierInvoiceAsync(supplierInvoice, fiscalYear);
        if (!ok)
        {
            // A submission log can refer to a different tenant. A missing invoice here does not
            // prove that a logged invoice was deleted.
            if (expectedReference != null) return null;
            // The same test the send uses for "SAP no longer has it"; any other failure is unknown.
            return body.Contains("not found", StringComparison.OrdinalIgnoreCase)
                   || body.Contains("does not exist", StringComparison.OrdinalIgnoreCase)
                   || body.Contains("\"code\":\"/IWBEP/CM_MGW_RT/020\"", StringComparison.OrdinalIgnoreCase)
                ? "DELETED" : null;
        }
        try
        {
            using var response = JsonDocument.Parse(body);
            var header = response.RootElement.TryGetProperty("d", out var d) ? d : response.RootElement;
            if (header.ValueKind != JsonValueKind.Object) return null;
            if (expectedReference != null
                && (!header.TryGetProperty("SupplierInvoiceIDByInvcgParty", out var reference)
                    || !string.Equals(reference.ToString().Trim(), expectedReference, StringComparison.OrdinalIgnoreCase)
                    || !header.TryGetProperty("CompanyCode", out var company)
                    || !string.Equals(company.ToString().Trim(), expectedCompany, StringComparison.OrdinalIgnoreCase)))
                return null;
            var status = header.TryGetProperty("SupplierInvoiceStatus", out var st) ? st.ToString().Trim() : "";
            // A deleted draft (status 2), or a posted invoice cancelled in SAP: still there as a record,
            // but it no longer stands for the costs.
            if (status == "2") return "DELETED";
            if ((header.TryGetProperty("ReverseDocument", out var rev) && rev.ValueKind == JsonValueKind.String
                 && !string.IsNullOrWhiteSpace(rev.GetString()))
                || (header.TryGetProperty("SupplierInvoiceIsReversed", out var isRev) && isRev.ValueKind == JsonValueKind.True))
                return "REVERSED";
            return status.Length > 0 ? status : null;
        }
        catch (JsonException) { return null; }
    }
}
