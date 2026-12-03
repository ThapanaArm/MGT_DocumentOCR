using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace MgtOcr.Ocr;

// Shared JSON-schema extraction prompt + response parser used by every "send the page image (or
// its OCR'd text) straight to an LLM and get back structured JSON" provider (Claude Vision,
// Claude-text-structuring, and — new in the .NET port — Gemini Vision and OpenAI Vision). Ported
// from _claude_prompt()/claude_vision_extract()'s response-parsing tail in ocr_engine.py, but
// factored out since it's now shared by more than one model family.
public static partial class VisionPrompt
{
    // mode="image": ask the model to read the page image itself (Claude/Gemini/OpenAI Vision).
    // mode="text": ask the model to structure OCR'd text handed to it (claude_text 2-tier mode).
    /// <param name="salesOrg">The company the document is filed under — "1000" MGT, "2000" GLC.
    /// Anything else (including empty) reads as GLC, which is how every document behaved before
    /// MGT came into scope.</param>
<<<<<<< HEAD
    /// <param name="apDocCategory">The Document Type picked on import. "INVENTORY_PO" means the
    /// invoice is keyed against the purchase order, so the goods page is what gets read.</param>
    public static string Build(string module, string mode = "image", string salesOrg = "", string apDocCategory = "")
=======
    // The SO lines' itemNote entry in the schema below (leading comma included), so it can be cut
    // out for GLC whatever the source file's line endings are.
    [GeneratedRegex(@",\s*""itemNote"":\s*""[^""]*""")]
    private static partial Regex SoItemNoteField();

    public static string Build(string module, string mode = "image", string salesOrg = "")
>>>>>>> develop-mgt
    {
        string fields = module == "SO" ? """
        {
          "header": {
            "docType": "ประเภทเอกสาร เช่น PURCHASE ORDER",
            "poNo": "เลขที่ใบสั่งซื้อของลูกค้า",
            "quoteRef": "เลขที่ใบเสนอราคา (Quotation / Quote No. / Ref. Quotation) ที่ใบสั่งซื้อนี้อ้างถึง ถ้ามี เช่น 1QT0000266 หากไม่มีให้ใส่สตริงว่าง",
            "poDate": "วันที่เอกสาร รูปแบบ YYYY-MM-DD",
            "customerName": "ชื่อลูกค้า (นิติบุคคลที่ออกใบสั่งซื้อ ไม่ใช่บริษัทผู้ขาย/ผู้รับเอกสาร)",
            "customerTaxId": "เลขทะเบียนนิติบุคคล/ผู้เสียภาษี 13 หลักของลูกค้า",
            "customerAddress": "ที่อยู่ของลูกค้า/บริษัทผู้ออกใบสั่งซื้อ (ที่อยู่จดทะเบียน หรือที่อยู่ที่ปรากฏใกล้ชื่อลูกค้าตอนต้นเอกสาร ใช้สำหรับออกใบกำกับภาษี/เอกสาร ไม่ใช่ที่อยู่จัดส่งสินค้า) — ถ้าเอกสารมีที่อยู่เดียว ให้ใส่ที่อยู่นั้นตรงนี้",
            "shipToCode": "รหัส Ship-to ที่ระบุในเอกสารเท่านั้น หากไม่พบให้เป็นค่าว่าง ห้ามใช้รหัส SAP แทน",
            "shipToName": "ชื่อสถานที่ส่งสินค้า (เฉพาะกรณีเอกสารระบุหัวข้อ Ship To/Deliver To/สถานที่จัดส่ง แยกต่างหากจากที่อยู่ลูกค้าเท่านั้น)",
            "shipToAddress": "ที่อยู่สำหรับจัดส่งสินค้า เฉพาะกรณีเอกสารระบุหัวข้อ Ship To/Deliver To/สถานที่จัดส่ง แยกต่างหากเท่านั้น — ถ้าเอกสารไม่มีที่อยู่จัดส่งแยกต่างหาก ให้ใส่สตริงว่าง "" (ห้ามใส่ค่าเดียวกับ customerAddress ซ้ำ)",
            "deliveryDate": "วันที่ต้องการรับสินค้า YYYY-MM-DD",
            "currency": "รหัสสกุลเงิน 3 ตัวอักษร เช่น THB", "paymentTerms": "เงื่อนไขการชำระเงิน",
            "incoterms": "Incoterms ถ้ามี", "subTotal": 0, "vatAmount": 0, "totalAmount": 0, "remark": ""
          },
          "lines": [{"extCode": "รหัสสินค้าตามเอกสาร", "desc": "ชื่อ/รายละเอียดสินค้า",
                     "qty": 0, "uom": "หน่วยนับ", "price": 0, "amount": 0,
                     "deliveryDate": "วันที่ต้องการรับสินค้าของรายการนี้ รูปแบบ YYYY-MM-DD เฉพาะกรณีเอกสารระบุวันส่งแยกไว้ต่อบรรทัด (เช่น มีคอลัมน์วันส่ง/กำหนดส่งในตารางสินค้า) หากรายการนี้ไม่ได้ระบุวันแยก ให้ใส่สตริงว่าง (ระบบจะใช้วันส่งรวมของเอกสารแทน)",
                     "itemNote": "หมายเหตุเฉพาะรายการสินค้านี้ ถ้าเอกสารระบุไว้แยกต่อบรรทัด เช่น รายละเอียดการจัดส่ง/ล็อต/สเปกเฉพาะรายการ หากไม่มีให้ใส่สตริงว่าง"}]
        }
        """ : """
        {
          "header": {
            "docType": "ประเภทเอกสาร เช่น ใบกำกับภาษี/ใบแจ้งหนี้",
            "invoiceNo": "เลขที่ใบกำกับภาษี/ใบแจ้งหนี้ของผู้ขาย ห้ามตอบเลขใบสั่งซื้อ (PO เช่น 2230000565); ถ้าเป็นชุดเอกสารสินค้านำเข้า (MatDoc + ใบสั่งซื้อ + ใบขนสินค้า) ให้ใช้เลขใบแจ้งหนี้ของผู้ขายสินค้า ซึ่งพิมพ์ในใบขนสินค้า/กศก.99/1 ช่อง \"เลขที่บัญชีราคาสินค้า\" หลังคำว่า INVNO. (เช่น KCCCI260715-012) หรือในหน้า Commercial Invoice", "invoiceDate": "วันที่เอกสาร YYYY-MM-DD",
            "postingDate": "วันที่เดียวกับ invoiceDate ถ้าไม่มีระบุแยก",
            "vendorName": "ชื่อผู้ขาย/ผู้ออกใบกำกับภาษี (ไม่ใช่บริษัทผู้ซื้อ/ผู้รับเอกสาร)",
            "vendorTaxId": "เลขทะเบียนนิติบุคคล/ผู้เสียภาษี 13 หลักของผู้ขาย", "branch": "สาขาของผู้ขาย",
            "poRef": "เลขที่ใบสั่งซื้ออ้างอิงถ้ามี",
            "refDocType": "ประเภทของรายการในเอกสารนี้ ตอบเป็น \"1\" \"2\" \"3\" หรือ \"\": 1 = มีแต่รายการสินค้า/บริการ (goods/service items), 2 = มีแต่ต้นทุนอื่นที่วางแผนไว้ เช่น ค่าขนส่ง ค่าประกัน ค่าพิธีการศุลกากร ค่าคลังสินค้า (planned delivery costs), 3 = มีทั้งสองอย่าง, ถ้าดูไม่ออกให้ใส่ \"\"",
            "currency": "รหัสสกุลเงิน 3 ตัวอักษร เช่น THB", "paymentTerms": "เงื่อนไขการชำระเงิน",
            "goodsSupplier": "ชื่อผู้ขายสินค้าในช่อง SUPPLIER ที่หัวฟอร์ม FORM SHIPPING EXPENSE (เช่น KIMEX) ไม่ใช่ผู้ให้บริการขนส่ง ถ้าไม่มีให้ใส่สตริงว่าง",
            "goodsInvoiceNo": "เลขที่ใบแจ้งหนี้ (commercial invoice) ของผู้ขายสินค้า เช่น KCCCI260715-012 ให้อ่านจากใบขนสินค้าขาเข้า/ใบแสดงรายการภาษีอากร (กศก.99/1) ช่อง \"เลขที่บัญชีราคาสินค้า\" ที่พิมพ์ว่า INVNO.<เลข> <วันที่> (ตอบเฉพาะเลข ไม่ต้องมีคำว่า INVNO. และวันที่) หรือจากหน้า Commercial Invoice ของผู้ขายสินค้า; ห้ามตอบเลขใบสั่งซื้อ (PO เช่น 2230000565) ถ้าไม่มีให้ใส่สตริงว่าง",
            "customsInvoiceNo": "เลขหลัง INVNO. ในช่อง \"เลขที่บัญชีราคาสินค้า\" ของใบขนสินค้าขาเข้า/กศก.99/1 (เช่น KCCCI260715-012) ถ้าไม่มีหน้านี้ให้ใส่สตริงว่าง",
            "exchangeRate": "อัตราแลกเปลี่ยนจากหน้าตารางอัตราแลกเปลี่ยนของธนาคารแห่งประเทศไทยที่แนบมาในชุดเอกสาร ให้เอาเฉพาะ \"อัตราขายถ่วงเฉลี่ย\" ของสกุลเงินในใบแจ้งหนี้ (เช่น USD = 33.5086) ตอบเป็นตัวเลขอย่างเดียว ถ้าในชุดไม่มีหน้านี้ให้ใส่สตริงว่าง ห้ามเดาหรือคำนวณเอง",
            "exchangeRateDate": "วันที่ของตารางอัตราแลกเปลี่ยนหน้านั้น YYYY-MM-DD ถ้าไม่มีให้ใส่สตริงว่าง",
            "poTotalAmount": 0,
            "poCurrency": "",
            "poLines": [{"extCode": "รหัส/ล็อตสินค้าตามใบสั่งซื้อ", "desc": "ชื่อสินค้า",
                         "qty": 0, "uom": "หน่วยนับ", "price": 0, "amount": 0}],
            "subTotal": 0, "vatRate": 7, "vatAmount": 0, "whtAmount": 0, "totalAmount": 0,
            "agentCharges": [{"desc": "ชื่อรายการตามที่พิมพ์ในใบ (ภาษาอังกฤษถ้ามี)", "amount": 0}],
            "sourceDocs": [{"docType": "Invoice / Tax Invoice / Receipt / Debit Note", "issuerName": "ชื่อผู้ออกเอกสารเป็นภาษาอังกฤษเท่านั้น (ใช้ชื่ออังกฤษที่พิมพ์ในใบ ถ้ามีแต่ภาษาไทยให้แปลเป็นชื่ออังกฤษทางการขององค์กร หรือถอดเสียงเป็นอักษรอังกฤษถ้าเป็นชื่อบุคคล เช่น วิเชียร ยอดแก้ว = WICHIAN YODKAEW)", "docNo": "เลขที่เอกสาร", "docDate": "YYYY-MM-DD", "costType": "Local หรือ Insurance หรือ Fee หรือ Overseas", "currency": "THB", "nonVatAmount": 0, "amountBeforeVat": 0, "vatAmount": 0, "totalAmount": 0, "includedIn": "", "shipper": "", "blNo": "", "shipperInvoiceNo": "", "invoiceRefs": [{"invoiceNo": "", "description": "", "amount": 0}]}]
          },
          "lines": [{"extCode": "รหัสสินค้า/บริการถ้ามี", "desc": "ชื่อ/รายละเอียดสินค้าหรือบริการ",
                     "qty": 0, "uom": "หน่วยนับ", "price": 0, "amount": 0,
                     "poItem": "เลขที่รายการในคอลัมน์ Item ของหน้า PURCHASE ORDER (เช่น 1, 2, 3) ถ้าไม่ได้อ่านจากใบสั่งซื้อให้ใส่สตริงว่าง",
                     "nonVatAmount": 0, "beforeVatAmount": 0, "vatAmount": 0,
                     "costType": "ค่าในคอลัมน์ COSTS ของหน้า FORM SHIPPING EXPENSE ตอบได้เฉพาะ \"Local\" \"Insurance\" \"Fee\" \"Overseas\" ถ้าไม่ใช่แถวจากฟอร์มให้ใส่สตริงว่าง",
                     "vendorCode": "รหัสผู้ขายของรายการนี้ ถ้าเอกสารมีคอลัมน์ VENDOR ระบุไว้ ไม่มีให้ใส่สตริงว่าง",
                     "taxKind": "เฉพาะแถว VAT: \"INPUT\" ถ้ามาจากใบกำกับภาษี/ใบเสร็จรับเงิน หรือ \"DEFERRED\" ถ้ามาจากใบแจ้งหนี้/ใบวางบิล แถวอื่นใส่สตริงว่าง",
                     "taxDocNo": "เฉพาะแถว VAT: เลขที่ใบกำกับภาษีของใบนั้น แถวอื่นใส่สตริงว่าง",
                     "taxDocDate": "เฉพาะแถว VAT: วันที่ของใบกำกับภาษีนั้น YYYY-MM-DD แถวอื่นใส่สตริงว่าง",
                     "issuerName": "เฉพาะแถว VAT: ชื่อผู้ออกใบกำกับภาษีเป็นภาษาอังกฤษเท่านั้น (ชื่ออังกฤษที่พิมพ์ในใบ ถ้ามีแต่ไทยให้แปลเป็นชื่ออังกฤษทางการ หรือถอดเสียงถ้าเป็นชื่อบุคคล) แถวอื่นใส่สตริงว่าง",
                     "issuerTaxId": "เฉพาะแถว VAT: เลขประจำตัวผู้เสียภาษี 13 หลักของผู้ออกใบ (ตัวเลขล้วน ไม่ต้องมีขีด) แถวอื่นใส่สตริงว่าง",
                     "issuerBranch": "เฉพาะแถว VAT: รหัสสาขาของผู้ออกใบ 4 หลัก สำนักงานใหญ่ = \"0000\" สาขาที่ 1 = \"0001\" ห้ามตอบ 5 หลัก แถวอื่นใส่สตริงว่าง",
                     "baseAmount": 0}]
        }
        """;
        // GLC Sales Orders (explicit 2000 stamp only): Item Note 1 is typed by the CS, never read from
        // the PO (26 Oct 2026), so the field is not asked for at all. ExtConversion still drops any
        // itemNote that comes back regardless — this only saves the model the work.
        if (module == "SO" && salesOrg.Trim() == CompanyRules.GlcSalesOrg)
            fields = SoItemNoteField().Replace(fields, "");

        var intro = mode == "image"
            ? "อ่านเอกสารในภาพนี้ (ใบกำกับภาษี/ใบแจ้งหนี้/ใบสั่งซื้อภาษาไทยหรืออังกฤษ) แล้วดึงข้อมูลออกมา\n"
            : "ข้อความด้านล่างนี้ได้จากการอ่าน OCR เอกสารใบกำกับภาษี/ใบแจ้งหนี้/ใบสั่งซื้อ อาจมีช่องว่างแทรก" +
              "ระหว่างตัวอักษรไทยผิดปกติ ตัวเลข/ตัวอักษรบางจุดอ่านผิด หรือลำดับคอลัมน์สลับกัน " +
              "ให้ตีความเนื้อหาอย่างชาญฉลาดแล้วดึงข้อมูลออกมาให้ถูกต้องที่สุด\n";

        return intro +
            $"ตอบกลับเป็น JSON ล้วน ๆ ตามโครงสร้างนี้เท่านั้น ห้ามมีข้อความอื่นนอก JSON:\n{fields}\n\n" +
            "กติกา:\n" +
            "- ตัวเลขทุกช่อง (qty, price, amount, subTotal, vatAmount, totalAmount ฯลฯ) ต้องเป็นตัวเลขล้วน " +
            "ไม่มีคอมมา/สัญลักษณ์สกุลเงิน\n" +
            "- วันที่ทุกช่องต้องอยู่ในรูปแบบ YYYY-MM-DD (แปลง พ.ศ. เป็น ค.ศ. โดยลบ 543)\n" +
            "- ช่องไหนหาไม่เจอในเอกสารให้ใส่สตริงว่าง \"\" หรือ 0 ตามชนิดข้อมูล อย่าเดา\n" +
            "- ห้ามใช้ชื่อ/เลขทะเบียนของบริษัทที่เป็น 'ผู้รับเอกสาร' (Megachem (Thailand)) เป็นชื่อคู่ค้าเด็ดขาด\n" +
            "- customerAddress คือที่อยู่ของลูกค้าเอง (สำหรับออกเอกสาร/ใบกำกับภาษี) ส่วน shipToAddress คือที่อยู่ปลายทางจัดส่งสินค้าเท่านั้น " +
            "ถ้าเอกสารมีที่อยู่เดียวไม่ได้แยกที่อยู่จัดส่งไว้ต่างหาก ให้ใส่ในช่อง customerAddress อย่างเดียว อย่าเติมซ้ำใน shipToAddress\n" +
            "- ตรวจสอบผลรวม: subTotal + vatAmount ควรใกล้เคียง totalAmount\n" +
            (module == "SO"
                ? "- lines ต้องมี 1 รายการต่อ 1 แถวในตารางสินค้าของเอกสาร ตามลำดับเดิม ถ้าสินค้าชื่อ/รหัสเดียวกันปรากฏหลายแถว " +
                  "(เช่น คนละวันส่ง คนละจำนวน หรือคนละราคา) ให้แยกเป็นคนละรายการ ห้ามรวมกันและห้ามตัดแถวที่ซ้ำทิ้ง\n"
                : "") +
            "- ค่าที่เป็นข้อความทุกช่อง (docType, branch, paymentTerms, desc ของรายการ ฯลฯ) ให้ตอบเป็นภาษาอังกฤษเสมอ " +
            "ถ้าเอกสารเขียนเป็นภาษาไทยหรือภาษาอื่น ให้แปลเป็นอังกฤษ เช่น สำนักงานใหญ่ = Head Office, สาขา 1 = Branch 1, " +
            "30 วัน = 30 days, ใบแจ้งหนี้/ใบวางบิล = Invoice, ใบกำกับภาษี = Tax Invoice, ใบเสร็จรับเงิน = Receipt, " +
            "ภาษีสรรพสามิต = Excise Tax, ภาษีเก็บเพิ่มเพื่อมหาดไทย = Interior Tax, ค่าขนส่ง = Transportation, " +
            "ค่าพิธีการศุลกากร = Customs Clearance Fee, ค่าคลังสินค้า = Storage Charge " +
            "ยกเว้นชื่อบริษัท/ชื่อบุคคล และเลขที่เอกสาร ให้คงไว้ตามที่ปรากฏในเอกสาร" +
            (module is "AP" or "II"
                ? IsInventoryPo(apDocCategory) ? PoGoodsRules
                : CompanyRules.IsMgt(salesOrg) ? MgtBundleRules : IiBundleRules
                : ""); // AP: uploads are read as AP, routed to II afterwards
    }

