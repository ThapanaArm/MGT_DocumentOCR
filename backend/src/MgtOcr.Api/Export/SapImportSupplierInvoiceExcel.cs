using ClosedXML.Excel;
using MgtOcr.Core;
using MgtOcr.Data;

namespace MgtOcr.Api.Export;

/// <summary>
/// Fills the workbook the SAP Fiori app <b>Import Supplier Invoices</b> accepts.
///
/// This does NOT rebuild the template — it opens the real one the app hands out under
/// "Download Template" (Templates/SupplierInvoice_EN.xlsx, English) and writes the data rows into
/// it. The app reads by column POSITION and the file carries structure that is easy to get wrong
/// and impossible to verify from the outside: a hidden row 5 of technical field names
/// (COMPANYCODE, INVOICINGPARTY, …), 90 hidden columns between the visible ones, the two section
/// bands on row 4, and the label row's exact heights and fills. Starting from the file itself
/// means none of that can drift — an earlier version of this class recreated the sheet by hand and
/// put the header block two rows too high.
///
///   row 1   "Import Supplier Invoices" + the note about unhiding columns
///   row 2   "Last Updated:"
///   row 4   section bands — Header Data (B, blue) / G/L Account Items (BT, amber)
///   row 5   technical field names (hidden)
///   row 6   the column labels
///   row 7+  the data — one row per G/L account item, Header Data repeated on each
///
/// Columns written (the template's own letters; everything else is left exactly as it ships):
///   Header    A Invoice ID · B Company Code · C Transaction · D Invoicing Party · E Reference
///             F Document Date · G Posting Date · H Document Type · I Header Text · J Currency
///             K Gross Amount · L Business Place · M Payment Block · N Baseline Date
///             P Payment Method · U Payment Terms · AF Assignment · AP Tax Determination Date
///             AQ House Bank · AR House Bank Account · AW Tax Reporting Date · AX Tax Fulfillment Date
///   G/L item  BT Company Code · BU Account · BV Item Text · BW Debit/Credit · BX Amount
///             BY Tax Code · CA Assignment · CB Cost Center · CC Profit Center · CE WBS Element
///
/// All rows carry the same Invoice ID, which is how the app groups them back into one invoice.
/// The vendor's credit line is not written: the app posts it itself from Invoicing Party (D) and
/// Gross Invoice Amount (K).
///
/// Note on AC: the manual calls it "Tax Code", but the technical name on row 5 is
/// UNPLANNEDDELIVERYCOSTTAXCODE — it belongs to the unplanned delivery cost in AB, not to the
/// document. It is left empty; the real tax code per line goes in BY.
///
/// This is the "review it first" half of the two routes the user asked for, the other being a
/// direct post through API_SUPPLIERINVOICE_PROCESS_SRV. Same data either way.
/// </summary>
public static class SapImportSupplierInvoiceExcel
{
    private const string SheetName = "Data";
    private const int FirstDataRow = 7;

    private const string TemplateFile = "SupplierInvoice_EN.xlsx";

    /// <summary>The template as downloaded from the app. The build copies it next to the binary
    /// (see the None/CopyToOutputDirectory entry in MgtOcr.Api.csproj); the source tree is checked
    /// too so a run started before that copy happened still works.</summary>
    private static string? FindTemplate()
    {
        foreach (var dir in TemplateSearchPath())
        {
            var path = Path.Combine(dir, "Export", "Templates", TemplateFile);
            if (File.Exists(path)) return path;
        }
        return null;
    }

    private static IEnumerable<string> TemplateSearchPath()
    {
        yield return AppContext.BaseDirectory;
        // bin/Debug/net10.0 -> the project folder, for a stale or partial build.
        var up = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", ".."));
        yield return up;
    }

    // ---- Header Data -------------------------------------------------------------------------
    private const int C_InvoiceId = 1;      // A
    private const int C_CompanyCode = 2;    // B
    private const int C_Transaction = 3;    // C
    private const int C_Party = 4;          // D
    private const int C_Reference = 5;      // E
    private const int C_DocDate = 6;        // F
    private const int C_PostingDate = 7;    // G
    private const int C_DocType = 8;        // H
    private const int C_HeaderText = 9;     // I
    private const int C_Currency = 10;      // J
    private const int C_GrossAmount = 11;   // K
    private const int C_BusinessPlace = 12; // L
    private const int C_PaymentBlock = 13;  // M
    private const int C_BaselineDate = 14;  // N
    private const int C_PaymentMethod = 16; // P
    private const int C_PaymentTerms = 21;  // U
    private const int C_Assignment = 32;    // AF
    private const int C_TaxDate = 42;       // AP
    private const int C_HouseBank = 43;     // AQ
    private const int C_BankAccountId = 44; // AR
    private const int C_TaxReportingDate = 49; // AW
    private const int C_TaxFulfillDate = 50;   // AX

    // ---- G/L Account Items -------------------------------------------------------------------
    private const int C_ItemCompanyCode = 72;  // BT
    private const int C_ItemAccount = 73;      // BU
    private const int C_ItemText = 74;         // BV
    private const int C_ItemDrCr = 75;         // BW
    private const int C_ItemAmount = 76;       // BX
    private const int C_ItemTaxCode = 77;      // BY
    private const int C_ItemAssignment = 79;   // CA
    private const int C_ItemCostCenter = 80;   // CB
    private const int C_ItemProfitCenter = 81; // CC
    private const int C_ItemWbs = 83;          // CE
    // SAP refuses a tax row without it: "Please enter a value for field Base Amount for
    // account 11730000" came back on every input-VAT row of SapImportSupplierInvoice_802.
    // Same field as the direct-post path's TaxBaseAmountInTransCrcy.
    private const int C_ItemTaxBase = 99;      // CU

