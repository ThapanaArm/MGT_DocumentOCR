/*
    OCR AP cost and token handoff | SQL Server / SSMS
    Run the full batch in the selected OCR database. Change USE for MGT.
    This report reads application data and writes only session temp tables.
    Prerequisites: ocr.Document, ocr.JobLog, ocr.vGeminiRequestCost; OPENJSON.
    Dates are inclusive. Request dates are Bangkok dates from the view.
    JobLog.StartedAt and Document.CreatedAt use SQL Server local wall time.
    Default assumes that wall time is Bangkok. Change @JobTimeZone if needed.
*/
USE [GLC_Document_OCR];
-- USE [MGT_Document_OCR];
SET NOCOUNT ON;

DECLARE @DateFrom date = '20261119', @DateTo date = '20261127';
DECLARE @DocId int = NULL, @IncludeII bit = 0;
DECLARE @EnvironmentName nvarchar(120) = NULL;
DECLARE @JobTimeZone sysname = N'SE Asia Standard Time';
-- Optional dated SAP rates only. JSON shape: [{"RateDate":"YYYY-MM-DD","ThbPerUsd":<rate>}]
DECLARE @SapRatesJson nvarchar(max) = N'[]';

IF @DateFrom IS NULL OR @DateTo IS NULL OR @DateFrom > @DateTo
    THROW 50001, 'Enter a valid date range.', 1;
IF OBJECT_ID(N'ocr.vGeminiRequestCost', N'V') IS NULL
    THROW 50002, 'Review repository migration sql/49_gemini_usage.sql for this database.', 1;

DROP TABLE IF EXISTS #ApCostRates, #ApCostJobs, #ApCostRequests, #ApCostJobChoice, #ApCostPages, #ApCostLedger;

CREATE TABLE #ApCostRates (
    RateDate date PRIMARY KEY,
    ThbPerUsd decimal(12,6) NOT NULL CHECK (ThbPerUsd > 0)
);
INSERT #ApCostRates (RateDate, ThbPerUsd)
SELECT RateDate, ThbPerUsd
FROM OPENJSON(@SapRatesJson)
WITH (RateDate date '$.RateDate', ThbPerUsd decimal(12,6) '$.ThbPerUsd');

-- Snapshot reporting input and retain the complete request history of affected jobs
-- so a request crossing midnight cannot cause a second charge for the same job.
SELECT r.RequestId, r.JobId, r.DocId, r.Module, r.FileName, r.EnvironmentName,
       r.Operation, r.Attempt, r.Outcome, r.Model, r.StartedUtc,
       r.ThaiUsageDate AS UsageDate, r.PageNumbers, r.InputTokens, r.OutputTokens,
       r.ThinkingTokens, r.CachedInputTokens, r.TotalTokens,
       r.CostUsd_Stored, r.CostUsd_Recalc,
       COALESCE(r.CostUsd_Recalc, r.CostUsd_Stored) AS RequestUsd
INTO #ApCostRequests
FROM ocr.vGeminiRequestCost AS r
WHERE (r.Module = 'AP' OR (@IncludeII = 1 AND r.Module = 'II'))
  AND r.Operation LIKE 'ocr.%'
  AND (@DocId IS NULL OR r.DocId = @DocId)
  AND (@EnvironmentName IS NULL OR r.EnvironmentName = @EnvironmentName)
  AND r.ThaiUsageDate BETWEEN @DateFrom AND @DateTo;

SELECT j.JobId, j.DocId, j.Module, j.Provider, j.Status, j.FileName,
       tz.UsageDate, j.TokensIn, j.TokensOut, j.CostCurrency,
       CASE WHEN j.CostCurrency = 'USD' THEN j.Cost END AS JobUsd
INTO #ApCostJobs
FROM ocr.JobLog AS j
CROSS APPLY (VALUES (CONVERT(date, j.StartedAt AT TIME ZONE @JobTimeZone
                                              AT TIME ZONE 'SE Asia Standard Time'))) AS tz(UsageDate)