    /// <summary>The prompt for the SUPPORTING pages of a bundle, used when the file is too long to
    /// read in one request and is split into groups of pages.
    ///
    /// The cost lines come from the FORM SHIPPING EXPENSE sheet, which is read on its own in the
    /// first request. These pages are the invoices, receipts and tax invoices behind those costs,
    /// so all that is wanted from them is the tax: one VAT row per tax invoice, one WHT row per
    /// withholding certificate, and the duty rows off a customs receipt. Asking for nothing else
    /// keeps each request small and stops the model from mistaking an invoice’s own item table for
    /// the document’s line items — the exact confusion the single-request prompt has to work
    /// around by pushing the form page to the front.</summary>
    public static string BuildSupporting(string module, string mainVendorName = "", string salesOrg = "", string apDocCategory = "")
    {
        if (module is not ("AP" or "II")) return Build(module, "image", salesOrg, apDocCategory);
        // Keyed against the purchase order there are no supporting tax pages to gather: the goods
        // page is the document, and the taxes belong to the delivery document.
        if (IsInventoryPo(apDocCategory)) return Build(module, "image", salesOrg, apDocCategory);

        // Only the sheet's name differs here; what is wanted from the supporting pages (the tax) is
        // the same for both companies, and vendorCode is left blank on this path either way.
        var formName = CompanyRules.IsMgt(salesOrg) ? "ฟอร์มสรุปค่าใช้จ่ายนำเข้า" : "FORM SHIPPING EXPENSE";
        return "ภาพเหล่านี้คือเอกสารประกอบของชุดเอกสารค่าขนส่งชุดเดียวกัน "
            + $"ตารางรายการค่าใช้จ่ายอ่านจากหน้า {formName} ไปแล้ว "
            + "สิ่งที่ต้องการจากภาพเหล่านี้คือ \"ภาษี\" เท่านั้น\n\n"
            + "ตอบกลับเป็น JSON ล้วน ๆ ตามโครงสร้างนี้เท่านั้น ห้ามมีข้อความอื่นนอก JSON:\n"
            + SupportingSchema + "\n\n"
            + "กติกา:\n"
            + SupportingRowRules(mainVendorName);
    }

    /// <summary>What is wanted about each supporting document of a shipping bundle: its own
    /// totals and which COSTS heading of the form it belongs to. The screen sums them per heading
    /// and compares the sum with the form, so a cost missing from the form, or a form figure no
    /// document stands behind, shows up as a red DIFF before anything is sent to SAP.</summary>
    internal const string SourceDocsRule =
        "- sourceDocs: 1 รายการต่อเอกสารประกอบ 1 ใบ (ใบแจ้งหนี้ ใบกำกับภาษี ใบเสร็จรับเงิน ใบเพิ่มหนี้) " +
        "ห้ามใส่หน้า FORM SHIPPING EXPENSE / ฟอร์มสรุปค่าใช้จ่าย, ใบสั่งซื้อ (PURCHASE ORDER), ใบขนสินค้า, B/L, Packing List, ตารางอัตราแลกเปลี่ยน\n" +
        "  · costType = หมวดในคอลัมน์ COSTS ของฟอร์มที่ค่าใช้จ่ายของใบนี้อยู่: \"Local\" (ค่าขนส่ง/ค่าบริการชิปปิ้ง/DO/ค่าคลัง/ค่าท่าเรือ), " +
        "\"Fee\" (ค่าธรรมเนียม/อากร/ภาษีของกรมศุลกากรหรือสรรพสามิต), \"Insurance\" (ค่าประกันภัย), \"Overseas\" (ค่าใช้จ่ายของผู้ขายต่างประเทศ) " +
        "ถ้าใบเดียวมีหลายหมวด ให้แยกเป็นหลายรายการ ใช้ docNo เดียวกัน แต่ละรายการใส่เฉพาะยอดของหมวดนั้น\n" +
        // AP, 2026-11-16: FLS's receipt RE2512206 lists the invoices it settles (LOG101185LCH ocean
        // freight, LOG101202LCH transportation) — each is its own SAP document's Reference.
        "  · invoiceRefs = ถ้าใบเสร็จ/ใบกำกับภาษีมีตารางที่มีคอลัมน์ \"Invoice Number / เลขที่ใบแจ้งหนี้\" ให้ใส่ทุกแถวของตารางนั้น " +
        "(invoiceNo = เลขในคอลัมน์นั้น เช่น LOG101185LCH, description = รายการ เช่น OCEAN FREIGHT CHARGE, amount = จำนวนเงินของแถว) ถ้าไม่มีตารางแบบนี้ให้เป็นอาร์เรย์ว่าง\n" +
        "  · amountBeforeVat = ยอดก่อน VAT ทั้งหมดของใบ = ส่วนที่ไม่มี/ยกเว้นภาษี + ส่วนที่คำนวณภาษี 7% (เช่น 3,590.64 + 1,500.00 = 5,090.64), " +
        "nonVatAmount = เฉพาะส่วนที่ไม่มี/ยกเว้นภาษี (เป็นส่วนหนึ่งของ amountBeforeVat), vatAmount = ภาษีมูลค่าเพิ่ม, " +
        "totalAmount = จำนวนเงินทั้งสิ้น (ก่อนหัก ณ ที่จ่าย) = amountBeforeVat + vatAmount ตามที่พิมพ์ในใบ ห้ามคำนวณใหม่ถ้าในใบมีตัวเลข\n" +
        // AP, 2026-11-18 (PO 2130000164): the Customs Department's 2801-630616/617, 200.00 each,
        // are "ค่าทำการล่วงเวลา" — overtime, billed again by FLS as CUSTOMS OVER TIME 400.00 on
        // LOG101202LCH — not a customs fee or tax.
        "  · ใบเสร็จกรมศุลกากรที่รายการเป็น \"ค่าทำการล่วงเวลา\" (ค่าล่วงเวลา / Overtime) ไม่ใช่ภาษีหรืออากร: costType = \"Local\" (แถว OT CHARGE ในฟอร์ม), vatAmount = 0 " +
        "และถ้าใบแจ้งหนี้ของตัวแทนชิปปิ้งมีรายการ CUSTOMS OVER TIME / OT CHARGE ที่ยอดเท่ากับผลรวมใบเหล่านี้ ให้ includedIn = เลขที่ใบแจ้งหนี้นั้น\n" +
        // AP, 2026-11-18: the supplier's own charge lines, for withholding rules per supplier (Master 7).
        "  · agentCharges = ทุกรายการที่มียอดเงินในใบแจ้งหนี้ของผู้ขายหลัก (รายที่เราจ่ายเงินตรง = header.vendorName) " +
        "desc = ชื่อรายการตามที่พิมพ์ (เช่น Shipping Charge, Truck and Driver Hire), amount = ยอดของรายการนั้นก่อน VAT " +
        "ไม่รวมแถว VAT / TOTAL / ยอดรวม ถ้าไม่มีใบแจ้งหนี้ของผู้ขายหลักให้เป็นอาร์เรย์ว่าง\n" +
        "  · includedIn = เลขที่ใบแจ้งหนี้ของตัวแทนชิปปิ้ง ถ้าใบนี้เป็นใบเสร็จที่ตัวแทนจ่ายแทนแล้วเรียกเก็บรวมอยู่ในใบแจ้งหนี้ของตัวแทนอีกที " +
        "(เช่น ใบเสร็จค่า DO / ค่าท่าเรือที่อยู่ในใบแจ้งหนี้ของ PROMPT แล้ว) ใบที่เราจ่ายเองโดยตรงให้ใส่สตริงว่าง\n" +
        "  · ใบวางบิล/ใบแจ้งหนี้ กับใบกำกับภาษี/ใบเสร็จ ของรายการเดียวกัน (ผู้ออกเดียวกัน ยอดเท่ากัน) ให้ใส่รายการเดียว\n" +
        "  · ใบแจ้งหนี้ของตัวแทนชิปปิ้งเอง (ผู้ขายหลักของชุด มักเป็นหน้าแรก เช่น PROMPT PI-2608011) ต้องอยู่ใน sourceDocs เสมอ " +
        "ใช้ตัวเลขในส่วนสรุปของใบ: amountBeforeVat = มูลค่าไม่มีหรือยกเว้นภาษี + มูลค่าที่คำนวณภาษี 7%, nonVatAmount = มูลค่าไม่มีหรือยกเว้นภาษี, " +
        "vatAmount = ภาษีมูลค่าเพิ่ม 7%, totalAmount = จำนวนเงินทั้งสิ้น\n" +
        "  · shipper = ชื่อ SHIPPER ที่พิมพ์ในใบ (มักอยู่ในหมายเหตุ/Remark เช่น \"SHIPPER : KCC SILICONE CORPORATION\" หรือช่อง Shipper/Consignor), " +
        "blNo = เลข B/L (B/L NO., B/L CHANGE), shipperInvoiceNo = เลข Invoice ของผู้ขายสินค้า (INV.NO., REF DOC) ถ้าในใบไม่มีให้ใส่สตริงว่าง " +
        "ทั้งสามช่องใช้บอกว่าใบนี้เป็นของ shipment เดียวกับหน้าฟอร์ม — อ่านทุกใบที่ shipper / B/L ตรงกับชุดนี้ ห้ามข้ามใบใดเพราะผู้ออกเป็นคนละรายกับตัวแทน\n" +
        "- ทุกแถวค่าใช้จ่ายจากฟอร์ม (lines ที่มี costType) ให้แยกยอดตามเอกสารที่อยู่เบื้องหลังแถวนั้น: " +
        "nonVatAmount = ส่วนที่ไม่มี VAT, beforeVatAmount = ส่วนที่คิด VAT ก่อน VAT, vatAmount = VAT ของส่วนนั้น " +
        "โดย nonVatAmount + beforeVatAmount ต้องเท่ากับ amount ของแถว (ตัวอย่าง DO 12,386 จากใบเสร็จที่มี NON VAT 1,752.50 / SALES 7% 10,633.50 / VAT 744.35 " +
        "→ nonVatAmount 1752.5, beforeVatAmount 10633.5, vatAmount 744.35) " +
        "ถ้าหลายแถวมาจากใบเดียวกันและใบมี VAT รวมทั้งใบ ให้แบ่ง VAT ตามสัดส่วน beforeVatAmount ของแต่ละแถว ผลรวมต้องเท่ากับ VAT ในใบ " +
        "ค่าใช้จ่ายของกรมศุลกากร (Fee) ให้ใส่ VAT นำเข้าของใบเสร็จกรมศุลกากรใน vatAmount ของแถวนั้น " +
        "แถว DO (D/O, Delivery Order) คือยอดรวมของใบเสร็จ\"ทุกใบ\"ที่ออกโดยสายเรือ/ผู้ปล่อยสินค้าฝั่ง shipper รายเดียวกัน (เช่น CP WORLD / Cargoport: D/O FEE, THC, CFS, LSS …) " +
        "ให้อ่านทุกใบของผู้ออกรายนั้นแล้วรวม NON VAT, SALES 7% และ VAT เข้าแถว DO แถวเดียว " +
        "ถ้าค่าใช้จ่ายไม่มี VAT ให้ nonVatAmount = amount ถ้าหาเอกสารของแถวนั้นไม่เจอ ให้ใส่ 0 ทั้งสามช่อง ห้ามเดา\n";