    public static byte[] Build(
        Dictionary<string, object?> doc,
        string companyCode,
        PaymentTerms paymentTerms,
        IReadOnlyDictionary<string, string>? vendorNames = null,
        // The screen's "Vendor in this document" selection. Null or blank keeps the whole bundle,
        // numbered as one invoice per supplier inside the file; a code keeps only that supplier's
        // invoice. Without it the dropdown was frontend-only: the file was built from the database
        // and came back with every supplier's rows whatever had been selected.
        string? vendorFilter = null)
    {
        vendorNames ??= new Dictionary<string, string>();
        // An invoice that names a purchase order is posted in the PURCHASE ORDER's currency —
        // SAP locks the field the moment the PO is entered and there is no way round it. The
        // shipping agent bills in baht against a purchase order kept in dollars, so every figure
        // on the document has to be divided by the rate the PO was priced at before it can be
        // filed. Doing that by hand, box by box, is where 13,819.73 ends up labelled USD.
        //
        // The rate is the PO's own (header.exchangeRate, filled from PriceDetnExchangeRate when
        // the purchase order is read), never a market rate: it is the rate the goods receipt
        // accrued at, so it is the only one that clears that accrual to zero.
        doc = InPurchaseOrderCurrency(doc);
        var header = (Dictionary<string, object?>)doc["header"]!;
        var postingDate = DocumentRepository.UsesShippingInvoiceDate(doc.GetStr("module"), companyCode,
            doc.GetStr("apDocCategory"), header) ? DocumentRepository.ShippingPostingDate(header) : header.GetStr("postingDate");
        var glItems = ReadRows(header, "glItems");
        // A PO-referenced invoice (MIRO) never fills the G/L Account Items table on screen — that
        // table is seeded for FB60 only — so the file used to come out with headers and nothing
        // under them. Fall back to the document's own rows, by the same rule the screen uses.
        if (glItems.Count == 0) glItems = GlRowsFor(doc, vendorNames);
        // A saved G/L Account Items table outlives the rows it was built from. Document 804 still
        // held six rows for 4000002 from when it was an FB60-style bundle, while its own lines had
        // since been re-read as three suppliers' delivery costs — so every supplier the screen
        // offered came back "not in this document". The lines are the newer truth: when the
        // supplier being asked for is on them but not in the stored table, rebuild.
        else if (vendorFilter is { } stale && stale.Trim().Length > 0
            && !glItems.Any(g => string.Equals(g.GetStr("vendorCode").Trim(), stale.Trim(), StringComparison.OrdinalIgnoreCase))
            && LineVendors(doc).Any(v => string.Equals(v, stale.Trim(), StringComparison.OrdinalIgnoreCase)))
            glItems = GlRowsFor(doc, vendorNames);

        // partnerCode is the SAP vendor the mapping step matched; the header copy is the fallback
        // for a document mapped by hand.
        var docParty = doc.GetStr("partnerCode") is { Length: > 0 } p ? p : header.GetStr("vendorCode");
        var headerTaxCode = Cut(header.GetStr("taxCode"), 2);

        // One SAP supplier invoice has exactly one invoicing party, but a shipping bundle routinely
        // carries costs from several suppliers — the screen's "Vendor in this document" filter
        // exists for that very reason. Writing them as one invoice produced a file with no
        // invoicing party at all and two suppliers' costs mixed together, which SAP rejected.
        // So the rows are grouped by supplier, and the template's own Invoice ID column separates
        // them: the Import app treats each distinct Invoice ID as its own invoice, so one file
        // still carries the whole bundle — as several invoices rather than one impossible one.
        var groups = GroupByVendor(glItems, docParty);
        if (vendorFilter is { } vf && vf.Trim().Length > 0)
        {
            var want = vf.Trim();
            var mine = groups.Where(g => string.Equals(g.Party.Trim(), want, StringComparison.OrdinalIgnoreCase)).ToList();
            if (mine.Count == 0)
            {
                // The G/L rows are built from the DATABASE, not from the screen, and for a PO-keyed
                // document they are a single goods line — the per-supplier delivery costs sit on the
                // PO Reference tab, which this template has no section for at all. So name the
                // document that was actually loaded: a stale read and a PO-keyed document both land
                // here, and neither is a fault in the filter.
                var onLines = LineVendors(doc);
                throw new HttpApiException(400,
                    $"This document has no G/L rows for supplier {want}. Loaded from the database: "
                    + $"invoice {Or(header.GetStr("invoiceNo").Trim(), "(none)")}, "
                    + $"PO {Or(header.GetStr("poRef").Trim(), "(none)")}, "
                    + $"category {Or(doc.GetStr("apDocCategory").Trim(), "(none)")}. "
                    + "Suppliers on its G/L rows: "
                    + (groups.Count == 0 ? "(none)" : string.Join(", ", groups.Select(g => g.Party)))
                    + "; suppliers on its document lines: "
                    + (onLines.Count == 0 ? "(none)" : string.Join(", ", onLines))
                    + ". If that is not what the screen shows, save and re-map first — the export "
                    + "reads the database, not the screen. Pick \"All vendors\" for the whole bundle.");
            }
            groups = mine;
        }

        var templatePath = FindTemplate()
            ?? throw new HttpApiException(500,
                $"The SAP import template {TemplateFile} was not found. Looked under: " +
                string.Join(" ; ", TemplateSearchPath().Select(d => Path.Combine(d, "Export", "Templates"))) +
                ". Rebuild the API so the template is copied to the output folder.");

        using var wb = new XLWorkbook(templatePath);
        var ws = wb.Worksheet(SheetName);

        var row = FirstDataRow;
        var invoiceId = 0;
        foreach (var (party, items) in groups)
        {
            // Invoice ID only has to tell one invoice in this file from another — it is a running
            // number, exactly as the manual's sample data uses it, not a key that means anything
            // outside the file. It stays a plain integer: a composite like "703-4000357" was
            // rejected by the app at upload, before any field was even validated. The document is
            // still identifiable from Reference (the supplier's invoice number).
            invoiceId++;
            var gross = GrossAmount(items, headerTaxCode);
            // The payables side as its own row, which is how Accounting keys these: the supplier's
            // account and full name against the invoice total, ahead of the cost and tax rows.
            // A PO-keyed invoice does not get one — it is a single line for the goods.
            var rows = items;
            if (!IsPoKeyed(doc) && gross != 0 && party.Trim().Length > 0)
            {
                rows = [new Dictionary<string, object?>
                {
                    ["glAccount"] = party.Trim(),
                    ["drCr"] = "C",
                    ["amount"] = gross,
                    ["taxCode"] = ExemptTaxCode,
                    ["assignment"] = Or(header.GetStr("invoiceNo").Trim(), header.GetStr("poRef").Trim()),
                    ["itemText"] = GoodsText(header, IsPoKeyed(doc)),
                    ["costCenter"] = "",
                    ["vendorCode"] = party,
                }, .. items];
            }
            // The fallback for a row that set no text of its own. Posted document 5100001129
            // writes the goods supplier and its invoice number on the payables, cost and variance
            // rows alike ("KIMEX,INV.2230000581"); only the tax rows name the agent who issued
            // them ("PROMPT,INV.PI-2608010"), and those carry their own text.
            var groupText = GoodsText(header, IsPoKeyed(doc));

            foreach (var g in rows)
            {
                var amount = Num(g.Get("amount"));
                if (amount == 0) continue;

                // --- Header Data, repeated on every row ---------------------------------------------
                Code(ws.Cell(row, C_InvoiceId), invoiceId.ToString());
                Code(ws.Cell(row, C_CompanyCode), Cut(companyCode, 4));
                // 1 = Invoice, 2 = Credit Memo.
                Code(ws.Cell(row, C_Transaction), IsCreditMemo(header) ? "2" : "1");
                Code(ws.Cell(row, C_Party), Cut(party, 10));
                // Goods keyed against the PO: Reference = the goods supplier's invoice number
                // (KCCCI260715-012), the PO only when none was read (AP, 2026-11-13).
                Text(ws.Cell(row, C_Reference), Cut(IsPoKeyed(doc) && header.GetStr("poRef").Trim().Length > 0
                    ? SupplierInvoicePayload.GoodsReference(header, header.GetStr("poRef").Trim())
                    : header.GetStr("invoiceNo"), 16));
                Date(ws.Cell(row, C_DocDate), header.GetStr("invoiceDate"));
                Date(ws.Cell(row, C_PostingDate), postingDate);
                Text(ws.Cell(row, C_DocType), Cut(Or(header.GetStr("sapDocType"), "RE"), 2));
                Text(ws.Cell(row, C_HeaderText), Cut(header.GetStr("headerText"), 25));
                Text(ws.Cell(row, C_Currency), Cut(Or(header.GetStr("currency"), "THB"), 5));
                Money(ws.Cell(row, C_GrossAmount), gross);
                // Business Place is required for Thai tax reporting and the upload fails without
                // it. Both company codes have head office only, so an empty field is filled with
                // it rather than sent blank for SAP to reject.
                Code(ws.Cell(row, C_BusinessPlace), Cut(Or(header.GetStr("businessPlace"), HeadOfficeBusinessPlace), 4));
                Text(ws.Cell(row, C_PaymentBlock), Cut(header.GetStr("paymentBlock"), 1));
                Date(ws.Cell(row, C_BaselineDate), header.GetStr("baselineDate"));
                Text(ws.Cell(row, C_PaymentMethod), Cut(header.GetStr("paymentMethod"), 1));
                // Payment Terms is a configured SAP key (0001, N030), not free text. The document
                // says things like "30 days", and cutting that to 4 characters produced "30 d" —
                // a value that means nothing to SAP and only fails at posting. Write it only when
                // it already looks like a key, and leave the field for a person otherwise.
                Code(ws.Cell(row, C_PaymentTerms), paymentTerms.Resolve(
                    Or(header.GetStr("paymentTermsCode").Trim(), header.GetStr("paymentTerms"))));
                Text(ws.Cell(row, C_Assignment), Cut(header.GetStr("assignmentText"), 18));
                Date(ws.Cell(row, C_TaxDate), Or(header.GetStr("taxDate"), header.GetStr("postingDate")));
                Code(ws.Cell(row, C_HouseBank), Cut(header.GetStr("houseBank"), 5));
                Code(ws.Cell(row, C_BankAccountId), Cut(header.GetStr("bankAccountId"), 5));
                Date(ws.Cell(row, C_TaxReportingDate), header.GetStr("taxReportingDate"));
                Date(ws.Cell(row, C_TaxFulfillDate), header.GetStr("taxFulfillDate"));

                // --- G/L Account Items ---------------------------------------------------------------
                Code(ws.Cell(row, C_ItemCompanyCode), Cut(companyCode, 4));
                Code(ws.Cell(row, C_ItemAccount), Cut(g.GetStr("glAccount"), 10));
                // A tax row carries its own tax invoice's issuer and number (PILOT,INV.INCI26081151
                // on the posted document); everything else carries this invoice's supplier.
                Text(ws.Cell(row, C_ItemText), Cut(Or(g.GetStr("itemText"), groupText), 50));
                // Every row goes out as H. Accounting asked for this twice — in answer to the
                // question and again on the rules sheet (8 Oct 2026) — against the posted document
                // 5100001129, where only the payables row is PK 31 (credit) and the cost, tax and
                // variance rows are PK 40 (debit). The internal D/C is still what GrossAmount signs
                // the total from, so the header amount stays right whichever way this is written.
                Text(ws.Cell(row, C_ItemDrCr), "H");
                Money(ws.Cell(row, C_ItemAmount), amount);
                // The line's own code when the screen has one, else the document-level default.
                Text(ws.Cell(row, C_ItemTaxCode), SupplierInvoicePayload.RequiresInputTaxCode(doc.GetStr("module"), companyCode, g.GetStr("glAccount"))
                    ? DeferredVatReversal.InputTaxCode : Or(Cut(g.GetStr("taxCode"), 2), headerTaxCode));
                Text(ws.Cell(row, C_ItemAssignment), Cut(g.GetStr("assignment"), 18));
                Code(ws.Cell(row, C_ItemCostCenter), Cut(g.GetStr("costCenter"), 10));
                Code(ws.Cell(row, C_ItemProfitCenter), Cut(g.GetStr("profitCenter"), 10));
                Text(ws.Cell(row, C_ItemWbs), Cut(g.GetStr("wbsElement"), 24));
                // Only a tax row carries a base; a cost row's base is the cost itself and
                // SAP works that out on its own. Written straight from the tax invoice
                // (the Tax tab's Base Amount) — never derived from the VAT by a rate.
                if (IsTaxAccountRow(g) && Num(g.Get("baseAmount")) is var tb && tb != 0)
                    Money(ws.Cell(row, C_ItemTaxBase), tb);

                row++;
            }
        }

        using var ms = new MemoryStream();
        wb.SaveAs(ms);
        return ms.ToArray();
    }

