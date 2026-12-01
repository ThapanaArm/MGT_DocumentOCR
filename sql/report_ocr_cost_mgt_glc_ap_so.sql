-- Run in SSMS against DEV. Requires ocr.vGeminiRequestCost (sql/49_gemini_usage.sql).
-- Set @Company to 'MGT' or 'GLC' when the databases are on separate instances.
-- Dates are inclusive, in Thailand time. Set them to the same date for a daily report.
DECLARE @DateFrom date = CONVERT(date, DATEADD(hour, 7, SYSUTCDATETIME()));
DECLARE @DateTo date = @DateFrom;
DECLARE @Company varchar(3) = 'ALL';
-- Set the logged EnvironmentName when DEV and PRD share an OCR database.
DECLARE @EnvironmentName nvarchar(120) = NULL;

-- Paste daily USD -> THB rates from SAP in this shape:
-- [{"RateDate":"YYYY-MM-DD","ThbPerUsd":<THB for 1 USD>}]
-- Leave [] to run the USD report before SAP rates are available.
DECLARE @SapRatesJson nvarchar(max) = N'[]';

IF @DateFrom IS NULL OR @DateTo IS NULL OR @DateFrom > @DateTo
    THROW 50001, 'Enter a valid report date range.', 1;
IF @Company IS NULL OR @Company NOT IN ('ALL', 'MGT', 'GLC')
    THROW 50002, 'Company must be ALL, MGT or GLC.', 1;

DROP TABLE IF EXISTS #OcrCostSapRates, #OcrCostRequests;

CREATE TABLE #OcrCostSapRates (
    RateDate date NOT NULL PRIMARY KEY,
    ThbPerUsd decimal(12,6) NOT NULL CHECK (ThbPerUsd > 0)
);
INSERT #OcrCostSapRates (RateDate, ThbPerUsd)
SELECT RateDate, ThbPerUsd
FROM OPENJSON(@SapRatesJson)
WITH (RateDate date '$.RateDate', ThbPerUsd decimal(12,6) '$.ThbPerUsd');

CREATE TABLE #OcrCostRequests (
    Company varchar(3) NOT NULL,
    Module varchar(2) NOT NULL,
    DocId int NULL,
    TotalTokens bigint NULL,
    CostUsd decimal(22,12) NULL,
    CostThb decimal(24,12) NULL
);

DECLARE @Targets table (
    Company varchar(3) PRIMARY KEY,
    DatabaseName sysname NOT NULL,
    ReportStatus varchar(32) NOT NULL
);
INSERT @Targets (Company, DatabaseName, ReportStatus)
VALUES ('MGT', N'MGT_Document_OCR', 'READY'),
       ('GLC', N'GLC_Document_OCR', 'READY');

DELETE FROM @Targets WHERE @Company <> 'ALL' AND Company <> @Company;

UPDATE @Targets
SET ReportStatus = CASE
    WHEN ISNULL(HAS_DBACCESS(DatabaseName), 0) = 0 THEN 'DATABASE_UNAVAILABLE'
    WHEN OBJECT_ID(QUOTENAME(DatabaseName) + N'.ocr.vGeminiRequestCost', 'V') IS NULL
        THEN 'COST_VIEW_UNAVAILABLE'
    ELSE 'READY'
END;

DECLARE @ReadSql nvarchar(max) = N'
INSERT #OcrCostRequests (Company, Module, DocId, TotalTokens, CostUsd, CostThb)
SELECT @Company, CASE WHEN r.Module = ''SO'' THEN ''SO'' ELSE ''AP'' END,
       r.DocId, r.TotalTokens, cost.Usd,
       CONVERT(decimal(24,12), cost.Usd * sap.ThbPerUsd)
FROM {Database}.ocr.vGeminiRequestCost AS r
LEFT JOIN #OcrCostSapRates AS sap ON sap.RateDate = r.ThaiUsageDate
CROSS APPLY (VALUES (COALESCE(r.CostUsd_Recalc, r.CostUsd_Stored))) AS cost(Usd)
WHERE r.ThaiUsageDate BETWEEN @DateFrom AND @DateTo
  AND (@EnvironmentName IS NULL OR r.EnvironmentName = @EnvironmentName)
  AND r.Module IN (''AP'', ''II'', ''SO'')
  AND r.Operation LIKE ''ocr.%'';';

DECLARE @Sql nvarchar(max);
DECLARE @Parameters nvarchar(200) =
    N'@Company varchar(3), @DateFrom date, @DateTo date, @EnvironmentName nvarchar(120)';