    /// <summary>Fills Non VAT / Before VAT / VAT on form cost rows the read left unsplit, from the
    /// supporting document that stands behind the row: same COSTS heading, and NON VAT + SALES 7%
    /// equal to the row's amount to the satang (DO 12,386.00 ← Cargoport's receipt 1,752.50 +
    /// 10,633.50, VAT 744.35). A long bundle is read in several requests and the form row and its
    /// receipt usually arrive in different ones, so the model cannot split the row itself there.
    /// A row that matches no document, or more than one, is left as it is.</summary>
    public static void FillLineVatFromSourceDocs(ParsedDocument doc)
    {
        if (!doc.Header.TryGetValue("sourceDocs", out var v) || v is not List<object?> docs || docs.Count == 0) return;
        static double N(Dictionary<string, object?> d, string k) =>
            d.TryGetValue(k, out var o) && o != null && double.TryParse(o.ToString(), System.Globalization.NumberStyles.Any,
                System.Globalization.CultureInfo.InvariantCulture, out var n) ? n : 0;
        var src = docs.OfType<Dictionary<string, object?>>().ToList();
        // English names only (AP, 2026-11-11): the Shipping Check list showed "การท่าเรือแห่งประเทศไทย"
        // and "กรมศุลกากร" where the model kept the Thai.
        foreach (var d in src)
            if (d.TryGetValue("issuerName", out var nm) && nm?.ToString() is { Length: > 0 } name)
                d["issuerName"] = NormIssuerName(name);
        foreach (var l in doc.Lines)
        {
            if (l.NonVatAmount != 0 || l.BeforeVatAmount != 0 || l.VatAmount != 0) continue;
            if (l.Amount == 0 || string.IsNullOrWhiteSpace(l.CostType)) continue;
            var hits = src.Where(d =>
                    string.Equals((d.GetValueOrDefault("costType")?.ToString() ?? "").Trim(), l.CostType.Trim(), StringComparison.OrdinalIgnoreCase)
                    && Math.Abs(N(d, "amountBeforeVat") - l.Amount) < 0.01)
                .ToList();
            if (hits.Count != 1) continue;
            // amountBeforeVat is the whole before-VAT figure (non-VAT part included); the line keeps
            // the two parts apart.
            l.NonVatAmount = N(hits[0], "nonVatAmount");
            l.BeforeVatAmount = Math.Round(N(hits[0], "amountBeforeVat") - l.NonVatAmount, 2);
            l.VatAmount = N(hits[0], "vatAmount");
        }
    }

    /// <summary>Splits the form cost rows by the VAT rows of the same bundle — the deterministic
    /// pass after the read, because the model splits a row only when it saw the receipt behind it
    /// in the same request, and on a long bundle it usually did not: it then answered "all Non VAT"
    /// (DO 12,386 → Non VAT 12,386, VAT 0) although Cargoport's receipt says 1,752.50 + 10,633.50 +
    /// VAT 744.35.
    ///
    /// Each VAT row carries its base (SALES 7%) and its tax. It is matched to ONE cost row:
    ///   1. a row whose amount equals the base exactly (STORAGE 552 ← Port Authority base 552,
    ///      SHIPPING SERVICE 1,500 ← PROMPT base 1,500): Before VAT = base, Non VAT = 0;
    ///   2. otherwise the row the base fits into with the smallest remainder (DO 12,386 ← Cargoport
    ///      base 10,633.50): Before VAT = base, Non VAT = the rest;
    ///   3. a base larger than every row — import VAT on the declared value of the goods — goes to
    ///      the largest cost row of the same vendor (the Customs Department's fee): Non VAT = the
    ///      fee, VAT = the import VAT, so the row's Amount (AP) is what the receipt asks to be paid.
    /// A row the model split itself (Before VAT or VAT already set) is kept; a row left without any
    /// VAT row is "Non VAT = amount" — an advance with no tax invoice.</summary>
    /// <summary>The form's D/O row ("DO", "D/O", "D/O FEE", "DELIVERY ORDER").</summary>
    private static bool IsDoRow(LineItem l) =>
        Regex.IsMatch(l.Desc ?? "", @"^\s*(D\s*/?\s*O\b|DELIVERY\s+ORDER)", RegexOptions.IgnoreCase);

    /// <summary>Who issued a tax row: the 13-digit tax id when it was read, else the name's first
    /// distinctive word ("CARGOPORT (THAILAND) LTD." → CARGOPORT).</summary>
    private static string IssuerKey(LineItem v)
    {
        var id = (v.IssuerTaxId ?? "").Trim();
        if (id.Length == 13) return id;
        var name = (v.IssuerName ?? "").Trim();
        if (name.Length == 0)
        {
            // "VAT 7% Cargoport (Thailand) Ltd. RC26070748" — the issuer is in the description.
            var m = Regex.Match(v.Desc ?? "", @"VAT\s*\d+\s*%\s*(.+)$", RegexOptions.IgnoreCase);
            name = m.Success ? m.Groups[1].Value : "";
        }
        return Regex.Match(name.ToUpperInvariant(), @"[A-Z]{3,}|[\u0E00-\u0E7F]{3,}").Value;
    }