    // The G/L accounts Finance posts these documents to (company 2000), the same ones the screen
    // seeds — kept in step with webfront/src/constants/fields.ts. Duty and withholding tax have no
    // account confirmed for this company yet, so those rows go out with the account blank for a
    // person to fill rather than with a guessed number.
    private const string GlFreightHandling = "21229108";   // Local Hand & Freight
    private const string GlInputTax = "11720000";          // Input VAT, claimable this period
    private const string GlDeferredInputTax = "11730000";  // Deferred input VAT (ภาษีซื้อรอเรียกเก็บ)
    // Import duty, "Import Tax" on posted document 5100001372. The customs VAT on that same
    // document is NOT this account — it is the ordinary input-tax account, as a tax row.
    private const string GlDuty = "21229100";
    private const string GlWithholdingTax = "";
    // The goods a purchase order covers do not post to the freight account — SAP marked all eleven
    // rows red when they did. The account for them is Accounting's to give, so it stays blank here
    // rather than carrying a guess into a posting.
    private const string GlPoGoods = "";
    // The FORM SHIPPING EXPENSE sheet files every cost line under one of four headings in its
    // COSTS column, and the heading is what picks the account — "Local" is the Local Hand & Freight
    // account on the posted GLC document (5100001269). The other three are still to come from
    // Accounting.
    // Posted document 5100001373 (company 2000): the insurer's invoice posts its premium here.
    private const string GlInsurance = "21229107";
    // Posted document 5100001372 (company 2000): the Customs Department's own charges.
    private const string GlFee = "21229106";
    // Posted document 5100001257 (company 2000, USD): the whole invoice is one "Oversea Charge"
    // row to this account, against the overseas supplier itself.
    private const string GlOverseas = "21229105";