IF EXISTS (SELECT 1 FROM @Targets WHERE Company = 'MGT' AND ReportStatus = 'READY')
BEGIN
    SET @Sql = REPLACE(@ReadSql, N'{Database}', QUOTENAME(N'MGT_Document_OCR'));
    EXEC sys.sp_executesql @Sql, @Parameters, 'MGT', @DateFrom, @DateTo, @EnvironmentName;
END;

IF EXISTS (SELECT 1 FROM @Targets WHERE Company = 'GLC' AND ReportStatus = 'READY')
BEGIN
    SET @Sql = REPLACE(@ReadSql, N'{Database}', QUOTENAME(N'GLC_Document_OCR'));
    EXEC sys.sp_executesql @Sql, @Parameters, 'GLC', @DateFrom, @DateTo, @EnvironmentName;
END;

;WITH RequestTotals AS (
    SELECT Company, Module,
           COUNT_BIG(*) AS OcrRequests,
           COUNT_BIG(*) - COUNT_BIG(DocId) AS RequestsWithoutDocId,
           COUNT_BIG(*) - COUNT_BIG(CostUsd) AS RequestsMissingUsd,
           COUNT_BIG(CostUsd) - COUNT_BIG(CostThb) AS PricedRequestsMissingSapRate,
           SUM(CostUsd) AS KnownTotalUSD,
           SUM(CostThb) AS KnownTotalTHB,
           AVG(CostUsd) AS AverageUSDPerRequest,
           AVG(CostThb) AS AverageTHBPerRequest,
           CONVERT(decimal(22,12),
               CONVERT(decimal(27,12), SUM(CASE WHEN TotalTokens > 0 THEN CostUsd END))
               / NULLIF(SUM(CASE WHEN CostUsd IS NOT NULL AND TotalTokens > 0 THEN TotalTokens END), 0)
           ) AS AverageUSDPerToken,
           CONVERT(decimal(24,12),
               CONVERT(decimal(27,12), SUM(CASE WHEN TotalTokens > 0 THEN CostThb END))
               / NULLIF(SUM(CASE WHEN CostThb IS NOT NULL AND TotalTokens > 0 THEN TotalTokens END), 0)
           ) AS AverageTHBPerToken
    FROM #OcrCostRequests
    GROUP BY Company, Module
),
DocumentTotals AS (
    SELECT Company, Module, DocId,
           CASE WHEN COUNT_BIG(*) = COUNT_BIG(CostUsd) THEN SUM(CostUsd) END AS DocumentUSD,
           CASE WHEN COUNT_BIG(*) = COUNT_BIG(CostThb) THEN SUM(CostThb) END AS DocumentTHB
    FROM #OcrCostRequests
    WHERE DocId IS NOT NULL
    GROUP BY Company, Module, DocId
),
DocumentAverages AS (
    SELECT Company, Module,
           COUNT_BIG(*) AS Documents,
           COUNT_BIG(DocumentUSD) AS DocumentsInUSDAverage,
           COUNT_BIG(DocumentTHB) AS DocumentsInTHBAverage,
           AVG(DocumentUSD) AS AveragePerUSD,
           AVG(DocumentTHB) AS AveragePerTHB
    FROM DocumentTotals
    GROUP BY Company, Module
)
SELECT t.Company, m.Module, t.ReportStatus, @DateFrom AS DateFrom, @DateTo AS DateTo,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(d.Documents, 0) END AS Documents,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(r.OcrRequests, 0) END AS OcrRequests,
       r.KnownTotalUSD, r.KnownTotalTHB,
       d.AveragePerUSD, d.AveragePerTHB,
       r.AverageUSDPerRequest, r.AverageTHBPerRequest,
       r.AverageUSDPerToken, r.AverageTHBPerToken,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(d.DocumentsInUSDAverage, 0) END AS DocumentsInUSDAverage,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(d.DocumentsInTHBAverage, 0) END AS DocumentsInTHBAverage,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(r.RequestsWithoutDocId, 0) END AS RequestsWithoutDocId,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(r.RequestsMissingUsd, 0) END AS RequestsMissingUsd,
       CASE WHEN t.ReportStatus = 'READY' THEN COALESCE(r.PricedRequestsMissingSapRate, 0) END AS PricedRequestsMissingSapRate
FROM @Targets AS t
CROSS JOIN (VALUES ('AP'), ('SO')) AS m(Module)
LEFT JOIN RequestTotals AS r ON r.Company = t.Company AND r.Module = m.Module
LEFT JOIN DocumentAverages AS d ON d.Company = t.Company AND d.Module = m.Module
ORDER BY CASE t.Company WHEN 'MGT' THEN 1 ELSE 2 END, m.Module;

DROP TABLE #OcrCostSapRates, #OcrCostRequests;