WHERE j.JobType = 'OCR'
  AND (j.Module = 'AP' OR (@IncludeII = 1 AND j.Module = 'II'))
  AND (@DocId IS NULL OR j.DocId = @DocId)
  AND (tz.UsageDate BETWEEN @DateFrom AND @DateTo
       OR EXISTS (SELECT 1 FROM #ApCostRequests AS r WHERE r.JobId = j.JobId));

SELECT j.*,
       c.LoggedRequests, c.PricedRequests,
       CONVERT(bit, CASE
           WHEN @EnvironmentName IS NULL AND j.JobUsd IS NOT NULL
            AND (c.LoggedRequests = 0 OR c.PricedRequests < c.LoggedRequests)
           THEN 1 ELSE 0 END) AS UseJobLogUsd
INTO #ApCostJobChoice
FROM #ApCostJobs AS j
CROSS APPLY (
    SELECT COUNT_BIG(*) AS LoggedRequests,
           COUNT_BIG(COALESCE(r.CostUsd_Recalc, r.CostUsd_Stored)) AS PricedRequests
    FROM ocr.vGeminiRequestCost AS r
    WHERE r.JobId = j.JobId
      AND r.Operation LIKE 'ocr.%'
      AND (r.Module = 'AP' OR (@IncludeII = 1 AND r.Module = 'II'))
      AND (@EnvironmentName IS NULL OR r.EnvironmentName = @EnvironmentName)
) AS c;

SELECT r.RequestId, r.UsageDate, r.DocId, r.Module, p.PageNumber,
       CONVERT(decimal(22,6), r.TotalTokens)
           / NULLIF(p.PagesInRequest, 0) AS EstimatedTokens,
       r.RequestUsd / NULLIF(p.PagesInRequest, 0) AS EstimatedRequestUsd,
       (r.RequestUsd / NULLIF(p.PagesInRequest, 0)) * fx.ThbPerUsd AS EstimatedRequestThb
INTO #ApCostPages
FROM #ApCostRequests AS r
LEFT JOIN #ApCostRates AS fx ON fx.RateDate = r.UsageDate
CROSS APPLY (
    SELECT x.PageNumber, COUNT_BIG(*) OVER () AS PagesInRequest
    FROM (
        SELECT DISTINCT TRY_CONVERT(int, j.value) AS PageNumber
        FROM OPENJSON(r.PageNumbers) AS j
        WHERE TRY_CONVERT(int, j.value) > 0
    ) AS x
) AS p;

-- Add request cost or whole-job cost once. Preserve a missing value as NULL.
SELECT s.UsageDate, s.Module, s.DocId, s.JobId, s.CostSource, s.Usd,
       fx.ThbPerUsd,
       CONVERT(decimal(24,12), s.Usd * fx.ThbPerUsd) AS Thb
INTO #ApCostLedger
FROM (
    SELECT r.UsageDate, r.Module, r.DocId, r.JobId, 'REQUEST' AS CostSource,
           r.RequestUsd AS Usd
    FROM #ApCostRequests AS r
    LEFT JOIN #ApCostJobChoice AS j ON j.JobId = r.JobId
    WHERE COALESCE(j.UseJobLogUsd, 0) = 0

    UNION ALL

    SELECT j.UsageDate, j.Module, j.DocId, j.JobId, 'JOB_LOG', j.JobUsd
    FROM #ApCostJobChoice AS j
    WHERE j.UseJobLogUsd = 1 AND j.UsageDate BETWEEN @DateFrom AND @DateTo
) AS s
LEFT JOIN #ApCostRates AS fx ON fx.RateDate = s.UsageDate;

-- 1. Daily report, one row for each selected calendar day.
;WITH Dates AS (
    SELECT @DateFrom AS UsageDate
    UNION ALL
    SELECT DATEADD(day, 1, UsageDate) FROM Dates WHERE UsageDate < @DateTo
),
Docs AS (
    SELECT tz.UsageDate, COUNT_BIG(*) AS DocumentsCreated
    FROM ocr.Document AS d
    CROSS APPLY (VALUES (CONVERT(date, d.CreatedAt AT TIME ZONE @JobTimeZone
                                                  AT TIME ZONE 'SE Asia Standard Time'))) AS tz(UsageDate)
    WHERE (d.Module = 'AP' OR (@IncludeII = 1 AND d.Module = 'II'))
      AND (@DocId IS NULL OR d.DocId = @DocId)
      AND tz.UsageDate BETWEEN @DateFrom AND @DateTo
    GROUP BY tz.UsageDate
),
Jobs AS (
    SELECT UsageDate, COUNT_BIG(*) AS OcrJobs,
           COUNT_BIG(CASE WHEN LoggedRequests = 0 THEN 1 END) AS JobsWithoutRequestLog,
           COUNT_BIG(CASE WHEN LoggedRequests = 0 AND JobUsd IS NULL THEN 1 END)
               AS JobsWithoutRequestLogOrUsd,
           COUNT_BIG(CASE WHEN UseJobLogUsd = 1 THEN 1 END) AS JobsUsingJobLogUsd
    FROM #ApCostJobChoice
    GROUP BY UsageDate
),
Requests AS (
    SELECT r.UsageDate, COUNT_BIG(*) AS GeminiRequests,
           COUNT(DISTINCT r.DocId) AS DocumentsInRequestLog,
           SUM(r.TotalTokens) AS TokensFromRequestLog,
           COUNT_BIG(*) - COUNT_BIG(r.TotalTokens) AS RequestsMissingTokens,
           COUNT_BIG(*) - COUNT_BIG(p.RequestId) AS RequestsWithoutPageNumbers
    FROM #ApCostRequests AS r
    LEFT JOIN (
        SELECT DISTINCT RequestId FROM #ApCostPages
    ) AS p ON p.RequestId = r.RequestId
    GROUP BY r.UsageDate
),
Pages AS (
    SELECT UsageDate, COUNT_BIG(*) AS KnownPageReads
    FROM #ApCostPages
    GROUP BY UsageDate
),
Costs AS (
    SELECT UsageDate,
           SUM(CASE WHEN CostSource = 'REQUEST' THEN Usd END) AS UsdFromRequests,
           SUM(CASE WHEN CostSource = 'JOB_LOG' THEN Usd END) AS UsdFromJobLog,
           SUM(Usd) AS TotalKnownUsd,
           SUM(Thb) AS TotalKnownThb,
           COUNT_BIG(*) - COUNT_BIG(Usd) AS LedgerRowsMissingUsd,
           COUNT_BIG(Usd) - COUNT_BIG(Thb) AS PricedRowsMissingSapRate
    FROM #ApCostLedger
    GROUP BY UsageDate
)
SELECT d.UsageDate, DB_NAME() AS DatabaseName,
       CASE WHEN @EnvironmentName IS NULL THEN COALESCE(dc.DocumentsCreated, 0) END
           AS DocumentsCreated,
       CASE WHEN @EnvironmentName IS NULL THEN COALESCE(j.OcrJobs, 0) END AS OcrJobs,
       COALESCE(r.DocumentsInRequestLog, 0) AS DocumentsInRequestLog,
       COALESCE(r.GeminiRequests, 0) AS GeminiRequests,
       r.TokensFromRequestLog, p.KnownPageReads,
       COALESCE(r.RequestsMissingTokens, 0) AS RequestsMissingTokens,
       COALESCE(r.RequestsWithoutPageNumbers, 0) AS RequestsWithoutPageNumbers,
       CASE WHEN @EnvironmentName IS NULL THEN COALESCE(j.JobsWithoutRequestLog, 0) END
           AS JobsWithoutRequestLog,
       CASE WHEN @EnvironmentName IS NULL THEN COALESCE(j.JobsWithoutRequestLogOrUsd, 0) END
           AS JobsWithoutRequestLogOrUsd,
       CASE WHEN @EnvironmentName IS NULL THEN COALESCE(j.JobsUsingJobLogUsd, 0) END
           AS JobsUsingJobLogUsd,
       c.UsdFromRequests, c.UsdFromJobLog, c.TotalKnownUsd, c.TotalKnownThb,
       COALESCE(c.LedgerRowsMissingUsd, 0) AS LedgerRowsMissingUsd,
       COALESCE(c.PricedRowsMissingSapRate, 0) AS PricedRowsMissingSapRate
FROM Dates AS d
LEFT JOIN Docs AS dc ON dc.UsageDate = d.UsageDate
LEFT JOIN Jobs AS j ON j.UsageDate = d.UsageDate
LEFT JOIN Requests AS r ON r.UsageDate = d.UsageDate
LEFT JOIN Pages AS p ON p.UsageDate = d.UsageDate
LEFT JOIN Costs AS c ON c.UsageDate = d.UsageDate
ORDER BY d.UsageDate
OPTION (MAXRECURSION 0);

-- 2. Per request evidence, pricing comparison, retry and page route.
SELECT r.*, r.CostUsd_Recalc - r.CostUsd_Stored AS CostUsdDiff,
       COALESCE(j.UseJobLogUsd, 0) AS ReplacedByJobLogForTotal
FROM #ApCostRequests AS r
LEFT JOIN #ApCostJobChoice AS j ON j.JobId = r.JobId
ORDER BY r.DocId, r.StartedUtc, r.RequestId;

-- 3. Per file/document for the selected reporting interval.
;WITH RequestFiles AS (
    SELECT Module, DocId, COUNT_BIG(*) AS GeminiRequests,
           SUM(TotalTokens) AS TokensFromRequestLog,
           COUNT_BIG(*) - COUNT_BIG(TotalTokens) AS RequestsMissingTokens
    FROM #ApCostRequests
    WHERE DocId IS NOT NULL
    GROUP BY Module, DocId
),
CostFiles AS (
    SELECT Module, DocId, SUM(Usd) AS KnownUsd, SUM(Thb) AS KnownThb,
           COUNT_BIG(*) - COUNT_BIG(Usd) AS LedgerRowsMissingUsd,
           COUNT_BIG(Usd) - COUNT_BIG(Thb) AS PricedRowsMissingSapRate
    FROM #ApCostLedger
    WHERE DocId IS NOT NULL
    GROUP BY Module, DocId
),
FileKeys AS (
    SELECT Module, DocId FROM RequestFiles
    UNION
    SELECT Module, DocId FROM CostFiles
    UNION
    SELECT Module, DocId FROM #ApCostJobChoice
    WHERE @EnvironmentName IS NULL AND DocId IS NOT NULL AND UsageDate BETWEEN @DateFrom AND @DateTo
)
SELECT k.Module, k.DocId, d.FileName, d.SalesOrg,
       COALESCE(r.GeminiRequests, 0) AS GeminiRequests,
       r.TokensFromRequestLog, r.RequestsMissingTokens,
       c.KnownUsd, c.KnownThb, c.LedgerRowsMissingUsd, c.PricedRowsMissingSapRate
FROM FileKeys AS k
LEFT JOIN ocr.Document AS d ON d.DocId = k.DocId
LEFT JOIN RequestFiles AS r ON r.Module = k.Module AND r.DocId = k.DocId
LEFT JOIN CostFiles AS c ON c.Module = k.Module AND c.DocId = k.DocId
ORDER BY k.Module, k.DocId;

-- 4. Per page. Multi-page request amounts are estimated by equal allocation.
SELECT Module, DocId, PageNumber, COUNT_BIG(*) AS TimesSent,
       SUM(EstimatedTokens) AS EstimatedTotalTokens,
       SUM(EstimatedRequestUsd) AS EstimatedRequestUsd,
       AVG(EstimatedRequestUsd) AS EstimatedAvgUsdPerRead,
       MIN(EstimatedRequestUsd) AS EstimatedMinUsdPerRead,
       MAX(EstimatedRequestUsd) AS EstimatedMaxUsdPerRead,
       SUM(EstimatedRequestThb) AS EstimatedRequestThb,
       COUNT_BIG(*) - COUNT_BIG(EstimatedRequestUsd) AS ReadsMissingUsd
FROM #ApCostPages
WHERE DocId IS NOT NULL
GROUP BY Module, DocId, PageNumber
ORDER BY Module, DocId, PageNumber;

-- 5. Coverage gaps and fallback evidence by job. Legacy token counts remain separate.
SELECT UsageDate, Module, JobId, DocId, FileName, Provider, Status,
       TokensIn, TokensOut, CostCurrency, JobUsd, LoggedRequests,
       PricedRequests, UseJobLogUsd
FROM #ApCostJobChoice
WHERE @EnvironmentName IS NULL AND UsageDate BETWEEN @DateFrom AND @DateTo
  AND (LoggedRequests = 0 OR LoggedRequests <> PricedRequests)
ORDER BY UsageDate, JobId;

-- 6. Spot check for databases/environments with requests outside AP.
SELECT ThaiUsageDate, EnvironmentName, Module, Operation, COUNT_BIG(*) AS Requests
FROM ocr.vGeminiRequestCost
WHERE ThaiUsageDate BETWEEN @DateFrom AND @DateTo
  AND (@DocId IS NULL OR DocId = @DocId)
  AND (@EnvironmentName IS NULL OR EnvironmentName = @EnvironmentName)
GROUP BY ThaiUsageDate, EnvironmentName, Module, Operation
ORDER BY ThaiUsageDate, EnvironmentName, Module, Operation;

-- 7. Period summary. File statistics use known amounts for each DocId.
-- Token metrics only use priced requests with positive, known token counts.
;WITH Files AS (
    SELECT Module, DocId, SUM(Usd) AS KnownUsd, SUM(Thb) AS KnownThb
    FROM #ApCostLedger
    WHERE DocId IS NOT NULL
    GROUP BY Module, DocId
),
FileStats AS (
    SELECT Module, COUNT_BIG(KnownUsd) AS FilesWithKnownUsd,
           COUNT_BIG(KnownThb) AS FilesWithKnownThb,
           AVG(KnownUsd) AS AvgKnownUsdPerFile,
           MIN(KnownUsd) AS MinKnownUsdPerFile,
           MAX(KnownUsd) AS MaxKnownUsdPerFile,
           AVG(KnownThb) AS AvgKnownThbPerFile,
           MIN(KnownThb) AS MinKnownThbPerFile,
           MAX(KnownThb) AS MaxKnownThbPerFile
    FROM Files
    GROUP BY Module
),
CostStats AS (
    SELECT Module, SUM(Usd) AS TotalKnownUsd, SUM(Thb) AS TotalKnownThb
    FROM #ApCostLedger
    GROUP BY Module
),
TokenStats AS (
    SELECT r.Module,
           CONVERT(decimal(27,12), SUM(r.RequestUsd))
               / NULLIF(SUM(r.TotalTokens), 0) AS UsdPerToken,
           CONVERT(decimal(27,12), SUM(r.RequestUsd * fx.ThbPerUsd))
               / NULLIF(SUM(CASE WHEN fx.ThbPerUsd IS NOT NULL THEN r.TotalTokens END), 0)
               AS ThbPerToken
    FROM #ApCostRequests AS r
    LEFT JOIN #ApCostRates AS fx ON fx.RateDate = r.UsageDate
    LEFT JOIN #ApCostJobChoice AS j ON j.JobId = r.JobId
    WHERE r.RequestUsd IS NOT NULL AND r.TotalTokens > 0 AND COALESCE(j.UseJobLogUsd, 0) = 0
    GROUP BY r.Module
)
SELECT c.Module, c.TotalKnownUsd, c.TotalKnownThb,
       f.FilesWithKnownUsd, f.FilesWithKnownThb,
       f.AvgKnownUsdPerFile, f.MinKnownUsdPerFile, f.MaxKnownUsdPerFile,
       f.AvgKnownThbPerFile, f.MinKnownThbPerFile, f.MaxKnownThbPerFile,
       t.UsdPerToken, t.ThbPerToken
FROM CostStats AS c
LEFT JOIN FileStats AS f ON f.Module = c.Module
LEFT JOIN TokenStats AS t ON t.Module = c.Module
ORDER BY c.Module;

DROP TABLE #ApCostRates, #ApCostJobs, #ApCostRequests, #ApCostJobChoice, #ApCostPages, #ApCostLedger;