    public static void FillLineVatFromTaxRows(ParsedDocument doc)
    {
        static bool IsTax(LineItem l) => (l.ExtCode ?? "").Trim().ToUpperInvariant() is "VAT" or "WHT" or "DUTY";
        static bool Split(LineItem l) => l.BeforeVatAmount != 0 || l.VatAmount != 0;
        var costs = doc.Lines.Where(l => !IsTax(l) && l.Amount > 0 && !string.IsNullOrWhiteSpace(l.CostType)).ToList();
        if (costs.Count == 0) return;
        var free = costs.Where(l => !Split(l)).ToList();
        var vats = doc.Lines.Where(l => (l.ExtCode ?? "").Trim().Equals("VAT", StringComparison.OrdinalIgnoreCase) && l.Amount > 0)
            .Select(l => (Row: l, Base: Math.Round(l.BaseAmount > 0 ? l.BaseAmount : l.Amount / 0.07, 2)))
            .OrderByDescending(v => v.Base)
            .ToList();
        // Taxes the model already placed on a row it split itself are not placed again.
        vats = vats.Where(v => !costs.Any(c => Split(c) && Math.Abs(c.VatAmount - v.Row.Amount) < 0.01)).ToList();

        void Put(LineItem c, double before, double vat)
        {
            c.BeforeVatAmount = Math.Round(before, 2);
            c.NonVatAmount = Math.Round(c.Amount - before, 2);
            c.VatAmount = Math.Round(vat, 2);
            free.Remove(c);
        }

        var left = new List<(LineItem Row, double Base)>();
        foreach (var v in vats)                                   // 1. exact base
        {
            var hit = free.Where(c => !IsDoRow(c) && Math.Abs(c.Amount - v.Base) < 0.01).ToList();
            if (hit.Count >= 1) Put(hit[0], v.Base, v.Row.Amount); else left.Add(v);
        }

        // 1b. DO: the form's "DO" row is everything the shipping line / terminal (the shipper's
        // side — CP WORLD / Cargoport) charged to release the goods, across ALL its receipts: D/O
        // fee, THC, CFS, LSS … So the VAT rows are grouped by issuer and the issuer whose bases add
        // up closest under the DO amount is taken whole — every receipt of it, summed.
        foreach (var dRow in free.Where(IsDoRow).ToList())
        {
            var best = left
                .GroupBy(v => IssuerKey(v.Row))
                .Where(g => g.Key.Length > 0)
                .Select(g => (Items: g.ToList(), Base: Math.Round(g.Sum(x => x.Base), 2), Vat: Math.Round(g.Sum(x => x.Row.Amount), 2)))
                .Where(g => g.Base <= dRow.Amount + 0.01 && g.Base >= dRow.Amount * 0.5)
                .OrderBy(g => dRow.Amount - g.Base)
                .FirstOrDefault();
            if (best.Items == null) continue;
            Put(dRow, best.Base, best.Vat);
            foreach (var it in best.Items) left.Remove(it);
        }
        var stillLeft = new List<(LineItem Row, double Base)>();
        foreach (var v in left)                                   // 2. smallest remainder
        {
            var hit = free.Where(c => c.Amount - v.Base > -0.01).OrderBy(c => c.Amount - v.Base).FirstOrDefault();
            if (hit != null && v.Base >= hit.Amount * 0.5) Put(hit, v.Base, v.Row.Amount); else stillLeft.Add(v);
        }
        foreach (var v in stillLeft)                              // 3. import VAT → same vendor's fee
        {
            var vendor = (v.Row.VendorCode ?? "").Trim();
            if (vendor.Length == 0) continue;
            var hit = costs.Where(c => string.Equals((c.VendorCode ?? "").Trim(), vendor, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(c => c.Amount).FirstOrDefault();
            if (hit == null) continue;
            hit.NonVatAmount = hit.NonVatAmount == 0 && hit.BeforeVatAmount == 0 ? hit.Amount : hit.NonVatAmount;
            hit.VatAmount = Math.Round(hit.VatAmount + v.Row.Amount, 2);
            free.Remove(hit);
        }
        foreach (var c in free)                                   // no tax invoice behind it
        {
            c.NonVatAmount = c.Amount;
            c.BeforeVatAmount = 0;
            c.VatAmount = 0;
        }
    }

    private const string SupportingSchema = """
        {
          "header": {"sourceDocs": [{"docType": "Invoice / Tax Invoice / Receipt / Debit Note", "issuerName": "ชื่อผู้ออกเอกสารเป็นภาษาอังกฤษเท่านั้น (ใช้ชื่ออังกฤษที่พิมพ์ในใบ ถ้ามีแต่ภาษาไทยให้แปลเป็นชื่ออังกฤษทางการขององค์กร หรือถอดเสียงเป็นอักษรอังกฤษถ้าเป็นชื่อบุคคล เช่น วิเชียร ยอดแก้ว = WICHIAN YODKAEW)", "docNo": "เลขที่เอกสาร", "docDate": "YYYY-MM-DD", "costType": "Local หรือ Insurance หรือ Fee หรือ Overseas", "currency": "THB", "nonVatAmount": 0, "amountBeforeVat": 0, "vatAmount": 0, "totalAmount": 0, "includedIn": "", "shipper": "", "blNo": "", "shipperInvoiceNo": "", "invoiceRefs": [{"invoiceNo": "", "description": "", "amount": 0}]}]},
          "lines": [{"extCode": "VAT หรือ WHT หรือ DUTY เท่านั้น", "desc": "",
                     "qty": 1, "uom": "EA", "price": 0, "amount": 0, "vendorCode": "",
                     "taxKind": "", "taxDocNo": "", "taxDocDate": "",
                     "issuerName": "", "issuerTaxId": "", "issuerBranch": "", "baseAmount": 0}]
        }
        """;

    // The VAT / WHT / DUTY rules, phrased for a group of supporting pages seen on their own — the
    // same substance as the matching clauses in IiBundleRules, minus everything about the form.
    private static string SupportingRowRules(string mainVendorName) =>
        "- ห้ามใส่รายการสินค้า/บริการของใบแจ้งหนี้เป็น lines เด็ดขาด lines ต้องมีแต่แถว VAT, WHT และ DUTY\n" +
        "- header ให้มีแค่ sourceDocs (ดูกติกา sourceDocs) ถ้าไม่มีภาษีเลย ให้ตอบ lines เป็นอาร์เรย์ว่าง []\n" +
        SourceDocsRule +
        "- ตัวเลขทุกช่องเป็นตัวเลขล้วน วันที่รูปแบบ YYYY-MM-DD (พ.ศ. ลบ 543) "
            + "ค่าข้อความตอบเป็นภาษาอังกฤษ ยกเว้นชื่อบริษัท/บุคคล และเลขที่เอกสาร\n" +
        "- VAT: 1 แถวต่อ 1 ใบกำกับภาษี/ใบเสร็จที่มี VAT, extCode = \"VAT\", "
            + "desc = \"VAT 7% <ชื่อผู้ออกเอกสาร> <เลขที่เอกสาร>\", amount = price = ยอด VAT ของใบนั้น "
            + "ต้องไล่ดูทุกภาพให้ครบทุกใบ รวมใบยอดน้อย ตรวจทานว่าแต่ละใบ VAT ≈ 7% ของฐานภาษี "
            + "ยกเว้น VAT จากใบเสร็จของสถานกงสุล/กงสุล (Consular) ห้ามใส่\n" +
        "- ทุกแถว VAT ต้องกรอกข้อมูลของใบนั้นให้ครบ เพราะต้องนำไปออกรายงานภาษีซื้อ: "
            + "taxKind = \"INPUT\" ถ้าเป็นใบกำกับภาษี/ใบเสร็จรับเงิน หรือ \"DEFERRED\" ถ้าเป็นใบแจ้งหนี้/ใบวางบิล, "
            + "taxDocNo = เลขที่ใบ, taxDocDate = วันที่ของใบ, "
            + "issuerName = ชื่อผู้ออกใบ (ผู้ขาย ไม่ใช่ MEGACHEM/GREEN LEAF ที่เป็นผู้ซื้อ) เป็นภาษาอังกฤษเท่านั้น ห้ามมีอักษรไทย ถ้าในใบมีแต่ชื่อไทยให้แปลเป็นชื่ออังกฤษทางการ หรือถอดเสียงถ้าเป็นชื่อบุคคล, "
            + "issuerTaxId = เลขผู้เสียภาษี 13 หลัก (ตัวเลขล้วน) ถ้าในใบไม่มีให้ใส่สตริงว่าง ห้ามเดา, "
            + "issuerBranch = รหัสสาขา 4 หลัก สำนักงานใหญ่ = \"0000\" (ห้าม 5 หลัก), baseAmount = มูลค่าก่อน VAT ของใบนั้น\n" +
        "- WHT: ภาษีหัก ณ ที่จ่ายที่พบในใบเหล่านี้ 1 แถวต่อ 1 รายการ extCode = \"WHT\", "
            + "desc = \"Withholding Tax <อัตรา>% <ชื่อผู้ออกเอกสาร> <เลขที่เอกสาร>\", amount = price = ยอดที่หัก (ตัวเลขบวก)\n" +
        WhtKeywordRules +
        "- DUTY: ค่าธรรมเนียมและภาษีในใบเสร็จกรมศุลกากร/ใบขนสินค้าขาเข้า extCode = \"DUTY\" แถวละรายการ "
            + "ได้แก่ อากรขาเข้า (desc = \"Import Duty\"), ภาษีสรรพสามิต (\"Excise Tax\"), ภาษีเก็บเพิ่มเพื่อมหาดไทย (\"Interior Tax\") "
            + "ข้ามรายการที่ยอดเป็น 0 ส่วน VAT ของใบนั้นให้ไปอยู่ในแถว VAT ตามปกติ "
            + "ค่าทำการล่วงเวลา (Overtime) ในใบเสร็จกรมศุลกากรไม่ใช่ภาษีหรืออากร ห้ามใส่เป็นแถว DUTY\n" +
        // The three rules below are the ones this prompt was missing, and each omission cost a
        // wrong figure on screen in bundle #707: the same VAT counted twice from a billing note
        // and its tax invoice, the customs VAT counted twice from the import entry and the
        // receipt, and another vendor's withholding tax picked up as if it were ours.
        "- ห้ามใส่ vendorCode ให้เว้นเป็นสตริงว่างเสมอ เพราะภาพชุดนี้ไม่มีหน้าฟอร์มให้ดูคอลัมน์ VENDOR ห้ามเดารหัสผู้ขาย\n" +
        "- ห้ามนับ VAT ก้อนเดียวกันซ้ำ: ใบวางบิล/ใบแจ้งหนี้ กับ ใบกำกับภาษี/ใบเสร็จรับเงิน ของรายการเดียวกัน " +
            "(ผู้ออกรายเดียวกัน ยอด VAT เท่ากัน ถึงเลขที่เอกสารจะคนละเลข) คือภาษีก้อนเดียวกัน ให้ออกเพียงแถวเดียว " +
            "โดยใช้ใบกำกับภาษี/ใบเสร็จรับเงินเป็นหลัก (taxKind = \"INPUT\" พร้อม taxDocNo/taxDocDate ของใบนั้น) " +
            "จะใช้ taxKind = \"DEFERRED\" ก็ต่อเมื่อในไฟล์มีแต่ใบวางบิล/ใบแจ้งหนี้ ยังไม่มีใบกำกับภาษีของรายการนั้น\n" +
        "- เช่นเดียวกัน ใบขนสินค้าขาเข้า (Import Entry) กับ ใบเสร็จรับเงินกรมศุลกากรของ shipment เดียวกัน " +
            "เป็นภาษีก้อนเดียวกัน ให้ออกแถว VAT แถวเดียว (ยึดตามใบเสร็จรับเงิน) และแถว DUTY ชุดเดียว " +
            "ห้ามออกซ้ำแม้เลขที่เอกสารหรือฐานภาษีจะต่างกันเล็กน้อยจากการปัดเศษ\n" +
        "- WHT: ใส่เฉพาะใบที่ออกโดย " +
            (mainVendorName.Trim().Length > 0
                ? "\"" + mainVendorName.Trim() + "\" "
                : "ผู้ขายหลักของชุดเอกสารนี้ (รายที่เราจ่ายเงินโดยตรง) ") +
            "เท่านั้น ใบของผู้ขายรายอื่นในชุด ตัวแทนชิปปิ้งหักและนำส่งแทนไปแล้ว ห้ามใส่";

    // Incoming Invoice (FB60) files are often a whole shipment bundle: several vendor invoices /
    // receipts plus a "FORM SHIPPING EXPENSE" summary sheet (usually the last page). Per Finance:
    // the line items come from that form's cost table, and the withholding tax — which the form's
    // cost table does not include — is taken from the individual invoices and appended as extra
    // lines (extCode "WHT"; the UI seeds those as credit G/L rows).
    // The parts shared by both companies. GLC and MGT read the same kinds of attached tax
    // documents, so only the FORM sheet rules differ — those live in GlcFormRules / MgtFormRules.
    private const string BundleHeaderRules =
        "\n- ไฟล์อาจมีหลายหน้าและรวมเอกสารหลายใบ ให้ดูทุกหน้า" +
        // The form sheet is an internal cost summary: it names the agent but prints no tax id, no
        // invoice date and no payment terms. All three ARE in the file, together on the vendor's
        // own invoice, which is normally the first page — bundle #709 came back with Tax ID and
        // Invoice Date empty because the read never looked there.
        "\n- ข้อมูลหัวเอกสาร (invoiceNo, invoiceDate, vendorTaxId, paymentTerms) ให้อ่านจากใบแจ้งหนี้/ใบกำกับภาษีของผู้ขายหลัก " +
        "ซึ่งมักเป็นหน้าแรกของไฟล์ ไม่ใช่จากหน้า FORM SHIPPING EXPENSE (ฟอร์มเป็นใบสรุปต้นทุนภายใน ไม่มีเลขผู้เสียภาษี วันที่ และเงื่อนไขชำระเงิน) " +
        "ทั้งสามค่านี้พิมพ์อยู่ในหน้าเดียวกันของใบนั้น ต้องอ่านมาให้ครบ ห้ามเว้นว่างถ้าในใบมีพิมพ์อยู่: " +
        "vendorTaxId = เลขประจำตัวผู้เสียภาษี 13 หลักของผู้ขาย (ตัวเลขล้วน ไม่ใช่ของ MEGACHEM/GREEN LEAF ที่เป็นผู้ซื้อ), " +
        "invoiceDate = วันที่ของใบนั้น YYYY-MM-DD, paymentTerms = เงื่อนไขการชำระเงินตามที่พิมพ์ในใบ เช่น \"30 days\" " +
        "ส่วน branch ให้ใส่ \"0000\" เสมอ (สำนักงานใหญ่)" +
        // The PO decides MIRO vs FB60, and the supplier's invoice often does not print one —
        // our own PURCHASE ORDER sheet is attached behind it instead, which a read centred on
        // page 1 walks straight past (the V-WISE bundle filed as "without PO" with its PO on
        // page 2). Say where to look, and what the number looks like.
        "\n- poRef = เลขที่ใบสั่งซื้อ (PO) ของเราที่เอกสารชุดนี้อ้างถึง ต้องไล่ดูทุกหน้า ไม่ใช่เฉพาะหน้าใบแจ้งหนี้ "
        + "เพราะใบแจ้งหนี้ของผู้ขายมักไม่พิมพ์เลข PO ไว้ แต่ในไฟล์จะมีหน้าใบสั่งซื้อของเราเอง (หัวเอกสาร PURCHASE ORDER ของ MEGACHEM/MGT) แนบมาด้วย "
        + "ให้อ่านเลขจากช่อง PO Number / PO No. / P/O No. / Purchase Order No. / เลขที่ใบสั่งซื้อ ในหน้านั้น "
        + "นอกจากนี้หน้าฟอร์มสรุปค่าใช้จ่าย (FORM SHIPPING EXPENSE / ฟอร์มสรุปค่าใช้จ่ายนำเข้า) ซึ่งมักเป็นหน้าสุดท้ายของไฟล์ "
        + "ก็มีช่อง \"PO. NO.\" / \"PO NO.\" ของใบสั่งซื้ออยู่ด้วย ให้อ่านจากช่องนั้นได้เช่นกัน "
        + "เลข PO ของเราเป็นตัวเลข 10 หลักขึ้นต้นด้วย 21 22 23 41 45 หรือ 46 เช่น 2110000036 หรือ 2230000581 "
        + "ห้ามใส่เลขที่ใบแจ้งหนี้/ใบกำกับภาษีของผู้ขาย (เช่น INV2026030058) หรือเลขผู้เสียภาษีลงในช่องนี้ "
        + "ถ้าในไฟล์ไม่มีหน้าใบสั่งซื้อและไม่มีเลข PO พิมพ์อยู่จริง ๆ ให้ใส่สตริงว่าง ห้ามเดา" +
        // The goods total is what a PO-referenced MIRO is checked against: the supplier's own
        // invoice for the goods and our purchase order must agree on it (22,798.00 on the KIMEX
        // bundle). It is a different figure from totalAmount, which is this document's own total.
        "\n- poTotalAmount = ยอดรวมของ \"สินค้า\" ตามใบสั่งซื้อหรือใบแจ้งหนี้ของผู้ขายสินค้า "
        + "อ่านจากช่อง Total Amount ท้ายหน้า PURCHASE ORDER หรือบรรทัด TOTAL ของใบ INVOICE ของผู้ขายสินค้าในไฟล์ "
        + "(เช่น 22,798.00) และ poCurrency = สกุลเงินของยอดนั้น เช่น \"USD\" "
        + "ยอดนี้คนละตัวกับ totalAmount ซึ่งเป็นยอดรวมของเอกสารใบนี้เอง ห้ามใส่ยอดเดียวกันถ้าเอกสารเป็นชุดค่าขนส่ง "
        + "ถ้าในไฟล์ไม่มีหน้าใบสั่งซื้อและไม่มีใบแจ้งหนี้สินค้า ให้ใส่ 0" +
        // The goods lines are a second, separate list: the screen switches the item table to them
        // when the MIRO is keyed against the purchase order instead of against the delivery costs.
        "\n- poLines = รายการ \"สินค้า\" ตามหน้า PURCHASE ORDER หรือใบแจ้งหนี้ของผู้ขายสินค้า 1 แถวต่อ 1 รายการ: "
        + "extCode = รหัสหรือเลขล็อตของสินค้าตามเอกสาร (เช่น M0200063), desc = ชื่อสินค้า, qty = จำนวน, uom = หน่วยนับ, "
        + "price = ราคาต่อหน่วย, amount = จำนวนเงินของแถวนั้น "
        + "รายการชุดนี้แยกต่างหากจาก lines ซึ่งเป็นค่าขนส่ง/ค่าใช้จ่าย ห้ามเอามาปนกัน "
        + "ผลรวมของ poLines ต้องเท่ากับ poTotalAmount ถ้าในไฟล์ไม่มีหน้าใบสั่งซื้อหรือใบแจ้งหนี้สินค้า ให้ตอบเป็นอาร์เรย์ว่าง";

    // GLC's "FORM SHIPPING EXPENSE": one AMOUNT column and a VENDOR column on every row.
    private const string GlcFormRules =
        "\n- ถ้ามีหน้า \"FORM SHIPPING EXPENSE\" ให้ lines มาจากตารางในฟอร์มนั้นเท่านั้น: 1 แถวต่อ 1 รายการ, " +
        "desc = คอลัมน์ DESCRIPTION, amount = price = คอลัมน์ AMOUNT, qty = 1, extCode = \"COST\", " +
        "vendorCode = คอลัมน์ VENDOR ของแถวนั้น (ถ้าว่างหรือเป็น #N/A ให้ใส่ \"\"), " +
        "costType = คอลัมน์ COSTS ของแถวนั้น ซึ่งมีได้ 4 ค่า Local / Insurance / Fee / Overseas (ตอบตามที่พิมพ์ในฟอร์ม ห้ามเดา) " +
        "โดยที่หัวฟอร์มให้อ่าน header.goodsSupplier = ช่อง SUPPLIER (ผู้ขายสินค้า เช่น KIMEX); ช่อง INVOICE NO. ของฟอร์มมักเป็นเลข PO จึงห้ามใช้เป็น header.goodsInvoiceNo " +
        "— header.goodsInvoiceNo ต้องเป็นเลขใบแจ้งหนี้ของผู้ขายสินค้าจากใบขนสินค้า (เลขที่บัญชีราคาสินค้า INVNO.…) ตามที่อธิบายไว้ใน header " +
        "ข้ามแถวที่ AMOUNT เป็น \"-\" หรือ 0 และห้ามใส่แถว TOTAL/Cost variance/MEMO" +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) extCode = \"COST\" ของแถวในฟอร์มมีไว้บอกว่าเป็นค่าขนส่ง/พิธีการ/ค่าธรรมเนียม ไม่ใช่สินค้า " +
        "จะได้ไม่ถูกนำไปจับคู่กับรหัสสินค้าใน SAP ยกเว้นแถวภาษีและอากรที่ใช้ extCode เฉพาะของมัน (WHT, VAT, DUTY) ตามกติกาด้านล่าง " +
        "ส่วน desc ให้คงข้อความตามฟอร์ม เช่น \"OTHER : EDI\", \"STORAGE CHARGE\"" +
        // The bundle carries the Bank of Thailand's daily rate sheet as evidence for the rate the
        // purchase order was fixed at. Three columns sit side by side on it and only one is the
        // one Accounting uses, so the column is named rather than left to be picked.
        "\n- ถ้าในชุดเอกสารมีหน้าตารางอัตราแลกเปลี่ยนของธนาคารแห่งประเทศไทย ให้อ่าน header.exchangeRate จากคอลัมน์ " +
        "\"อัตราขายถ่วงเฉลี่ย\" (คอลัมน์ขวาสุด) ของแถวสกุลเงินที่ตรงกับ header.currency เท่านั้น " +
        "ห้ามใช้คอลัมน์ \"ซื้อตั๋วเงิน\" หรือ \"ซื้อเงินโอน\" และห้ามใช้ตัวเลขใหญ่ที่พาดหัวหน้าว่า \"อัตราแลกเปลี่ยนถัวเฉลี่ยถ่วงน้ำหนักระหว่างธนาคาร\" " +
        "พร้อมอ่าน header.exchangeRateDate = วันที่ประจำของตารางนั้น (แปลง พ.ศ. เป็น ค.ศ. ด้วย)" +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) แถว DO ในตารางที่มียอด ให้ใส่เป็น line เสมอพร้อม vendorCode ตามคอลัมน์ VENDOR ของแถวนั้น " +
        "(เช่น DO 4000358 19,045.00 Local ของ PILOT) ห้ามข้ามแถวนี้" +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) แถวที่เป็นสกุลเงินต่างประเทศ เช่น \"OTHER : Oversea Charge (USD)\" " +
        "ให้แปลงเป็นเงินบาทก่อนใส่ใน amount/price โดยใช้อัตราแลกเปลี่ยนของวันที่ของเข้า (ETA) ตามที่ปรากฏในไฟล์ " +
        "ต้องใช้คอลัมน์ \"อัตราขายถัวเฉลี่ย\" (Selling rate / averaged selling rate) เท่านั้น ห้ามใช้อัตราซื้อ (Buying) หรืออัตรากลาง " +
        "ดูจากหน้าอัตราแลกเปลี่ยนที่แนบมา หรือช่อง DATE OF EX-RATE / 1 USD / 100 JPY / 1 EUR / 1 GBP ในส่วน MEMO ของฟอร์ม " +
        "แล้วเขียน desc เป็น \"Oversea Charge (USD 188.00 x 32.5000)\" เพื่อให้ตรวจสอบย้อนได้ ห้ามใส่ยอดที่ยังเป็นสกุลต่างประเทศ " +
        "ถ้าหาอัตราแลกเปลี่ยนในไฟล์ไม่เจอ ให้คงยอดเดิมไว้และเขียน desc ว่า \"... (USD, no FX rate found)\"" +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) แถว EXCISE FEE ในฟอร์มเป็นยอดรวมของภาษีสรรพสามิตกับภาษีเก็บเพิ่มเพื่อมหาดไทย " +
        "ให้แยกเป็น 2 แถวตามใบเสร็จกรมสรรพสามิตที่แนบมาในไฟล์: desc = \"ภาษีสรรพสามิต\" และ desc = \"ภาษีเก็บเพิ่มเพื่อมหาดไทย\" " +
        "ใช้ vendorCode เดียวกับแถว EXCISE FEE เดิม ห้ามใส่แถวยอดรวมซ้ำอีก";

    /// <summary>Withholding the supplier's invoice does not print, taken from one named line
    /// (Accounting, 2026-11-18): S.N.R. bills its own service as "Shipping Charge" (2,700.00 on
    /// invoice 0433) and is withheld 3% on it — PRD 5100000710: OA / 09, base 2,700.00, 81.00.
    /// One entry per supplier; add the next one here.</summary>
    internal const string WhtKeywordRules =
        "- หัก ณ ที่จ่ายตามคีย์เวิร์ด (ใบแจ้งหนี้ไม่ได้พิมพ์ยอดหัก ณ ที่จ่าย แต่ต้องหัก): ถ้าผู้ออกใบเป็นรายด้านล่าง " +
        "ให้สร้างแถว WHT เอง โดยฐาน = ยอดของบรรทัดตามคีย์เวิร์ดในใบนั้น (ห้ามใช้ยอดรวมทั้งใบ) และถ้าใบพิมพ์ยอดหักไว้แล้วให้ใช้ยอดที่พิมพ์แทน:\n" +
        "  · S.N.R. IMPORT-EXPORT CO.,LTD. (เลขผู้เสียภาษี 0105539021630): คีย์เวิร์ด \"Shipping Charge\" อัตรา 3% ค่าบริการ " +
        "→ extCode = \"WHT\", desc = \"Withholding Tax 3% Service S.N.R. IMPORT-EXPORT CO.,LTD. <เลขที่ใบ>\", " +
        "qty = 1, amount = price = ยอดบรรทัด Shipping Charge × 3% ปัดทศนิยม 2 ตำแหน่ง (เช่น 2,700.00 → 81.00) " +
        "และนับรวมใน header.whtAmount\n";

    private const string BundleTaxRules =
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) ค่าธรรมเนียมและภาษีในใบเสร็จกรมศุลกากร/ใบขนสินค้าขาเข้าที่แนบมาในไฟล์ " +
        "ให้ใส่เป็นแถวต่อท้าย lines โดยใช้ extCode = \"DUTY\" (ไม่ใช่รายการค่าใช้จ่ายในฟอร์ม) แถวละรายการ ได้แก่ " +
        "อากรขาเข้า (desc = \"Import Duty\"), ภาษีสรรพสามิต (\"Excise Tax\"), ภาษีเก็บเพิ่มเพื่อมหาดไทย (\"Interior Tax\") " +
        "และค่าธรรมเนียมอื่นของกรมศุลกากรถ้ามี (ยกเว้นค่าทำการล่วงเวลา / Overtime ซึ่งเป็นค่าบริการอยู่ในแถว OT CHARGE ของฟอร์ม ห้ามใส่เป็น DUTY) ใช้ vendorCode ของกรมศุลกากรตามที่ปรากฏในฟอร์ม (แถวเดียวกับ CUSTOMS FEE) " +
        "ข้ามรายการที่ยอดเป็น 0 ส่วนภาษีมูลค่าเพิ่มของใบนั้นให้ไปอยู่ในแถว VAT ตามปกติ" +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) จากนั้นให้ต่อท้าย lines ด้วยภาษีหัก ณ ที่จ่าย (หัก ณ ที่จ่าย / WITHHOLDING TAX) ทุกรายการที่พบในใบแจ้งหนี้/ใบเสร็จ/ใบกำกับภาษีหน้าอื่นในไฟล์ " +
        "เฉพาะใบที่ออกโดยผู้ขายรายเดียวกับ header.vendorName (รายที่เราจ่ายเงินโดยตรง) เท่านั้น " +
        "ใบของผู้ขายรายอื่นในชุด ตัวแทนชิปปิ้งหักและนำส่งแทนไปแล้ว ห้ามใส่ " +
        "1 แถวต่อ 1 รายการ: extCode = \"WHT\", desc = \"Withholding Tax <อัตรา>% <ชื่อผู้ออกเอกสาร> <เลขที่เอกสาร>\", " +
        "qty = 1, amount = price = ยอดที่หัก (ตัวเลขบวก) และใส่ header.whtAmount = ผลรวมยอดหัก ณ ที่จ่ายทั้งหมด\n" +
        WhtKeywordRules +
        "\n- (เฉพาะกรณีที่มีหน้า FORM SHIPPING EXPENSE) ต่อท้าย lines ด้วยภาษีมูลค่าเพิ่ม (VAT/ภาษีมูลค่าเพิ่ม 7%) ทุกรายการที่พบในใบแจ้งหนี้/ใบเสร็จ/ใบกำกับภาษีทุกหน้าในไฟล์ " +
        "1 แถวต่อ 1 ใบ: extCode = \"VAT\", desc = \"VAT 7% <ชื่อผู้ออกเอกสาร> <เลขที่เอกสาร>\", qty = 1, amount = price = ยอด VAT ของใบนั้น " +
        "และใส่ vendorCode ของแถว VAT/WHT ให้ตรงกับรหัส vendor ในคอลัมน์ VENDOR ของฟอร์มที่เป็นเจ้าของค่าใช้จ่ายใบนั้น ถ้าจับคู่ไม่ได้ให้ใส่สตริงว่าง " +
        "และระบุ taxKind ของแถวนั้นด้วย: \"INPUT\" ถ้าใบนั้นเป็นใบกำกับภาษี/ใบเสร็จรับเงิน (ภาษีซื้อขอคืนได้งวดนี้) " +
        "หรือ \"DEFERRED\" ถ้าเป็นใบแจ้งหนี้/ใบวางบิลที่ยังไม่ใช่ใบกำกับภาษี (ภาษีซื้อรอเรียกเก็บ) " +
        "และใส่ header.vatAmount = ผลรวม VAT ทุกใบ (ห้ามใส่ยอด VAT ของใบเดียว) " +
        "ต้องไล่ดูทุกหน้าให้ครบทุกใบ รวมใบยอดน้อย เช่น ค่าบริการ 400 บาทที่มี VAT 28 บาท ก็ต้องมีแถวของตัวเอง " +
        "ตรวจทานด้วยว่าแต่ละใบ VAT ≈ 7% ของฐานภาษีในใบนั้น และจำนวนแถว VAT เท่ากับจำนวนใบกำกับภาษี/ใบเสร็จที่มี VAT ในไฟล์ " +
        "ยกเว้น VAT จากใบเสร็จของสถานกงสุล/กงสุล (Consular) ห้ามใส่เป็นแถว VAT และห้ามรวมใน header.vatAmount " +
        "\n- ทุกแถว VAT ต้องกรอกข้อมูลของใบกำกับภาษีใบนั้นให้ครบด้วย เพราะต้องนำไปออกรายงานภาษีซื้อ: " +
        "issuerName = ชื่อผู้ออกใบกำกับภาษี (ผู้ขาย ไม่ใช่ MEGACHEM/GREEN LEAF ที่เป็นผู้ซื้อ) ให้ตอบเป็นภาษาอังกฤษเสมอ " +
        "ถ้าในใบมีชื่ออังกฤษให้ใช้ตามนั้น ถ้ามีแต่ภาษาไทยให้ใช้ชื่ออังกฤษที่เป็นทางการขององค์กรนั้น เช่น กรมศุลกากร = \"The Customs Department\", " +
        "กรมสรรพสามิต = \"The Excise Department\", สำนักงานคณะกรรมการอาหารและยา = \"Food and Drug Administration\", " +
        "issuerTaxId = เลขประจำตัวผู้เสียภาษี 13 หลักของผู้ออกใบ ตัวเลขล้วนไม่ต้องมีขีดหรือเว้นวรรค " +
        "ห้ามเว้นว่างถ้าในใบมีเลขนี้พิมพ์อยู่ ให้มองหาคำว่า \"เลขประจำตัวผู้เสียภาษีอากร\" \"เลขประจำตัวผู้เสียภาษี\" \"TAX ID\" \"TIN\" ทั้งหัวและท้ายใบ " +
        "ใบเสร็จของหน่วยงานราชการ (กรมศุลกากร กรมสรรพสามิต การท่าเรือ ฯลฯ) ก็มีเลขนี้เหมือนกัน มักพิมพ์เล็กใต้ชื่อหน่วยงานหรือมุมบน ต้องอ่านมาด้วย " +
        "ระวังอย่าหยิบเลขผู้เสียภาษีของบริษัทผู้ซื้อ (MEGACHEM / GREEN LEAF) มาใส่แทน " +
        "และถ้าอ่านเลขนี้จากเอกสารไม่ได้จริง ๆ ให้ตอบสตริงว่าง ห้ามเดา ห้ามสร้างเลขขึ้นเองจากความรู้ทั่วไป " +
        "ห้ามใช้รูปแบบเลขราชการ เช่น 0994000xxxxxx มาเติมให้ดูสมบูรณ์ เพราะเลขผิดอันตรายกว่าช่องว่าง, " +
        "issuerBranch = รหัสสาขา 4 หลัก (สำนักงานใหญ่/HEAD OFFICE = \"0000\" สาขาที่ 1 = \"0001\") ถ้าใบไม่ระบุให้ใส่ \"0000\" ห้ามตอบ 5 หลักเด็ดขาด, " +
        "taxDocNo = เลขที่ใบกำกับภาษี, taxDocDate = วันที่ในใบกำกับภาษี YYYY-MM-DD, " +
        "baseAmount = มูลค่าสินค้า/บริการก่อนภาษีของใบนั้น (ต้อง ≈ ยอด VAT หารด้วย 0.07) " +
        "ข้อมูลเหล่านี้ให้อ่านจากหัวของใบกำกับภาษีใบนั้นโดยตรง ห้ามคัดลอกของใบอื่นหรือของบริษัทผู้ซื้อ" +
        "ส่วนภาษีมูลค่าเพิ่มในใบเสร็จกรมศุลกากร (ภาษีซื้อขาเข้า) ให้ใส่เป็นแถว VAT ด้วย โดยใช้ vendorCode ของกรมศุลกากรตามที่ปรากฏในฟอร์ม " +
        "(แถวเดียวกับ CUSTOMS FEE / EXCISE FEE) เพื่อให้ไปอยู่กับเอกสาร MIRO ของ vendor รายนั้น" +
        // AP, 2026-11-13: the customs receipt (ใบเสร็จรับเงิน กศก.123) carries two numbers. The long
        // one at the top left (6908045016610000108) is the payment reference; Accounting posts —
        // and the input tax report shows — the "เลขที่ชำระอากร" (0152-090242, PRD 5100001208).
        " ใบเสร็จรับเงินกรมศุลกากร (กศก.123): taxDocNo และ docNo ใน sourceDocs = เลขในช่อง \"เลขที่ชำระอากร/วันเดือนปี\" " +
        "(รูปแบบ 0152-090242 คือตัวเลข 4 หลัก ขีด 6 หลัก ตอบเฉพาะเลข ไม่เอาวันที่ที่อยู่หลัง /) " +
        "ห้ามใช้เลขยาวที่มุมซ้ายบนของใบ (เช่น 6908045016610000108) และห้ามใช้เลขที่ใบขนสินค้า (A004-…) " +
        "taxDocDate = วันที่หลัง / ในช่องเดียวกัน (04-08-69 คือ พ.ศ. 2569 = 2026-08-04) " +
        "แถว DUTY ของใบเสร็จเดียวกันใช้ taxDocNo เดียวกันนี้";

    // GLC is the default: everything written before MGT came into scope was GLC's rules, and a
    // document with no company stamped on it keeps reading exactly as it did before.
    private const string IiBundleRules = BundleHeaderRules + GlcFormRules + BundleTaxRules + "\n" + SourceDocsRule;

    // The MGT import-cost form is NOT the GLC "FORM SHIPPING EXPENSE". It carries four amount
    // columns (two estimates, the broker's figure and the invoice actually received) and has no
    // per-row VENDOR column at all — the vendor codes sit in a small mapping block at the foot of
    // the sheet, which is why MGT's local handling lands on ONE vendor while GLC's splits per row.
    // Everything here was read off the form shown in the MGT OCR workshop (30-Sep-2026).
    // AP, 2026-11-16 (document #963, PO 2130000164): MGT's sheet is titled "FORM SHIPPING EXPENSE"
    // too, and on a scanned bundle its ACTUAL INVOICE column is often crossed out or unreadable.
    // What is posted is the small block at the FOOT of the sheet — one row per kind of cost with
    // its amount in THB and the vendor it goes to (FREIGHT 15,874.05 and LOCAL HANDLING 23,664.95 to
    // FLS 1993 4000208, INSURANCE 761.00 to Felix 4000197). So the lines are read from that block,
    // one per row, each with its OWN vendor code; the big table is not used for amounts any more.
    // Without this rule the read took the goods supplier's tax invoice (GOOD EARTH, INV-0498,
    // 40,000 AUD) as the document.
    private const string MgtFormRules =
        "\n- ฟอร์มค่าใช้จ่ายนำเข้าของ MGT คือหน้าที่หัวกระดาษเขียน FORM SHIPPING EXPENSE และมีตารางหัวคอลัมน์ DESCRIPTION, MGT'S PURCHASE EST. HANDLING, " +
        "SHIPPING BROKER HANDLING, MGT'S GR EST. HANDLING, ACTUAL INVOICE, DIFF และที่มุมล่างขวามีตารางเล็กหัวข้อ VENDOR CODE " +
        "ไฟล์มักเป็นภาพสแกน ให้หาหน้านี้จากภาพเองทุกภาพ (มักอยู่ต้น ๆ ไฟล์ ถัดจากใบสำคัญจ่าย ใบกำกับภาษีสินค้า และ PURCHASE ORDER) " +
        "ถ้ามีหน้านี้ lines ต้องมาจาก \"ตารางเล็กท้ายฟอร์ม\" เท่านั้น ห้ามใช้รายการจากใบกำกับภาษี/Commercial Invoice ของผู้ขายสินค้า (เช่น GOOD EARTH OILS 16 x IBC 40,000 AUD) " +
        "ห้ามใช้หน้า PURCHASE ORDER และห้ามใช้ยอดจากตารางใหญ่ด้านบน (คอลัมน์ ACTUAL INVOICE มักถูกขีดหรือดำจนอ่านไม่ได้)" +
        "\n- (ฟอร์ม MGT) ตารางเล็กท้ายฟอร์มมีบรรทัด IMPORT TAX, FREIGHT, LOCAL HANDLING, INSURANCE, PALLET CHARGE, LOCAL HANDLING (INTERTEK) " +
        "แต่ละบรรทัดมียอดเงิน (THB) และทางขวาเขียนชื่อผู้ขาย + รหัสผู้ขาย 7 หลัก เช่น \"FLS 1993 (THAIL 4000208\", \"Felix Insurance B 4000197\" " +
        "ให้สร้าง 1 line ต่อ 1 บรรทัดที่มียอดจริง (ข้ามบรรทัดที่เป็น \"-\" ว่าง หรือ 0): " +
        "FREIGHT \u2192 desc = \"Freight\", LOCAL HANDLING \u2192 desc = \"Local Handling\", INSURANCE \u2192 desc = \"Insurance\", " +
        "PALLET CHARGE \u2192 desc = \"Pallet Charge\", LOCAL HANDLING (INTERTEK) \u2192 desc = \"Intertek Service Charge\" " +
        "ทุก line: extCode = \"COST\", qty = 1, amount = price = ยอดของบรรทัดนั้นตามที่เขียน (เช่น 15,874.05 / 23,664.95 / 761.00) " +
        "และ vendorCode = รหัส 7 หลักที่เขียนไว้ทางขวาของบรรทัดนั้นเอง (แต่ละบรรทัดอาจเป็นผู้ขายคนละราย เช่น ค่าประกันเป็นของบริษัทประกัน) " +
        "ถ้าบรรทัดใดไม่มีรหัสเขียนไว้ ให้ใช้รหัสของบรรทัด LOCAL HANDLING " +
        // AP, 2026-11-16: one SAP document per supplier invoice (PRD 5100000595 / 596).
        "และใส่ lines[].invoiceNo = เลขที่ใบแจ้งหนี้/ใบกำกับภาษีของผู้ขายรายนั้นที่เรียกเก็บรายการนี้ ซึ่งแนบอยู่ในไฟล์ " +
        "(ผู้ขายรายเดียวอาจออกหลายใบ: ใบเสร็จรับเงิน/ใบกำกับภาษีของ FLS เลขที่ RE2512206 มีตารางคอลัมน์ \"Invoice Number / เลขที่ใบแจ้งหนี้\" " +
        "แถว OCEAN FREIGHT CHARGE = LOG101185LCH และแถว TRANSPORTATION CHARGE = LOG101202LCH " +
        "ให้ใช้เลขในคอลัมน์นั้นจับคู่กับ line ตามประเภทค่าใช้จ่าย: ค่าระวางเรือ/OCEAN FREIGHT \u2192 line Freight, " +
        "ค่าขนส่ง/TRANSPORTATION/DO/ค่าบริการในประเทศ \u2192 line Local Handling ห้ามใช้เลขที่เอกสารของใบเสร็จ (RE2512206) เป็น invoiceNo ของ line " +
        "เลข RE... คือเลขที่ใบกำกับภาษี ใช้เป็น taxDocNo ของแถว VAT เท่านั้น) " +
        "ถ้าหาใบที่ตรงไม่ได้ให้ใส่สตริงว่าง" +
        "\n- (ฟอร์ม MGT) บรรทัด IMPORT TAX ไม่ต้องสร้างเป็น line ค่าใช้จ่าย อากรและภาษีนำเข้าอ่านจากใบเสร็จกรมศุลกากรตามกฎภาษีด้านล่าง " +
        "ห้ามใส่แถว TOTAL LOCAL HANDLING, TOTAL AMOUNT, ROUNDUP และ Diff เป็น line " +
        "header.totalAmount = ผลรวมของ lines จากตารางเล็กนี้ (ไม่รวม IMPORT TAX) ซึ่งต้องเท่ากับยอดแถว ROUNDUP ของฟอร์ม " +
        "(เช่น 15,874.05 + 23,664.95 + 761.00 = 40,300.00) ถ้าไม่เท่าให้อ่านยอดในตารางเล็กใหม่อีกครั้ง " +
        "ห้ามใช้ยอด Total Amount ของ PURCHASE ORDER หรือของใบกำกับภาษีสินค้า (เช่น 40,000.00 AUD) เพราะนั่นคือราคาสินค้า ไม่ใช่ค่าใช้จ่ายนำเข้า" +
        "\n- (ฟอร์ม MGT) หัวฟอร์ม: PO. NO. คือ poRef, SUPPLIER คือ goodsSupplier, INVOICE NO. คือเลข invoice ของผู้ขายสินค้า ให้ใส่ที่ goodsInvoiceNo " +
        "ห้ามใส่เป็น invoiceNo ของเอกสาร ส่วน invoiceNo, vendorName, vendorTaxId ของเอกสารให้มาจากใบแจ้งหนี้/ใบกำกับภาษีของผู้ขายในบรรทัด LOCAL HANDLING " +
        "(เช่น FLS 1993 (THAILAND) CO., LTD.) ที่แนบอยู่ในไฟล์" +
        "\n- (ฟอร์ม MGT) ถ้ามีรายการสกุลเงินต่างประเทศ ให้แปลงเป็นเงินบาทก่อนนำไปรวมหรือใส่ใน amount/price โดยใช้อัตราในช่อง EX-RATE BASED ON THE ARRIVAL DATE " +
        "ที่หัวฟอร์ม (บรรทัด 1 USD / 100 JPY / 1 EUR / 1 GBP) แล้วเขียนอัตราที่ใช้ต่อท้าย desc เช่น \"Local Handling (incl. USD 188.00 x 33.4416)\" เพื่อให้ตรวจสอบย้อนกลับได้ " +
        "ถ้าหาอัตราในไฟล์ไม่เจอ ให้คงยอดเดิมไว้และเขียน desc ว่า \"... (USD, no FX rate found)\"";

    // The shared tax rules are written for GLC's form, which names a vendor on every row. MGT's
    // does not, so this restates the vendor question for the tax rows and nothing else.
    private const string MgtTaxVendorRules =
        "\n- (ฟอร์ม MGT) ข้อความข้างบนที่พูดถึง \"คอลัมน์ VENDOR ของฟอร์ม\" ใช้กับฟอร์มของอีกบริษัท ฟอร์มของ MGT ไม่มีคอลัมน์นั้น " +
        "สำหรับชุดเอกสารของ MGT ให้ใส่ vendorCode ของแถว VAT และ WHT เป็นรหัสจากตารางเล็กท้ายฟอร์มของผู้ขายที่ออกใบนั้น " +
        "(ใบของบริษัทขนส่ง/ตัวแทน ใช้รหัสบรรทัด LOCAL HANDLING หรือ FREIGHT, ใบของบริษัทประกัน ใช้รหัสบรรทัด INSURANCE) " +
        "ถ้าจับคู่ไม่ได้ให้ใช้รหัสบรรทัด LOCAL HANDLING " +
        "ส่วนแถว DUTY และภาษีจากใบเสร็จกรมศุลกากร ถ้าบรรทัด IMPORT TAX มีรหัสเขียนไว้ ให้ใช้รหัสนั้น " +
        "ถ้าไม่มีเขียนไว้ ให้ใช้รหัสบรรทัด LOCAL HANDLING ห้ามเว้นว่างและห้ามแต่งรหัสขึ้นเอง";

    private const string MgtBundleRules = BundleHeaderRules + MgtFormRules + BundleTaxRules + MgtTaxVendorRules + "\n" + SourceDocsRule;

    public const string InventoryPoCategory = "INVENTORY_PO";

    public static bool IsInventoryPo(string? apDocCategory) =>
        string.Equals((apDocCategory ?? "").Trim(), InventoryPoCategory, StringComparison.OrdinalIgnoreCase);

    // Inventory keyed against the purchase order. The same file holds both the goods paperwork and
    // the shipping agent's cost form, and which one is read is settled by the Document Type the
    // person picked on import, not by guesswork: here it is the goods, off the PURCHASE ORDER page
    // (22,798.00 on the KIMEX bundle). The delivery costs are keyed as their own document under
    // Inventory (Delivery), which keeps the form rules above.
    private const string PoGoodsRules =
        "\n- ไฟล์อาจมีหลายหน้าและรวมเอกสารหลายใบ ให้ดูทุกหน้า" +
        "\n- เอกสารใบนี้เป็นการตั้งหนี้ \"อ้างอิงใบสั่งซื้อ (Purchase Order)\" ให้ lines มาจากตารางสินค้าในหน้า PURCHASE ORDER " +
        "(หัวเอกสาร PURCHASE ORDER ของ GREEN LEAF CHEMICAL / MEGACHEM) หรือใบแจ้งหนี้ของผู้ขายสินค้าที่มีรายการตรงกัน เท่านั้น " +
        "ห้ามเอารายการจากหน้า FORM SHIPPING EXPENSE หรือฟอร์มสรุปค่าใช้จ่ายนำเข้ามาใส่เด็ดขาด เพราะค่าขนส่งถูกตั้งหนี้เป็นเอกสารคนละใบ" +
        "\n- 1 แถวต่อ 1 รายการในตาราง: poItem = เลขในคอลัมน์ Item ของหน้า PURCHASE ORDER (1, 2, 3 …), " +
        "extCode = รหัสสินค้าหรือเลขล็อตที่อยู่ในคอลัมน์ Description เช่น CSN084379 (ถ้าไม่มีให้เว้นว่าง), " +
        "desc = ข้อความในคอลัมน์ Description, qty = Quantity, uom = หน่วยนับ เช่น KG, price = Unit Price, amount = Amount " +
        "บรรทัดย่อยใต้รายการ เช่น \"This price already includes 0.50USD discount\" หรือ \"Add small pack fee $3\" เป็นหมายเหตุของรายการนั้น " +
        "ไม่ใช่รายการใหม่ ห้ามแยกเป็นอีกแถว" +
        "\n- header.poRef = PO Number ที่หัวหน้า PURCHASE ORDER (เช่น 2230000581), " +
        "header.totalAmount = ยอด Total Amount ท้ายตาราง (เช่น 22,798.00), header.currency = สกุลเงินของยอดนั้น เช่น USD, " +
        "header.poTotalAmount = ยอดเดียวกับ totalAmount และ header.paymentTerms = Payment Terms ที่หัวหน้านั้น" +
        "\n- header.vendorName / vendorTaxId = ผู้ขายสินค้า (ช่อง Supplier ของใบสั่งซื้อ) ไม่ใช่ GREEN LEAF / MEGACHEM ที่เป็นผู้ซื้อ " +
        "และ header.invoiceNo = เลขที่ใบแจ้งหนี้ของผู้ขายสินค้า (INVOICE NO.) ถ้าในไฟล์มีใบแจ้งหนี้นั้นอยู่ด้วย" +
        "\n- ใบสั่งซื้อต่างประเทศมักไม่มีภาษีมูลค่าเพิ่มไทย ถ้าในหน้านั้นระบุ VAT 0% ให้ vatAmount = 0 และไม่ต้องสร้างแถว VAT/WHT " +
        "ส่วนภาษีและอากรขาเข้าเป็นของเอกสารค่าขนส่งคนละใบ ห้ามนำมารวมที่นี่" +
        "\n- header.documentType = \"PURCHASE ORDER\" เสมอ ห้ามตอบว่า Shipping Expense Form หรือชื่อเอกสารค่าขนส่ง" +
        "\n- ส่วน branch ให้ใส่ \"0000\" เสมอ (สำนักงานใหญ่)";



    // Parses a model's raw text response (expected to contain one JSON object, possibly with
    // surrounding prose despite instructions not to) into a ParsedDocument, or null if no JSON
    // object could be found/parsed.
    /// <summary>"INVNO.KCCCI260715-012 15/07/2026" -> "KCCCI260715-012".</summary>
    private static string CleanInvNo(string v)
    {
        var s = (v ?? "").Trim();
        s = Regex.Replace(s, @"^\s*INV(?:OICE)?\s*NO\.?\s*[:.]?\s*", "", RegexOptions.IgnoreCase);
        var cut = s.IndexOf(' ');
        return (cut > 0 ? s[..cut] : s).Trim().TrimEnd(',', '.');
    }

    public static ParsedDocument? ParseResponse(string raw, string module, string provider, double confidence, string rawTextForRecord)
    {
        var m = Regex.Match(raw, @"\{.*\}", RegexOptions.Singleline);
        if (!m.Success) return null;
        JsonDocument parsed;
        try { parsed = JsonDocument.Parse(m.Value); }
        catch (JsonException) { return null; }

        var h = HeaderParser.BlankHeader(module);
        if (parsed.RootElement.TryGetProperty("header", out var hEl) && hEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in hEl.EnumerateObject())
                if (h.ContainsKey(prop.Name))
                    h[prop.Name] = JsonElementToObject(prop.Value);

            // A bundle for several purchase orders: one entry per FORM SHIPPING EXPENSE, in the
            // order the MEMO lists them ("CONSOLIDATED 3 Pos #2230000511, 2230000604, 2230000605"),
            // with the goods supplier's invoice number printed on that form.
            if (hEl.TryGetProperty("poList", out var pl) && pl.ValueKind == JsonValueKind.Array)
            {
                var list = new List<object?>();
                foreach (var e in pl.EnumerateArray())
                {
                    var po = Regex.Match(GetStr(e, "po"), @"\d{10}").Value;
                    if (po.Length == 0 || list.Any(x => ((Dictionary<string, object?>)x!)["po"]?.ToString() == po)) continue;
                    list.Add(new Dictionary<string, object?>
                    {
                        ["po"] = po,
                        ["goodsInvoiceNo"] = CleanInvNo(GetStr(e, "goodsInvoiceNo")),
                        ["grDoc"] = Regex.Match(GetStr(e, "grDoc"), @"\d{10}").Value,
                    });
                }
                if (list.Count > 1)
                {
                    h["poList"] = list;
                    h["poRef"] = string.Join(", ", list.Select(x => ((Dictionary<string, object?>)x!)["po"]));
                }
            }

            // The goods supplier's own invoice number is the one on the import declaration
            // (กศก.99/1 "เลขที่บัญชีราคาสินค้า INVNO.KCCCI260715-012 15/07/2026"), not the FORM
            // SHIPPING EXPENSE's INVOICE NO. box, which carries the PO (2230000565) — AP, 2026-11-12.
            // It wins whenever the read found it; a goods invoice that is only the PO is dropped.
            if (h.ContainsKey("goodsInvoiceNo"))
            {
                var customs = hEl.TryGetProperty("customsInvoiceNo", out var ci) ? CleanInvNo(ci.ToString()) : "";
                var goods = CleanInvNo(Convert.ToString(h["goodsInvoiceNo"]) ?? "");
                var po = (Convert.ToString(h.GetValueOrDefault("poRef")) ?? "").Trim();
                if (customs.Length > 0) goods = customs;
                else if (goods.Length > 0 && (goods == po || Regex.IsMatch(goods, @"^2230\d{6}$"))) goods = "";
                h["goodsInvoiceNo"] = goods;

                // An imported-goods bundle keyed against the PO (Goods/service items, document
                // #929) was read with Invoice No. = the PO, 2230000565. The supplier's invoice is
                // the one on the import declaration; it replaces a PO-looking invoice number, and
                // only that — a shipping agent's own "PI-2608011" is left alone.
                var inv = (Convert.ToString(h.GetValueOrDefault("invoiceNo")) ?? "").Trim();
                if (goods.Length > 0 && (inv.Length == 0 || inv == po || Regex.IsMatch(inv, @"^2230\d{6}$")))
                    h["invoiceNo"] = goods;
            }
        }

        var lines = new List<LineItem>();
        if (parsed.RootElement.TryGetProperty("lines", out var lEl) && lEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var ln in lEl.EnumerateArray().Take(60))
            {
                lines.Add(new LineItem
                {
                    ExtCode = GetStr(ln, "extCode"), Desc = GetStr(ln, "desc"),
                    PoItem = GetStr(ln, "poItem").Trim(),
                    CostType = GetStr(ln, "costType").Trim(),
                    PoRef = Regex.Match(GetStr(ln, "poRef"), @"\d{10}").Value,
                    InvoiceNo = GetStr(ln, "invoiceNo").Trim(),
                    NonVatAmount = GetNum(ln, "nonVatAmount"),
                    BeforeVatAmount = GetNum(ln, "beforeVatAmount"),
                    VatAmount = GetNum(ln, "vatAmount"),
                    Qty = GetNum(ln, "qty"), Uom = GetStr(ln, "uom") is { Length: > 0 } u ? u : "EA",
                    VendorCode = GetStr(ln, "vendorCode") is var vc && vc != "#N/A" ? vc.Trim() : "",
                    TaxKind = NormTaxKind(GetStr(ln, "taxKind")),
                    TaxDocNo = GetStr(ln, "taxDocNo").Trim(),
                    TaxDocDate = GetStr(ln, "taxDocDate").Trim(),
                    IssuerName = NormIssuerName(GetStr(ln, "issuerName")),
                    IssuerTaxId = ResolveIssuerTaxId(
                        DigitsOnly().Replace(GetStr(ln, "issuerTaxId"), ""),
                        NormIssuerName(GetStr(ln, "issuerName"))),
                    IssuerBranch = NormBranch(GetStr(ln, "issuerBranch")),
                    BaseAmount = GetNum(ln, "baseAmount"),
                    Price = GetNum(ln, "price"), Amount = GetNum(ln, "amount"),
                    DueDate = GetStr(ln, "deliveryDate"),
                    ItemNote = GetStr(ln, "itemNote"),
                });
            }
        }

        // When the read appended withholding-tax rows (extCode "WHT", shipping-bundle rule), the
        // header's whtAmount must be exactly their sum — the model's own total was read off a
        // different page and did not match the rows it returned (112.88 vs 63.00 + 9.17).
        // DO (delivery order) fee is only charged to us by PROMPT and CHEETAH; with any other
        // shipping agent the row on the form is not ours to record, so it is dropped even when it
        // carries an amount.
        // …unless the form itself files the DO under the shipping agent we pay: PILOT bills the
        // agent line's DO on its own invoice (FORM 5000002085: DO 4000358 19,045.00 Local; PRD
        // 5105604002 settles ZLH1 45,085 = 26,040 + that 19,045). Dropping it left the invoice
        // 19,045 short of what Accounting posts.
        var shipper = h.TryGetValue("vendorName", out var vName) ? vName?.ToString() ?? "" : "";
        var shipperCode = h.TryGetValue("vendorCode", out var vCode) ? (vCode?.ToString() ?? "").Trim() : "";
        if (!DoChargingShipper().IsMatch(shipper))
            lines.RemoveAll(l => DoFeeDesc().IsMatch(l.Desc ?? "")
                && !(shipperCode.Length > 0 && string.Equals((l.VendorCode ?? "").Trim(), shipperCode, StringComparison.OrdinalIgnoreCase)));

        // The FORM's EXCISE FEE is one figure but two taxes: excise plus the interior ("มหาดไทย")
        // tax, which Thai law sets at 10% of the excise. When the read returns it as a single row,
        // split it so each tax is its own line (98,656.00 + 9,865.60 = 108,521.60). If the read
        // already produced an interior-tax row it did the split itself — splitting again would
        // halve the excise a second time, so this only runs when there is no such row.
        // Overtime on a customs receipt ("ค่าทำการล่วงเวลา") is a service charge the form already
        // carries as OT CHARGE (CUSTOMS + CARRIER) under Local — not a duty. As a DUTY row it landed
        // on the Tax tab and was counted a second time (AP, 2026-11-18, PO 2130000164).
        lines.RemoveAll(l => string.Equals((l.ExtCode ?? "").Trim(), "DUTY", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(l.Desc ?? "", @"ล่วงเวลา|over\s*time|\bOT\b",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase));

        var alreadySplit = lines.Any(l => InteriorTaxDesc().IsMatch(l.Desc ?? ""));
        for (var i = alreadySplit ? -1 : lines.Count - 1; i >= 0; i--)
        {
            var l = lines[i];
            if (IsWht(l) || string.Equals(l.ExtCode, "VAT", StringComparison.OrdinalIgnoreCase)) continue;
            if (!ExciseDesc().IsMatch(l.Desc ?? "") || InteriorTaxDesc().IsMatch(l.Desc ?? "")) continue;
            if (l.Amount <= 0) continue;
            var excise = Math.Round(l.Amount / 1.1, 2);
            var interior = Math.Round(l.Amount - excise, 2);
            if (interior <= 0) continue;
            // Both halves are duties, not things we bought, so they carry extCode "DUTY" — the same
            // tag the customs-receipt rows get. That is what puts them in the Tax tab (named, with
            // tax code VX) instead of leaving them in the DETAIL item list, and what keeps them out
            // of subTotal. Before this they inherited the FORM row's cost tag and sat among the
            // items waiting for a material that does not exist.
            l.ExtCode = "DUTY";
            l.Desc = "Excise Tax";
            l.Amount = excise;
            l.Price = excise;
            lines.Insert(i + 1, new LineItem
            {
                ExtCode = "DUTY", Desc = "Interior Tax", Qty = 1, Uom = l.Uom,
                Price = interior, Amount = interior, VendorCode = l.VendorCode,
            });
        }

        // Withholding tax is ours only for the vendor we pay directly (the document's own vendor).
        // In a shipping bundle the agent's sub-vendor invoices carry WHT the agent already withheld
        // and remitted, so those rows must not be posted again here.
        var vendorWords = VendorWords(h.TryGetValue("vendorName", out var vn) ? vn?.ToString() ?? "" : "");
        if (vendorWords.Count > 0
            && lines.Any(l => IsWht(l) && vendorWords.Any(w => l.Desc.Contains(w, StringComparison.OrdinalIgnoreCase))))
        {
            lines.RemoveAll(l => IsWht(l) && !vendorWords.Any(w => l.Desc.Contains(w, StringComparison.OrdinalIgnoreCase)));
        }

        var whtRows = lines.Where(IsWht).ToList();
        if (whtRows.Count > 0) h["whtAmount"] = Math.Round(whtRows.Sum(l => l.Amount), 2);

        // Same for VAT: a bundle's VAT is spread over several invoices, so the header total is the
        // sum of the per-invoice "VAT" rows, not whichever single page the model happened to read.
        // Per Finance: consular-fee VAT is never ours to claim, so it is dropped here as well as in
        // the prompt. Customs import VAT is different — it IS claimable input tax and belongs to the
        // Customs Department's own MIRO document, so it stays (tagged with that vendor's code).
        lines.RemoveAll(l => string.Equals(l.ExtCode, "VAT", StringComparison.OrdinalIgnoreCase)
                             && GovernmentVatDesc().IsMatch(l.Desc ?? ""));

        var vatRows = lines.Where(l => string.Equals(l.ExtCode, "VAT", StringComparison.OrdinalIgnoreCase)).ToList();
        if (vatRows.Count > 0) h["vatAmount"] = Math.Round(vatRows.Sum(l => l.Amount), 2);

        // Several FORMs (one per PO) list the same cost rows, and Finance wants one line per cost:
        // merge rows with the same description and vendor by adding the amounts. Tax rows stay per
        // invoice — they are reported individually.
        // Liability documents only: on a Sales Order (customer PO) the same product can appear on
        // several rows on purpose (different delivery dates, quantities or prices), and merging
        // them collapsed those rows into one with Qty 1 (3 Nov 2026).
        for (var i = 0; module != "SO" && i < lines.Count; i++)
        {
            var l = lines[i];
            if (l.ExtCode is "WHT" or "VAT" or "DUTY") continue;
            for (var j = lines.Count - 1; j > i; j--)
            {
                var other = lines[j];
                if (other.ExtCode is "WHT" or "VAT" or "DUTY") continue;
                if (!string.Equals(other.Desc?.Trim(), l.Desc?.Trim(), StringComparison.OrdinalIgnoreCase)) continue;
                if (!string.Equals(other.VendorCode?.Trim(), l.VendorCode?.Trim(), StringComparison.OrdinalIgnoreCase)) continue;
                l.Amount = Math.Round(l.Amount + other.Amount, 2);
                l.Price = l.Amount;
                l.Qty = 1;
                lines.RemoveAt(j);
            }
        }

        // A bundle that carries customs charges: the cost total is the FORM's rows only, while duty
        // and VAT ride in the Tax tab — so the header is rebuilt to match what the screen shows
        // (subTotal = costs, totalAmount = costs + duty + VAT = what this vendor is actually paid).
        var dutyRows = lines.Where(l => string.Equals(l.ExtCode, "DUTY", StringComparison.OrdinalIgnoreCase)).ToList();
        if (dutyRows.Count > 0)
        {
            var costs = lines.Where(l => l.ExtCode is not ("WHT" or "VAT" or "DUTY")).Sum(l => l.Amount);
            var duty = dutyRows.Sum(l => l.Amount);
            var vat = vatRows.Sum(l => l.Amount);
            h["subTotal"] = Math.Round(costs, 2);
            h["totalAmount"] = Math.Round(costs + duty + vat, 2);
        }

        var text = rawTextForRecord.Length > 20000 ? rawTextForRecord[..20000] : rawTextForRecord;
        return new ParsedDocument { Header = h, Lines = lines, Confidence = confidence, Provider = provider, RawText = text };
    }

    /// <summary>Whether a name read off an invoice belongs to the document's own vendor. Matched on
    /// the vendor's distinctive words (legal-form words dropped), the same test the withholding
    /// rows use — "PROMPT" matches "PROMPT FREIGHT CO., LTD." however the page prints it.</summary>
    public static bool IsSameVendor(string? nameOrText, string? vendorName)
    {
        var words = DistinctiveVendorWords(vendorName ?? "");
        var text = (nameOrText ?? "").Trim();
        if (words.Count == 0 || text.Length == 0) return false;
        return words.Any(w => text.Contains(w, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Whether this vendor name has anything distinctive to match on at all. A caller
    /// that drops rows on a failed match has to check this first, or a vendor named only with
    /// common words would have every row dropped rather than none.</summary>
    public static bool HasDistinctiveWords(string? vendorName) =>
        DistinctiveVendorWords(vendorName ?? "").Count > 0;

    // Words that appear in half the freight industry's names: matching on one of them would make
    // any two shipping companies the same party. "The" is the dangerous one — it is inside
    // "Northern", "Together", and any number of other words a name might contain.
    private static readonly HashSet<string> GenericNameWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "the", "and", "for", "thai", "thailand", "group", "holding", "holdings", "international",
        "trading", "service", "services", "transport", "transportation", "logistics", "freight",
        "express", "shipping", "forwarding", "department", "authority", "office",
    };

    private static List<string> DistinctiveVendorWords(string vendorName) =>
        VendorWords(vendorName).Where(w => w.Length >= 4 && !GenericNameWords.Contains(w)).ToList();

    // Shipping agents that bill us the DO fee, and the form row that carries it.
    [GeneratedRegex(@"prompt|cheetah|พรอมท์|พร้อมท์|ชีต้าร์|ชีตาร์|ธีตาร์", RegexOptions.IgnoreCase)]
    private static partial Regex DoChargingShipper();

    [GeneratedRegex(@"^\s*(do|d/o)\b", RegexOptions.IgnoreCase)]
    private static partial Regex DoFeeDesc();

    [GeneratedRegex(@"excise|สรรพสามิต", RegexOptions.IgnoreCase)]
    private static partial Regex ExciseDesc();

    [GeneratedRegex(@"มหาดไทย|interior", RegexOptions.IgnoreCase)]
    private static partial Regex InteriorTaxDesc();

    private static bool IsWht(LineItem l) => string.Equals(l.ExtCode, "WHT", StringComparison.OrdinalIgnoreCase);

    // Distinctive words of a vendor name, used to tell "this WHT is from our own vendor's invoice"
    // from a sub-vendor's. Legal-form words are dropped because every Thai company name has them.
    private static List<string> VendorWords(string vendorName)
    {
        if (string.IsNullOrWhiteSpace(vendorName)) return [];
        var cleaned = LegalForm().Replace(vendorName, " ");
        return cleaned.Split([' ', '\t', '.', ',', '(', ')', '-'], StringSplitOptions.RemoveEmptyEntries)
                      .Where(w => w.Length >= 3)
                      .ToList();
    }

    [GeneratedRegex(@"บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน|หจก\.?|บจก\.?|company|limited|public|co\.|ltd\.?|corp\.?|inc\.?",
        RegexOptions.IgnoreCase)]
    private static partial Regex LegalForm();

    // Issuers whose VAT stays out of the invoice: consulates (consular fees carry no claimable VAT).
    [GeneratedRegex(@"กงสุล|consul", RegexOptions.IgnoreCase)]
    private static partial Regex GovernmentVatDesc();

    // The input-VAT report goes to SAP in English, so a government agency that prints its name
    // only in Thai is mapped to its official English name. Companies keep whatever the document
    // shows (their registered name, usually already English on the tax invoice) — only these
    // agencies are translated, because they are the ones that never print an English name.
    private static readonly (string Thai, string English)[] AgencyNames =
    [
        ("กรมศุลกากร", "The Customs Department"),
        ("กรมสรรพสามิต", "The Excise Department"),
        ("กรมสรรพากร", "The Revenue Department"),
        ("กรมการค้าต่างประเทศ", "Department of Foreign Trade"),
        ("กรมปศุสัตว์", "Department of Livestock Development"),
        ("กรมวิชาการเกษตร", "Department of Agriculture"),
        ("กรมโรงงานอุตสาหกรรม", "Department of Industrial Works"),
        ("สำนักงานคณะกรรมการอาหารและยา", "Food and Drug Administration"),
        ("การท่าเรือแห่งประเทศไทย", "Port Authority of Thailand"),
        ("การนิคมอุตสาหกรรมแห่งประเทศไทย", "Industrial Estate Authority of Thailand"),
        ("สถานกงสุล", "Consulate"),
        ("สถานเอกอัครราชทูต", "Embassy"),
    ];

    /// <summary>True when the text holds any Thai letter -- names going to SAP (item text, the
    /// input tax report) must be English only (AP, 2026-11-11).</summary>
    public static bool HasThai(string? value) => (value ?? "").Any(ch => ch >= '\u0E00' && ch <= '\u0E7F');

    /// <summary>An issuer name in English: a Thai agency name becomes its official English name;
    /// anything else is returned as it is (a remaining Thai name is caught by HasThai).</summary>
    public static string EnglishIssuerName(string? value) => NormIssuerName(value ?? "");

    private static string NormIssuerName(string value)
    {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return "";
        foreach (var (thai, english) in AgencyNames)
            if (v.Contains(thai, StringComparison.Ordinal)) return english;
        return v;
    }

    // Tax IDs of the agencies above, confirmed off their own receipts. A government receipt prints
    // the number in small type and the read does not always find it — and a missing number is far
    // better than an invented one, so rather than let the model fill the gap it is filled here from
    // a confirmed list. Only ever used when the read came back empty; a number that WAS read always
    // wins. Add an entry only after checking it on the paper receipt.
    private static readonly Dictionary<string, string> AgencyTaxIds = new(StringComparer.OrdinalIgnoreCase)
    {
        // Read off the agency's own line on the receipt and confirmed by Finance. A government
        // number starts 099…; a 010… number on a customs receipt is the PAYER's (ours) — that
        // mistake is how this list started, so check the name above the number before adding one.
        ["The Customs Department"] = "0994000163011",   // 0 9940 00163 01 1
    };

    private static string ResolveIssuerTaxId(string readValue, string issuerName)
    {
        var v = (readValue ?? "").Trim();
        if (v.Length > 0) return v;
        return AgencyTaxIds.TryGetValue((issuerName ?? "").Trim(), out var known) ? known : "";
    }

    // Tax IDs are printed with dashes and spaces ("0-1055-43000-12-3"); the input-VAT file wants
    // the 13 digits only.
    [GeneratedRegex(@"\D")]
    private static partial Regex DigitsOnly();

    // Branch is FOUR digits, head office = 0000 — per Finance, and not negotiable: a five-digit
    // branch is rejected. Accepts "HEAD OFFICE", "สำนักงานใหญ่", "00000", "1" and so on, and a
    // five-digit value read off a document is trimmed to its last four rather than passed through.
    private static string NormBranch(string value)
    {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return HeadOfficeBranch;
        if (v.Contains("สำนักงานใหญ่") || v.Contains("head", StringComparison.OrdinalIgnoreCase)) return HeadOfficeBranch;
        var digits = DigitsOnly().Replace(v, "");
        if (digits.Length == 0) return HeadOfficeBranch;
        return digits.Length >= 4 ? digits[^4..] : digits.PadLeft(4, '0');
    }

    public const string HeadOfficeBranch = "0000";

    // Only the two values the UI and the input-VAT report understand; anything else is dropped.
    private static string NormTaxKind(string value) => value.Trim().ToUpperInvariant() switch
    {
        "INPUT" => "INPUT",
        "DEFERRED" => "DEFERRED",
        _ => "",
    };

    private static string GetStr(JsonElement obj, string prop) =>
        obj.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    private static double GetNum(JsonElement obj, string prop)
    {
        if (!obj.TryGetProperty(prop, out var v)) return 0;
        return v.ValueKind switch
        {
            JsonValueKind.Number => v.GetDouble(),
            JsonValueKind.String => TextHelpers.F(v.GetString()),
            _ => 0,
        };
    }
    private static object? JsonElementToObject(JsonElement v) => v.ValueKind switch
    {
        JsonValueKind.String => v.GetString(),
        JsonValueKind.Number => v.TryGetInt64(out var l) ? l : v.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        // Nested arrays and objects used to collapse to null, so header.poLines — the goods the
        // purchase order covers — never survived the parse.
        JsonValueKind.Array => v.EnumerateArray().Select(JsonElementToObject).ToList(),
        JsonValueKind.Object => v.EnumerateObject().ToDictionary(p => p.Name, p => JsonElementToObject(p.Value)),
        _ => null,
    };
}