    /// <summary>The account a cost line posts to, by the COSTS heading the form files it under.</summary>
    private static string AccountForCostType(string? costType) =>
        (costType ?? "").Trim().ToUpperInvariant() switch
        {
            "INSURANCE" => GlInsurance,
            "FEE" => GlFee,
            "OVERSEAS" => GlOverseas,
            _ => GlFreightHandling, // "Local", and anything the read could not file
        };

    /// <summary>The trading name Finance writes in the item text: the registered name without its
    /// legal suffix. "KIMEX CO.,LTD." -> "KIMEX", "BANGKOK INSURANCE PUBLIC COMPANY LIMITED" ->
    /// "BANGKOK INSURANCE", "THE CUSTOMS DEPARTMENT" unchanged.
    ///
    /// Cutting at the first word (what this did before) was wrong on every name that is genuinely
    /// two words — "KS PEARL", "BIO ACTIVES", "CLARIANT (AG)" — which the posted documents and the
    /// RPA vouchers are full of.</summary>
    internal static string ShortVendor(string? name)
    {
        var n = System.Text.RegularExpressions.Regex.Replace(name ?? "", @"\s+", " ").Trim();
        if (n.Length == 0) return "";
        n = System.Text.RegularExpressions.Regex.Replace(
            n,
            @"[\s,]*\(?\s*(PUBLIC\s+COMPANY\s+LIMITED|CO\.?\s*,?\s*LTD\.?|COMPANY\s+LIMITED|LIMITED|PCL\.?|INC\.?|CORP\.?)\s*\)?\.?\s*$",
            "", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        // Thai forms of the same thing, around the name rather than only after it.
        n = n.Replace("\u0e1a\u0e23\u0e34\u0e29\u0e31\u0e17", "").Replace("\u0e08\u0e33\u0e01\u0e31\u0e14", "").Replace("(\u0e21\u0e2b\u0e32\u0e0a\u0e19)", "");
        return n.Trim(' ', ',', '.').ToUpperInvariant();
    }

    /// <summary>"KIMEX,INV.2230000581" — the supplier of the goods and that supplier's invoice
    /// number, from the form's SUPPLIER / INVOICE NO. header when the read captured them, and
    /// otherwise from the document's own supplier (which is who they are on a PO-keyed read).</summary>
    private static string GoodsText(Dictionary<string, object?> header, bool poKeyed = false)
    {
        // MGT shipping (AP, 2026-11-16, PRD 5100000596): "GOOD EARTH Inv. INV-0498".
        if (!poKeyed && SupplierInvoicePayload.MgtShippingText(header) is { Length: > 0 } mgt) return mgt;
        // The form's SUPPLIER box is taken exactly as printed: that is the name Accounting writes
        // in the item text, and it is not always one word — "CLARIANT (AG)" on document 5100001373,
        // "KS PEARL" and "BIO ACTIVES" on the RPA vouchers. Only a name that had to come from the
        // document's own supplier field is shortened, since that one carries the legal suffix.
        var fromForm = header.GetStr("goodsSupplier").Trim();
        // On a shipping bundle invoiceNo is the AGENT's invoice (PI-2608011), never the goods
        // supplier's, so without the goods invoice number (from the import declaration, INVNO.…)
        // only the PO may stand in.
        var invoiceNo = Or(header.GetStr("goodsInvoiceNo").Trim(),
            fromForm.Length > 0 ? header.GetStr("poRef").Trim()
                : Or(header.GetStr("invoiceNo").Trim(), header.GetStr("poRef").Trim()));
        // Behind the form's SUPPLIER box: the abbreviation typed on the Vendor card
        // (ocr.Vendor.ShortName), and only without one the first word of the name.
        var vendor = fromForm.Length > 0 ? fromForm.ToUpperInvariant() : SupplierShortNames.Main(header);
        if (vendor.Length == 0) return invoiceNo.Length > 0 ? $"INV.{invoiceNo}" : "";
        return invoiceNo.Length > 0 ? $"{vendor},INV.{invoiceNo}" : vendor;
    }

    /// <summary>The G/L rows for a document whose table on screen was never filled in — the same
    /// rows seedGlItems() builds on the client, so the file matches what a person would have seen.
    ///
    /// Three kinds of row, and the split matters: the costs, each exempt (VX) because the invoice's
    /// real VAT is NOT seven percent of every cost line; then one row per tax invoice from the Tax
    /// tab, carrying that invoice's own code (V1 claimable, D1 deferred) and its number; then the
    /// withholding credit. Coding the cost rows V1 instead — which is what this method used to do —
    /// made SAP calculate 962.62 of VAT on 13,751.73 of costs when the tax invoices in the bundle
    /// add up to 745.62, and left the document out of balance by the difference.</summary>
    /// <summary>Public because the direct MIRO post builds its lines from the SAME rows: whatever
    /// goes in the file has to be what goes over the API, or the two routes post different
    /// documents from one screen.</summary>
    public static List<Dictionary<string, object?>> GlRowsFor(
        Dictionary<string, object?> doc,
        IReadOnlyDictionary<string, string>? vendorNames = null)
    {
        var items = new List<Dictionary<string, object?>>();
        var header = doc.Get("header") as Dictionary<string, object?> ?? new Dictionary<string, object?>();
        var poRef = header.GetStr("poRef").Trim();

        // What the cost rows, the payables row and the variance row all carry: the supplier of the
        // GOODS and that supplier's invoice number, printed in the form's own SUPPLIER / INVOICE NO.
        // header. On a PO-keyed document the document's own supplier IS that supplier.
        var goodsText = GoodsText(header, IsPoKeyed(doc));
        var itemText = "";
        // Every (supplier, amount) a cost row already carries. The customs fee and the excise fee
        // are on the form AND on the Tax tab as duty rows, and taking both put 108,721.60 into the
        // file twice.
        var costSeen = new HashSet<string>();

        if (IsPoKeyed(doc))
        {
            // Keyed against the purchase order, the invoice is ONE line for the goods the PO
            // covers, not one line per product: the eleven KIMEX rows had to be a single
            // 22,798.00 against "KIMEX,INV.2230000581". Credit, because the goods themselves are
            // debited from the purchase order.
            var goods = Num(header.Get("totalAmount"));
            if (goods != 0)
                items.Add(new Dictionary<string, object?>
                {
                    ["glAccount"] = GlPoGoods,
                    ["drCr"] = "C",
                    ["amount"] = goods,
                    ["taxCode"] = ExemptTaxCode,
                    ["assignment"] = poRef,
                    ["itemText"] = itemText,
                    ["costCenter"] = "",
                    ["vendorCode"] = doc.GetStr("partnerCode") is { Length: > 0 } pc ? pc : header.GetStr("vendorCode"),
                });
        }
        else if (doc.Get("lines") is System.Collections.IEnumerable lines)
        {
            // Delivery costs are summarised the way the posted document does it: every cost line
            // under one COSTS heading, for one supplier, becomes a single G/L row (25,156.25 of
            // "Local" on document 5100001269), not one row per charge. Duty keeps its own row —
            // it is the Customs Department's, not the shipping agent's.
            var costRows = new List<(string Vendor, string CostType, bool Duty, double Amount)>();
            foreach (var raw in lines)
            {
                if (raw is not Dictionary<string, object?> l) continue;
                var ext = l.GetStr("extCode").Trim();
                // VAT and withholding come back below from the tabs, where they have been
                // reviewed — taking them from the raw rows as well would count them twice.
                if (string.Equals(ext, "VAT", StringComparison.OrdinalIgnoreCase)) continue;
                if (string.Equals(ext, "WHT", StringComparison.OrdinalIgnoreCase)) continue;
                var amount = Num(l.Get("amount"));
                if (amount == 0) continue;

                var isDuty = string.Equals(ext, "DUTY", StringComparison.OrdinalIgnoreCase)
                    || DutyNames.Any(n => l.GetStr("desc").Trim().Equals(n, StringComparison.OrdinalIgnoreCase));
                costRows.Add((VendorOfLine(l), CostTypeOfLine(l), isDuty, amount));
            }

            foreach (var g in costRows
                .GroupBy(r => (r.Vendor, Kind: r.Duty ? "DUTY" : r.CostType.ToUpperInvariant(), r.Duty)))
            {
                var first = g.First();
                costSeen.Add($"{first.Vendor}|{g.Sum(r => r.Amount):F2}");
                foreach (var r in g) costSeen.Add($"{r.Vendor}|{r.Amount:F2}");
                var costAccount = first.Duty ? GlDuty : AccountForCostType(first.CostType);
                // "KIMEX,INV.2230000581" on every cost row of document 5100001129 — the supplier of
                // the GOODS and its invoice number, off the form's own header, not the shipping
                // agent who is billing us. The agent appears on the tax rows instead.
                items.Add(new Dictionary<string, object?>
                {
                    ["glAccount"] = costAccount,
                    ["drCr"] = "D",
                    ["amount"] = g.Sum(r => r.Amount),
                    ["taxCode"] = ExemptTaxCode,
                    ["itemText"] = goodsText,
                    ["costCenter"] = "",
                    // Which supplier this cost belongs to. A shipping bundle carries lines from
                    // several suppliers, and a SAP supplier invoice has exactly one invoicing
                    // party, so this is what splits the file into one invoice per supplier.
                    ["vendorCode"] = first.Vendor,
                });
            }
        }

        // One row per tax invoice. Which account it posts to is decided by the Input Tax Type the
        // person picked in the Tax tab; the code's first letter (D1/D0/D2 are the deferred codes)
        // only stands in for a row nobody has touched yet.
        // Via DeferredVatReversal so an unsaved document still exports its VAT: the Tax tab is
        // seeded in the browser and only written to the database when somebody saves.
        foreach (var t in DeferredVatReversal.TaxRows(doc))
        {
            var amount = Num(t.Get("docCurrencyAmt"));
            if (amount == 0) continue;
            var code = t.GetStr("taxCode").Trim();
            var kind = t.GetStr("taxKind").Trim();
            // Only a real input-VAT code is a tax row here. Anything else on that tab is a duty or
            // a fee, which the form already contributed as a cost row — adding it again doubled it.
            var isVatCode = code.Length == 2 && (code[0] is 'V' or 'v' or 'D' or 'd') && char.IsDigit(code[1]);
            if (!isVatCode && costSeen.Contains($"{t.GetStr("vendorCode").Trim()}|{amount:F2}")) continue;
            var deferred = kind.Length > 0
                ? string.Equals(kind, "DEFERRED", StringComparison.OrdinalIgnoreCase)
                : code.StartsWith('D') || code.StartsWith('d');
            items.Add(new Dictionary<string, object?>
            {
                ["glAccount"] = deferred ? GlDeferredInputTax : GlInputTax,
                ["drCr"] = "D",
                ["amount"] = amount,
                ["baseAmount"] = Num(t.Get("baseAmount")),
                ["taxCode"] = code.Length > 0 ? code : ExemptTaxCode,
                ["assignment"] = t.GetStr("taxDocNo"),
                // The issuer of THIS tax invoice and its own number — "PROMPT,INV.PI-2608010" on
                // the posted document, while the cost rows carry the goods supplier.
                // AP, 2026-11-12: the invoicing party's abbreviation and ITS invoice number on every
                // VAT row ("PROMPT,INV.PI-2608011"), the same text as the API post and the deferred
                // VAT JV. Customs import VAT keeps the department's name.
                ["itemText"] = DeferredVatReversal.IsImportVat(t)
                    ? "THE CUSTOMS DEPARTMENT"
                    : SupplierShortNames.Main(header) is { Length: > 0 } iss
                      && header.GetStr("invoiceNo").Trim() is { Length: > 0 } ino
                        ? $"{iss},INV.{ino}"
                        : t.GetStr("issuerName"),
                ["costCenter"] = "",
                ["vendorCode"] = t.GetStr("vendorCode").Trim(),
            });
        }

        // Withholding is deducted from what we pay, so it is the credit side.
        foreach (var w in ReadRows(header, "whtItems"))
        {
            var amount = Num(w.Get("amtFc"));
            if (amount == 0) continue;
            items.Add(new Dictionary<string, object?>
            {
                ["glAccount"] = GlWithholdingTax,
                ["drCr"] = "C",
                ["amount"] = amount,
                ["taxCode"] = ExemptTaxCode,
                ["assignment"] = poRef,
                ["itemText"] = "WHT",
                ["costCenter"] = "",
                ["vendorCode"] = w.GetStr("vendorCode").Trim(),
            });
        }

        return items;
    }

    // Every cost row goes out exempt: the invoice's VAT is not a percentage of the costs, it is
    // whatever the tax invoices in the bundle say, and those are written as their own rows with
    // their own codes. A tax code on a cost row would have SAP calculate a second, different VAT
    // on top.
    private const string ExemptTaxCode = "VX";

    // Head office. Per Finance both company codes (1000 MGT, 2000 GLC) have only this one.
    private const string HeadOfficeBusinessPlace = "0000";

    // Lines that are a tax in their own right rather than something we bought — recognised by name
    // for a document read before the DUTY tag existed.
    private static readonly string[] DutyNames =
    [
        "import duty", "excise tax", "interior tax", "customs duty",
        "\u0e2d\u0e32\u0e01\u0e23\u0e02\u0e32\u0e40\u0e02\u0e49\u0e32",
        "\u0e20\u0e32\u0e29\u0e35\u0e2a\u0e23\u0e23\u0e1e\u0e2a\u0e32\u0e21\u0e34\u0e15",
        "\u0e20\u0e32\u0e29\u0e35\u0e40\u0e01\u0e47\u0e1a\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e40\u0e1e\u0e37\u0e48\u0e2d\u0e21\u0e2b\u0e32\u0e14\u0e44\u0e17\u0e22",
    ];

    /// <summary>The company's payment-terms keys, straight out of dbo.SysDataMapping
    /// (Subject = 'Payment_Terms') — the table IT maintains and the Zoho sync already reads.
    ///
    /// SAP wants the key (5004), while the document says it in words ("30 days"). Truncating the
    /// words to the field length produced "30 d", which means nothing to SAP and only surfaces as
    /// an error at posting time, so the words are looked up here instead.
    ///
    /// The lookup is deliberately strict: an exact text match and nothing else. The list holds
    /// several terms that all start with "30 Days" — 5004 "30 Days", 5104 "30 Days From Invoice
    /// Date", 6003 "30 Days After B/L Date", 6102 "30 Days End of Month", 4003 "PD 30 Days" — and
    /// choosing between them by guesswork would put a wrong due date on a real payment. Anything
    /// that does not match exactly, or matches more than one code, is left empty for a person to
    /// fill in.</summary>
    public sealed class PaymentTerms
    {
        private readonly HashSet<string> codes = new(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, string?> byText = new(StringComparer.OrdinalIgnoreCase);

        public PaymentTerms(IEnumerable<(string Code, string Text)> rows)
        {
            foreach (var (code, text) in rows)
            {
                var c = (code ?? "").Trim();
                if (c.Length == 0) continue;
                codes.Add(c);

                var key = Normalize(text);
                if (key.Length == 0) continue;
                // null marks a text two codes share, so it is never resolved automatically.
                byText[key] = byText.ContainsKey(key) ? null : c;
            }
        }

        public string Resolve(string value)
        {
            var v = (value ?? "").Trim();
            if (v.Length == 0) return "";
            if (codes.Contains(v)) return v;                       // already a key
            return byText.GetValueOrDefault(Normalize(v)) ?? "";   // words -> key, or nothing
        }

        /// <summary>Case and spacing do not distinguish one term from another: "30 Days" and
        /// "30  days" are the same term.</summary>
        private static string Normalize(string? text) =>
            string.Join(' ', (text ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    }

    /// <summary>Item rows split by invoicing party, in the order they first appear so the file
    /// reads like the document. Rows with no supplier of their own (the FB60 G/L table carries
    /// none) fall in behind the document's own matched vendor, which keeps a single-supplier
    /// invoice exactly as it was.</summary>
    private static List<(string Party, List<Dictionary<string, object?>> Items)> GroupByVendor(
        List<Dictionary<string, object?>> items,
        string docParty)
    {
        var order = new List<string>();
        var byParty = new Dictionary<string, List<Dictionary<string, object?>>>();

        foreach (var g in items)
        {
            var party = g.GetStr("vendorCode").Trim();
            if (party.Length == 0) party = docParty;
            if (!byParty.TryGetValue(party, out var list))
            {
                list = [];
                byParty[party] = list;
                order.Add(party);
            }
            list.Add(g);
        }

        return order.Select(p => (p, byParty[p])).ToList();
    }

    /// <summary>The SAP vendor a document line was matched to, out of the line's extra data —
    /// the same place the screen's "Vendor in this document" filter reads.</summary>
    /// <summary>The COSTS heading the FORM SHIPPING EXPENSE sheet files this line under — Local,
    /// Insurance, Fee or Overseas — read into the line's extra bag. Empty when the read did not
    /// capture it, which falls back to Local.</summary>
    private static string CostTypeOfLine(Dictionary<string, object?> line) =>
        line.Get("extra") is Dictionary<string, object?> extra ? extra.GetStr("costType").Trim() : "";

    /// <summary>Whether the document is keyed against the purchase order (Document Type
    /// "Goods/service items") rather than against the delivery.</summary>
    public static bool IsPoKeyed(Dictionary<string, object?> doc) =>
        string.Equals(doc.GetStr("apDocCategory").Trim(), "INVENTORY_PO", StringComparison.OrdinalIgnoreCase);

    /// <summary>Every distinct supplier the document's own lines carry, in the order they appear —
    /// the same place the screen's "Vendor in this document" list is built from.</summary>
    private static List<string> LineVendors(Dictionary<string, object?> doc)
    {
        var found = new List<string>();
        if (doc.Get("lines") is System.Collections.IEnumerable rows)
            foreach (var raw in rows)
                if (raw is Dictionary<string, object?> l
                    && VendorOfLine(l) is { Length: > 0 } code
                    && !found.Contains(code))
                    found.Add(code);
        return found;
    }

    private static string VendorOfLine(Dictionary<string, object?> line) =>
        line.Get("extra") is Dictionary<string, object?> extra ? extra.GetStr("vendorCode").Trim() : "";

    /// <summary>A code that happens to be all digits goes in as a number, the way it would if
    /// someone typed it into the template — otherwise Excel flags every cell with the green
    /// "number stored as text" triangle. A code with a leading zero stays text, because a number
    /// would silently drop it (0105545044654 is a tax ID, not 105545044654).</summary>
    private static void Code(IXLCell cell, string value)
    {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return;
        if (v.Length <= 15 && v[0] != '0' && v.All(char.IsDigit) && long.TryParse(v, out var n))
            cell.Value = n;
        else Text(cell, v);
    }

    private static void Text(IXLCell cell, string value)
    {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return;
        cell.Style.NumberFormat.Format = "@";
        cell.Value = v;
    }

    private static void Date(IXLCell cell, string value)
    {
        if (!DateTime.TryParse(value, out var d)) return;
        cell.Value = d;
        cell.Style.DateFormat.Format = "dd/MM/yyyy";
    }

    /// <summary>Every amount on the document, restated in the purchase order's currency.
    ///
    /// Applies only when the document says which currency the PO is in (header.poCurrency, filled
    /// when the purchase order is read) and that differs from the document's own, and only when a
    /// rate is known. Otherwise the document is returned untouched — a domestic invoice with no
    /// purchase order behind it has nothing to convert and must not be touched.
    ///
    /// Each figure is divided and rounded on its own. The gross is NOT converted separately: the
    /// file builds it from the rows it has just written, so the total always agrees with the lines
    /// that make it up rather than drifting a satang away from them.</summary>
    private static Dictionary<string, object?> InPurchaseOrderCurrency(Dictionary<string, object?> doc)
    {
        if (doc.Get("header") is not Dictionary<string, object?> h) return doc;
        var from = h.GetStr("currency").Trim();
        var to = h.GetStr("poCurrency").Trim();
        var rate = Num(h.Get("exchangeRate"));
        if (to.Length == 0 || from.Length == 0 || rate <= 0
            || string.Equals(from, to, StringComparison.OrdinalIgnoreCase)) return doc;

        // The keys that hold money. Named rather than guessed: a blanket "convert every number"
        // would divide quantities and tax rates as well.
        var moneyKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "amount", "price", "subTotal", "vatAmount", "whtAmount", "totalAmount",
            "poTotalAmount", "baseAmount", "docCurrencyAmt", "amtFc", "unitPrice",
        };

        object? Walk(object? v) => v switch
        {
            Dictionary<string, object?> d => d.ToDictionary(
                kv => kv.Key,
                kv => moneyKeys.Contains(kv.Key) && Num(kv.Value) != 0
                    ? Math.Round(Num(kv.Value) / rate, 2)
                    : Walk(kv.Value)),
            System.Collections.IEnumerable e and not string => e.Cast<object?>().Select(Walk).ToList(),
            _ => v,
        };

        var converted = (Dictionary<string, object?>)Walk(doc)!;
        var ch = (Dictionary<string, object?>)converted["header"]!;
        ch["currency"] = to;
        // Kept so the screen and the file agree on what the figures were converted from.
        ch["sourceCurrency"] = from;
        ch["exchangeRate"] = rate;
        return converted;
    }

    private static void Money(IXLCell cell, double value)
    {
        if (value == 0) return;
        cell.Value = value;
    }

    /// <summary>Input-tax rates by SAP tax code, matching the T007A list the screen offers.
    /// V4 is reverse charge: the supplier does not bill that tax, so it adds nothing to what this
    /// invoice pays and counts as 0 here.</summary>
    private static readonly Dictionary<string, double> TaxCodeRate = new(StringComparer.OrdinalIgnoreCase)
    {
        ["V1"] = 7, ["V0"] = 0, ["V2"] = 10, ["V3"] = 0, ["V4"] = 0, ["VX"] = 0,
        ["D1"] = 7, ["D0"] = 0, ["D2"] = 10,
        ["U1"] = 7, ["U2"] = 10, ["N1"] = 7, ["N2"] = 10, ["WP"] = 0,
    };

    /// <summary>Gross Invoice Amount — what the supplier bills, and the figure SAP balances the
    /// document against.
    ///
    /// Two rules, both learned the hard way on the first real import:
    ///
    /// 1. It is derived from the G/L item rows in this very file, never from the header's own
    ///    total. The header total and the line total can disagree (the screen warns when they do),
    ///    and a figure that does not match the lines lands in SAP permanently out of balance.
    ///
    /// 2. The tax is computed from each line's Tax Code, never carried over from the document.
    ///    SAP calculates tax itself from the code — the Tax tab even says so — so a VAT figure
    ///    read off the paper only has to differ by a satang for the invoice to refuse to post.
    ///    The first import sent 244,062.57 against lines worth 122,473.33, because a misread VAT
    ///    had been added on top of a total that already included it.
    ///
    /// So: gross = (debits - credits) + sum(line x its code's rate). A document whose OCR read the
    /// VAT wrongly still produces a postable file; the wrong reading stays a thing to fix on the
    /// screen, which is where it is visible.</summary>
    /// <summary>A row posted to one of the input-tax accounts: the row is the tax itself, not
    /// something taxable.</summary>
    public static bool IsTaxAccountRow(Dictionary<string, object?> g) =>
        g.GetStr("glAccount").Trim() is var a && (a == GlInputTax || a == GlDeferredInputTax);

    private static double GrossAmount(
        List<Dictionary<string, object?>> glItems,
        string headerTaxCode)
    {
        double net = 0, tax = 0;
        foreach (var g in glItems)
        {
            var amount = Num(g.Get("amount"));
            if (amount == 0) continue;

            var signed = string.Equals(g.GetStr("drCr"), "C", StringComparison.OrdinalIgnoreCase)
                ? -amount : amount;
            net += signed;

            // A row that IS the tax carries the tax invoice's own code (V1, D1) so SAP reports it
            // under that code — but its amount is already the tax, so applying the rate to it
            // again would add seven percent of the VAT on top of the VAT.
            if (IsTaxAccountRow(g)) continue;

            var code = Or(Cut(g.GetStr("taxCode"), 2), headerTaxCode);
            if (code.Length > 0 && TaxCodeRate.TryGetValue(code, out var rate) && rate > 0)
                tax += Math.Round(signed * rate / 100, 2);
        }
        return net + tax;
    }

    private static bool IsCreditMemo(Dictionary<string, object?> header)
    {
        if (header.GetStr("transaction").Contains("credit", StringComparison.OrdinalIgnoreCase))
            return true;
        // KG / RS are SAP's credit-memo document types.
        return header.GetStr("sapDocType") is "KG" or "RS";
    }

    // A line break inside a cell is not a 50-character SAP text: the PO's goods lines carry their
    // note on a second line ("…25KG DR\nThis price already includes 0.50USD discount"), and that
    // newline travelled into SUPPLIERINVOICEITEMTEXT. Any run of whitespace collapses to one space
    // before the text is cut to length.
    private static string Cut(string? v, int n)
    {
        var s = System.Text.RegularExpressions.Regex.Replace(v ?? "", @"\s+", " ").Trim();
        return s.Length <= n ? s : s[..n];
    }

    private static string Or(string a, string b) => string.IsNullOrWhiteSpace(a) ? b : a;

    private static double Num(object? v) =>
        v is not null && double.TryParse(v.ToString(), out var n) ? n : 0;

    internal static List<Dictionary<string, object?>> ReadRows(Dictionary<string, object?> header, string key)
    {
        var list = new List<Dictionary<string, object?>>();
        if (header.Get(key) is not System.Collections.IEnumerable rows) return list;
        foreach (var r in rows)
            if (r is Dictionary<string, object?> d) list.Add(d);
        return list;
    }
}
