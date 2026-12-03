import { Fragment, useEffect, useRef, useState } from 'react';
import { num } from '../../utils/format';
import { formatDate } from '../common/DateInput';
import type { DocHeader, DocModel, MapEntry, MapField, MapResult } from '../../api/documents';
import type { MastersData } from '../../api/masters';
import {
  searchSapBusinessPartner,
  findSapPartnerFunctions,
  type SapBusinessPartner,
  type SapPartnerFunctionLink,
  searchSapMaterials,
  getSapLastPrice,
  getSapCustomerMaterials,
  type SapCustomerMaterial,
  getSapCustomerPaymentTerms,
  getSapCustomerSalesAreas,
  type SapMaterial,
  type SapLastPrice,
  type SapCustomerPaymentTerms,
  type SapCustomerSalesArea,
  type SapSalesEmployee,
  type SapSalesEmployeeSuggestion,
} from '../../api/sap';
import {
  searchZohoAccount,
  getZohoAccountFull,
  getZohoAccountShipTosByCode,
  getZohoAccountShipTos,
  getZohoAccountSoldToByCode,
  getZohoAccountFullByCode,
  getZohoAccountSoldTo,
  getZohoDealsByAccountCode,
  getZohoDealById,
  searchZohoDeals,
  NEW_DEAL_ID,
  getZohoWebLinks,
  getZohoQuoteByNo,
  searchZohoMaterials,
  getZohoLastPrices,
  type ZohoLastPrice,
  getZohoDealDetail,
  type ZohoDealDetail,
  type ZohoMaterialHit,
  docQuoteRefs,
  type ZohoAccount,
  type ZohoShipToInfo,
  type ZohoDeal,
  type ZohoDealItem,
  type ZohoFullField,
} from '../../api/zoho';
import type { CompareField } from '../../api/compare';
import CompareModal, { type CompareCandidateItem } from './CompareModal';
import Modal, { ModalHeader } from '../Modal';
import MaterialSearchSelect, { type MaterialSearchOption } from './MaterialSearchSelect';
import { useMeta } from '../../state/MetaContext';

/* Ports mappingCards()/cmpCard()/sideList()/statusChip()/uomCell(). */

function SideList({ items, side, system = 'SAP' }: { items?: MapField[]; side: 'doc' | 'sap'; system?: string }) {
  if (!items || !items.length)
    return (
      <div className="hint" style={{ padding: '6px 0' }}>
        {side === 'sap' ? `No data found in ${system} yet` : '—'}
      </div>
    );
  return (
    <table className="cmp">
      <tbody>
        {items.map((f, i) => (
          <tr key={i}>
            <th>{f.label}</th>
            <td>
              {f.value || <span className="hint">—</span>}
              {f.match === true && (
                <span className="badge b-ok" style={{ padding: '1px 7px', marginLeft: 4 }}>
                  <i className="fa-solid fa-check" />
                </span>
              )}
              {f.match === false && (
                <span className="badge b-warn" style={{ padding: '1px 7px', marginLeft: 4 }}>
                  <i className="fa-solid fa-not-equal" />
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatusChip({ st }: { st: string }) {
  if (st === 'ok') return <span className="badge b-ok"><i className="fa-solid fa-check" /> Auto-matched</span>;
  // GLC ship-to optional: the person explicitly chose a "no ship-to" fallback (use sold-to / omit) —
  // a neutral chip, never the green "Auto-matched", so "matched" only ever shows a real match.
  if (st === 'skip') return <span className="badge b-idle"><i className="fa-solid fa-check" /> Confirmed</span>;
  if (st === 'manual') return <span className="badge b-warn"><i className="fa-solid fa-pen" /> Manually selected</span>;
  if (st === 'convert') return <span className="badge b-ok"><i className="fa-solid fa-right-left" /> Unit converted</span>;
  if (st === 'fail') return <span className="badge b-fail"><i className="fa-solid fa-xmark" /> Not found</span>;
  if (st === 'unitfail') return <span className="badge b-fail"><i className="fa-solid fa-xmark" /> No unit conversion rule</span>;
  return <span className="badge b-idle">Pending Mapping</span>;
}

/* MGT: the matched Material's fields with Zoho wording (the mapping builds them with SAP labels), no
   SAP-only Plant / base unit, and the unit calculation spelled out on the quantity row. */
function zohoItemFields(r: MapEntry, line: DocModel['lines'][number]): MapField[] {
  const rename: Record<string, string> = {
    'SAP Code (Material)': 'Zoho Material Code',
    'Material Code (internal)': 'Material Code (internal)',
    'Quantity to SAP': 'Quantity to Zoho',
  };
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return (r.sap || [])
    .filter((f) => !['Plant', 'Base Unit in SAP'].includes(f.label))
    .map((f) => {
      if (f.label !== 'Quantity to SAP') return { ...f, label: rename[f.label] ?? f.label };
      const u = r.uom;
      const qty = num(line.qty);
      const factor = Number(u?.factor);
      const docUom = String(line.uom || '').trim();
      let calc = '';
      if (u?.sapUom && qty > 0 && factor > 0 && factor !== 1) {
        const per = 1 / factor;
        calc = Math.abs(per - Math.round(per)) < 1e-6
          ? `1 ${u.sapUom} = ${fmt(Math.round(per))} ${docUom}`
          : `1 ${docUom} = ${fmt(factor)} ${u.sapUom}`;
      }
      return { ...f, label: 'Quantity to Zoho', value: calc ? `${f.value} (${calc})` : f.value };
    });
}

/* Zoho Material Name (Materials module Product_Name) per Material Code, shared by every card on the
   page: one lookup per code. null = not found in Zoho. */
const zohoNameCache = new Map<string, Promise<string | null>>();
function zohoMaterialName(code: string): Promise<string | null> {
  const key = code.trim().toUpperCase();
  let p = zohoNameCache.get(key);
  if (!p) {
    p = searchZohoMaterials(code.trim(), 10)
      .then((r) => r.materials.find((m) => (m.code || '').trim().toUpperCase() === key)?.name?.trim() || null)
      .catch(() => { zohoNameCache.delete(key); return null; });
    zohoNameCache.set(key, p);
  }
  return p;
}

/* MGT "Data from Zoho CRM" column (12 Nov 2026): the Description row shows the Material Name from
   Zoho -- not the CustomerMaterial text, which is another customer's own wording for the item. The
   name comes from the selected Deal's items when the code is there, else from Zoho Materials. */
function ZohoItemSideList({ r, line, dealItems }: { r: MapEntry; line: DocModel['lines'][number]; dealItems?: ZohoDealItem[] }) {
  const code = String(r.code || '').trim();
  const fromDeal = (dealItems || [])
    .find((it) => (it.materialCode || '').trim().toUpperCase() === code.toUpperCase())?.materialName?.trim() || '';
  const [zohoName, setZohoName] = useState<{ code: string; name: string | null } | null>(null);
  useEffect(() => {
    if (!code || fromDeal) return;
    let cancelled = false;
    void zohoMaterialName(code).then((name) => { if (!cancelled) setZohoName({ code, name }); });
    return () => { cancelled = true; };
  }, [code, fromDeal]);
  const name = fromDeal || (zohoName?.code === code ? zohoName.name : undefined);
  const items = zohoItemFields(r, line).map((f) => f.label !== 'Description' ? f : {
    label: 'Material Name',
    value: name === undefined ? 'Reading from Zoho…' : name || '—',
    match: null,
  });
  return <SideList items={items} side="sap" system="Zoho CRM" />;
}

/* "1 DR = 160 KG · Material Group" -- the second line of a Zoho option in the Material dropdown. */
function zohoOptionHint(it: { unit?: string | null; conversionRatio?: number | null; subUnit?: string | null; materialGroup?: string | null }) {
  const r = Number(it.conversionRatio);
  const unit = it.unit ? (r > 0 && it.subUnit ? `1 ${it.unit} = ${r.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${it.subUnit}` : `Unit ${it.unit}`) : '';
  return [unit, it.materialGroup || ''].filter(Boolean).join(' · ') || undefined;
}

const zohoHitAsItem = (m: ZohoMaterialHit): ZohoDealItem => ({
  materialId: m.id, materialCode: m.code, materialName: m.name, materialDescription: m.description, materialGroup: m.materialGroup,
  unit: m.unit, conversionRatio: m.conversionRatio, subUnit: m.subUnit,
});

function CmpCard({
  no,
  title,
  r,
  picker,
  sapSlot,
  sapExtra,
  sourceLabel,
  codeLabel = 'SAP',
  children,
}: {
  /** Name of the system the matched code belongs to, on the header badge ("SAP" / "Zoho"). */
  codeLabel?: string;
  no: string | number;
  title: string;
  r: MapEntry;
  picker?: React.ReactNode;
  /** Replaces the default "Data from SAP" list — used by the Customer card to show a live SAP
   *  (or, for an MGT-opened Sales Order, Zoho CRM) search instead of the static
   *  "No data found in SAP yet" placeholder. */
  sapSlot?: React.ReactNode;
  /** Shown under the right-hand column's content (e.g. other customer codes as suggestions). */
  sapExtra?: React.ReactNode;
  /** Label for the right-hand column when it isn't SAP — e.g. "Data from Zoho CRM" for an
   *  MGT-opened Sales Order's Customer card. Defaults to "Data from SAP". */
  sourceLabel?: string;
  children?: React.ReactNode;
}) {
  const st = r.status || 'idle';
  return (
    <div className={'cmp-card ' + (st === 'fail' ? 'bad' : '')}>
      <div className="cmp-head">
        <span className="cmp-no">{no}</span>
        <b>{title}</b>
        <StatusChip st={st} />
        {r.sapCode && (
          <span className="badge b-ok" title={`Matched ${codeLabel} code — sent to ${codeLabel} only after you submit`}>
            {codeLabel}: {r.sapCode}
          </span>
        )}
        <span className="hint">{r.method || ''}</span>
        <div className="sp" />
        {picker}
      </div>
      <div className="cmp-body">
        <div className="cmp-col">
          <div className="cmp-label"><i className="fa-solid fa-file-lines" /> Data from Document</div>
          <SideList items={r.doc} side="doc" />
        </div>
        <div className="cmp-arrow">→</div>
        <div className="cmp-col sap">
          <div className="cmp-label"><i className="fa-solid fa-building-columns" /> {sourceLabel ?? 'Data from SAP'}</div>
          {sapSlot ?? <SideList items={r.sap} side="sap" system={codeLabel === 'Zoho' ? 'Zoho CRM' : codeLabel} />}
          {sapExtra}
        </div>
      </div>
      {children}
    </div>
  );
}

/** Handed up to DocumentPage when a live Customer search finds more than one candidate — instead
 *  of a separate popup, the ambiguity gets resolved by chatting about it right in the document's
 *  existing "Chat to Fix Data" box (see DocumentPage's pendingMatch/matchChatLog). `onSelect`
 *  already knows which underlying onUse handler (SAP or Zoho) to call, so the caller (whoever
 *  renders the chat) doesn't need to know which system this candidate came from. */
export interface CustomerMatchCandidate {
  id: string;
  label: string;
  fields: CompareField[];
}
export interface CustomerMatchProposal {
  docFields: CompareField[];
  candidates: CustomerMatchCandidate[];
  /** Loads the full record for one candidate on demand (Zoho only, for now) — DocumentPage calls
   *  this for every candidate as soon as it proposes the match, so richer data is ready by the
   *  time the person actually replies. */
  fetchFull?: (id: string) => Promise<CompareField[]>;
  onSelect: (id: string) => void;
}

/* Live SAP search shown directly in the Customer card's "Data from SAP" column when local
   matching fails — this is the point of entry users actually look at first, so results land
   here instead of being hidden inside the "Add New Customer" modal. One click ("Use & Save")
   creates the local Customer master row from the SAP record and applies it as the match; when
   there's more than one candidate, onProposeMatch also raises it as a question in the chat box
   below so the person can resolve it conversationally instead. */
function SapCustomerPanel({
  customerName,
  taxId,
  address,
  companyCode,
  disabled,
  onUse,
  onProposeMatch,
  onClearMatch,
  partyLabel = 'Customer',
}: {
  customerName?: string;
  taxId?: string;
  /** The document's own Sold-to/billing address (doc.header.customerAddress) — the address
   *  printed next to the customer's own name, distinct from any separate Ship-to delivery
   *  address. Included as a disambiguation hint when two candidates otherwise look identical
   *  (e.g. same name/tax ID, different branch). */
  address?: string;
  companyCode: string;
  disabled?: boolean;
  onUse: (bp: SapBusinessPartner) => void;
  onProposeMatch?: (proposal: CustomerMatchProposal) => void;
  onClearMatch?: () => void;
  /** What this party is called on screen. A supplier is a Business Partner in S/4HANA exactly
   *  like a customer, so the Vendor card reuses this panel with partyLabel="Vendor". */
  partyLabel?: string;
}) {
  const [results, setResults] = useState<SapBusinessPartner[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const docName = (customerName || '').trim();
  const tax = (taxId || '').trim();

  // The first lookup uses the name read from the document. If it is not useful, the person can
  // enter a different term and explicitly search again.
  const [manualQuery, setManualQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState<string | null>(null);
  useEffect(() => { setManualQuery(''); setAppliedQuery(null); }, [docName]);
  const name = appliedQuery ?? docName;

  useEffect(() => {
    if (!name && !tax) {
      setResults([]);
      setSearched(false);
      onClearMatch?.();
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    // A manual search term is sent as both name and code, so it matches a SAP customer code too
    // (the backend cascades Tax ID -> code -> name). The document's own Tax ID is only used for the
    // first auto-lookup, not once the person has typed their own term.
    searchSapBusinessPartner({
      name,
      code: appliedQuery ?? undefined,
      taxId: appliedQuery ? undefined : tax,
      party: partyLabel === 'Vendor' ? 'vendor' : undefined,
    })
      .then((r) => {
        if (cancelled) return;
        // Defensive: an unexpected response shape (e.g. an HTML page from a stale/mismatched
        // backend build instead of real JSON) must not crash this panel — surface it as a
        // search error instead of calling setResults(undefined) and blowing up on the next
        // .length check.
        if (!Array.isArray(r?.results)) {
          setResults([]);
          setError('Unexpected response from the server (is the backend up to date?)');
          return;
        }
        setResults(r.results);
        if (r.results.length > 1) {
          onProposeMatch?.({
            docFields: [
              { label: `${partyLabel} Name`, value: name },
              { label: 'Tax ID', value: tax },
              { label: `${partyLabel} Address (from document)`, value: address },
            ],
            candidates: r.results.map((bp) => ({
              id: bp.businessPartnerId,
              label: bp.businessPartnerId,
              fields: [
                { label: 'Name', value: bp.businessPartnerFullName || bp.businessPartnerName },
                { label: 'Tax ID', value: bp.taxId },
                { label: 'Blocked', value: bp.businessPartnerIsBlocked ? 'Yes' : 'No' },
                { label: 'House Number', value: bp.addressHouseNumber },
                { label: 'Street', value: bp.addressStreet },
                { label: 'Street 2', value: bp.addressStreet2 },
                { label: 'Street 3', value: bp.addressStreet3 },
                { label: 'Street 4', value: bp.addressStreet4 },
                { label: 'Street 5', value: bp.addressStreet5 },
                { label: 'District', value: bp.addressDistrict },
                { label: 'City', value: bp.addressCity },
                { label: 'Difference City', value: bp.addressDifferenceCity },
                { label: 'Post Code', value: bp.addressPostalCode },
                { label: 'Country / Reg', value: bp.addressCountry },
              ],
            })),
            onSelect: (id) => {
              const bp = r.results.find((x) => x.businessPartnerId === id);
              if (bp) onUse(bp);
            },
          });
        } else {
          onClearMatch?.();
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setResults([]);
          setError(e?.message || 'SAP search failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setSearched(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, tax, companyCode]);

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;
  const { ocrProviders } = useMeta();
  const [aiOpen, setAiOpen] = useState(false);

  const runManualSearch = () => {
    const query = manualQuery.trim();
    if (query) setAppliedQuery(query);
  };
  const renderManualSearchBox = () => (
    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <input type="search" className="txt" style={{ minWidth: 240 }} value={manualQuery}
        onChange={(e) => setManualQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') runManualSearch(); }}
        placeholder={`${partyLabel} name or code`}
        aria-label={`${partyLabel} search term`} />
      <button className="btn sm" onClick={runManualSearch} disabled={!manualQuery.trim() || loading}>
        <i className="fa-solid fa-magnifying-glass" /> Search
      </button>
    </div>
  );

  if (!name && !tax)
    return <div className="hint" style={{ padding: '6px 0' }}><div>Enter a search term to look up the {partyLabel.toLowerCase()} in SAP</div>{renderManualSearchBox()}</div>;
  if (loading) return hint('Searching SAP…');
  if (error)
    return <div className="hint" style={{ padding: '6px 0' }}><div>SAP search is temporarily unavailable.</div>{renderManualSearchBox()}</div>;
  if (searched && results.length === 0)
    return (
      <div className="hint" style={{ padding: '6px 0' }}>
        <div>No match found in SAP — use "+ Add New {partyLabel}" to enter it manually</div>
        {renderManualSearchBox()}
      </div>
    );

  // Blocked partners last; for vendors, ones not extended to our Company Code after usable ones.
  const sorted = [...results].sort(
    (a, b) =>
      Number(!!a.businessPartnerIsBlocked) - Number(!!b.businessPartnerIsBlocked) ||
      Number(a.inCompanyCode === false) - Number(b.inCompanyCode === false),
  );
  const aiCandidates: CompareCandidateItem<SapBusinessPartner>[] = results.map((bp) => ({
    id: bp.businessPartnerId,
    label: bp.businessPartnerId,
    fields: [
      { label: 'Name', value: bp.businessPartnerFullName || bp.businessPartnerName },
      { label: 'Tax ID', value: bp.taxId },
      { label: 'Blocked', value: bp.businessPartnerIsBlocked ? 'Yes' : 'No' },
      { label: 'House Number', value: bp.addressHouseNumber },
      { label: 'Street', value: bp.addressStreet },
      { label: 'Street 2', value: bp.addressStreet2 },
      { label: 'Street 3', value: bp.addressStreet3 },
      { label: 'Street 4', value: bp.addressStreet4 },
      { label: 'Street 5', value: bp.addressStreet5 },
      { label: 'District', value: bp.addressDistrict },
      { label: 'City', value: bp.addressCity },
      { label: 'Difference City', value: bp.addressDifferenceCity },
      { label: 'Post Code', value: bp.addressPostalCode },
      { label: 'Country / Reg', value: bp.addressCountry },
    ],
    raw: bp,
  }));

  return (
    <>
      {results.length > 1 && (
        <div className="hint" style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>Found {results.length} matches in SAP — ask AI, ask in the chat box below, or pick one directly:</span>
          <button className="btn sm" onClick={() => setAiOpen(true)}>
            <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
          </button>
        </div>
      )}
      <table className="cmp">
        <tbody>
          {sorted.map((bp) => (
            <tr key={bp.businessPartnerId}>
              <td>
                <b>{bp.businessPartnerId}</b> — {bp.businessPartnerFullName || bp.businessPartnerName}
                {bp.businessPartnerIsBlocked && (
                  <span className="badge b-fail" style={{ marginLeft: 4 }}>Blocked</span>
                )}
                {bp.inCompanyCode === false && (
                  <span className="badge b-fail" style={{ marginLeft: 4 }}
                    title="This supplier exists in SAP but is not extended to your company's company code — posting a supplier invoice to it will fail (F5/104). Extend it in Manage Business Partner Master Data first.">
                    Not extended to company code
                  </span>
                )}
                {/* Always shown when SAP has one on file — even if the document itself had no Tax ID
                    to search with, this is what SAP says the customer's Tax ID actually is. */}
                {bp.taxId && <div className="hint">Tax ID: {bp.taxId}</div>}
                <SapAddressFieldRows bp={bp} />
              </td>
              <td>
                <button className="btn sm primary" disabled={disabled} onClick={() => onUse(bp)}>
                  Use &amp; Save
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint" style={{ padding: '6px 0' }}>
        <div>Not the right one? Try another search term</div>
        {renderManualSearchBox()}
      </div>
      <CompareModal<SapBusinessPartner>
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Suggested Match — Customer (SAP)"
        docFields={[
          { label: 'Customer Name', value: name },
          { label: 'Tax ID', value: tax },
          { label: 'Customer Address (from document)', value: address },
        ]}
        candidates={aiCandidates}
        providers={ocrProviders || []}
        onUse={(bp) => {
          onUse(bp);
          setAiOpen(false);
        }}
      />
    </>
  );
}

/* How well a SAP material description matches the document's line description — used to sort the
   SAP candidates "closest first" (per user), the same idea as the Customer panel showing the best
   match at the top. Token overlap (order-independent) plus a strong bonus when the document text
   appears as a whole substring. Works on Latin and Thai text; returns 0 when either side is empty
   (e.g. a Thai document line against English SAP descriptions), which just leaves SAP's own order
   untouched. */
function materialMatchScore(query: string, description: string): number {
  const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9฀-๿]+/gi, ' ').trim();
  const q = norm(query);
  const d = norm(description);
  if (!q || !d) return 0;
  const qTokens = q.split(/\s+/).filter(Boolean);
  const dTokens = new Set(d.split(/\s+/).filter(Boolean));
  let overlap = 0;
  for (const t of qTokens) if (dTokens.has(t)) overlap += 1;
  let score = overlap / Math.max(qTokens.length, 1);
  if (d.includes(q)) score += 1; // whole document text found inside the description — strongest signal
  return score;
}

/* A first keyword to seed the SAP search from the document's line description. SAP substringof is
   an exact (upper-cased) substring test, so the whole multi-word line rarely matches — the most
   "code-like" token (one containing digits, e.g. a grade/part number) or otherwise the longest
   token is the best single guess. Empty when nothing usable is found, in which case the panel just
   waits for the person to type a keyword. */
function suggestedMaterialKeyword(desc: string): string {
  const tokens = (desc || '').split(/[^A-Za-z0-9฀-๿]+/).filter((t) => t.length >= 3);
  if (tokens.length === 0) return '';
  const codeish = tokens.find((t) => /\d/.test(t));
  return (codeish || [...tokens].sort((a, b) => b.length - a.length)[0] || '').trim();
}

/* Highlights the parts of a SAP / Zoho material name that also appear in the document line (its
   description or the customer's code): any run of 4+ characters in a row, case-insensitive, with at
   least 3 letters/digits in it (so "(1*1" or " KG " alone are not marked). Display only. */
const HL_MIN = 4;
const hlSignificant = (seg: string) => (seg.match(/[A-Za-z0-9\u0E00-\u0E7F]/g) || []).length >= 3;
function Hl({ text, against }: { text?: string | null; against: (string | null | undefined)[] }) {
  const t = String(text ?? '');
  const src = against.map((a) => String(a ?? '').toLocaleLowerCase()).filter((a) => a.trim().length >= HL_MIN).join('\u0000');
  if (!t || !src) return <>{t}</>;
  const low = t.toLocaleLowerCase();
  const out: React.ReactNode[] = [];
  let plain = '';
  let i = 0;
  while (i < t.length) {
    let len = 0;
    while (i + len < t.length && src.includes(low.slice(i, i + len + 1))) len++;
    const seg = t.slice(i, i + len);
    if (len >= HL_MIN && hlSignificant(seg)) {
      if (plain) { out.push(plain); plain = ''; }
      out.push(
        <mark key={i} style={{ background: 'rgba(255, 196, 0, .38)', color: 'inherit', borderRadius: 3, padding: '0 1px' }}>
          {seg}
        </mark>,
      );
      i += len;
    } else {
      plain += t[i];
      i++;
    }
  }
  if (plain) out.push(plain);
  return <>{out}</>;
}

/** A Last Price that SAP / OCR history actually has stands out in red (user request, 15 Oct 2026). */
const LAST_PRICE_STYLE: React.CSSProperties = { color: 'var(--red, #c0392b)', fontWeight: 700 };

/* One "what has this customer bought before" lookup per customer, shared by every Material row of
   the document (and any other document of the same customer opened in this tab). A failed lookup
   is dropped from the cache so the next row can try again. */
// A failed lookup is remembered as an error (shown on the card, not hidden as "no history") but is
// dropped from the cache so the next card / reopen tries again.
type SoldLookup = { items: SapCustomerMaterial[]; error: string | null };
const soldMaterialsCache = new Map<string, Promise<SoldLookup>>();
function loadSoldMaterials(customer: string): Promise<SoldLookup> {
  let p = soldMaterialsCache.get(customer);
  if (!p) {
    p = getSapCustomerMaterials(customer)
      .then((r): SoldLookup => {
        if (!Array.isArray(r?.results)) {
          soldMaterialsCache.delete(customer);
          return { items: [], error: 'Unexpected response from the server (is the backend up to date?)' };
        }
        return { items: r.results, error: null };
      })
      .catch((e): SoldLookup => {
        soldMaterialsCache.delete(customer);
        const msg = String(e?.message || '');
        return {
          items: [],
          error: e?.status === 404 || /404|not found/i.test(msg)
            ? 'The server does not have the sales-history lookup yet — rebuild/restart the backend'
            : 'Could not read the sales history: ' + (msg || 'request failed'),
        };
      });
    soldMaterialsCache.set(customer, p);
  }
  return p;
}

/** history: null while loading (or no customer yet), [] when there is none. */
function useSoldMaterials(customer?: string): { history: SapCustomerMaterial[] | null; error: string | null } {
  const [state, setState] = useState<{ history: SapCustomerMaterial[] | null; error: string | null }>({ history: null, error: null });
  useEffect(() => {
    const cust = (customer || '').trim();
    setState({ history: null, error: null });
    if (!cust) return;
    let cancelled = false;
    loadSoldMaterials(cust).then((r) => { if (!cancelled) setState({ history: r.items, error: r.error }); });
    return () => { cancelled = true; };
  }, [customer]);
  return state;
}

interface RankedSold { h: SapCustomerMaterial; score: number }

/* Closest to this document line first (SAP text and the customer's own wording on earlier orders
   both count; the customer's code on the line matching the SAP code counts most), then most
   recently sold. */
function rankSoldMaterials(items: SapCustomerMaterial[], docDesc: string, docCode?: string): RankedSold[] {
  const code = (docCode || '').trim().toUpperCase();
  return items
    .map((h, idx) => {
      let score = Math.max(
        materialMatchScore(docDesc, h.materialDescription),
        materialMatchScore(docDesc, h.docDescription || ''),
      );
      if (code && h.materialCode.toUpperCase() === code) score += 2;
      return { h, score, idx };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map(({ h, score }) => ({ h, score }));
}

function SoldMaterialsList({
  ranked,
  disabled,
  onUse,
  limit = 5,
  docDesc,
  docCode,
}: {
  ranked: RankedSold[];
  disabled?: boolean;
  onUse: (m: SapMaterial) => void;
  limit?: number;
  /** The document line's own text / code -- matching parts of each name are highlighted. */
  docDesc?: string;
  docCode?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const matched = ranked.filter((x) => x.score > 0).length;
  const visible = showAll ? ranked : ranked.slice(0, limit);
  return (
    <div style={{ marginBottom: 8 }}>
      <div className="hint" style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>
          <i className="fa-solid fa-clock-rotate-left" /> <b>Previously sold to this customer</b> —{' '}
          {matched > 0 ? `${matched} of ${ranked.length} look like this line` : `${ranked.length} items, none look like this line`}{' '}
          (last 12 months)
        </span>
        {ranked.length > limit && (
          <button className="btn sm" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show fewer' : `Show all (${ranked.length})`}
          </button>
        )}
      </div>
      <table className="cmp">
        <tbody>
          {visible.map(({ h }) => (
            <tr key={'sold-' + h.materialCode}>
              <td>
                <b><Hl text={h.materialCode} against={[docCode]} /></b> —{' '}
                {h.materialDescription ? <Hl text={h.materialDescription} against={[docDesc, docCode]} /> : '—'}
                {h.docDescription && h.docDescription !== h.materialDescription && (
                  <div className="hint">On the customer's earlier order: <Hl text={h.docDescription} against={[docDesc, docCode]} /></div>
                )}
                <div className="hint" style={{ marginTop: 3 }}>
                  <i className="fa-solid fa-tag" /> Last Price:{' '}
                  {h.lastPrice != null
                    ? <span style={LAST_PRICE_STYLE}>{`${h.lastPrice.toLocaleString()} / ${h.unit || 'unit'}`}</span>
                    : '—'}
                  {h.lastDate ? ` (${h.lastDate})` : ''} · {h.sources.join(' + ')}
                </div>
              </td>
              <td>
                <button
                  className="btn sm primary"
                  disabled={disabled}
                  onClick={() => onUse({ materialCode: h.materialCode, materialDescription: h.materialDescription })}
                >
                  Use &amp; Save
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* Shown in a not-yet-mapped Material row's "Data from SAP" column before anyone opens Search SAP:
   what this customer has bought before, closest to the line first. Falls back to the card's usual
   content when there is no customer or no history. */
function SoldMaterialsSuggestions({
  customer,
  docDescription,
  docCode,
  disabled,
  onUse,
  fallback,
}: {
  customer?: string;
  docDescription?: string;
  docCode?: string;
  disabled?: boolean;
  onUse: (m: SapMaterial) => void;
  fallback: React.ReactNode;
}) {
  const { history, error } = useSoldMaterials(customer);
  if (!(customer || '').trim())
    return <>{fallback}<div className="hint" style={{ padding: '2px 0 6px' }}>Match the customer first to see what they bought before.</div></>;
  if (history === null)
    return <div className="hint" style={{ padding: '6px 0' }}>Checking what this customer bought before…</div>;
  if (error)
    return <>{fallback}<div className="hint" style={{ padding: '2px 0 6px' }}><i className="fa-solid fa-triangle-exclamation" /> {error}</div></>;
  if (history.length === 0)
    return <>{fallback}<div className="hint" style={{ padding: '2px 0 6px' }}>No sales to this customer in the last 12 months — use "Search SAP".</div></>;
  return (
    <>
      <SoldMaterialsList ranked={rankSoldMaterials(history, (docDescription || '').trim(), docCode)} disabled={disabled} onUse={onUse}
        docDesc={docDescription} docCode={docCode} />
      <div className="hint" style={{ padding: '2px 0 6px' }}>Not in the list? Use "Search SAP" to look up other materials.</div>
    </>
  );
}

/* SAP material search shown in the Material card's "Data from SAP" column, mirroring
   SapCustomerPanel: it lists the closest-matching SAP materials (sorted most-similar first) with a
   one-click "Use & Save", plus a manual search box to refine the keyword. Picking one hands the
   SAP material up to onUse, which creates the CustomerMaterial mapping row and applies it to the
   line (see DocumentPage.useSapMaterial). Replaces the plain <select>, which couldn't show or
   compare the candidates. */
function SapMaterialPanel({
  docDescription,
  docCode,
  plant,
  customer,
  disabled,
  onUse,
}: {
  docDescription?: string;
  /** The customer's own material code on the document line (line.extCode), shown to the AI as an
   *  extra matching signal alongside the description. */
  docCode?: string;
  plant: string;
  /** The matched customer's SAP code (SoldToParty). When present, each search result shows that
   *  customer's Last Price for that material (fetched live) so the price is visible BEFORE picking
   *  — GLC only; blank/absent = the Last Price column is simply omitted. */
  customer?: string;
  disabled?: boolean;
  onUse: (m: SapMaterial) => void;
}) {
  const [results, setResults] = useState<SapMaterial[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const { ocrProviders } = useMeta();
  const [aiOpen, setAiOpen] = useState(false);
  // Last Price per result material for THIS customer. undefined = not fetched yet, null = looked up
  // but SAP had no prior billing, object = found. Best-effort: a failed lookup just shows nothing.
  const [lastPrices, setLastPrices] = useState<Record<string, SapLastPrice | null>>({});
  // What this customer bought before (one shared lookup per customer, see loadSoldMaterials).
  const { history, error: historyError } = useSoldMaterials(customer);
  const historyByCode = new Map((history || []).map((h) => [h.materialCode.toUpperCase(), h]));

  // Fetch each candidate's Last Price once the SAP results (and the customer) are known, so the
  // price shows in the list before the person picks a row. Materials already in the customer's
  // sales history take their price from there; only the rest cost one call each, in parallel,
  // each best-effort.
  useEffect(() => {
    const cust = (customer || '').trim();
    if (!cust || results.length === 0) { setLastPrices({}); return; }
    if (history === null) return; // wait for the history so its materials are not fetched twice
    const known = new Set(history.map((h) => h.materialCode.toUpperCase()));
    let cancelled = false;
    setLastPrices({});
    Promise.all(results.filter((m) => !known.has(m.materialCode.toUpperCase())).map(async (m) => {
      try {
        const r = await getSapLastPrice(cust, m.materialCode);
        return [m.materialCode, r.price] as const;
      } catch {
        return [m.materialCode, null] as const;
      }
    })).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, SapLastPrice | null> = {};
      for (const [mc, p] of pairs) next[mc] = p;
      setLastPrices(next);
    });
    return () => { cancelled = true; };
  }, [results, customer, history]);

  const lastPriceText = (materialCode: string) => {
    const h = historyByCode.get(materialCode.toUpperCase());
    if (h)
      return h.lastPrice != null
        ? `${h.lastPrice.toLocaleString()} / ${h.unit || 'unit'}${h.lastDate ? ` (${h.lastDate})` : ''}`
        : `sold before${h.lastDate ? ` (${h.lastDate})` : ''}`;
    const lp = lastPrices[materialCode];
    return lp === undefined
      ? 'Loading…'
      : lp
        ? `${lp.pricePerUnit.toLocaleString()} / ${lp.unit || 'unit'}${lp.creationDate ? ` (${lp.creationDate})` : ''}`
        : 'No sales history with this customer';
  };

  const renderLastPrice = (materialCode: string) => {
    if (!customer) return null;
    const hasPrice = historyByCode.get(materialCode.toUpperCase())?.lastPrice != null || !!lastPrices[materialCode];
    return (
      <div className="hint" style={{ marginTop: 3 }}>
        <i className="fa-solid fa-tag" /> Last Price:{' '}
        {hasPrice ? <span style={LAST_PRICE_STYLE}>{lastPriceText(materialCode)}</span> : lastPriceText(materialCode)}
      </div>
    );
  };

  const docDesc = (docDescription || '').trim();
  const seed = suggestedMaterialKeyword(docDesc);

  // First lookup uses the keyword guessed from the document line; the person can then type a
  // different term and search again.
  const [manualQuery, setManualQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState<string | null>(null);
  useEffect(() => { setManualQuery(''); setAppliedQuery(null); }, [docDesc]);
  const query = appliedQuery ?? seed;

  useEffect(() => {
    if (!query || query.length < 2) {
      setResults([]);
      setSearched(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    searchSapMaterials(query, plant)
      .then((r) => {
        if (cancelled) return;
        if (!Array.isArray(r?.results)) {
          setResults([]);
          setError('Unexpected response from the server (is the backend up to date?)');
          return;
        }
        setResults(r.results);
      })
      .catch((e) => {
        if (!cancelled) {
          setResults([]);
          setError(e?.message || 'SAP search failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setSearched(true);
        }
      });
    return () => { cancelled = true; };
  }, [query, plant]);

  const runManualSearch = () => {
    const q = manualQuery.trim();
    if (q) setAppliedQuery(q);
  };
  const renderSearchBox = () => (
    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <input type="search" className="txt" style={{ minWidth: 220 }} value={manualQuery}
        onChange={(e) => setManualQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') runManualSearch(); }}
        placeholder="Search item description…" aria-label="Search item by description" />
      <button className="btn sm" onClick={runManualSearch} disabled={!manualQuery.trim() || loading}>
        <i className="fa-solid fa-magnifying-glass" /> Search
      </button>
    </div>
  );

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;

  // First (automatic) search only: the customer's own sales history comes first, closest to this
  // line on top. Once the person types their own keyword (appliedQuery set) only that keyword's
  // SAP results are shown.
  const autoMode = appliedQuery === null;
  const soldRanked = autoMode && history && history.length > 0 ? rankSoldMaterials(history, docDesc, docCode) : [];
  const soldNode = soldRanked.length > 0
    ? <SoldMaterialsList ranked={soldRanked} disabled={disabled} onUse={onUse} docDesc={docDesc} docCode={docCode} />
    : autoMode && customer && history === null
      ? hint('Checking what this customer bought before…')
      : autoMode && customer && historyError
        ? hint('Sales history: ' + historyError)
        : null;
  const soldCodes = new Set(soldRanked.map((x) => x.h.materialCode.toUpperCase()));
  // In the automatic search, a material already listed under the sales history isn't repeated.
  const keywordResults = autoMode ? results.filter((m) => !soldCodes.has(m.materialCode.toUpperCase())) : results;

  if (!query || query.length < 2)
    return <>{soldNode}<div className="hint" style={{ padding: '6px 0' }}><div>Type a search term to look up Material in SAP</div>{renderSearchBox()}</div></>;
  if (loading) return <>{soldNode}{hint('Searching SAP…')}</>;
  if (error)
    return <>{soldNode}<div className="hint" style={{ padding: '6px 0' }}><div>SAP search is temporarily unavailable.</div>{renderSearchBox()}</div></>;
  if (searched && keywordResults.length === 0)
    return (
      <>
        {soldNode}
        <div className="hint" style={{ padding: '6px 0' }}>
          <div>
            {results.length > 0
              ? `No other match for "${query}" in SAP — try another search term, or use "+ Add New Item"`
              : `Not found in SAP — try another search term, or use "+ Add New Item"`}
          </div>
          {renderSearchBox()}
        </div>
      </>
    );

  // Closest first: rank every candidate against the document's line description.
  const sorted = [...keywordResults]
    .map((m) => ({ m, score: materialMatchScore(docDesc, m.materialDescription) }))
    .sort((a, b) => b.score - a.score);

  const soldCandidates: CompareCandidateItem<SapMaterial>[] = soldRanked.slice(0, 10).map(({ h }) => ({
    id: h.materialCode,
    label: h.materialCode,
    fields: [
      { label: 'Material Code', value: h.materialCode },
      { label: 'Description', value: h.materialDescription },
      { label: 'Last sold to this customer', value: h.lastDate || '—' },
      ...(customer ? [{ label: 'Last Price', value: lastPriceText(h.materialCode) }] : []),
    ],
    raw: { materialCode: h.materialCode, materialDescription: h.materialDescription },
  }));
  const aiCandidates: CompareCandidateItem<SapMaterial>[] = [...soldCandidates, ...sorted.map(({ m }) => ({
    id: m.materialCode,
    label: m.materialCode,
    fields: [
      { label: 'Material Code', value: m.materialCode },
      { label: 'Description', value: m.materialDescription },
      ...(customer ? [{ label: 'Last Price', value: lastPriceText(m.materialCode) }] : []),
    ],
    raw: m,
  }))];

  const visibleResults = sorted.slice(0, 5);

  return (
    <>
      {soldNode}
      <div className="hint" style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>
          {soldRanked.length > 0 ? `Search "${query}": ` : ''}Found {sorted.length} matches in SAP — showing the {Math.min(sorted.length, 5)} closest matches:
        </span>
        {aiCandidates.length > 5 ? (
          <button className="btn sm" onClick={() => setAiOpen(true)}>
            <i className="fa-solid fa-table-list" /> See more &amp; compare ({aiCandidates.length})
          </button>
        ) : aiCandidates.length > 1 && (
          <button className="btn sm" onClick={() => setAiOpen(true)}>
            <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
          </button>
        )}
      </div>
      <table className="cmp">
        <tbody>
          {visibleResults.map(({ m }) => (
            <tr key={m.materialCode}>
              <td>
                <b><Hl text={m.materialCode} against={[docCode]} /></b> — <Hl text={m.materialDescription} against={[docDesc, docCode]} />
                {renderLastPrice(m.materialCode)}
              </td>
              <td>
                <button className="btn sm primary" disabled={disabled} onClick={() => onUse(m)}>
                  Use &amp; Save
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint" style={{ padding: '6px 0' }}>
        <div>Not the right one? Try another search term</div>
        {renderSearchBox()}
      </div>
      <CompareModal<SapMaterial>
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Suggested Match — Item (SAP)"
        docFields={[
          { label: 'Material (from document)', value: docDesc },
          ...(docCode ? [{ label: 'Customer Material Code', value: docCode }] : []),
        ]}
        candidates={aiCandidates}
        providers={ocrProviders || []}
        onUse={(m) => {
          onUse(m);
          setAiOpen(false);
        }}
      />
    </>
  );
}

/* MGT/Zoho counterpart to SapMaterialPanel above. There is no global Zoho material search (per
   ZohoSalesOrderClient), so the candidates are the matched Deal's own Ordered Items — the same
   products the Zoho Sales Order will be built from. Ranked closest-first against the document line,
   picking one saves a CustomerMaterial mapping (customer code/desc -> that item's Material Code) so
   the line — and future documents from this customer — resolve to it. */
function ZohoMaterialPanel({
  dealItems,
  docDescription,
  docCode,
  disabled,
  onUse,
  allowZohoSearch,
  accountCode,
  docQty,
  docUom,
}: {
  /** The matched customer's Zoho Account Code -- for its Last Price per Material. */
  accountCode?: string;
  /** The document line's own quantity and unit -- to show what they become in the Material's Unit. */
  docQty?: unknown;
  docUom?: string;
  dealItems: ZohoDealItem[];
  docDescription?: string;
  docCode?: string;
  disabled?: boolean;
  onUse: (item: ZohoDealItem) => void;
  /** No Deal, or a non-WCD Deal (27 Oct 2026): the line may be any Zoho Material, so a search of
   *  the whole Materials module is offered as well. A WCD Deal only takes its own items. */
  allowZohoSearch?: boolean;
}) {
  // Zoho-style dropdown (5 Nov 2026): type or paste, the Deal's items filter as you type.
  const [query, setQuery] = useState('');
  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;
  // Before any early return (hooks must run in the same order every render).
  const dealLastPrices = useLastPrices(accountCode, (dealItems || []).map((it) => it.materialCode || ''));
  const zohoSearch = allowZohoSearch ? (
    <ZohoMaterialSearch docDescription={docDescription} disabled={disabled} onUse={onUse} open={!dealItems?.length} accountCode={accountCode}
      docQty={docQty} docUom={docUom} />
  ) : null;
  if (!dealItems || dealItems.length === 0)
    return zohoSearch ?? hint('Select a Deal first to load its Ordered Items from Zoho');

  const docDesc = (docDescription || '').trim();
  const code = (docCode || '').trim().toLowerCase();
  const sorted = [...dealItems]
    .map((it) => {
      const codeHit = code.length > 0 && (it.materialCode || '').trim().toLowerCase() === code;
      const score = (codeHit ? 1000 : 0) + Math.max(
        materialMatchScore(docDesc, it.materialDescription || ''),
        materialMatchScore(docDesc, it.materialName || ''));
      return { it, score };
    })
    .sort((a, b) => b.score - a.score);
  // Closest to the document line first; once something is typed / pasted the dropdown re-ranks by
  // words in common (MaterialSearchSelect fuzzy mode).
  const options: MaterialSearchOption[] = sorted
    .filter(({ it }) => (it.materialCode || '').trim())
    .map(({ it }) => ({
      value: (it.materialCode || '').trim(),
      description: it.materialDescription || it.materialName || '',
      label: `${(it.materialCode || '').trim()} — ${it.materialDescription || it.materialName || ''}`,
      searchText: [it.materialName, it.materialDescription].filter(Boolean).join(' '),
      hint: it.materialGroup || undefined,
      source: 'deal' as const,
      data: it,
    }));

  return (
    <>
      <div className="hint" style={{ padding: '6px 0' }}>
        Items from this Deal ({dealItems.length}) — click the box to pick one (closest first), or type / paste
        the code or name to filter:
      </div>
      <MaterialSearchSelect
        options={options}
        value=""
        query={query}
        onQueryChange={setQuery}
        fuzzy
        disabled={disabled}
        emptyLabel="Pick a Deal item, or paste the PO line…"
        searchPlaceholder="Material code or name, or paste the PO line…"
        ariaLabel="Search Material in Deal"
        minWidth={260}
        renderExtra={(o) => {
          const it = o.data as ZohoDealItem;
          return (
            <>
              <ConversionLine unit={it.unit} ratio={it.conversionRatio} subUnit={it.subUnit} docQty={docQty} docUom={docUom} />
              <LastPriceLine price={dealLastPrices[(it.materialCode || '').trim().toUpperCase()]} />
            </>
          );
        }}
        onChange={(_v, o) => { if (o?.data) onUse(o.data as ZohoDealItem); }}
      />
      {dealLastPrices.__error && <div className="hint" style={{ color: 'var(--orange)' }}>Last Price could not be read from Zoho: {dealLastPrices.__error}</div>}
      {zohoSearch}
    </>
  );
}

/* This customer's last price per Material Code (Zoho Last Prices), keyed by upper-cased code. */
function useLastPrices(accountCode: string | undefined, codes: string[]) {
  // Why nothing could be read (shown under the list, so an empty Last Price is never a silent failure).
  const [lastPriceError, setLastPriceError] = useState<string | null>(null);
  const key = [...new Set(codes.map((c) => c.trim()).filter(Boolean))].sort().join(',');
  const [prices, setPrices] = useState<Record<string, ZohoLastPrice>>({});
  useEffect(() => {
    setPrices({});
    setLastPriceError(null);
    if (!accountCode || !key) return;
    let cancelled = false;
    getZohoLastPrices(accountCode, key.split(','))
      .then((r) => {
        if (cancelled) return;
        const map: Record<string, ZohoLastPrice> = {};
        r.prices.forEach((p) => { map[p.materialCode.trim().toUpperCase()] = p; });
        setPrices(map);
      })
      .catch((e) => { if (!cancelled) setLastPriceError(e?.message || 'Zoho CRM lookup failed'); });
    return () => { cancelled = true; };
  }, [accountCode, key]);
  return { ...prices, __error: lastPriceError } as Record<string, ZohoLastPrice> & { __error?: string | null };
}

/* "1 DR = 160 KG", plus what the document's own quantity becomes in the Unit when the document is in
   the sub-unit ("1,600 KG = 10 DR") -- the Sales Order is sent in the Unit. */
function ConversionLine({ unit, ratio, subUnit, docQty, docUom }: {
  unit?: string | null; ratio?: number | null; subUnit?: string | null; docQty?: unknown; docUom?: string;
}) {
  const r = Number(ratio);
  if (!unit) return null;
  const hasRatio = r > 0 && !!subUnit;
  const qty = num(docQty);
  const du = String(docUom || '').trim().toLowerCase();
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  const inUnit = hasRatio && qty > 0 && du === String(subUnit).trim().toLowerCase() ? qty / r : null;
  return (
    <div style={{ fontSize: 12, marginTop: 2 }}>
      <span className="hint">Unit</span>{' '}
      <b>{hasRatio ? `1 ${unit} = ${fmt(r)} ${subUnit}` : unit}</b>
      {inUnit != null && <span className="hint"> · {fmt(qty)} {subUnit} = <b>{fmt(inUnit)} {unit}</b></span>}
    </div>
  );
}

function LastPriceLine({ price }: { price?: ZohoLastPrice }) {
  if (!price) return null;
  return (
    <div style={{ fontSize: 12, marginTop: 2 }} title={price.salesOrderName ? `From ${price.salesOrderName}` : undefined}>
      <span className="hint">Last Price</span>{' '}
      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{price.price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</b>
      {price.updateDate && <span className="hint"> · {formatDate(price.updateDate)}</span>}
    </div>
  );
}

/* Search the whole Zoho Materials module (code or name) for one document line -- shown when the
   document has no Deal, or its Deal is not WCD, so the item doesn't have to be one of the Deal's
   own items. Picking a result saves it as a CustomerMaterial, like picking a Deal item. */
function ZohoMaterialSearch({
  docDescription,
  disabled,
  onUse,
  open,
  accountCode,
  docQty,
  docUom,
}: {
  docDescription?: string;
  disabled?: boolean;
  onUse: (item: ZohoDealItem) => void;
  /** Start opened with a first search (no Deal items to offer instead). */
  open: boolean;
  accountCode?: string;
  docQty?: unknown;
  docUom?: string;
}) {
  // Search on demand (Megachem, 10 Nov 2026): Megachem's codes differ from the customers' codes, so
  // nothing is searched automatically from the PO line -- CS types or pastes a Material Code or Name
  // and presses Search (or Enter). The backend searches Material Code first, then Material Name
  // (ZohoMaterialClient.SearchAsync); Material Description is not searched.
  void docDescription;
  const [shown, setShown] = useState(open);
  const [query, setQuery] = useState('');
  const [searchedFor, setSearchedFor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ZohoMaterialHit[] | null>(null);
  const searchLastPrices = useLastPrices(accountCode, (results || []).map((m) => m.code || ''));
  const runId = useRef(0);

  const runSearch = () => {
    const t = query.replace(/\s+/g, ' ').trim();
    if (t.length < 2 || busy) return;
    const id = ++runId.current;
    setSearchedFor(t);
    setBusy(true);
    setError(null);
    searchZohoMaterials(t)
      .then((r) => { if (runId.current === id) setResults(r.materials.filter((m) => (m.code || '').trim())); })
      .catch((e) => { if (runId.current === id) { setResults(null); setError(e?.message || 'Zoho CRM search failed'); } })
      .finally(() => { if (runId.current === id) setBusy(false); });
  };

  if (!shown)
    return (
      <div style={{ padding: '6px 0' }}>
        <button className="btn sm" onClick={() => setShown(true)}>
          <i className="fa-solid fa-magnifying-glass" /> Search all Zoho Materials
        </button>
      </div>
    );

  const options: MaterialSearchOption[] = (results || []).map((m) => ({
    value: (m.code || '').trim(),
    description: m.description || m.name || '',
    label: `${(m.code || '').trim()} — ${m.description || m.name || ''}`,
    searchText: [m.name, m.description].filter(Boolean).join(' '),
    hint: m.materialGroup || undefined,
    source: 'zoho' as const,
    data: m,
  }));

  return (
    <div style={{ padding: '6px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="hint">
        Search Zoho Materials — type or paste a Material Code or Name, press Search (or Enter), then pick from
        the list (Material Code is searched first, then Material Name):
      </div>
      <MaterialSearchSelect
        options={options}
        value=""
        query={query}
        onQueryChange={setQuery}
        onSearch={runSearch}
        noLocalFilter
        loading={busy}
        disabled={disabled}
        idleText={searchedFor ? `No Material in Zoho matches “${searchedFor}”` : 'Type a Material Code or Name, then press Search'}
        emptyLabel="Material Code or Name…"
        searchPlaceholder="Material Code or Name…"
        ariaLabel="Search Zoho Materials"
        minWidth={260}
        renderExtra={(o) => {
          const m = o.data as ZohoMaterialHit;
          return (
            <>
              <ConversionLine unit={m.unit} ratio={m.conversionRatio} subUnit={m.subUnit} docQty={docQty} docUom={docUom} />
              <LastPriceLine price={searchLastPrices[(m.code || '').trim().toUpperCase()]} />
            </>
          );
        }}
        onChange={(_v, o) => { if (o?.data) onUse(zohoHitAsItem(o.data as ZohoMaterialHit)); }}
      />
      <div className="hint">
        {busy
          ? 'Searching Zoho…'
          : error
          ? `Zoho CRM search failed: ${error}`
          : results
          ? results.length
            ? `${results.length} found for “${searchedFor}” — click the box to pick one`
            : `No Material in Zoho matches “${searchedFor}” — try the code or another word of the name`
          : ''}
      </div>
      {searchLastPrices.__error && <div className="hint" style={{ color: 'var(--orange)' }}>Last Price could not be read from Zoho: {searchLastPrices.__error}</div>}
    </div>
  );
}

/* MGT-side counterpart to SapCustomerPanel above — live search against Zoho CRM's Accounts
   module instead of SAP Business Partner. Field names (Account_Name, Tax_ID, Branch_Name,
   Account_Code) are confirmed against Megachem's Zoho CRM user manual (AO-CRM-UM-2026-003,
   section 5.2.8), not guessed. Branch_Name is shown as a real disambiguator between branches
   sharing one Tax ID — unlike the SAP side, where the equivalent (TH3) turned out unreliable and
   was dropped. */
function ZohoCustomerPanel({
  customerName,
  taxId,
  address,
  disabled,
  onUse,
  onProposeMatch,
  onClearMatch,
  injectedQuery,
}: {
  customerName?: string;
  taxId?: string;
  /** Same rationale as SapCustomerPanel's `address` — the document's own Sold-to/billing
   *  address, used only as an extra disambiguation hint. */
  address?: string;
  disabled?: boolean;
  /** AI-driven "press Search": when nonce changes, run this query as if typed into the box. */
  injectedQuery?: { query: string; nonce: number };
  onUse: (acc: ZohoAccount) => void;
  onProposeMatch?: (proposal: CustomerMatchProposal) => void;
  onClearMatch?: () => void;
}) {
  const [results, setResults] = useState<ZohoAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  // Sold-to address per candidate, fetched lazily once results come in -- undefined = still
  // loading, null = looked up but nothing found. Shown next to each row so the person can
  // eyeball which candidate is right without opening the full chat compare.
  const [addresses, setAddresses] = useState<Record<string, ZohoShipToInfo | null>>({});

  const docName = (customerName || '').trim();
  const tax = (taxId || '').trim();

  const [manualQuery, setManualQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState<string | null>(null);
  useEffect(() => { setManualQuery(''); setAppliedQuery(null); }, [docName]);
  // AI pressed "Search Zoho": apply its query the same way runManualSearch() does.
  useEffect(() => {
    const q = injectedQuery?.query?.trim();
    if (q) { setManualQuery(q); setAppliedQuery(q); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [injectedQuery?.nonce]);
  const name = appliedQuery ?? docName;

  useEffect(() => {
    if (!name && !tax) {
      setResults([]);
      setAddresses({});
      setSearched(false);
      onClearMatch?.();
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAddresses({});
    // Same as the SAP panel: the manual term is also sent as code so it matches Account_Code.
    searchZohoAccount({ name, code: appliedQuery ?? undefined, taxId: appliedQuery ? undefined : tax })
      .then((r) => {
        if (cancelled) return;
        // Same defensive check as SapCustomerPanel above — never trust the response shape blindly.
        if (!Array.isArray(r?.results)) {
          setResults([]);
          setError('Unexpected response from the server (is the backend up to date?)');
          return;
        }
        setResults(r.results);
        r.results.forEach((acc) => {
          getZohoAccountSoldTo(acc.accountId)
            .then((info) => {
              if (!cancelled) setAddresses((m) => ({ ...m, [acc.accountId]: info ?? null }));
            })
            .catch(() => {
              if (!cancelled) setAddresses((m) => ({ ...m, [acc.accountId]: null }));
            });
        });
        if (r.results.length > 1) {
          onProposeMatch?.({
            docFields: [
              { label: 'Customer Name', value: name },
              { label: 'Tax ID', value: tax },
              { label: 'Customer Address (from document)', value: address },
            ],
            candidates: r.results.map((acc) => ({
              id: acc.accountId,
              label: acc.accountCode || acc.accountId,
              fields: [
                { label: 'Name', value: acc.accountName },
                { label: 'Tax ID', value: acc.taxId },
                { label: 'Branch', value: acc.branchName },
                { label: 'Account Type', value: acc.accountType },
              ],
            })),
            // Loaded once per candidate as soon as the match is proposed, so the whole Zoho
            // Account record (not just these 4 curated fields) is ready by the time the person
            // actually replies in chat — same idea CompareModal used to do on open.
            fetchFull: (id) => getZohoAccountFull(id).then((full) => full.fields),
            onSelect: (id) => {
              const acc = r.results.find((x) => x.accountId === id);
              if (acc) onUse(acc);
            },
          });
        } else {
          onClearMatch?.();
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setResults([]);
          setError(e?.message || 'Zoho CRM search failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setSearched(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, tax, appliedQuery]);

  const runManualSearch = () => {
    const query = manualQuery.trim();
    if (query) setAppliedQuery(query);
  };
  const renderManualSearchBox = () => (
    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <input
        type="search"
        className="txt"
        style={{ minWidth: 240 }}
        value={manualQuery}
        onChange={(e) => setManualQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') runManualSearch(); }}
        placeholder="Customer name or code"
        aria-label="Customer search term"
      />
      <button className="btn sm" onClick={runManualSearch} disabled={!manualQuery.trim() || loading}>
        <i className="fa-solid fa-magnifying-glass" /> Search
      </button>
    </div>
  );

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;
  const { ocrProviders } = useMeta();
  const [aiOpen, setAiOpen] = useState(false);
  const aiCandidates: CompareCandidateItem<ZohoAccount>[] = results.map((acc) => ({
    id: acc.accountId,
    label: acc.accountCode || acc.accountId,
    fields: [
      { label: 'Name', value: acc.accountName },
      { label: 'Tax ID', value: acc.taxId },
      { label: 'Branch', value: acc.branchName },
      { label: 'Account Type', value: acc.accountType },
    ],
    raw: acc,
  }));

  if (!name && !tax)
    return <div className="hint" style={{ padding: '6px 0' }}><div>Enter a search term to look up the customer in Zoho CRM</div>{renderManualSearchBox()}</div>;
  if (loading) return hint('Searching Zoho CRM…');
  if (error)
    return <div className="hint" style={{ padding: '6px 0' }}><div>Zoho CRM search is temporarily unavailable.</div>{renderManualSearchBox()}</div>;
  if (searched && results.length === 0)
    return <div className="hint" style={{ padding: '6px 0' }}><div>No match found in Zoho CRM — use "+ Add New Customer" to enter it manually</div>{renderManualSearchBox()}</div>;

  return (
    <>
      {results.length > 1 && (
        <div className="hint" style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>Found {results.length} matches in Zoho CRM — ask AI, ask in the chat box below, or pick one directly:</span>
          <button className="btn sm" onClick={() => setAiOpen(true)}>
            <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
          </button>
        </div>
      )}
      <table className="cmp">
        <tbody>
          {results.map((acc) => (
            <tr key={acc.accountId}>
              <td>
                <b>{acc.accountCode || acc.accountId}</b> — {acc.accountName}
                {acc.branchName && acc.branchName.trim() !== '-' && (
                  <span className="badge b-idle" style={{ marginLeft: 4 }}>{acc.branchName}</span>
                )}
                {acc.taxId && <div className="hint">Tax ID: {acc.taxId}</div>}
                {acc.accountType && <div className="hint">Type: {acc.accountType}</div>}
                {addresses[acc.accountId] === undefined ? (
                  <div className="hint">Loading address…</div>
                ) : addresses[acc.accountId] ? (
                  <AddressFieldRows info={addresses[acc.accountId]!} />
                ) : (
                  <div className="hint">(no address on file)</div>
                )}
              </td>
              <td>
                <button className="btn sm primary" disabled={disabled} onClick={() => onUse(acc)}>
                  Use &amp; Save
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint" style={{ padding: '6px 0' }}>
        <div>Not the right one? Try another search term</div>
        {renderManualSearchBox()}
      </div>
      <CompareModal<ZohoAccount>
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Suggested Match — Customer (Zoho CRM)"
        docFields={[
          { label: 'Customer Name', value: name },
          { label: 'Tax ID', value: tax },
          { label: 'Customer Address (from document)', value: address },
        ]}
        candidates={aiCandidates}
        providers={ocrProviders || []}
        fetchFullFields={(c) => getZohoAccountFull(c.id).then((full) => full.fields)}
        onUse={(acc) => {
          onUse(acc);
          setAiOpen(false);
        }}
      />
    </>
  );
}

/* Every confirmed raw sub-field of one Sold-to/Ship-to address, shown as-is rather than only a
   collapsed joined string -- per request, pull everything Zoho has on file and just display it.
   Field names/order match the manual's own field tables (section 5.2.8 / 5.4.3). */
/* A Zoho address (Sold-to / Ship-to) field by field, in Zoho's own field order. Rendered through
   SideList so it has the same label/value font and weight as every other row on the card (12 Nov
   2026: the Sold-to labels used to be the lighter "hint" style). prefix gives Zoho's labels, e.g.
   "Sold to " -> "Sold to Street". Empty fields are skipped. */
function AddressFieldRows({ info, prefix = '' }: { info: ZohoShipToInfo; prefix?: string }) {
  const allRows: [string, string | null | undefined][] = [
    ['Code', info.code],
    ['Street', info.street],
    ['Street 2', info.street2],
    ['Street 3', info.street3],
    ['Street 4', info.street4],
    ['Street 5', info.street5],
    ['House Number', info.houseNumber],
    ['District', info.district],
    ['City', info.city],
    ['Difference City', info.differenceCity],
    ['Post Code', info.postCode],
    ['Country / Reg', info.countryReg],
  ];
  const rows: MapField[] = allRows
    .map(([label, v]) => ({ label: prefix + label, value: String(v ?? '').trim(), match: null }))
    .filter((f) => f.value !== '');
  if (rows.length === 0) return <span className="hint">(no address fields on file)</span>;
  return <SideList items={rows} side="sap" system="Zoho CRM" />;
}

/* SAP counterpart to AddressFieldRows above -- added 2026-09-22 so the live SAP search results
   (SapCustomerPanel/SapShipToPanel) show every confirmed address sub-field as its own row,
   instead of the one-line joined hint they showed originally. Street 4/5 and Difference City
   added 2026-09-22 (second pass) once SAP was confirmed to have equivalents after all (see
   SapBusinessPartnerClient.BusinessPartner's doc comment) -- SAP and Zoho now show the same rows. */
function SapAddressFieldRows({ bp }: { bp?: SapBusinessPartner | null }) {
  if (!bp) return <span className="hint">(no address fields on file)</span>;
  const allRows: [string, string | null | undefined][] = [
    ['House Number', bp.addressHouseNumber],
    ['Street', bp.addressStreet],
    ['Street 2', bp.addressStreet2],
    ['Street 3', bp.addressStreet3],
    ['Street 4', bp.addressStreet4],
    ['Street 5', bp.addressStreet5],
    ['District', bp.addressDistrict],
    ['City', bp.addressCity],
    ['Difference City', bp.addressDifferenceCity],
    ['Post Code', bp.addressPostalCode],
    ['Country / Reg', bp.addressCountry],
  ];
  const rows = allRows.filter(([, v]) => !!v && v.trim() !== '');
  if (rows.length === 0) return <span className="hint">(no address fields on file)</span>;
  return (
    <table className="cmp">
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <td className="hint">{label}</td>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* GLC/SAP counterpart to SapCustomerPanel above (see also ZohoShipToPanel just below, the MGT
   equivalent): live SAP search shown in the Ship-to sub-section's "Data from SAP" column when
   the local shiptos master has no match for this Customer. Per user: since the Customer is
   already matched to a real SAP Business Partner (its own code is right there on the Customer
   card), Ship-to shouldn't need a fresh name search as its PRIMARY method -- SAP already knows
   which Ship-tos are linked to that Sold-to via A_CustSalesPartnerFunc (PartnerFunction "SH"), so
   this looks those up directly by the matched Sold-to's SAP code first.
   Fallback added 2026-09-10, per Megachem: a Ship-to can exist in SAP as its own Business Partner
   without yet being linked to this particular Sold-to via a partner function (a data-entry gap on
   SAP's side, not a search-phrasing problem) -- this offers a manual name search for that case,
   reusing the exact same /api/sap/business-partner?name= search (Ship-tos are Business Partners
   too) rather than inventing a separate Ship-to-specific search.
   Now shown UNCONDITIONALLY (2026-09-15 fix), not only when the primary lookup is empty: the
   auto-linked partner-function result can itself be stale or simply wrong, and the person needs a
   way to search fresh and override it -- not just when nothing was linked at all. */
function SapShipToPanel({
  soldToSapCode,
  docShipToName,
  salesOrganization,
  disabled,
  onUse,
}: {
  /** The already-matched Sold-to's own SAP Business Partner code (the Customer card's
   *  MapEntry.sapCode) -- required, since the primary lookup is keyed off this, not off any
   *  document text. */
  soldToSapCode?: string;
  /** The document's own Ship-to name, if read off it -- prefills the fallback name-search box
   *  below so the person doesn't have to retype what the document already says. */
  docShipToName?: string;
  salesOrganization: string;
  disabled?: boolean;
  onUse: (link: SapPartnerFunctionLink) => void;
}) {
  const [results, setResults] = useState<SapPartnerFunctionLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!soldToSapCode) {
      setResults([]);
      setSearched(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    findSapPartnerFunctions(soldToSapCode, salesOrganization, 'SH')
      .then((r) => {
        if (cancelled) return;
        if (!Array.isArray(r?.results)) {
          setResults([]);
          setError('Unexpected response from the server (is the backend up to date?)');
          return;
        }
        setResults(r.results);
      })
      .catch((e) => {
        if (!cancelled) {
          setResults([]);
          setError(e?.message || 'SAP search failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setSearched(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [soldToSapCode, salesOrganization]);

  // Fallback name search — see the doc comment above the component. Independent of the primary
  // code-based lookup above; only ever shown once that comes up empty.
  const [nameQuery, setNameQuery] = useState('');
  useEffect(() => setNameQuery(docShipToName || ''), [docShipToName]);
  const [nameResults, setNameResults] = useState<SapBusinessPartner[]>([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSearched, setNameSearched] = useState(false);
  const runNameSearch = (term: string) => {
    const q = term.trim();
    if (!q) return;
    setNameLoading(true);
    setNameError(null);
    searchSapBusinessPartner({ name: q })
      .then((r) => {
        if (!Array.isArray(r?.results)) {
          setNameResults([]);
          setNameError('Unexpected response from the server (is the backend up to date?)');
          return;
        }
        setNameResults(r.results);
      })
      .catch((e) => setNameError(e?.message || 'SAP search failed'))
      .finally(() => {
        setNameLoading(false);
        setNameSearched(true);
      });
  };

  const renderNameSearchFallback = () => (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line-soft)' }}>
      <div className="hint">
        Search Ship-to by name directly — use this instead of the results above if they're wrong, or when it already exists in SAP but isn't yet linked to this Sold-to:
      </div>
      <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="text"
          value={nameQuery}
          onChange={(e) => setNameQuery(e.target.value)}
          placeholder="Ship-to name"
          className="txt"
          style={{ minWidth: 220 }}
        />
        <button className="btn sm" onClick={() => runNameSearch(nameQuery)} disabled={nameLoading || !nameQuery.trim()}>
          {nameLoading ? 'Searching…' : 'Search'}
        </button>
      </div>
      {nameError && <div className="hint">Search failed: {nameError}</div>}
      {nameSearched && !nameLoading && nameResults.length === 0 && (
        <div className="hint" style={{ marginTop: 8 }}>No results</div>
      )}
      {nameResults.length > 0 && (
        <table className="cmp" style={{ marginTop: 8 }}>
          <tbody>
            {nameResults.map((bp) => (
              <tr key={bp.businessPartnerId}>
                <td>
                  <b>{bp.businessPartnerId}</b> — {bp.businessPartnerFullName || bp.businessPartnerName}
                  <SapAddressFieldRows bp={bp} />
                </td>
                <td>
                  <button
                    className="btn sm primary"
                    disabled={disabled}
                    onClick={() =>
                      onUse({
                        customer: soldToSapCode || '',
                        partnerFunction: 'SH',
                        partnerCustomer: bp.businessPartnerId,
                        partner: bp,
                      })
                    }
                  >
                    Use &amp; Save
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;

  if (!soldToSapCode) return hint('A matched customer (with a SAP code) is required first');
  if (loading) return hint('Searching SAP…');

  // The name-search fallback below is now ALWAYS rendered, not only when the automatic
  // partner-function lookup comes up empty. Before this fix, a single (possibly stale or wrong)
  // linked Ship-to hid the search box entirely -- SAP's A_CustSalesPartnerFunc link for this
  // Sold-to can be outdated or simply wrong, and the person had no way to search for a different
  // one short of "+ Add New Ship-to" (a brand-new manual entry, not a re-match). Showing the
  // search box unconditionally lets them override an auto-found match at any time.
  return (
    <div>
      {error && hint('Could not search SAP: ' + error)}
      {!error && searched && results.length === 0 && (
        <div className="hint" style={{ padding: '6px 0' }}>
          No Ship-to found in SAP for this customer — use "+ Add New Ship-to" to enter it manually
        </div>
      )}
      {results.length > 0 && (
        <table className="cmp">
          <tbody>
            {results.map((link) => (
              <tr key={link.partnerCustomer}>
                <td>
                  <b>{link.partnerCustomer}</b>
                  {link.partner && ' — ' + (link.partner.businessPartnerFullName || link.partner.businessPartnerName)}
                  <SapAddressFieldRows bp={link.partner} />
                </td>
                <td>
                  <button className="btn sm primary" disabled={disabled} onClick={() => onUse(link)}>
                    Use &amp; Save
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {renderNameSearchFallback()}
    </div>
  );
}

/* Ship-to counterpart to ZohoCustomerPanel above, but not a search -- once the Customer/Sold-to
   card has matched an MGT document to a Zoho Account, this reads that SAME Account's own
   "Ship to ..." fields (per Megachem's request: their real Zoho records carry both Sold-to and
   Ship-to address data on one Account) AND, when the Account's "Ship to มากกว่า 1" (Ship_to_1)
   checkbox is ticked, every additional record from Megachem's separate Ship-to Module too --
   showing every raw sub-field on each, not just a collapsed address line. Green Leaf/SAP
   documents now get their own live search instead -- see SapShipToPanel just above. */
function ZohoShipToPanel({
  customerCode,
  masters,
  disabled,
  onUse,
  docShipToName,
  docShipToAddress,
  docCustomerTaxId,
}: {
  customerCode?: string;
  masters: MastersData;
  disabled?: boolean;
  onUse: (info: ZohoShipToInfo, accountId: string) => void;
  /** The document's own Ship-to name/address, used only as the doc side of the AI compare. */
  docShipToName?: string;
  docShipToAddress?: string;
  /** Fallback Tax ID (from the document) when the master row has none. */
  docCustomerTaxId?: string;
}) {
  // The compatibility alias contains Customer.ComcompyCodeSAP (Zoho Account Code for MGT).
  const custRow = masters.customers.find((c) => c.CustomerCode === customerCode);
  const accountId: string | undefined = custRow?.ComcompyCodeSAP;
  const custTaxId = String(custRow?.TaxId ?? docCustomerTaxId ?? '').replace(/\D/g, '');

  // ── Same company, other customer codes ─────────────────────────────────────────────────────
  // Per request: one company can have several Zoho Accounts under the same Tax ID (e.g. head office
  // vs factory, each with its own address). The Customer step shows all of them; the Ship-to step
  // must offer their addresses too, not just the picked account's. Same Account search by Tax ID as
  // the Customer step, then each other account's Ship-to list. Picking one carries that account's code.
  const [siblings, setSiblings] = useState<{ acc: ZohoAccount; shipTos: ZohoShipToInfo[] | null; error?: string }[]>([]);
  const [sibLoading, setSibLoading] = useState(false);
  useEffect(() => {
    if (custTaxId.length < 10) { setSiblings([]); return; }
    let cancelled = false;
    setSibLoading(true);
    searchZohoAccount({ taxId: custTaxId })
      .then(async (r) => {
        const others = (Array.isArray(r?.results) ? r.results : []).filter(
          (a) => (a.accountCode || a.accountId) !== accountId && a.accountId !== accountId,
        );
        const loaded = await Promise.all(others.map(async (acc) => {
          try { return { acc, shipTos: (await getZohoAccountShipTos(acc.accountId))?.shipTos ?? [] }; }
          catch (e: any) { return { acc, shipTos: null, error: e?.message || 'Zoho CRM lookup failed' }; }
        }));
        if (!cancelled) setSiblings(loaded);
      })
      .catch(() => { if (!cancelled) setSiblings([]); })
      .finally(() => { if (!cancelled) setSibLoading(false); });
    return () => { cancelled = true; };
  }, [custTaxId, accountId]);

  const [shipTos, setShipTos] = useState<ZohoShipToInfo[] | null>(null);
  const [hasMultiple, setHasMultiple] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!accountId) {
      setShipTos(null);
      setSearched(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    getZohoAccountShipTosByCode(accountId)
      .then((r) => {
        if (cancelled) return;
        setShipTos(r?.shipTos ?? []);
        setHasMultiple(!!r?.hasMultipleShipTos);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Zoho CRM lookup failed');
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setSearched(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;
  const { ocrProviders } = useMeta();
  const [aiOpen, setAiOpen] = useState(false);

  const addrText = (info: ZohoShipToInfo) =>
    [info.houseNumber, info.street, info.street2, info.district, info.city, info.postCode, info.countryReg]
      .filter((v) => v && v.trim() !== '')
      .join(' ');

  // One Ship-to block (address rows + Use & Save). Shared by the primary account list and the
  // name-search results below. `useAccountCode` is passed through to onUse so a Ship-to picked from
  // a DIFFERENT (affiliated) account still carries that account's code.
  const shipToBlock = (info: ZohoShipToInfo, i: number, useAccountCode: string) => (
    <div key={i} style={i > 0 ? { borderTop: '1px dashed var(--border, #444)', marginTop: 8, paddingTop: 8 } : undefined}>
      {info.source === 'shipto-module' && <div className="hint">From Ship-to Module</div>}
      <AddressFieldRows info={info} />
      <div style={{ padding: '6px 0' }}>
        <button className="btn sm primary" disabled={disabled} onClick={() => onUse(info, useAccountCode)}>
          Use &amp; Save
        </button>
      </div>
    </div>
  );

  // ── Search Ship-to by company name ─────────────────────────────────────────────────────────
  // Per request: a delivery often goes to a different company in the same group, filed in Zoho
  // under its OWN Account (a different name), so besides the billing account's own Ship-tos we let
  // the user search any company by name and pull a Ship-to from that account. Reuses the Account
  // name search + that account's Ship-to list — no new backend endpoint. Always shown.
  const [nameQuery, setNameQuery] = useState('');
  useEffect(() => setNameQuery(docShipToName || ''), [docShipToName]);
  const [accResults, setAccResults] = useState<ZohoAccount[]>([]);
  const [accLoading, setAccLoading] = useState(false);
  const [accError, setAccError] = useState<string | null>(null);
  const [accSearched, setAccSearched] = useState(false);
  const [pickedAcc, setPickedAcc] = useState<ZohoAccount | null>(null);
  const [pickedShipTos, setPickedShipTos] = useState<ZohoShipToInfo[] | null>(null);
  const [pickedLoading, setPickedLoading] = useState(false);
  const [pickedError, setPickedError] = useState<string | null>(null);

  const runNameSearch = (term: string) => {
    const q = term.trim();
    if (!q) return;
    setAccLoading(true); setAccError(null); setPickedAcc(null); setPickedShipTos(null);
    searchZohoAccount({ name: q })
      .then((r) => setAccResults(Array.isArray(r?.results) ? r.results : []))
      .catch((e) => setAccError(e?.message || 'Zoho CRM search failed'))
      .finally(() => { setAccLoading(false); setAccSearched(true); });
  };
  const pickAccount = (acc: ZohoAccount) => {
    setPickedAcc(acc); setPickedShipTos(null); setPickedError(null); setPickedLoading(true);
    getZohoAccountShipTos(acc.accountId)
      .then((r) => setPickedShipTos(r?.shipTos ?? []))
      .catch((e) => setPickedError(e?.message || 'Zoho CRM lookup failed'))
      .finally(() => setPickedLoading(false));
  };

  const renderNameSearch = () => (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line-soft)' }}>
      <div className="hint">Or search Ship-to by company name (including affiliates whose name doesn't match the buyer):</div>
      <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="text"
          value={nameQuery}
          onChange={(e) => setNameQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') runNameSearch(nameQuery); }}
          placeholder="Company name / Ship-to"
          className="txt"
          style={{ minWidth: 220 }}
        />
        <button className="btn sm" onClick={() => runNameSearch(nameQuery)} disabled={accLoading || !nameQuery.trim()}>
          {accLoading ? 'Searching…' : 'Search'}
        </button>
      </div>
      {accError && <div className="hint">Search failed: {accError}</div>}
      {accSearched && !accLoading && accResults.length === 0 && (
        <div className="hint" style={{ marginTop: 8 }}>No company found in Zoho CRM</div>
      )}
      {accResults.length > 0 && (
        <table className="cmp" style={{ marginTop: 8 }}>
          <tbody>
            {accResults.map((acc) => (
              <tr key={acc.accountId}>
                <td><b>{acc.accountCode || acc.accountId}</b> — {acc.accountName}</td>
                <td>
                  <button
                    className={'btn sm ' + (pickedAcc?.accountId === acc.accountId ? 'primary' : '')}
                    onClick={() => pickAccount(acc)}
                    disabled={pickedLoading && pickedAcc?.accountId === acc.accountId}
                  >
                    View Ship-to
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pickedAcc && (
        <div style={{ marginTop: 8 }}>
          <div className="hint">Ship-to for {pickedAcc.accountName}:</div>
          {pickedLoading && <div className="hint">Loading Ship-to…</div>}
          {pickedError && <div className="hint">This information is temporarily unavailable.</div>}
          {pickedShipTos && pickedShipTos.length === 0 && <div className="hint">This company has no Ship-to in Zoho</div>}
          {pickedShipTos && pickedShipTos.map((info, i) =>
            shipToBlock(info, i, pickedAcc.accountCode || pickedAcc.accountId),
          )}
        </div>
      )}
    </div>
  );

  if (!customerCode) return hint('A customer must be specified first');

  const aiCandidates: CompareCandidateItem<ZohoShipToInfo>[] = (shipTos ?? []).map((info, i) => ({
    id: info.code || `ship-${i}`,
    label: info.code || (info.source === 'shipto-module' ? `Ship-to #${i + 1}` : 'Account address'),
    fields: [
      { label: 'Address', value: addrText(info) },
      { label: 'City', value: info.city },
      { label: 'Post Code', value: info.postCode },
      { label: 'Source', value: info.source === 'shipto-module' ? 'Ship-to Module' : 'Account' },
    ],
    raw: info,
  }));

  // The billing account's own Ship-tos (primary) come first; the name search is ALWAYS shown below
  // so a Ship-to under a different affiliated company can be found even when this account has some.
  return (
    <>
      {!accountId && hint('This customer is not linked to a Zoho account')}
      {accountId && loading && hint('Reading Ship-to info from Zoho CRM…')}
      {accountId && error && hint('Could not read Zoho CRM: ' + error)}
      {accountId && !loading && !error && searched && (!shipTos || shipTos.length === 0) &&
        hint('No Ship-to on this account — search by company name below, or use "+ Add New Ship-to"')}
      {accountId && shipTos && shipTos.length > 0 && (
        <>
          {hasMultiple && shipTos.length > 1 && (
            <div className="hint" style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>This account is marked as having more than one ship-to — {shipTos.length} delivery addresses on file:</span>
              <button className="btn sm" onClick={() => setAiOpen(true)}>
                <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
              </button>
            </div>
          )}
          {shipTos.map((info, i) => shipToBlock(info, i, accountId))}
        </>
      )}
      {sibLoading && hint('Looking for other customer codes with the same Tax ID…')}
      {siblings.length > 0 && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line-soft)' }}>
          <div className="hint">Other customer codes with the same Tax ID ({custTaxId}) — their addresses can be used as Ship-to:</div>
          {siblings.map(({ acc, shipTos: st, error: err }) => (
            <div key={acc.accountId} style={{ marginTop: 8 }}>
              <div><b>{acc.accountCode || acc.accountId}</b> — {acc.accountName}{acc.branchName ? ` (${acc.branchName})` : ''}</div>
              {err && <div className="hint">This information is temporarily unavailable.</div>}
              {st && st.length === 0 && <div className="hint">No address on this account</div>}
              {st && st.map((info, i) => shipToBlock(info, i, acc.accountCode || acc.accountId))}
            </div>
          ))}
        </div>
      )}
      {renderNameSearch()}
      <CompareModal<ZohoShipToInfo>
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Suggested Match — Ship-to (Zoho CRM)"
        docFields={[
          { label: 'Ship-to Name (from document)', value: docShipToName },
          { label: 'Ship-to Address (from document)', value: docShipToAddress },
        ]}
        candidates={aiCandidates}
        providers={ocrProviders || []}
        onUse={(info) => {
          onUse(info, accountId || '');
          setAiOpen(false);
        }}
      />
    </>
  );
}

/* Read-only counterpart to ZohoShipToPanel -- shows the Sold-to (billing) address off the same
   matched Zoho Account, every raw sub-field, purely as a side-by-side confirmation next to the
   document's own customerAddress. No "Use & Save" here: unlike Ship-to, there's no separate
   local master row to create -- the Sold-to address already lives on the Customer match itself. */
/* A short summary of the matched Zoho Account under its name (29 Oct 2026): the Sold-to address
   plus a few identifying fields -- branch, account type, sales employee, phone -- so the person can
   see at a glance that it is the right customer. */
function ZohoCustomerBrief({ customerCode, masters }: { customerCode?: string; masters: MastersData }) {
  const accountCode: string | undefined = masters.customers.find((c) => c.CustomerCode === customerCode)?.ComcompyCodeSAP;
  const [address, setAddress] = useState<string | null>(null);
  const [fields, setFields] = useState<{ label: string; value: string }[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');

  useEffect(() => {
    setAddress(null);
    setFields([]);
    if (!accountCode) return;
    let cancelled = false;
    setState('loading');
    Promise.allSettled([getZohoAccountSoldToByCode(accountCode), getZohoAccountFullByCode(accountCode)])
      .then(([sold, full]) => {
        if (cancelled) return;
        if (sold.status === 'fulfilled') setAddress(sold.value?.address || null);
        if (full.status === 'fulfilled') {
          const pick = (label: string) => full.value.fields.find((f) => String(f.label).toLowerCase() === label.toLowerCase())?.value;
          setFields([
            { label: 'Branch', value: pick('Branch Name') || '' },
            { label: 'Account Type', value: pick('Account Type') || '' },
            { label: 'Sales Employee', value: pick('Owner') || '' },
            { label: 'Phone', value: pick('Phone') || '' },
          ].filter((f) => f.value));
        }
        setState(sold.status === 'rejected' && full.status === 'rejected' ? 'error' : 'idle');
      });
    return () => { cancelled = true; };
  }, [accountCode]);

  if (!accountCode) return null;
  if (state === 'loading') return <div className="hint" style={{ marginTop: 6 }}>Reading the customer from Zoho CRM…</div>;
  if (state === 'error') return <div className="hint" style={{ marginTop: 6 }}>Zoho CRM customer details are temporarily unavailable.</div>;
  if (!address && fields.length === 0) return null;
  return (
    <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--g300)', display: 'flex', flexDirection: 'column', gap: 4 }}>
      {address && (
        <div style={{ display: 'flex', gap: 6 }}>
          <i className="fa-solid fa-location-dot" style={{ color: 'var(--g500)', marginTop: 3 }} />
          <span style={{ overflowWrap: 'anywhere' }}>{address}</span>
        </div>
      )}
      {fields.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
          {fields.map((f) => (
            <span key={f.label}><span className="hint">{f.label}</span> <b>{f.value}</b></span>
          ))}
        </div>
      )}
    </div>
  );
}

/* MGT Ship-to, "Data from Zoho CRM" column (12 Nov 2026): the ship-to read live from the Zoho Account's
   ship-tos (same list as the Ship-to dropdown), found by ShipToCode -- the local ShipTo master row
   often has no address of its own. Megachem: shown field by field with Zoho's own labels (Ship to
   Code, Ship to Street, ... Post Code, Country / Reg); no Location Name on this side. */
const SHIPTO_ADDRESS_LABELS = ['House Number', 'Street', 'Street 2', 'Street 3', 'Street 4', 'Street 5',
  'District', 'City', 'Difference City', 'Post Code', 'Country / Reg'];
function ZohoShipToSideList({ items, customerCode, shipToCode }: { items?: MapField[]; customerCode?: string; shipToCode?: string }) {
  const account = String(customerCode || '').trim();
  const code = String(shipToCode || '').trim();
  const [state, setState] = useState<{ key: string; info: ZohoShipToInfo | null; error?: boolean } | null>(null);
  const key = account + '|' + code;
  useEffect(() => {
    if (!account || !code) return;
    let cancelled = false;
    getZohoAccountShipTosByCode(account)
      .then((r) => {
        if (cancelled) return;
        const info = (r?.shipTos || []).find((s) => String(s.code || '').trim().toUpperCase() === code.toUpperCase()) || null;
        setState({ key, info });
      })
      .catch(() => { if (!cancelled) setState({ key, info: null, error: true }); });
    return () => { cancelled = true; };
  }, [account, code, key]);

  const base = (items || []).filter((f) => !SHIPTO_ADDRESS_LABELS.includes(f.label) && f.label !== 'Location Name');
  if (!base.length || !account || !code) return <SideList items={items} side="sap" system="Zoho CRM" />;
  const cur = state?.key === key ? state : null;
  const info = cur?.info;
  if (!info) {
    const status: MapField = {
      label: 'Ship to Address',
      value: !cur ? 'Reading from Zoho…' : cur.error ? 'Zoho CRM is temporarily unavailable' : '— not found in Zoho for this ShipToCode —',
      match: null,
    };
    return <SideList items={[...base, status]} side="sap" system="Zoho CRM" />;
  }
  // Same fields and labels as the Ship-to Information block in Zoho CRM; empty fields are skipped.
  const zohoRows: [string, string | null | undefined][] = [
    ['Ship to Code', info.code || code],
    ['Ship to Street', info.street],
    ['Ship to Street 2', info.street2],
    ['Ship to Street 3', info.street3],
    ['Ship to Street 4', info.street4],
    ['Ship to Street 5', info.street5],
    ['Ship to House Number', info.houseNumber],
    ['Ship to District', info.district],
    ['Ship to City', info.city],
    ['Ship to Difference City', info.differenceCity],
    ['Ship to Post Code', info.postCode],
    ['Ship to Country / Reg', info.countryReg],
  ];
  const rows: MapField[] = zohoRows
    .map(([label, v]) => ({ label, value: String(v ?? '').trim(), match: null }))
    .filter((f) => f.value !== '');
  return <SideList items={rows} side="sap" system="Zoho CRM" />;
}

function ZohoSoldToAddressPanel({ customerCode, masters }: { customerCode?: string; masters: MastersData }) {
  const accountId: string | undefined = masters.customers.find(
    (c) => c.CustomerCode === customerCode,
  )?.ComcompyCodeSAP;

  const [info, setInfo] = useState<ZohoShipToInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    getZohoAccountSoldToByCode(accountId)
      .then((r) => {
        if (!cancelled) setInfo(r ?? null);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Zoho CRM lookup failed');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!accountId) return <span className="hint">This customer is not linked to a Zoho account</span>;
  if (loading) return <span className="hint">Reading Sold-to address from Zoho CRM…</span>;
  if (error) return <span className="hint">Zoho CRM information is temporarily unavailable.</span>;
  if (!info) return <span className="hint">(no address on file)</span>;
  return <AddressFieldRows info={info} prefix="Sold to " />;
}

// Credit limit / balance / payment terms / payment currency / Incoterms straight off the Zoho
// Account record (fields confirmed against the manual, section 5.2.8 "Credit Information") --
// reuses the same getZohoAccountFull fetch already used by the "Compare with AI" popup, just
// filtered down to these labels, so no new backend endpoint is needed.
function ZohoCreditInfoPanel({ customerCode, masters }: { customerCode?: string; masters: MastersData }) {
  const accountId: string | undefined = masters.customers.find(
    (c) => c.CustomerCode === customerCode,
  )?.ComcompyCodeSAP;

  const [fields, setFields] = useState<ZohoFullField[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId) {
      setFields(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    getZohoAccountFullByCode(accountId)
      .then((r) => {
        if (!cancelled) setFields(r.fields);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Zoho CRM lookup failed');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!accountId) return <span className="hint">This customer is not linked to a Zoho account</span>;
  if (loading) return <span className="hint">Reading credit/payment info from Zoho CRM…</span>;
  if (error) return <span className="hint">Zoho CRM information is temporarily unavailable.</span>;

  const pick = (labelContains: string) =>
    fields?.find((f) => f.label.toLowerCase().includes(labelContains.toLowerCase()))?.value;

  const rows: [string, string | null | undefined][] = [
    ['Credit Limit', pick('Credit Limited')],
    ['Remaining Balance', pick('Remaining Balance')],
    ['Outstanding Amount', pick('Outstanding Amount')],
    ['Payment Terms', pick('Payment Terms')],
    ['Payment Currency', pick('Payment Currency')],
    ['Incoterms', pick('Incoterms')],
  ];
  if (!rows.some(([, v]) => v)) return <span className="hint">(no credit/payment data on file in Zoho)</span>;

  return (
    <table className="cmp">
      <tbody>
        {rows.map(([label, value]) =>
          value ? (
            <tr key={label}>
              <td className="hint">{label}</td>
              <td>{value}</td>
            </tr>
          ) : null,
        )}
      </tbody>
    </table>
  );
}

// GLC (SAP) Customer card, right-hand "Data from SAP" column. Renders the SAP customer fields, but
// fills them LIVE from the SAP customer master and lets the person pick a SALES AREA:
//  - A customer can have several sales areas (differing by Distribution Channel / Division), each
//    with its own Sales Group / Payment Terms. When there's exactly ONE it's used automatically;
//    when there are MORE than one, a small picker appears (so the person chooses which one) — and the
//    chosen area's Channel / Division / Sales Group get persisted onto the header (onSetSalesArea)
//    so the SAP payload uses the RIGHT ones, not "the first area found".
//  - "Sales Org / Channel / Div" and "Sales Group" rows reflect the selected area.
//  - "Payment Terms" shows the selected area's CustomerPaymentTerms, falling back to the company-level
//    lookup; the code (e.g. "5009") is mapped to text via dbo.SysDataMapping (masters.paymentterms).
// All best-effort and inline (no separate card): any failure/empty just shows a hint or "—", never
// blocks. salesOrg follows the company being worked as (GLC = 2000).
function SapCustomerSapSide({
  r,
  salesOrg,
  companyCode,
  masters,
  header,
  posted,
  onSetSalesArea,
}: {
  r: MapEntry;
  salesOrg?: string;
  companyCode?: string;
  masters: MastersData;
  header: DocHeader;
  posted: boolean;
  onSetSalesArea: (fields: { distChannel?: string; division?: string; salesGroup?: string }) => void;
}) {
  const soldToSapCode = r.sapCode;
  const [pt, setPt] = useState<SapCustomerPaymentTerms | null>(null);
  const [ptStatus, setPtStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [areas, setAreas] = useState<SapCustomerSalesArea[]>([]);
  const [areaStatus, setAreaStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [selectedKey, setSelectedKey] = useState('');
  const lastAppliedRef = useRef<string | null>(null);

  const areaKey = (a: SapCustomerSalesArea) => `${a.distributionChannel}|${a.division}`;

  // Company-level payment terms (fallback for areas that carry none of their own).
  useEffect(() => {
    if (!soldToSapCode) {
      setPt(null);
      setPtStatus('idle');
      return;
    }
    let cancelled = false;
    setPtStatus('loading');
    getSapCustomerPaymentTerms(soldToSapCode, salesOrg, companyCode)
      .then((res) => {
        if (!cancelled) {
          setPt(res.paymentTerms);
          setPtStatus('idle');
        }
      })
      .catch(() => {
        if (!cancelled) setPtStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [soldToSapCode, salesOrg, companyCode]);

  // The customer's sales areas for this sales org.
  useEffect(() => {
    if (!soldToSapCode) {
      setAreas([]);
      setAreaStatus('idle');
      return;
    }
    let cancelled = false;
    setAreaStatus('loading');
    getSapCustomerSalesAreas(soldToSapCode, salesOrg)
      .then((res) => {
        if (!cancelled) {
          setAreas(res.areas || []);
          setAreaStatus('idle');
        }
      })
      .catch(() => {
        if (!cancelled) setAreaStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [soldToSapCode, salesOrg]);

  // Initial selection: the area matching what's already on the header, else the first. Keeps a valid
  // user selection across re-renders. (Only re-computes when the area list itself changes.)
  useEffect(() => {
    if (!areas.length) return;
    setSelectedKey((prev) => {
      if (prev && areas.some((a) => areaKey(a) === prev)) return prev;
      const match = areas.find(
        (a) =>
          a.distributionChannel === ((header?.distChannel as string) ?? '') &&
          a.division === ((header?.division as string) ?? ''),
      );
      return areaKey(match || areas[0]);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areas]);

  const selectedArea = areas.find((a) => areaKey(a) === selectedKey) || areas[0] || null;

  // Persist the selected area's Channel / Division / Sales Group onto the header (so the payload uses
  // them), but only when they differ from what's already there — and remember the last requested
  // signature so we don't fire again while the re-map is in flight.
  useEffect(() => {
    if (posted || !selectedArea) return;
    const sig = `${selectedArea.distributionChannel}|${selectedArea.division}|${selectedArea.salesGroup || ''}`;
    const cur = `${(header?.distChannel as string) ?? ''}|${(header?.division as string) ?? ''}|${(header?.salesGroup as string) ?? ''}`;
    if (cur === sig) {
      lastAppliedRef.current = sig;
      return;
    }
    if (lastAppliedRef.current === sig) return;
    lastAppliedRef.current = sig;
    onSetSalesArea({
      distChannel: selectedArea.distributionChannel,
      division: selectedArea.division,
      salesGroup: selectedArea.salesGroup || '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, areas, posted, header?.distChannel, header?.division, header?.salesGroup]);

  // Payment terms to show: the selected area's own, else the company-level lookup. Map code -> text.
  const ptCode = (selectedArea?.customerPaymentTerms?.trim() || pt?.paymentTerms?.trim()) || undefined;
  const ptDesc = ptCode
    ? ((masters.paymentterms || []).find(
        (m) =>
          String(m.Code ?? '').trim() === ptCode &&
          (m.IsActive === undefined || m.IsActive === null || m.IsActive === true || m.IsActive === 1),
      )?.Text as string | undefined)
    : undefined;
  const ptValue =
    !soldToSapCode ? ''
    : ptStatus === 'loading' && !ptCode ? 'Reading from SAP…'
    : ptStatus === 'error' && !ptCode ? 'Could not read from SAP'
    : ptCode ? (ptDesc || `${ptCode} (no description set)`)
    : '';

  const sgValue = selectedArea?.salesGroup || '';
  const socdValue = selectedArea
    ? `${salesOrg || '—'} / ${selectedArea.distributionChannel || '—'} / ${selectedArea.division || '—'}`
    : undefined;

  // Build the SAP field list: reflect the selected area in Sales Org/Channel/Div + Payment Terms, and
  // add a Sales Group row.
  let items = (r.sap || []).map((f) => {
    if (f.label === 'Sales Org / Channel / Div' && socdValue) return { ...f, value: socdValue };
    if (f.label === 'Payment Terms') return { ...f, value: ptValue };
    return f;
  });
  if (ptValue && !items.some((f) => f.label === 'Payment Terms'))
    items = [...items, { label: 'Payment Terms', value: ptValue } as MapField];
  if (items.some((f) => f.label === 'Sales Group'))
    items = items.map((f) => (f.label === 'Sales Group' ? { ...f, value: sgValue } : f));
  else items = [...items, { label: 'Sales Group', value: sgValue } as MapField];

  return (
    <>
      {areas.length > 1 && (
        <div className="f" style={{ marginBottom: 8 }}>
          <label>Select Sales Area (this customer has {areas.length} area(s))</label>
          <select value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)} disabled={posted}>
            {areas.map((a) => (
              <option key={areaKey(a)} value={areaKey(a)}>
                Channel {a.distributionChannel || '—'} / Division {a.division || '—'}
                {a.salesGroup ? ` · Sales Group ${a.salesGroup}` : ''}
              </option>
            ))}
          </select>
          <small className="master-field-help">
            This customer has multiple sales areas — pick the one you want; the system will send this area's Channel/Division/Sales Group to SAP
          </small>
        </div>
      )}
      {areaStatus === 'loading' && <div className="hint" style={{ padding: '2px 0' }}>Reading Sales Area from SAP…</div>}
      {/* No sales area for this customer in this sales org (or SAP could not be read): the payload would
          fall back to Channel 10 / Division 00 and SAP rejects it with "The sales area could not be
          determined". Say so here, before the person presses Post. */}
      {soldToSapCode && !posted && areaStatus !== 'loading' && !areas.length && (
        <div className="so-group-notice" role="alert" style={{ margin: '0 0 8px' }}>
          <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
          <span>
            {areaStatus === 'error'
              ? <>Could not read this customer's Sales Area from SAP. Posting may fail with &quot;The sales area could not be determined&quot; — try again, or check the customer in SAP.</>
              : <>Customer <b>{soldToSapCode}</b> has no Sales Area in Sales Org <b>{salesOrg || '—'}</b> in SAP, so SAP will reject the order (&quot;The sales area could not be determined&quot;). Check that the right customer is mapped, or ask master data to extend this customer to Sales Org {salesOrg || '—'}.</>}
          </span>
        </div>
      )}
      <SideList items={items} side="sap" />
    </>
  );
}

// Every open (not Closed Won/Lost) Deal linked to this Zoho Account, with its Deal Items
// subform -- read-only listing. Megachem's call: show every candidate rather than the system
// narrowing to "the" match, so the person (optionally aided by the OCR AI-compare tool) picks
// which Deal a document belongs to before a Sales Order gets created in Zoho against it.
/* One row of a RowMapTable -- the SAME field on the SAME row for both sides, so a mismatch is
   spotted by scanning across instead of reading two independent lists and cross-checking them
   by eye. match: true = agree (green dot), false = disagree (red dot + tinted row), null/
   undefined = not evaluated (e.g. one side has nothing to compare, or the field is informational
   only) -> a neutral blank dot, no tint. */
interface RowMapRow {
  label: string;
  docValue?: string | number | null;
  srcValue?: string | number | null;
  match?: boolean | null;
}

function rowMapDisplay(v: string | number | null | undefined): React.ReactNode {
  if (v === null || v === undefined || v === '') return <span className="hint">—</span>;
  return v;
}

// Case/whitespace-insensitive string compare -- null (not false) when either side is blank, so
// a field neither side filled in doesn't render as a mismatch.
function strEq(a: unknown, b: unknown): boolean | null {
  const sa = (a ?? '').toString().trim();
  const sb = (b ?? '').toString().trim();
  if (!sa || !sb) return null;
  return sa.toLowerCase() === sb.toLowerCase();
}

/* Field-by-field comparison table: Field | Document value | status dot | Source value, all on
   one row per field. Used by the Deal card below for its header-level (PO No./Delivery Date)
   comparison, and by the various SAP/Zoho panels above for their own record comparisons. */
function RowMapTable({
  rows,
  docLabel = 'Document',
  srcLabel = 'Source',
}: {
  rows: RowMapRow[];
  docLabel?: string;
  srcLabel?: string;
}) {
  return (
    <table className="rowmap">
      <thead>
        <tr>
          <th>Field</th>
          <th>{docLabel}</th>
          <th className="rowmap-mid" />
          <th>{srcLabel}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} className={row.match === false ? 'rowmap-row-bad' : undefined}>
            <td className="rowmap-field">{row.label}</td>
            <td>{rowMapDisplay(row.docValue)}</td>
            <td className="rowmap-mid">
              {row.match === true && <span className="rowmap-dot ok">✓</span>}
              {row.match === false && <span className="rowmap-dot mismatch">✕</span>}
              {(row.match === null || row.match === undefined) && <span className="rowmap-dot blank">–</span>}
            </td>
            <td className="rowmap-src">{rowMapDisplay(row.srcValue)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* Top-level "Deal" card (MGT/Zoho only), promoted out of the Customer card's sub-sections so the
   person can pick which open Deal this document's Sales Order belongs to. Defaults to the only
   open Deal when there's just one; with more than one, the person picks which to compare against
   (header fields only: Customer PO No./Delivery Date -- see RowMapTable below). The actual
   line-by-line comparison against this Deal's own Ordered Items happens in the per-line
   "Material — Row N" cards instead (see ZohoMaterialPanel, fed via onDealResolved) -- this card
   used to duplicate that as its own "Deal Items vs Document Lines" table, which was removed as
   redundant. Purely informational otherwise -- doesn't feed map.pass/map.errors. */
/* Deal search (Megachem, 10 Nov 2026):
   1. Deals of this Customer Code, Stage Draft/Qualification, Meeting/Memo or Sample & Result, whose
      Material Codes AND quantities match the PO.
   2. No Deal matches the quantities -> fall back to Customer Code + Material Code only, and the Deal
      card shows "สินค้าไม่ครบ" in bold red.
   PO rows of the same material are added together before the quantity is compared (one Deal item may
   be ordered on two PO rows with different delivery dates, equal or different quantities), and Deal
   items of the same material are added together too. */
const DEAL_SEARCH_STAGES = ['draft/qualification', 'meeting/memo', 'sample&result'];
const dealStageKey = (stage?: string | null) => String(stage || '').replace(/\s+/g, '').toLowerCase();

// A line's Material Code candidates: the code on the PO (OCR/CS) first, then the code mapped by
// Master Mapping / CS -- either may be the Zoho Material Code (the backend tries them in the same order).
function lineCodes(line: DocModel['lines'][number]) {
  return [...new Set([line.extCode, line.materialCode].map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))];
}
const dealItemCode = (it: ZohoDealItem) => String(it.materialCode || '').trim().toLowerCase();

const unitKey = (unit?: string | null) => String(unit || '').trim().toLowerCase();

// A quantity given in `unit`, converted into `base`'s Unit (1 Unit = Conversion Ratio Sub Units,
// same rule as the backend). null = the unit cannot be converted.
function toDealUnit(qty: number, unit: string | null | undefined, base: ZohoDealItem): number | null {
  const from = unitKey(unit);
  const to = unitKey(base.unit);
  if (!from || !to || from === to) return qty;
  const ratio = Number(base.conversionRatio);
  return from === unitKey(base.subUnit) && ratio > 0 ? qty / ratio : null;
}

type DealCodeCheck = {
  lines: DocModel['lines'];
  items: ZohoDealItem[];
  poQty: number | null;
  dealQty: number | null;
  unit: string;
  qtyOk: boolean;
};

// Per Material Code that is on both the PO and the Deal: the PO total vs the Deal total, in the Deal's Unit.
function dealCodeChecks(deal: ZohoDeal, lines: DocModel['lines']) {
  const dealCodes = new Set(deal.items.map(dealItemCode).filter(Boolean));
  const byCode = new Map<string, DocModel['lines']>();
  lines.forEach((line) => {
    const code = lineCodes(line).find((c) => dealCodes.has(c));
    if (code) byCode.set(code, [...(byCode.get(code) || []), line]);
  });
  const total = (values: (number | null)[]) =>
    values.every((v): v is number => v != null) ? values.reduce((sum, v) => sum + v, 0) : null;
  const checks = new Map<string, DealCodeCheck>();
  byCode.forEach((codeLines, code) => {
    const items = deal.items.filter((it) => dealItemCode(it) === code);
    if (!items.length) return;
    const base = items[0];
    const poQty = total(codeLines.map((l) => (num(l.qty) > 0 ? toDealUnit(num(l.qty), l.uom, base) : null)));
    const dealQty = total(items.map((it) => (Number(it.quantity) > 0 ? toDealUnit(Number(it.quantity), it.unit, base) : null)));
    checks.set(code, {
      lines: codeLines, items, poQty, dealQty, unit: base.unit || '',
      qtyOk: poQty != null && dealQty != null && Math.abs(poQty - dealQty) < 0.001,
    });
  });
  return checks;
}

function dealProductMatch(deal: ZohoDeal, lines: DocModel['lines'], requireQuantity = true) {
  let matched = 0;
  let byPoCode = 0; // lines matched by the code on the PO itself (stronger than a mapped code)
  dealCodeChecks(deal, lines).forEach((c, code) => {
    if (requireQuantity && !c.qtyOk) return;
    matched += c.lines.length;
    byPoCode += c.lines.filter((l) => lineCodes(l)[0] === code).length;
  });
  return { matched, byPoCode, total: lines.length, ok: lines.length > 0 && matched === lines.length };
}

const qtyText = (v: number | null) => (v == null ? '?' : v.toLocaleString('en-US', { maximumFractionDigits: 3 }));
const shortQtyStyle: React.CSSProperties = { color: '#b91c1c', fontWeight: 700 };

const dealSentenceStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 14px', margin: '4px 0 12px',
  borderRadius: 10, background: 'var(--brand-soft)',
};

// The Deal's items in the "Change Deal" popup, each marked with whether a document line matches it
// Material Code and quantity are compared for both forecast and non-forecast Deals.
function DealItemsList({ deal, lines }: { deal: ZohoDeal; lines: DocModel['lines'] }) {
  if (!deal.items.length) return <span className="hint">No Deal Items</span>;
  const shown = deal.items.slice(0, 6);
  const checks = dealCodeChecks(deal, lines);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13 }}>
      {shown.map((it, i) => {
        const c = checks.get(dealItemCode(it));
        const hit = !!c?.qtyOk;
        const short = !!c && !c.qtyOk;
        return (
          <span key={i} className="hint" style={short ? shortQtyStyle : undefined}>
            <i className={'fa-solid ' + (hit ? 'fa-check' : short ? 'fa-triangle-exclamation' : 'fa-circle')}
              title={hit ? 'On the PO, Qty matches' : short ? 'On the PO, Qty differs' : 'Not on the PO'}
              style={{ color: hit ? 'var(--brand)' : short ? '#b91c1c' : 'var(--g500)', width: 14, fontSize: hit || short ? undefined : 6, verticalAlign: 'middle' }} />{' '}
            {[it.materialCode, it.materialDescription || it.materialName].filter(Boolean).join(' — ')}
            {it.quantity != null ? ` · ${deal.isWcd ? 'Forecast ' : ''}${num(it.quantity).toLocaleString('en-US')} ${it.unit || ''}` : ''}
            {c && c.lines.length > 1 && ` · PO ${c.lines.length} rows = ${qtyText(c.poQty)} ${c.unit}`}
            {short && ` — สินค้าไม่ครบ (PO ${qtyText(c!.poQty)} / Deal ${qtyText(c!.dealQty)} ${c!.unit})`}
          </span>
        );
      })}
      {deal.items.length > shown.length && <span className="hint">+{deal.items.length - shown.length} more item(s)</span>}
    </div>
  );
}

/* Deal detail popup (29 Oct 2026, redesigned): summary first (stage, WCD, key numbers and dates),
   then the rest of the Deal grouped into small sections, then the Deal Items table. Every filled
   field still appears somewhere; only Zoho's bookkeeping is folded into the footer line. */
const DEAL_NUMERIC = new Set([
  'Grand_Total', 'Sub_Total', 'Total_Quantity', 'Amount', 'Probability', 'Expected_Revenue', 'Quantity', 'Unit_Price',
  'Total_Amount', 'Total_Available', 'SO_Completed', 'SO_Cancelled', 'Price_Sub_Unit', 'Last_Price', 'Conversion_Ratio',
  'Credit_Limit', 'Remaining_Balance', 'Outstanding_Amount',
]);
// Shown in the summary / footer instead of a section.
const DEAL_SUMMARY = new Set([
  'Deal_Name', 'Stage', 'Forecast_Status', 'Deal_Number', 'Grand_Total', 'Sub_Total', 'Total_Quantity', 'Closing_Date',
  'Delivery_Date', 'Created_Time', 'Modified_Time', 'Created_By', 'Modified_By', 'Locked', 'Lock',
  'Stage_Modified_Time', 'Sales_Cycle_Duration', 'Overall_Sales_Duration', 'Account_Code', 'Account_Name', 'Payment_Currency',
]);
const DEAL_SECTIONS: { title: string; apis: string[] }[] = [
  { title: 'Customer', apis: ['Customer_Ref', 'Contact_Name', 'Tax_ID'] },
  { title: 'Terms', apis: ['Payment_Terms', 'Incoterms', 'Type', 'Credit_Limit', 'Remaining_Balance', 'Outstanding_Amount'] },
  { title: 'Sales', apis: ['Owner', 'Probability', 'Expected_Revenue', 'Next_Step', 'Lead_Source', 'Campaign_Source', 'Competitor', 'Reason_For_Loss__s'] },
];
// Deal Items columns in reading order; anything else follows.
const ITEM_ORDER = ['Material_Code', 'Material_Name', 'Description_1', 'Quantity', 'Unit', 'Conversion_Ratio', 'Sub_Unit',
  'Unit_Price', 'Total_Amount', 'Total_Available', 'SO_Completed', 'SO_Cancelled'];

function dealValue(api: string | null | undefined, v: string): string {
  if (!v) return '—';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return `${formatDate(v.slice(0, 10))} ${v.slice(11, 16)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return formatDate(v);
  if (api && DEAL_NUMERIC.has(api) && v.trim() !== '' && !Number.isNaN(Number(v)))
    return Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 });
  return v;
}

function DealDetailModal({ dealId, dealBase, onClose, onBack }: {
  dealId: string | null;
  dealBase: string | null;
  onClose: () => void;
  onBack?: () => void;
}) {
  const [detail, setDetail] = useState<ZohoDealDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dealId) return;
    let cancelled = false;
    setDetail(null);
    setError(null);
    getZohoDealDetail(dealId)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((e) => { if (!cancelled) setError(e?.message || 'Could not read this Deal from Zoho CRM'); });
    return () => { cancelled = true; };
  }, [dealId]);

  const byApi = new Map((detail?.fields || []).map((f) => [f.api || f.label, f]));
  const val = (api: string) => byApi.get(api)?.value || '';
  const wcd = val('Forecast_Status').toLowerCase() === 'yes';
  const used = new Set<string>([...DEAL_SUMMARY, ...DEAL_SECTIONS.flatMap((x) => x.apis)]);
  const sections = [
    ...DEAL_SECTIONS.map((sec) => ({
      title: sec.title,
      rows: sec.apis.map((a) => byApi.get(a)).filter((f): f is NonNullable<typeof f> => !!f),
    })),
    { title: 'Other', rows: (detail?.fields || []).filter((f) => !used.has(f.api || f.label)) },
  ].filter((sec) => sec.rows.length > 0);

  // Items: Material (code, then name) first, then the other columns in reading order. The Unit is
  // shown next to Quantity and the Sub Unit next to Price/Sub Unit, so the table stays narrow.
  const items = detail?.items;
  const apis = items?.apis || items?.columns || [];
  const colIdx = (api: string) => apis.indexOf(api);
  const cell = (r: string[], api: string) => (api && colIdx(api) >= 0 ? r[colIdx(api)] || '' : '');
  const subUnitApi = apis.find((a) => /^Sub_Unit\d*$/i.test(a)) || '';
  const mergedCols = new Set(['Material_Code', 'Material_Name', 'Description_1', 'Unit', subUnitApi]);
  const restCols = apis.map((a, i) => ({ a, i }))
    .filter(({ a }) => !mergedCols.has(a))
    .sort((x, y) => {
      const ox = ITEM_ORDER.indexOf(x.a); const oy = ITEM_ORDER.indexOf(y.a);
      return (ox < 0 ? 999 : ox) - (oy < 0 ? 999 : oy) || x.i - y.i;
    });
  const itemCell = (r: string[], a: string, i: number) => {
    const v = r[i];
    if (!v) return '—';
    if (a === 'Quantity') return [dealValue(a, v), cell(r, 'Unit')].filter(Boolean).join(' ');
    if (a === 'Price_Sub_Unit') return [dealValue(a, v), cell(r, subUnitApi)].filter(Boolean).join(' / ');
    return dealValue(a, v);
  };

  // Key numbers as tiles, all the same size.
  const tiles = [
    { label: 'Customer', value: [val('Account_Code'), val('Account_Name')].filter(Boolean).join(' — ') },
    { label: 'Grand Total', value: val('Grand_Total') ? [dealValue('Grand_Total', val('Grand_Total')), val('Payment_Currency')].filter(Boolean).join(' ') : '' },
    { label: 'Total Qty', value: val('Total_Quantity') ? dealValue('Total_Quantity', val('Total_Quantity')) : '' },
    { label: 'Closing', value: val('Closing_Date') ? dealValue('Closing_Date', val('Closing_Date')) : '' },
    { label: 'Delivery', value: val('Delivery_Date') ? dealValue('Delivery_Date', val('Delivery_Date')) : '' },
  ].filter((t) => t.value);
  const smallTitle: React.CSSProperties = { fontSize: 11, fontWeight: 700, letterSpacing: '.06em', color: 'var(--muted)', margin: 0 };

  return (
    <Modal open={!!dealId} onClose={onClose} wide>
      <ModalHeader title={detail ? detail.dealName : 'Deal details'} onClose={onClose} />
      <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {!detail && !error && <p className="hint">Reading the Deal from Zoho CRM…</p>}
        {error && <p className="hint" style={{ color: 'var(--red)' }}>{error}</p>}
        {detail && (
          <>
            {/* Status: stage, forecast and Deal No. on one line */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {val('Stage') && <span className="badge b-ok">{val('Stage')}</span>}
              <span className={'badge ' + (wcd ? 'b-ok' : 'b-idle')} title={`Forecast Status: ${val('Forecast_Status') || 'blank'}`}>
                {wcd ? 'Forecast (WCD)' : 'No forecast'}
              </span>
              {val('Deal_Number') && (
                <span className="hint" style={{ marginLeft: 'auto' }}>Deal No. <b style={{ color: 'var(--text)' }}>{val('Deal_Number')}</b></span>
              )}
            </div>

            {/* Key numbers */}
            {tiles.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                {tiles.map((t) => (
                  <div key={t.label} style={{
                    minWidth: 0,
                    background: 'var(--line-soft)', borderRadius: 12, padding: '10px 14px',
                  }}>
                    <p style={smallTitle}>{t.label.toUpperCase()}</p>
                    <div style={{ fontWeight: 700, fontSize: 15, marginTop: 2, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{t.value}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Other fields: one box per section, side by side, all the same size */}
            {sections.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                {sections.map((sec) => (
                  <section key={sec.title} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '10px 14px' }}>
                    <p style={{ ...smallTitle, marginBottom: 6 }}>{sec.title.toUpperCase()}</p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(96px, 42%) 1fr', gap: '4px 12px', fontSize: 13, lineHeight: 1.4 }}>
                      {sec.rows.map((f, i) => (
                        <Fragment key={(f.api || f.label) + i}>
                          <span className="hint">{f.label}</span>
                          <span style={{ fontWeight: 600, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{dealValue(f.api, f.value)}</span>
                        </Fragment>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}

            {/* Deal Items */}
            <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <p style={smallTitle}>DEAL ITEMS ({items?.rows.length ?? 0})</p>
              {items && items.rows.length > 0 ? (
                <div className="tw" style={{ overflowX: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ position: 'sticky', left: 0, zIndex: 1, minWidth: 220 }}>Material</th>
                        {restCols.map(({ a, i }) => (
                          <th key={a} style={{ whiteSpace: 'nowrap', textAlign: DEAL_NUMERIC.has(a) ? 'right' : 'left' }}>
                            {a === 'Price_Sub_Unit' ? 'Price / Sub Unit' : items.columns[i]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {items.rows.map((r, ri) => {
                        const code = cell(r, 'Material_Code');
                        const name = cell(r, 'Description_1') || cell(r, 'Material_Name');
                        return (
                          <tr key={ri}>
                            <td style={{ position: 'sticky', left: 0, zIndex: 1, background: 'var(--card)', minWidth: 220, maxWidth: 300 }}>
                              <b style={{ whiteSpace: 'nowrap' }}>{code || '—'}</b>
                              {name && name !== code && (
                                <div className="hint" title={name} style={{ fontSize: 12, lineHeight: 1.35, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {name}
                                </div>
                              )}
                            </td>
                            {restCols.map(({ a, i }) => (
                              <td key={a} style={{
                                whiteSpace: 'nowrap', textAlign: DEAL_NUMERIC.has(a) ? 'right' : 'left', fontVariantNumeric: 'tabular-nums',
                              }}>{itemCell(r, a, i)}</td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="hint">This Deal has no items.</p>
              )}
            </section>
          </>
        )}

        {/* Footer: who/when on the left, actions on the right */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          {detail && (val('Created_Time') || val('Modified_Time')) && (
            <span className="hint" style={{ fontSize: 12, flex: '1 1 260px' }}>
              {val('Created_Time') && <>Created {dealValue('Created_Time', val('Created_Time'))}{val('Created_By') ? ` by ${val('Created_By')}` : ''}</>}
              {val('Modified_Time') && <> · Modified {dealValue('Modified_Time', val('Modified_Time'))}{val('Modified_By') ? ` by ${val('Modified_By')}` : ''}</>}
            </span>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' }}>
            {onBack && <button type="button" className="btn" onClick={onBack}><i className="fa-solid fa-arrow-left" /> Back to Deals</button>}
            {dealId && dealBase && (
              <a className="btn" href={dealBase + encodeURIComponent(dealId)} target="_blank" rel="noopener noreferrer">
                Open in Zoho <i className="fa-solid fa-arrow-up-right-from-square" />
              </a>
            )}
            <button type="button" className="btn primary" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// Short match status for a Deal card in the list (10 Nov 2026).
function DealMatchChip({ deal, lines }: { deal: ZohoDeal; lines: DocModel['lines'] }) {
  const exact = dealProductMatch(deal, lines);
  const byCode = dealProductMatch(deal, lines, false);
  const chip: React.CSSProperties = { alignSelf: 'flex-start' };
  if (exact.ok)
    return <span className="badge b-ok" style={chip}><i className="fa-solid fa-check" /> Material Code and Qty match the PO</span>;
  if (byCode.ok) {
    const short = [...dealCodeChecks(deal, lines).values()].filter((c) => !c.qtyOk);
    return (
      <span className="badge b-warn" style={{ ...chip, ...shortQtyStyle }}>
        <i className="fa-solid fa-triangle-exclamation" /> สินค้าไม่ครบ — {short.map((c) =>
          `PO ${qtyText(c.poQty)} / Deal ${qtyText(c.dealQty)} ${c.unit}`).join(', ')}
      </span>
    );
  }
  return (
    <span className="badge b-idle" style={chip}>
      {byCode.matched} of {byCode.total} PO item{byCode.total === 1 ? '' : 's'} on this Deal (by Material Code)
    </span>
  );
}

function MatchBadge({ deal, lines }: { deal: ZohoDeal; lines: DocModel['lines'] }) {
  const m = dealProductMatch(deal, lines);
  if (!m.ok && dealProductMatch(deal, lines, false).ok) {
    // Every PO material is on this Deal, but the quantities differ: "สินค้าไม่ครบ" in bold red.
    const short = [...dealCodeChecks(deal, lines).values()].filter((c) => !c.qtyOk);
    return (
      <span className="badge b-warn" style={shortQtyStyle}
        title={short.map((c) => `${c.items[0].materialCode}: PO ${qtyText(c.poQty)} / Deal ${qtyText(c.dealQty)} ${c.unit}`).join('\n')}>
        <i className="fa-solid fa-triangle-exclamation" /> สินค้าไม่ครบ — {short.map((c) =>
          `${c.items[0].materialCode} PO ${qtyText(c.poQty)} / Deal ${qtyText(c.dealQty)} ${c.unit}`).join(', ')}
      </span>
    );
  }
  // Plain words (29 Oct 2026): what was compared and how many document items passed.
  const what = 'OCR/CS material codes and combined quantities';
  const items = `${m.total} item${m.total === 1 ? '' : 's'}`;
  const text = m.ok
    ? `All ${items} on the PO: ${what} match this Deal`
    : `Only ${m.matched} of ${items} on the PO: ${what} match this Deal`;
  return (
    <span className={'badge ' + (m.ok ? 'b-ok' : 'b-warn')}
      title="PO lines for the same product are grouped, then compared by OCR/CS material code and combined quantity">
      <i className={'fa-solid ' + (m.ok ? 'fa-check' : 'fa-triangle-exclamation')} /> {text}
    </span>
  );
}

function autoPickDeal(deals: ZohoDeal[], lines: DocModel['lines'], poNo?: string | null, quoteDealId?: string | null, customerCode?: string) {
  // No Deal at all for this customer (Megachem, 11 Nov 2026): "Open a new Deal" is the default.
  // Deals exist but none matches: '' -- CS picks one or opens a new Deal themselves.
  if (deals.length === 0) return NEW_DEAL_ID;
  const sameCustomer = (d: ZohoDeal) =>
    !!customerCode && String(d.accountCode || '').trim().toLowerCase() === customerCode.trim().toLowerCase();
  // The PO quotes Megachem's own Quote No.: that Quote's Deal wins before the product check
  // (27 Oct 2026 rule), whatever its Stage -- as long as it is this customer's Deal.
  const byQuote = quoteDealId ? deals.find((d) => d.id === quoteDealId && sameCustomer(d)) : undefined;
  if (byQuote) return byQuote.id;
  // 1. Customer Code + Stage + Material Code + Qty; 2. else Customer Code + Stage + Material Code.
  const eligible = deals.filter((d) => DEAL_SEARCH_STAGES.includes(dealStageKey(d.stage))
    && !!customerCode && String(d.accountCode || '').trim().toLowerCase() === customerCode.trim().toLowerCase());
  const po = String(poNo || '').trim().toLowerCase();
  const exact = eligible.filter((d) => dealProductMatch(d, lines).ok);
  // Exact quantity first; otherwise require all material codes and show the quantity warning.
  const productMatches = eligible.filter((d) => dealProductMatch(d, lines, false).ok);

  const hits = exact.length ? exact : productMatches;
  if (!hits.length) return ''; // Wrong/missing codes require review, never silently create a Deal.
  const refMatch = (d: ZohoDeal) => (po && String(d.customerRef || '').trim().toLowerCase() === po ? 1 : 0);
  const created = (d: ZohoDeal) => Date.parse(String(d.createdTime || '')) || 0;
  return [...hits].sort((a, b) => Number(b.id === quoteDealId) - Number(a.id === quoteDealId)
    || dealProductMatch(b, lines, false).matched - dealProductMatch(a, lines, false).matched
    || dealProductMatch(b, lines, false).byPoCode - dealProductMatch(a, lines, false).byPoCode
    || refMatch(b) - refMatch(a) || created(b) - created(a))[0].id;
}

function ZohoDealCard({
  no,
  customerCode,
  doc,
  selectedId,
  onSelectId,
  onDealResolved,
}: {
  no: number;
  customerCode?: string;
  doc: DocModel;
  /** Controlled from DocumentPage (rather than local state) so the "Send to Zoho" confirmation
   *  knows which Deal is currently picked. */
  selectedId: string;
  onSelectId: (id: string) => void;
  /** Reports the full resolved Deal record (incl. its Deal Items) up to MappingCards as soon as
   *  it's known, so the "Material — Row N" cards below can offer the AI-suggested-match tool
   *  against this Deal's own Items without re-fetching the Deals list themselves. */
  onDealResolved?: (deal: ZohoDeal | null) => void;
}) {
  // Looked up by the customer's own code (Account_Code on the Deal record) -- deliberately NOT
  // the Zoho Account id used by ZohoSoldToAddressPanel/ShipTo above, so this works even when the
  // Master Customer row's Zoho account link is missing or stale (see ZohoDealClient.
  // FindOpenDealsByAccountCodeAsync).
  const [deals, setDeals] = useState<ZohoDeal[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual fallback search (by Deal Name) for when the Account_Code lookup below finds no open
  // Deal -- see the "Can't find it?" box rendered in the empty-state branch further down, and
  // ZohoDealClient.SearchByNameAsync for why this can find Deals the automatic lookup can't
  // (wrong/blank Account_Code, or an already-Closed stage).
  const [manualQuery, setManualQuery] = useState('');
  const [manualSearching, setManualSearching] = useState(false);
  const [manualResults, setManualResults] = useState<ZohoDeal[] | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);

  // true once the person picks a Deal themselves (dropdown, AI match, manual search) -- the
  // automatic product-based pick (autoPickDeal) then stops overriding their choice.
  const userPicked = useRef(false);
  // "Change Deal" list open/closed, and the Zoho web address a Deal opens at (dealBase + id).
  const [listOpen, setListOpen] = useState(false);
  const [dealFilter, setDealFilter] = useState('');
  // Deal list shown on the card itself (10 Nov 2026): while no Deal is chosen, or after "Change".
  const [changing, setChanging] = useState(false);
  // Deal detail popup: which Deal, and whether it was opened from the "Change Deal" list (Back returns there).
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailFromList, setDetailFromList] = useState(false); // the Deal ticked in the "Change Deal" popup, until "Use this Deal"
  const [dealBase, setDealBase] = useState<string | null>(null);
  useEffect(() => {
    getZohoWebLinks().then((r) => setDealBase(r.dealBase)).catch(() => setDealBase(null));
  }, []);
  const pickByUser = (id: string) => {
    userPicked.current = true;
    onSelectId(id);
  };
  // The Megachem Quote No. the PO refers to, if any, and that Quote's Deal (27 Oct 2026).
  const quoteRefs = docQuoteRefs(doc.header as Record<string, unknown>, doc.lines);
  const quoteRefsKey = quoteRefs.join(',');
  const [quoteRef, setQuoteRef] = useState<{ quoteNo: string; dealId?: string | null; stage?: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setQuoteRef(null);
    (async () => {
      for (const no of quoteRefs) {
        try {
          const q = await getZohoQuoteByNo(no);
          // A Completed Quote is never reused (11 Nov 2026), so its Deal is not preferred either.
          const done = (q.stage || '').trim().toLowerCase() === 'completed';
          if (!cancelled) setQuoteRef({ quoteNo: q.quoteNo || no, dealId: done ? null : q.dealId, stage: q.stage });
          return;
        } catch { /* not a Zoho Quote No. -- try the next */ }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteRefsKey]);
  const linesKey = doc.lines.map((l) => [l.extCode ?? '', l.materialCode ?? '', l.desc ?? '', l.qty, l.uom].join('|')).join(';');

  useEffect(() => {
    setManualQuery('');
    setManualResults(null);
    setManualError(null);
    if (!customerCode) {
      setDeals(null);
      onSelectId('');
      return;
    }
    let cancelled = false;
    // Drop the previous customer's Deal straight away (12 Oct 2026): while the new lookup runs --
    // or if it fails -- nothing stays selected, so Send can't create the order on the old
    // customer's Deal. The new list re-selects the same Deal if it belongs to this customer too.
    setListOpen(false);
    setChanging(false);
    const keep = userPicked.current ? selectedId : '';
    userPicked.current = false;
    setDeals(null);
    onSelectId('');
    setLoading(true);
    setError(null);
    getZohoDealsByAccountCode(customerCode)
      .then((r) => {
        if (cancelled) return;
        setDeals(r.deals);
        // A Deal the person chose stays chosen; otherwise the system picks by products (autoPickDeal).
        // No Deal at all for this customer: autoPickDeal returns "Open a new Deal" (11 Nov 2026).
        if (keep && r.deals.some((d) => d.id === keep)) {
          userPicked.current = true;
          onSelectId(keep);
        } else {
          onSelectId(autoPickDeal(r.deals, doc.lines, doc.header.poNo, quoteRef?.dealId, customerCode));
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Zoho CRM lookup failed');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerCode]);

  // Re-check the automatic pick when the document's lines change (e.g. after Mapping fills in the
  // material codes), as long as the person hasn't chosen a Deal themselves.
  useEffect(() => {
    if (!deals || userPicked.current) return;
    onSelectId(autoPickDeal(deals, doc.lines, doc.header.poNo, quoteRef?.dealId, customerCode));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deals, linesKey, doc.header.poNo, quoteRef?.dealId]);

  // The Deal of the Quote No. on the PO is not in the list (e.g. its Stage moved on after "Convert
  // to Quote", so the by-account-code lookup filtered it out): fetch it, add it and select it --
  // only for this customer's Deal, and not when that Quote is already Completed (11 Nov 2026).
  useEffect(() => {
    const dealId = quoteRef?.dealId;
    if (!deals || !dealId || userPicked.current || deals.some((d) => d.id === dealId)) return;
    if ((quoteRef?.stage || '').trim().toLowerCase() === 'completed') return;
    let cancelled = false;
    getZohoDealById(dealId)
      .then((d) => {
        if (cancelled || userPicked.current || !d?.id) return;
        if (!customerCode || String(d.accountCode || '').trim().toLowerCase() !== customerCode.trim().toLowerCase()) return;
        setDeals((prev) => (prev && !prev.some((x) => x.id === d.id) ? [d, ...prev] : prev));
        onSelectId(d.id);
      })
      .catch(() => { /* not readable -- keep the normal pick */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deals, quoteRef?.dealId, quoteRef?.stage, customerCode]);

  const hint = (text: string) => <div className="hint" style={{ padding: '6px 0' }}>{text}</div>;
  const deal = deals?.find((d) => d.id === selectedId);
  const { ocrProviders } = useMeta();
  const [aiOpen, setAiOpen] = useState(false);

  const runManualDealSearch = () => {
    const q = manualQuery.trim();
    if (!q) return;
    setManualSearching(true);
    setManualError(null);
    searchZohoDeals(q)
      .then((r) => setManualResults(r.deals))
      .catch((e) => setManualError(e?.message || 'Zoho CRM search failed'))
      .finally(() => setManualSearching(false));
  };

  // Picking a manual-search result adds it into `deals` (so the usual comparison view below just
  // renders it like any auto-found Deal) and selects it -- even when its Account_Code doesn't
  // match this document's customer, or its Stage is Closed, since the person is choosing it on
  // purpose after seeing why the automatic lookup missed it.
  const selectPickedDeal = (d: ZohoDeal) => {
    userPicked.current = true;
    setDeals((prev) => [d, ...(prev || []).filter((x) => x.id !== d.id)]);
    onSelectId(d.id);
    setManualResults(null);
    setManualQuery('');
  };

  useEffect(() => {
    onDealResolved?.(deal ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal]);

  // "Ask AI to match" for the Deal: give the AI the document's own header (Customer PO, delivery
  // date) plus a one-line summary of its materials, and let it judge which open Deal this document
  // belongs to. The person still confirms by clicking "Use this record" -- the AI only advises.
  const dealDocFields: CompareField[] = [
    { label: 'Customer PO No.', value: doc.header.poNo },
    { label: 'Delivery Date', value: doc.header.deliveryDate },
    { label: 'Materials (from document)', value: doc.lines.map((l) => l.desc || l.extCode).filter(Boolean).join('; ') },
  ];
  const dealCandidates: CompareCandidateItem<ZohoDeal>[] = (deals || []).map((d) => ({
    id: d.id,
    label: d.dealName,
    fields: [
      { label: 'Deal Name', value: d.dealName },
      { label: 'Stage', value: d.stage },
      { label: 'Customer PO / Ref', value: d.customerRef },
      { label: 'Delivery Date', value: d.deliveryDate },
      { label: 'Materials (Deal Items)', value: d.items.map((it) => it.materialName || it.materialCode).filter(Boolean).join('; ') },
    ],
    raw: d,
  }));

  // Deals in the order they are offered (10 Nov 2026): code + quantity match first, then code match,
  // then the rest; newest first within each. Up to INLINE_DEALS on the card, the rest under "See more".
  const INLINE_DEALS = 5;
  const created = (d: ZohoDeal) => Date.parse(String(d.createdTime || '')) || 0;
  const rankedDeals = [...(deals || [])].sort((a, b) =>
    Number(dealProductMatch(b, doc.lines).ok) - Number(dealProductMatch(a, doc.lines).ok)
    || Number(dealProductMatch(b, doc.lines, false).ok) - Number(dealProductMatch(a, doc.lines, false).ok)
    || dealProductMatch(b, doc.lines, false).matched - dealProductMatch(a, doc.lines, false).matched
    || created(b) - created(a));
  const showList = changing || !selectedId;
  const choose = (id: string) => {
    pickByUser(id);
    setChanging(false);
    setListOpen(false);
  };

  // Deal list (10 Nov 2026, simplified): one card per Deal; click a card to use that Deal. The chosen
  // card has a green border and a filled radio. Details / Open in Zoho sit on the right of each card.
  const dealRowStyle = (on: boolean, dashed = false): React.CSSProperties => ({
    display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 14px', cursor: 'pointer', textAlign: 'left',
    border: `1px ${dashed && !on ? 'dashed' : 'solid'} ${on ? 'var(--brand)' : 'var(--line)'}`, borderRadius: 12,
    background: on ? 'var(--brand-soft)' : 'transparent',
  });
  const radio = (on: boolean) => (
    <i className={on ? 'fa-solid fa-circle-dot' : 'fa-regular fa-circle'}
      style={{ color: on ? 'var(--brand)' : 'var(--g500)', marginTop: 3, fontSize: 16 }} />
  );
  const onKeyPick = (id: string) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(id); }
  };
  const dealRow = (d: ZohoDeal, fromModal: boolean) => {
    const on = d.id === selectedId;
    return (
      <div key={d.id} role="radio" aria-checked={on} tabIndex={0} style={dealRowStyle(on)}
        onClick={() => choose(d.id)} onKeyDown={onKeyPick(d.id)}>
        {radio(on)}
        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <b style={{ overflowWrap: 'anywhere' }}>{d.dealName}</b>
            <span className="badge b-idle">{d.stage}</span>
            <span className={'badge ' + (d.isWcd ? 'b-ok' : 'b-idle')}>{d.isWcd ? 'Forecast (WCD)' : 'No forecast'}</span>
          </div>
          <DealMatchChip deal={d} lines={doc.lines} />
          <DealItemsList deal={d} lines={doc.lines} />
          <span className="hint" style={{ fontSize: 12 }}>
            Customer Ref: {d.customerRef || '—'}{d.createdTime ? ` · Created ${formatDate(d.createdTime)}` : ''}
          </span>
        </div>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
          <button type="button" className="btn sm" title="Show everything on this Deal"
            onClick={() => { if (fromModal) setListOpen(false); setDetailFromList(fromModal); setDetailId(d.id); }}>
            <i className="fa-solid fa-circle-info" /> Details
          </button>
          {dealBase && (
            <a className="btn sm" href={dealBase + encodeURIComponent(d.id)} target="_blank" rel="noopener noreferrer"
              title="Open this Deal in Zoho CRM" aria-label="Open this Deal in Zoho CRM">
              <i className="fa-solid fa-arrow-up-right-from-square" />
            </a>
          )}
        </span>
      </div>
    );
  };
  const newDealRow = () => {
    const on = selectedId === NEW_DEAL_ID;
    return (
      <div role="radio" aria-checked={on} tabIndex={0} style={dealRowStyle(on, true)}
        onClick={() => choose(NEW_DEAL_ID)} onKeyDown={onKeyPick(NEW_DEAL_ID)}>
        {radio(on)}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <b><i className="fa-solid fa-plus" /> Open a new Deal</b>
          <span className="hint">None of these fit — no forecast (Forecast Status No), Stage “Sales Order Created”</span>
        </div>
      </div>
    );
  };

  // The Deal list on the card: up to INLINE_DEALS Deals + "Open a new Deal"; "Show all" for the rest.
  const inlineList = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b>Choose the Deal for this Sales Order</b>
        <span className="hint">— click a Deal to use it ({rankedDeals.length} open in Zoho)</span>
        <span style={{ flex: 1 }} />
        {changing && !!selectedId && (
          <button type="button" className="btn sm" onClick={() => setChanging(false)}>Keep current Deal</button>
        )}
      </div>
      {!selectedId && (
        <div style={{ color: '#b91c1c', fontWeight: 700 }}>
          ไม่พบ Deal ที่รหัสสินค้าตรงกับ OCR/CS — ตรวจสอบรหัสใน Deal แล้วเลือก Deal เอง
        </div>
      )}
      {rankedDeals.slice(0, INLINE_DEALS).map((d) => dealRow(d, false))}
      {newDealRow()}
      {rankedDeals.length > INLINE_DEALS && (
        <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }}
          onClick={() => { setDealFilter(''); setListOpen(true); }}>
          Show all {rankedDeals.length} Deals…
        </button>
      )}
    </div>
  );

  return (
    <div className="cmp-card">
      <div className="cmp-head">
        <span className="cmp-no">{no}</span>
        <b>Deal (Zoho)</b>
        {loading ? (
          <span className="badge b-idle">Reading…</span>
        ) : !customerCode ? (
          <span className="badge b-idle">Waiting for customer</span>
        ) : selectedId === NEW_DEAL_ID ? (
          <span className="badge b-idle"><i className="fa-solid fa-plus" /> New Deal · No forecast</span>
        ) : deal ? (
          <span className="badge b-ok"><i className="fa-solid fa-check" /> Deal selected</span>
        ) : null}
        <span className="hint">Next step: pick the Deal this document's Sales Order belongs to</span>
        <div className="sp" />
        {deals && deals.length > 1 && (
          <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => setAiOpen(true)}>
            <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
          </button>
        )}
      </div>
      <div className="cmp-body" style={{ display: 'block' }}>
        {!customerCode
          ? hint('A customer must be specified first')
          : loading
          ? hint('Reading open Deals from Zoho CRM…')
          : error
          ? hint('Could not read Zoho CRM: ' + error)
          : !deals || deals.length === 0
          ? (
              <>
                {hint('ไม่พบ Deal ใน Stage Draft/Qualification, Meeting/Memo หรือ Sample & Result สำหรับ Customer Code นี้ กรุณาตรวจสอบข้อมูลก่อนเลือกสร้าง Deal ใหม่')}
                <div style={{ marginTop: 4 }}>
                  <div className="hint">
                    Not seeing it? A Deal you added won't show here if its Account wasn't linked
                    (so its Account Code doesn't match this customer), or if its Stage is already
                    Closed. Search by Deal name, customer code or description to check:
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="search"
                      className="txt"
                      style={{ minWidth: 240 }}
                      value={manualQuery}
                      onChange={(e) => setManualQuery(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') runManualDealSearch(); }}
                      placeholder="Deal name, customer code or description"
                      aria-label="Search Deal by name in Zoho CRM"
                    />
                    <button className="btn sm" onClick={runManualDealSearch} disabled={!manualQuery.trim() || manualSearching}>
                      <i className="fa-solid fa-magnifying-glass" /> {manualSearching ? 'Searching…' : 'Search'}
                    </button>
                  </div>
                  {manualError && <div className="hint" style={{ padding: '6px 0' }}>Zoho CRM search is temporarily unavailable.</div>}
                  {manualResults && manualResults.length === 0 && hint('No Deal matches that name in Zoho CRM')}
                  {manualResults && manualResults.length > 0 && (
                    <table className="cmp" style={{ marginTop: 6 }}>
                      <tbody>
                        {manualResults.map((d) => (
                          <tr key={d.id}>
                            <td>
                              <b>{d.dealName}</b>{' '}
                              <span className="badge b-idle">{d.stage}</span>
                              {d.accountCode && d.accountCode !== customerCode && (
                                <div className="hint">
                                  Account Code in Zoho: {d.accountCode} (this document's customer code: {customerCode})
                                </div>
                              )}
                            </td>
                            <td>
                              <button className="btn sm primary" onClick={() => selectPickedDeal(d)}>
                                Use this Deal
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                {/* No Deal for this customer: CS may still open a new Deal (not WCD) after checking. */}
                <div style={{ marginTop: 12 }}>{newDealRow()}</div>
              </>
            )
          : showList
          ? inlineList
          : (
            <>
              {/* Deal in one line (27 Oct 2026, Megachem's option C): which Deal this Sales Order uses,
                  a link to it in Zoho, and "Change…" -- the other Deals are picked in a popup. */}
              <div style={dealSentenceStyle}>
                <i className={'fa-solid ' + (deal ? 'fa-circle-check' : 'fa-circle-plus')} style={{ color: 'var(--brand)', fontSize: 18 }} />
                <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {deal ? (
                      <>
                        <span>Using Deal</span>
                        <b style={{ overflowWrap: 'anywhere' }}>{deal.dealName}</b>
                        <span className={'badge ' + (deal.isWcd ? 'b-ok' : 'b-idle')}>{deal.isWcd ? 'Forecast (WCD)' : 'No forecast'}</span>
                        <MatchBadge deal={deal} lines={doc.lines} />
                      </>
                    ) : selectedId === NEW_DEAL_ID ? (
                      <>
                        <b>A new Deal will be opened</b>
                        <span className="badge b-idle">No forecast</span>
                      </>
                    ) : (
                      <b style={{ color: '#b91c1c' }}>ไม่พบ Deal ที่รหัสสินค้าตรงกับ OCR/CS — ตรวจสอบรหัสใน Deal</b>
                    )}
                  </div>
                  <span className="hint">
                    {userPicked.current
                      ? 'Chosen by you'
                      : deal
                      ? quoteRef?.dealId === deal.id
                        ? `Picked automatically — the PO refers to Quote ${quoteRef.quoteNo}, which is on this Deal`
                        : dealProductMatch(deal, doc.lines).ok
                          ? 'Picked automatically — Customer Code, Material Code and Quantity match'
                          : 'Picked automatically by Customer Code and Material Code — Quantity is different (สินค้าไม่ครบ), please review before sending'
                      : selectedId === NEW_DEAL_ID
                      ? 'None of the open Deals has this document\'s products — Forecast Status No, Stage “Sales Order Created”'
                      : ''}
                  </span>
                </div>
                {deal && (
                  <button type="button" className="btn sm" onClick={() => { setDetailFromList(false); setDetailId(deal.id); }}>
                    <i className="fa-solid fa-circle-info" /> Details
                  </button>
                )}
                <button type="button" className="btn sm" onClick={() => setChanging(true)}>
                  Change… <span className="hint">({deals.length} open)</span>
                </button>
              </div>
              {deal && (
            <>
              <RowMapTable
                docLabel="Document"
                srcLabel={deal.dealName}
                rows={[
                  {
                    label: 'Customer PO No.',
                    docValue: doc.header.poNo,
                    srcValue: deal.customerRef,
                    match: strEq(doc.header.poNo, deal.customerRef),
                  },
                  {
                    label: 'Delivery Date',
                    docValue: doc.header.deliveryDate,
                    srcValue: deal.deliveryDate,
                    match: strEq(doc.header.deliveryDate, deal.deliveryDate),
                  },
                ]}
              />
            </>
            )}
            </>
          )}
      </div>
      <Modal open={listOpen} onClose={() => setListOpen(false)} wide>
        <ModalHeader title={`All Deals (${rankedDeals.length})`} onClose={() => setListOpen(false)} />
        <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input type="search" className="input" aria-label="Search Deals by code, name or description"
            placeholder="Deal / Material code, name or description…"
            value={dealFilter} onChange={(e) => setDealFilter(e.target.value)} />
          <span className="hint">Click a Deal to use it.</span>
          <div role="radiogroup" aria-label="Deal for this Sales Order" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rankedDeals.map((d) => {
              const q = dealFilter.trim().toLocaleLowerCase();
              const values = [d.dealName, d.accountCode, ...d.items.flatMap((it) =>
                [it.materialCode, it.materialName, it.materialDescription])];
              const score = !q ? 1 : d.items.some((it) => it.materialCode?.trim().toLocaleLowerCase() === q) ? 1000
                : values.some((v) => v?.toLocaleLowerCase().includes(q)) ? 100 : 0;
              return { d, score };
            }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).map(({ d }) => dealRow(d, true))}
            {newDealRow()}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setListOpen(false)}>Close</button>
          </div>
        </div>
      </Modal>
      <DealDetailModal
        dealId={detailId}
        dealBase={dealBase}
        onClose={() => setDetailId(null)}
        onBack={detailFromList ? () => { setDetailId(null); setListOpen(true); } : undefined}
      />
      <CompareModal<ZohoDeal>
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Suggested Match — which Deal does this document belong to?"
        docFields={dealDocFields}
        candidates={dealCandidates}
        providers={ocrProviders || []}
        onUse={(d) => {
          pickByUser(d.id);
          setAiOpen(false);
        }}
      />
    </div>
  );
}

function qtyTxt(n: unknown) {
  return num(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

/* GLC Sales Order, per line: pick which sales person handled/verified THIS line's mapping. The value
   is a SAP custom Person ID (YY1_SDSalesEmployeeI_SDI). It's auto-filled from the Sales Order history
   of this customer+material (shown as the "From history" hint) and can be changed here from the full
   list (DB master + live SAP). Person IDs that aren't in the list yet (the current value, or the
   suggestion) are still offered so nothing is lost. */
/* Customer candidates (7 Oct 2026): when the mapping can't tell which of several master customer
   codes is meant (the same name or Tax ID sits on more than one code, e.g. two branches of one
   company), list those codes from Master Mapping so the person picks one directly — with a pointer
   to Search SAP/Zoho or "Select master mapping" when none of them is right. */
function CustomerCandidatesPanel({
  codes,
  masters,
  companyCode,
  isMgt,
  disabled,
  onPick,
  suggestOnly,
}: {
  codes: string[];
  masters: MastersData;
  companyCode: string;
  isMgt?: boolean;
  disabled?: boolean;
  onPick: (code: string) => void;
  /** true = a code is already matched; these are only other codes with the same Tax ID. */
  suggestOnly?: boolean;
}) {
  const s = (v: unknown) => String(v ?? '').trim();
  const items = codes.map((code) => {
    const rows = masters.customers.filter((c) => s(c.ComcompyCodeSAP) === code && s(c.SalesOrg) === companyCode);
    const docNames = [...new Set(rows.map((r) => s(r.CompanyName)).filter(Boolean))];
    const sapName = rows.map((r) => s(r.CompanyNameSAP)).find(Boolean) || '';
    const taxId = rows.map((r) => s(r.TaxId)).find(Boolean) || '';
    const shipTos = masters.shiptos.filter((x) => s(x.SalesOrg) === companyCode && s(x.CustomerCode) === code);
    return { code, rows, docNames, sapName, taxId, shipTos };
  });
  return (
    <div style={{ padding: '6px 0' }}>
      <div className="hint" style={{ marginBottom: 6 }}>
        {suggestOnly ? (
          <>
            <i className="fa-solid fa-lightbulb" /> Other code{codes.length > 1 ? 's' : ''} in Master Mapping with the
            same Tax ID — switch only if the match above is wrong:
          </>
        ) : (
          <>
            <i className="fa-solid fa-triangle-exclamation" /> This customer matches <b>{codes.length}</b> codes in
            Master Mapping — pick the right one:
          </>
        )}
      </div>
      <table className="cmp">
        <tbody>
          {items.map((it) => (
            <tr key={it.code}>
              <td>
                <b>{it.code}</b>
                {it.sapName ? <> — {it.sapName}</> : null}
                {it.docNames.length > 0 && <div className="hint">Name on documents: {it.docNames.join(' / ')}</div>}
                {it.taxId && <div className="hint">Tax ID: {it.taxId}</div>}
                <CandidateSoldToAddress code={it.code} rows={it.rows} isMgt={isMgt} />
                <div className="hint">
                  Ship-to:{' '}
                  {it.shipTos.length === 0
                    ? 'none on file'
                    : it.shipTos.slice(0, 3).map((x) => s(x.ShipToName) || s(x.SapShipToCode)).join(' / ') +
                      (it.shipTos.length > 3 ? ` (+${it.shipTos.length - 3} more)` : '')}
                </div>
              </td>
              <td>
                <button className={'btn sm' + (suggestOnly ? '' : ' primary')} disabled={disabled} onClick={() => onPick(it.code)}>
                  {suggestOnly ? 'Switch to this' : 'Use this'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!suggestOnly && (
      <small className="master-field-help">
        None of these? Use “{isMgt ? 'Search Zoho' : 'Search SAP'}” above, or pick from “-- Select master mapping --”.
        The name on this document will be remembered for the code you choose.
      </small>
      )}
    </div>
  );
}

/* The customer's own (Sold-to / billing) address for one candidate code — not a Ship-to — so two
   codes with the same name and Tax ID (head office vs branch) can be told apart. Taken from the
   Customer master row when it was saved with an address (Use & Save from SAP/Zoho fills
   HouseNumber/Street.../PostCode), otherwise read live: Zoho Account Sold-to for MGT, the SAP
   Business Partner address for GLC. */
const joinAddress = (parts: unknown[]) => parts.map((p) => String(p ?? '').trim()).filter(Boolean).join(' ');

function CandidateSoldToAddress({ code, rows, isMgt }: { code: string; rows: Record<string, any>[]; isMgt?: boolean }) {
  const fromMaster =
    rows
      .map((r) => joinAddress([r.HouseNumber, r.Street, r.Street2, r.Street3, r.Street4, r.Street5, r.District, r.DifferenceCity, r.City, r.PostCode]))
      .find(Boolean) || '';
  const [live, setLive] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');

  useEffect(() => {
    if (fromMaster || !code) return;
    let cancelled = false;
    setState('loading');
    const stripZeros = (v: string) => v.replace(/^0+/, '');
    const lookup: Promise<string> = isMgt
      ? getZohoAccountSoldToByCode(code).then((i) =>
          i
            ? joinAddress([i.houseNumber, i.street, i.street2, i.street3, i.street4, i.street5, i.district, i.differenceCity, i.city, i.postCode]) ||
              String(i.address ?? '').trim()
            : '',
        )
      : searchSapBusinessPartner({ code, top: 5 }).then((r) => {
          const bp = r.results.find((b) => stripZeros(String(b.businessPartnerId ?? '')) === stripZeros(code));
          return bp
            ? joinAddress([bp.addressHouseNumber, bp.addressStreet, bp.addressStreet2, bp.addressStreet3, bp.addressStreet4, bp.addressStreet5,
                bp.addressDistrict, bp.addressDifferenceCity, bp.addressCity, bp.addressPostalCode])
            : '';
        });
    lookup
      .then((a) => { if (!cancelled) { setLive(a); setState('done'); } })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [code, fromMaster, isMgt]);

  const text = fromMaster || live;
  return (
    <div className="hint">
      Address:{' '}
      {text
        ? text
        : state === 'loading'
          ? `reading from ${isMgt ? 'Zoho CRM' : 'SAP'}…`
          : state === 'error'
            ? `${isMgt ? 'Zoho CRM' : 'SAP'} is not available right now`
            : 'none on file'}
    </div>
  );
}

function SalesEmployeePicker({
  value,
  suggestion,
  list,
  disabled,
  onChange,
}: {
  value: string;
  suggestion?: SapSalesEmployeeSuggestion | null;
  list: SapSalesEmployee[];
  disabled?: boolean;
  onChange: (personId: string) => void;
}) {
  const nameById = new Map<string, string>();
  for (const e of list) if (e.name) nameById.set(e.personId, e.name);
  const salesGroupOf = (id: string) => list.find((e) => e.personId === id)?.salesGroup || '';
  const salesGroup = value ? salesGroupOf(value) : '';
  if (suggestion?.personId && suggestion.name) nameById.set(suggestion.personId, suggestion.name);

  const label = (id: string) => {
    const nm = nameById.get(id);
    return nm ? `${id} — ${nm}` : id;
  };

  // Options: every list entry, plus the current value and the suggestion if they're not in the list.
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id?: string | null) => { if (id && !seen.has(id)) { seen.add(id); ids.push(id); } };
  add(value);
  if (suggestion?.personId) add(suggestion.personId);
  for (const e of list) add(e.personId);

  const suggestionMatches = !!suggestion?.personId && suggestion.personId === value;

  return (
    <div className="cmp-sub">
      <div className="cmp-head">
        <b>Sales Employee — this line</b>
        {value ? (
          <span className="badge b-ok" style={{ marginLeft: 8 }}>
            <i className="fa-solid fa-user-check" /> {label(value)}
          </span>
        ) : (
          <span className="badge b-idle" style={{ marginLeft: 8 }}>Not selected</span>
        )}
        {value && (
          <span
            className={'badge ' + (salesGroup ? 'b-ok' : 'b-warn')}
            style={{ marginLeft: 8 }}
            title="Sales Group = this person's Division in Ms_User. The Sales Order header uses the first line's Sales Group."
          >
            <i className="fa-solid fa-people-group" /> Sales Group: {salesGroup || 'not set'}
          </span>
        )}
      </div>
      <div className="cmp-body" style={{ display: 'block' }}>
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          style={{ maxWidth: 360, width: '100%' }}
        >
          <option value="">-- Select sales employee --</option>
          {ids.map((id) => (
            <option key={id} value={id}>{label(id)}</option>
          ))}
        </select>
        {suggestion?.personId ? (
          <small className="master-field-help">
            From history: <b>{label(suggestion.personId)}</b>
            {suggestion.salesOrder ? ` · SO ${suggestion.salesOrder}` : ''}
            {suggestion.creationDate ? ` · ${suggestion.creationDate}` : ''}
            {!suggestionMatches && !disabled && (
              <>
                {' '}
                <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => onChange(suggestion.personId)}>
                  Use this
                </button>
              </>
            )}
          </small>
        ) : (
          <small className="master-field-help">
            No sales-employee history for this customer and material — pick from the full list
          </small>
        )}
      </div>
    </div>
  );
}

interface Props {
  doc: DocModel;
  map: MapResult;
  masters: MastersData;
  companyCode: string;
  plant: string;
  posted: boolean;
  onManualHeader: (key: string, value: string) => void;
  /** GLC: persist SO header fields onto the document (so the SAP payload uses them) and re-map —
   *  the chosen sales area's DistributionChannel / Division / Sales Group. (The Sales Employee is now
   *  recorded per line via onSetLineSalesEmployee below, not as a header override.) */
  onSetSalesArea: (fields: { distChannel?: string; division?: string; salesGroup?: string }) => void;
  onManualLine: (i: number, value: string) => void;
  onQuickAddVendor: () => void;
  onQuickAddCustomer: () => void;
  onQuickAddShipTo: () => void;
  onQuickAddMaterial: (i: number) => void;
  onUseSapMaterial: (i: number, material: SapMaterial) => void;
  onAddUomRule: (i: number) => void;
  /** GLC Sales Order: mark a line as a freight charge (sent as the Freight condition, not an item),
   *  as an item, or '' = let the system decide from the line's wording (utils/soCharges). */
  onSetLineCharge?: (i: number, value: 'freight' | 'item' | '') => void;
  /** Confirm a row added after the last mapping run (Add Row): runs the mapping again so the new
   *  row gets matched, without scrolling the page. */
  onConfirmLine?: () => void;
  /** GLC Sales Order only: the full Sales Employee pick list (DB master + live SAP), the per-line
   *  history suggestion (who handled this customer+material last time), and the setter that stores
   *  the chosen Person ID on the line (extra.salesEmployee → SAP item field YY1_SDSalesEmployeeI_SDI). */
  salesEmployees?: SapSalesEmployee[];
  lineSalesEmpSuggest?: Record<number, SapSalesEmployeeSuggestion | null>;
  onSetLineSalesEmployee?: (i: number, personId: string) => void;
  /** "Fetch unit conversion from SAP" — for a material that's already matched locally but has no/wrong Unit
   *  Conversion rule: fetches SAP's live pack size for the matched material and opens the same
   *  editable confirm-and-save popup as onUseSapMaterial's step 2, pre-filled with it. Unlike
   *  onAddUomRule (blank/manual entry), this one calls out to SAP first — the automatic-fetch
   *  counterpart for materials that never go through the "Data from SAP" panel below because
   *  they're already matched (that panel only renders when r.status === 'fail'). */
  onFetchSapUom?: (i: number) => void;
  onUseSapCustomer: (bp: SapBusinessPartner) => void;
  onUseSapVendor: (bp: SapBusinessPartner) => void;
  /** The matched vendor's abbreviation (ocr.Vendor.ShortName), '' when none yet. */
  vendorShortName?: string;
  /** Saves the abbreviation the user typed onto the vendor master. */
  onSaveVendorShortName?: (vendorCode: string, abbr: string) => void;
  onUseZohoAccount: (acc: ZohoAccount) => void;
  /** AI-driven "press Search Zoho": opens the customer search panel and runs this query. */
  customerSearchSignal?: { query: string; nonce: number };
  /** true when the signed-in user's company is MGT — routes Customer matching to Zoho CRM
   *  instead of SAP (see DocumentPage, which reads primaryCompany.companyCode via AppLayout's
   *  Outlet context). */
  isMgt?: boolean;
  /** Called when a Customer search finds more than one candidate — DocumentPage turns this into
   *  a message in the existing "Chat to Fix Data" box so the person can resolve it by chatting,
   *  as well as (still) by clicking "Use & Save" on one of the rows shown directly below. */
  onProposeMatch?: (proposal: CustomerMatchProposal) => void;
  /** Called when a Customer search stops being ambiguous (0 or 1 result) — clears any pending
   *  chat-driven match question so it doesn't linger once it's moot. */
  onClearMatch?: () => void;
  /** MGT/Zoho only: creates the local Ship-to master row from the matched Customer's own Zoho
   *  Account ship-to fields and applies it — see ZohoShipToPanel. */
  onUseZohoShipTo?: (info: ZohoShipToInfo, accountId: string) => void;
  /** GLC/SAP only: creates the local Ship-to master row from a chosen SAP
   *  A_CustSalesPartnerFunc partner-function link and applies it — see SapShipToPanel. */
  onUseSapShipTo?: (link: SapPartnerFunctionLink) => void;
  /** MGT/Zoho only: which Deal (by Zoho record id) is currently picked on the Deal card --
   *  lifted up to DocumentPage so its "Send to Zoho" confirmation knows which Deal to link the
   *  new Sales Order to. */
  selectedDealId?: string;
  onSelectDeal?: (dealId: string) => void;
  /** MGT/Zoho only: result of GET .../sales-order/preview for the selected Deal, fetched by
   *  DocumentPage as soon as a Deal is picked (independent of opening the Send-to-Zoho confirm
   *  modal). Drives the "Material — Row N" cards below: for an MGT document, material matching
   *  happens against this Deal's own Ordered Items in Zoho, not the local SAP-sourced Material
   *  Master, so the card shows this instead of the usual r.sap SAP comparison. */
  /** MGT/Zoho only: the full resolved Deal (with its Deal Items), reported up so DocumentPage can
   *  drive the inline Sales Order editor (which replaced the per-line "Material — Row N" cards). */
  onDealResolved?: (deal: ZohoDeal | null) => void;
  /** MGT/Zoho only: the document's own "DETAIL — Line Items" table, rendered inside this card
   *  (instead of as a separate card) so all of the document-vs-Zoho review sits in one place. */
  detailContent?: React.ReactNode;
  /** MGT/Zoho only: the matched Deal's Ordered Items, shown as the material candidates in the
   *  per-line Material cards (there is no global Zoho material search). */
  dealItems?: ZohoDealItem[];
  /** MGT/Zoho only: the selected Deal is WCD (Forecast Status Yes) -- then lines may only be its own
   *  items; otherwise (no Deal / not WCD) the Material cards can also search all Zoho Materials. */
  dealIsWcd?: boolean;
  /** MGT/Zoho only: pick a Deal Ordered Item for line i and save it as a CustomerMaterial mapping. */
  onUseZohoMaterial?: (i: number, item: ZohoDealItem) => void;
  /** MGT/Zoho only: use a Deal item / Zoho Material on line i for THIS document only (the line was
   *  already matched, e.g. by Master Mapping) -- Master Mapping is not changed. */
  onPickZohoMaterialForDoc?: (i: number, item: ZohoDealItem) => void;
}

export default function MappingCards({
  doc,
  map,
  masters,
  companyCode,
  plant,
  posted,
  onManualHeader,
  onSetSalesArea,
  onManualLine,
  onQuickAddVendor,
  onQuickAddCustomer,
  onQuickAddShipTo,
  onQuickAddMaterial,
  onUseSapMaterial,
  onAddUomRule,
  onSetLineCharge,
  onConfirmLine,
  salesEmployees,
  lineSalesEmpSuggest,
  onSetLineSalesEmployee,
  onFetchSapUom,
  onUseSapCustomer,
  onUseSapVendor,
  vendorShortName = '',
  onSaveVendorShortName,
  onUseZohoAccount,
  customerSearchSignal,
  isMgt,
  onProposeMatch,
  onClearMatch,
  onUseZohoShipTo,
  onUseSapShipTo,
  selectedDealId,
  onSelectDeal,
  onDealResolved,
  detailContent,
  dealItems,
  dealIsWcd,
  onUseZohoMaterial,
  onPickZohoMaterialForDoc,
}: Props) {
  const { ocrProviders } = useMeta();
  const [vendorAiOpen, setVendorAiOpen] = useState(false);
  // Abbreviation editor on the Vendor card (null = closed).
  const [abbrDraft, setAbbrDraft] = useState<string | null>(null);
  // External searches are opened explicitly by the person, regardless of mapping status. This
  // keeps Customer, Ship-to and Material consistent: first click Search, then inspect the initial
  // result and optionally type another query inside the opened panel.
  const [customerSapOpen, setCustomerSapOpen] = useState(false);
  const [vendorSapOpen, setVendorSapOpen] = useState(false);
  // When the AI asks to run the Zoho customer search, open the Customer search panel so the
  // ZohoCustomerPanel mounts and picks up the injected query.
  useEffect(() => {
    if (customerSearchSignal) setCustomerSapOpen(true);
  }, [customerSearchSignal?.nonce]);
  const [shipToSapOpen, setShipToSapOpen] = useState(false);
  // Same idea per Material line: the live SAP/Zoho material search panel normally only shows for a
  // line whose match failed. This lets a person open it on demand for an already-matched line too
  // (to re-search SAP/Zoho and pick a different material), keyed by line index.
  const [matSapOpen, setMatSapOpen] = useState<Record<number, boolean>>({});
  // "Ask AI to match" for the Vendor card: unlike Customer/Ship-to (which search a live external
  // system), the vendor master is local, so the candidate pool is masters.vendors -- narrowed to
  // rows whose name loosely overlaps the document's vendor name (either direction), and capped so
  // the AI isn't handed the entire master. Falls back to the first rows when nothing overlaps.
  const vendorAiCandidates: CompareCandidateItem<Record<string, unknown>>[] = (() => {
    const dn = (doc.header.vendorName || '').toLowerCase().trim();
    const all = masters.vendors;
    const loose = dn
      ? all.filter((v) => {
          const vn = String(v.VendorName || '').toLowerCase();
          return vn && (vn.includes(dn) || dn.includes(vn) || vn.split(/\s+/).some((w: string) => w.length > 2 && dn.includes(w)));
        })
      : [];
    const pool = (loose.length >= 1 ? loose : all).slice(0, 30);
    return pool.map((v) => ({
      id: String(v.VendorCode),
      label: String(v.VendorCode) + ' — ' + String(v.VendorName || ''),
      fields: [
        { label: 'Vendor Name', value: v.VendorName == null ? '' : String(v.VendorName) },
        { label: 'Tax ID', value: v.TaxId == null ? '' : String(v.TaxId) },
      ],
      raw: v as Record<string, unknown>,
    }));
  })();

  const headerSel = (kind: string, key: string, code?: string) => {
    let opts: { v: string; name: string; t: string }[] = [];
    if (kind === 'customers') {
      const seen = new Set<string>();
      opts = masters.customers
        .filter((c) => String(c.SalesOrg) === companyCode)
        .map((c) => {
          const v = String(c.ComcompyCodeSAP ?? '').trim();
          const displayName = String(c.CompanyName ?? c.CompanyNameSAP ?? '').trim();
          const searchable = [displayName, c.CompanyNameSAP, c.TaxId, c.Branch, v]
            .map((x) => String(x ?? '').trim()).filter(Boolean).join(' ');
          return { v, name: searchable, t: displayName ? `${v} — ${displayName}` : v };
        })
        // A row without a master key cannot be selected. Duplicate keys would also make React and
        // manual mapping pick an arbitrary row, so expose each usable customer code only once.
        .filter((o) => !!o.v && !seen.has(o.v) && !!seen.add(o.v));
    } else if (kind === 'vendors')
      opts = masters.vendors.map((c) => ({ v: String(c.VendorCode ?? '').trim(), name: String(c.VendorName ?? ''), t: `${c.VendorCode ?? ''} — ${c.VendorName ?? ''}` })).filter((o) => !!o.v);
    else if (kind === 'shiptos') {
      const cc = map.header.customer?.code || '';
      const seen = new Set<string>();
      opts = masters.shiptos
        .filter((s) => String(s.SalesOrg) === companyCode && (!cc || s.CustomerCode === cc))
        .map((s) => {
          const v = String(s.SapShipToCode ?? '').trim();
          const displayName = String(s.ShipToName ?? '').trim();
          const searchable = [displayName, s.Address, s.City, s.PostCode, s.CustomerCode, v]
            .map((x) => String(x ?? '').trim()).filter(Boolean).join(' ');
          return { v, name: searchable, t: displayName ? `${v} — ${displayName}` : v };
        })
        .filter((o) => !!o.v && !seen.has(o.v) && !!seen.add(o.v));
    }
    return (
      <MaterialSearchSelect
        options={opts.map((o) => ({ value: o.v, description: o.name, label: o.t, source: 'local' as const }))}
        value={code || ''}
        disabled={posted}
        emptyLabel="-- Select master mapping --"
        searchPlaceholder="Type a name or code to search…"
        ariaLabel={`Search and select ${kind}`}
        minWidth={260}
        onChange={(value) => onManualHeader(key, value)}
      />
    );
  };

  const addBtn = (label: string, fn: () => void) =>
    posted ? null : (
      <button className="btn sm" style={{ marginLeft: 6 }} onClick={fn}>
        + {label}
      </button>
    );

  // Search this customer's own CustomerMaterial mappings first, but fall back to every other
  // customer's mappings too (same Sales Org) rather than locking the dropdown to just this one
  // CustomerCode -- a material already mapped for someone else is still a useful hit to reuse,
  // and an empty result for a brand-new customer was the whole reason search "found nothing".
  const currentCustomerCode = map.header.customer?.code;
  const availableCustomerMaterials = masters.custmaterials
    .filter((cm) => String(cm.SalesOrg) === companyCode)
    .sort((a, b) => {
      const aMine = a.CustomerCode === currentCustomerCode ? 0 : 1;
      const bMine = b.CustomerCode === currentCustomerCode ? 0 : 1;
      if (aMine !== bMine) return aMine - bMine;
      return String(a.MaterialCodeName || '').localeCompare(String(b.MaterialCodeName || ''));
    });
  const matOpts = doc.module === 'SO'
    ? availableCustomerMaterials.map((m) => ({
        value: m.MaterialCodeSAP,
        description: m.MaterialCodeName || '',
        searchText: `${m.MaterialCodeCode ?? ''} ${m.MaterialCodeName ?? ''}`,
        // Always show the Customer Code, own customer included -- not just for a cross-customer
        // "borrow", so the code is visible (and searchable) for every row, not a special case.
        label: m.CustomerCode === currentCustomerCode
          ? `${m.MaterialCodeSAP} — ${m.MaterialCodeName || ''} (Customer · ${m.CustomerCode})`
          : `${m.MaterialCodeSAP} — ${m.MaterialCodeName || ''} (Customer · ${m.CustomerCode}, other customer)`,
        source: 'local' as const,
      }))
    : (masters.apmaterials || []).map((m) => ({
        value: m.MaterialCode,
        description: m.Description || '',
        label: m.MaterialCode + ' — ' + m.Description,
        source: 'local' as const,
      }));

  const headerCards: React.ReactNode[] = [];
  let n = 0;
  if (doc.module !== 'SO') {
    const r = map.header.vendor;
    n++;
    headerCards.push(
      <CmpCard
        key="vendor"
        no={n}
        title="Vendor / Supplier"
        r={r}
        picker={
          <>
            {headerSel('vendors', 'vendor', r.code)}
            <button className="btn sm" onClick={() => setVendorAiOpen(true)}>
              <i className="fa-solid fa-wand-magic-sparkles" /> Ask AI to match
            </button>
            {r.status === 'fail' && addBtn('Add New Vendor', onQuickAddVendor)}
            {/* The vendor master is local and starts empty, so every new supplier used to have to
                be typed in by hand. A supplier is a Business Partner in S/4HANA just like a
                customer, so the same SAP lookup the Customer card uses works here — picking a
                result writes the master row and matches the document in one step. */}
            {!posted && (
              <button
                className={'btn sm' + (vendorSapOpen ? ' primary' : '')}
                style={{ marginLeft: 6 }}
                onClick={() => setVendorSapOpen((v) => !v)}
                title="Look this supplier up in SAP and add it to the vendor master"
              >
                <i className="fa-solid fa-magnifying-glass" /> Search SAP
              </button>
            )}
            {/* Supplier abbreviation (AP, 2026-11-12): the word every item text starts with —
                "KCC,INV.KCCCI260715-012". Always typed by the user; a supplier without one cannot
                be sent, so the button is red until it is added. */}
            {r.code && onSaveVendorShortName && (
              abbrDraft !== null && !posted ? (
                <span style={{ marginLeft: 6, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                  <input
                    className="txt"
                    autoFocus
                    maxLength={20}
                    placeholder="เช่น KCC"
                    value={abbrDraft}
                    style={{ width: 110, textTransform: 'uppercase' }}
                    onChange={(e) => setAbbrDraft(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && abbrDraft.trim()) {
                        onSaveVendorShortName(String(r.code), abbrDraft);
                        setAbbrDraft(null);
                      }
                      if (e.key === 'Escape') setAbbrDraft(null);
                    }}
                  />
                  <button
                    className="btn sm primary"
                    disabled={!abbrDraft.trim()}
                    onClick={() => { onSaveVendorShortName(String(r.code), abbrDraft); setAbbrDraft(null); }}
                  >
                    <i className="fa-solid fa-check" /> Save
                  </button>
                  <button className="btn sm ghost" onClick={() => setAbbrDraft(null)}>Cancel</button>
                </span>
              ) : vendorShortName ? (
                <span
                  className="badge b-ok"
                  style={{ marginLeft: 6, cursor: posted ? 'default' : 'pointer' }}
                  title={`Text: ${vendorShortName},INV.<invoice no.>` + (posted ? '' : ' — click to change')}
                  onClick={() => { if (!posted) setAbbrDraft(vendorShortName); }}
                >
                  Abbr: {vendorShortName} {!posted && <i className="fa-solid fa-pen" style={{ fontSize: 10 }} />}
                </span>
              ) : (
                !posted && (
                  <button
                    className="btn sm danger"
                    style={{ marginLeft: 6 }}
                    onClick={() => setAbbrDraft('')}
                    title="ผู้ขายนี้ยังไม่มีอักษรย่อ — ต้องเพิ่มก่อนส่งเข้า SAP"
                  >
                    <i className="fa-solid fa-plus" /> Add abbreviation
                  </button>
                )
              )
            )}
          </>
        }
        sapSlot={
          vendorSapOpen ? (
            <SapCustomerPanel
              partyLabel="Vendor"
              customerName={doc.header.vendorName}
              taxId={doc.header.vendorTaxId}
              companyCode={companyCode}
              disabled={posted}
              onUse={(bp) => {
                onUseSapVendor(bp);
                setVendorSapOpen(false);
              }}
            />
          ) : undefined
        }
      />,
    );
  } else {
    const c = map.header.customer;
    const sh = map.header.shipTo;
    n++;
    headerCards.push(
      <CmpCard
        key="customer"
        no={n}
        title="Customer"
        r={c}
        codeLabel={isMgt ? 'Zoho' : 'SAP'}
        picker={
          <>
            {headerSel('customers', 'customer', c.code)}
            {c.status === 'fail' && addBtn('Add New Customer', onQuickAddCustomer)}
            {!posted && (
              <button
                className={'btn sm' + (customerSapOpen ? ' primary' : '')}
                style={{ marginLeft: 6 }}
                onClick={() => setCustomerSapOpen((v) => !v)}
                title={isMgt ? 'Search for a new account in Zoho CRM' : 'Search for a new customer in SAP'}
              >
                <i className="fa-solid fa-magnifying-glass" /> {isMgt ? 'Search Zoho' : 'Search SAP'}
              </button>
            )}
          </>
        }
        sourceLabel={isMgt ? 'Data from Zoho CRM' : undefined}
        sapSlot={
          !customerSapOpen && c.status === 'fail' && (c.cands?.length ?? 0) > 1 ? (
            <CustomerCandidatesPanel
              codes={c.cands || []}
              masters={masters}
              companyCode={companyCode}
              isMgt={isMgt}
              disabled={posted}
              onPick={(code) => onManualHeader('customer', code)}
            />
          ) : customerSapOpen ? (
            isMgt ? (
              <ZohoCustomerPanel
                customerName={doc.header.customerName}
                taxId={doc.header.customerTaxId}
                address={doc.header.customerAddress}
                injectedQuery={customerSearchSignal}
                disabled={posted}
                onUse={(account) => {
                  onUseZohoAccount(account);
                  setCustomerSapOpen(false);
                }}
                onProposeMatch={onProposeMatch}
                onClearMatch={onClearMatch}
              />
            ) : (
              <SapCustomerPanel
                customerName={doc.header.customerName}
                taxId={doc.header.customerTaxId}
                address={doc.header.customerAddress}
                companyCode={companyCode}
                disabled={posted}
                onUse={(customer) => {
                  onUseSapCustomer(customer);
                  setCustomerSapOpen(false);
                }}
                onProposeMatch={onProposeMatch}
                onClearMatch={onClearMatch}
              />
            )
          ) : isMgt ? (
            // "Sales Org / Channel / Div" is an SAP-only concept (always "-/-/-" for a Zoho
            // account) and "Payment Terms"/"Currency" now have their own live, correctly
            // populated section below (n.3 Credit & Payment Terms) -- showing them here too,
            // usually blank, was confusing duplication. Name + Tax Registration No (the actual
            // identity-match fields) stay.
            <>
              <SideList
                items={(c.sap || []).filter((f) => !['Sales Org / Channel / Div', 'Payment Terms', 'Currency'].includes(f.label))}
                side="sap"
                system="Zoho CRM"
              />
              <ZohoCustomerBrief customerCode={c.code} masters={masters} />
            </>
          ) : (
            // GLC (SAP): same SAP field list, but the "Payment Terms" row is filled live from the
            // SAP customer master (mapped code -> text), inline with the rest of the customer data.
            <SapCustomerSapSide
              r={c}
              salesOrg={doc.header.salesOrg || undefined}
              companyCode={companyCode || undefined}
              masters={masters}
              header={doc.header}
              posted={posted}
              onSetSalesArea={onSetSalesArea}
            />
          )
        }
        sapExtra={
          !customerSapOpen && c.status !== 'fail' && !posted && (c.cands?.length ?? 0) > 0 ? (
            <CustomerCandidatesPanel
              codes={c.cands || []}
              masters={masters}
              companyCode={companyCode}
              isMgt={isMgt}
              onPick={(code) => onManualHeader('customer', code)}
              suggestOnly
            />
          ) : undefined
        }
      >
        {/* Ship-to lives inside the Customer card as a sub-section instead of its own numbered
            section -- it's meaningless without a matched customer anyway, so keeping the two
            together reads more like "one company record" than two unrelated steps. */}
        <div className={'cmp-sub ' + (sh.status === 'fail' ? 'bad' : '')}>
          <div className="cmp-head">
            <span className="cmp-no sub">{`${n}.1`}</span>
            <b>Ship-to</b>
            <StatusChip st={sh.status || 'idle'} />
            <span className="hint">{sh.method || ''}</span>
            <div className="sp" />
            {headerSel('shiptos', 'shipTo', sh.code)}
            {sh.status === 'fail' &&
              (c.code ? (
                addBtn('Add New Ship-to', onQuickAddShipTo)
              ) : (
                <span className="hint" style={{ marginLeft: 6 }}>
                  A customer must be specified first
                </span>
              ))}
            {/* GLC: ship-to is optional. When nothing matches, the mapping now auto-defaults to the
                sold-to party (status "skip", a non-blocking warning) instead of prompting — so no
                fallback buttons here. To send somewhere else, pick a real ship-to from the select /
                SAP-search above (it becomes "Manually selected"). */}
            {!posted && c.code && (isMgt ? onUseZohoShipTo : onUseSapShipTo) && (
              <button
                className={'btn sm' + (shipToSapOpen ? ' primary' : '')}
                style={{ marginLeft: 6 }}
                onClick={() => setShipToSapOpen((v) => !v)}
                title={isMgt ? 'Search for a new delivery address in Zoho CRM' : 'Search for a new delivery address in SAP'}
              >
                <i className="fa-solid fa-magnifying-glass" /> {isMgt ? 'Search Zoho' : 'Search SAP'}
              </button>
            )}
          </div>
          <div className="cmp-body">
            <div className="cmp-col">
              <SideList items={sh.doc} side="doc" />
            </div>
            <div className="cmp-arrow">→</div>
            <div className="cmp-col sap">
              {shipToSapOpen && isMgt && onUseZohoShipTo ? (
                <ZohoShipToPanel
                  customerCode={c.code}
                  masters={masters}
                  disabled={posted}
                  onUse={(info, accountId) => {
                    onUseZohoShipTo(info, accountId);
                    setShipToSapOpen(false);
                  }}
                  docShipToName={doc.header.shipToName}
                  docShipToAddress={doc.header.shipToAddress}
                  docCustomerTaxId={doc.header.customerTaxId}
                />
              ) : shipToSapOpen && !isMgt && onUseSapShipTo ? (
                <SapShipToPanel
                  soldToSapCode={c.sapCode}
                  docShipToName={doc.header.shipToName}
                  salesOrganization={doc.header.salesOrg || ''}
                  disabled={posted}
                  onUse={(shipTo) => {
                    onUseSapShipTo(shipTo);
                    setShipToSapOpen(false);
                  }}
                />
              ) : (
                isMgt
                  ? <ZohoShipToSideList items={sh.sap} customerCode={c.code} shipToCode={sh.code} />
                  : <SideList items={sh.sap} side="sap" system="SAP" />
              )}
            </div>
          </div>
        </div>
        {/* Ship-to (n.1, above) and Sold-to (n.2) are the two addresses on this Account -- kept
            immediately adjacent so they read as one "addresses" group rather than two unrelated
            items. */}
        {isMgt && c.code && (
          <div className="cmp-sub">
            <div className="cmp-head">
              <span className="cmp-no sub">{`${n}.2`}</span>
              <b>Sold-to Address</b>
              <div className="sp" />
            </div>
            <div className="cmp-body">
              <div className="cmp-col">
                {/* Same table style as the Ship-to rows above (was plain text). */}
                <SideList items={[{ label: 'Sold-to Address', value: String(doc.header.customerAddress || '') }]} side="doc" />
              </div>
              <div className="cmp-arrow">→</div>
              <div className="cmp-col sap">
                <ZohoSoldToAddressPanel customerCode={c.code} masters={masters} />
              </div>
            </div>
          </div>
        )}
        {/* Credit & Payment Terms (n.3) stays grouped with the rest of "info about this
            customer record" (name/tax/addresses) -- the Deal comparison is a different kind of
            thing (a next step toward building a Sales Order, not more record data to verify), so
            it's its own top-level card below (see ZohoDealCard) rather than a sub-section here. */}
        {isMgt && c.code && (
          <div className="cmp-sub">
            <div className="cmp-head">
              <span className="cmp-no sub">{`${n}.3`}</span>
              <b>Credit & Payment Terms (Zoho)</b>
              <div className="sp" />
            </div>
            <div className="cmp-body">
              <div className="cmp-col" style={{ flex: '1 1 100%' }}>
                <ZohoCreditInfoPanel customerCode={c.code} masters={masters} />
              </div>
            </div>
          </div>
        )}
      </CmpCard>,
    );
    // Deal comparison is now its own top-level card (see ZohoDealCard) -- promoted out of this
    // sub-section so the person can line up Deal Items against the document's own lines field by
    // field, instead of reading a flat, unrelated list tucked inside the Customer record.
    if (isMgt && c.code) {
      n++;
      headerCards.push(
        <ZohoDealCard
          key="deal"
          no={n}
          customerCode={c.code}
          doc={doc}
          selectedId={selectedDealId || ''}
          onSelectId={onSelectDeal || (() => {})}
          onDealResolved={onDealResolved}
        />,
      );
    }
  }

  const nMat = ++n;
  // Per-line Material cards. SAP path: search the SAP material master. MGT/Zoho path: pick from the
  // matched Deal's Ordered Items (there is no global Zoho material search) and save the pick as a
  // CustomerMaterial mapping — the same persistent mapping the SAP path produces. The SAP-only Unit
  // Conversion sub-section is hidden for MGT (an MGT Sales Order goes to Zoho, not SAP).
  const matCards = doc.lines.map((l, i) => {
    const r = map.lines[i];
    // Withholding tax / VAT / customs-duty rows are taxes, not items — they are recorded in the
    // Tax and Withholding Tax tabs and have no material to match. Offering a material search for
    // "VAT 7% <vendor> <invoice no>" only produces unrelated suggestions, so no card is drawn.
    // Checked on the line itself as well as the mapping status, so the card disappears even on a
    // mapping result produced before the backend learned to skip them.
    const taxRow = ['WHT', 'VAT', 'DUTY'].includes(String(l.extCode || '').trim().toUpperCase());
    // Row added after the last mapping run (Add Row) — no mapping result for it yet. Show a
    // placeholder card with a Confirm button that maps it (same as Step 2, without scrolling).
    if (!r) {
      if (taxRow) return null;
      const docText = [l.extCode, l.desc].filter((x) => String(x ?? '').trim()).join(' — ');
      return (
        <div key={i} className="cmp-card">
          <div className="cmp-head">
            <span className="cmp-no">{`${nMat}.${i + 1}`}</span>
            <b>{`Item — Row ${i + 1}`}</b>
            <span className="badge b-idle">New row</span>
            <div className="sp" />
            {!posted && onConfirmLine && (
              <button
                className="btn primary sm"
                onClick={onConfirmLine}
                disabled={!docText}
                title={docText ? 'Map this new row' : 'Enter the item code or description first'}
              >
                <i className="fa-solid fa-check" /> Confirm
              </button>
            )}
          </div>
          <div className="cmp-body">
            <div className="cmp-col">
              <div className="cmp-label"><i className="fa-solid fa-file-lines" /> Data from Document</div>
              <div className="hint">{docText || 'Empty row — enter the item code / description in the Detail table first.'}</div>
            </div>
            <div className="cmp-arrow">→</div>
            <div className="cmp-col sap">
              <div className="cmp-label"><i className="fa-solid fa-building-columns" /> {isMgt ? 'Data from Zoho CRM' : 'Data from SAP'}</div>
              <div className="hint">Click Confirm to match this row.</div>
            </div>
          </div>
        </div>
      );
    }
    const u = r.unit || { doc: [], sap: [], status: 'idle' };
    if (taxRow || r.status === 'skip') return null;

    // GLC freight charge (SHIPPING / ค่าขนส่ง): no Material to match -- its amount is sent as the
    // Freight condition on the Sales Order header. One click turns it back into a normal item.
    if (r.status === 'charge') {
      const amt = num(l.amount) || num(l.qty) * num(l.price);
      return (
        <div key={i} className="cmp-card">
          <div className="cmp-head">
            <span className="cmp-no">{`${nMat}.${i + 1}`}</span>
            <b>{`Item — Row ${i + 1}`}</b>
            <span className="badge b-idle"><i className="fa-solid fa-truck" /> Freight charge</span>
            <span className="hint">{r.method || ''}</span>
            <div className="sp" />
            {!posted && onSetLineCharge && (
              <button className="btn sm" onClick={() => onSetLineCharge(i, 'item')} title="Map this line to a Material like any other item">
                <i className="fa-solid fa-box" /> This is an item
              </button>
            )}
          </div>
          <div className="cmp-body">
            <div className="cmp-col">
              <div className="cmp-label"><i className="fa-solid fa-file-lines" /> Data from Document</div>
              <SideList items={r.doc} side="doc" />
              {(!r.doc || r.doc.length === 0) && (
                <div className="hint">{[l.extCode, l.desc].filter(Boolean).join(' — ')}</div>
              )}
            </div>
            <div className="cmp-arrow">→</div>
            <div className="cmp-col sap">
              <div className="cmp-label"><i className="fa-solid fa-building-columns" /> Data from SAP</div>
              <div style={{ padding: '6px 0' }}>
                <b>Freight</b> {num(amt).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                {String(doc.header.currency || 'THB')}
                <div className="hint">
                  Sent as the Freight condition on the Sales Order header (not an item, no Material needed). With
                  several Sales Orders, choose which one carries it in Step 3.
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // MGT: a Deal item / Zoho Material picked for this line. A row that is not matched yet learns it
    // (CustomerMaterial, as before); a row already matched (Master Mapping or an earlier pick) is
    // changed for THIS document only and Master Mapping is left alone (Megachem, 5 Nov 2026).
    const pickZohoItem = (it: ZohoDealItem) => {
      const code = (it.materialCode || '').trim();
      // Only a line that is really matched now (ok / manual) is changed for this document only; a
      // "Not found" line learns the pick (Master Mapping), whatever code it may still carry.
      const matched = (r.status === 'ok' || r.status === 'manual') && !!r.code;
      if (matched && code && code !== r.code && onPickZohoMaterialForDoc) onPickZohoMaterialForDoc(i, it);
      else onUseZohoMaterial?.(i, it);
    };
    const docOnly = isMgt && /this document only/i.test(r.method || '');
    // MGT dropdown, Zoho-style: Master Mapping, then the Deal's items, then (no Deal / not WCD) a live
    // search of all Zoho Materials. Ranked by words in common, so a pasted PO line works.
    const mgtMatOpts: MaterialSearchOption[] = isMgt
      ? [
          ...matOpts.map((o) => ({ ...o, group: 'Master Mapping', source: 'local' as const })),
          ...(dealItems || [])
            .filter((it) => (it.materialCode || '').trim())
            .map((it) => ({
              value: (it.materialCode || '').trim(),
              description: it.materialDescription || it.materialName || '',
              label: `${(it.materialCode || '').trim()} — ${it.materialDescription || it.materialName || ''}`,
              searchText: [it.materialName, it.materialDescription].filter(Boolean).join(' '),
              hint: zohoOptionHint(it),
              group: dealIsWcd ? 'Deal items (Forecast (WCD) — only these can be sent)' : 'Deal items',
              source: 'deal' as const,
              data: it,
            })),
        ]
      : [];

    return (
      <CmpCard
        key={i}
        no={`${nMat}.${i + 1}`}
        title={`Item — Row ${i + 1}`}
        r={r}
        codeLabel={isMgt ? 'Zoho' : 'SAP'}
        sourceLabel={isMgt ? 'Data from Zoho CRM' : undefined}
        picker={
          <>
            {/* Type to search the CustomerMaterial options by description/code and pick a
                suggestion to select it (one combobox, no separate search box + plain <select>).
                The live SAP/Zoho search + compare still lives in the right-hand column
                (SapMaterialPanel / ZohoMaterialPanel in sapSlot below), same as the Customer card.
                SAP path: route the pick through onUseSapMaterial (same handler SapMaterialPanel's
                own "Use" button calls) instead of a bare manual-code set, so picking here -- an
                already-mapped code for this customer, or one borrowed from another customer's
                CustomerMaterial row via the cross-customer search -- gets the same treatment: a
                CustomerMaterial row is ensured for THIS customer and the SAP unit is checked/
                confirmed, so "DATA FROM SAP" fills in the same as picking straight from SAP.
                Clearing the field (no option) and the MGT/Zoho path both keep the plain set. */}
            {isMgt ? (
              <MaterialSearchSelect
                options={mgtMatOpts}
                value={r.code || ''}
                currentLabel={r.text && r.text !== r.code ? r.text : undefined}
                disabled={posted}
                fuzzy
                remoteLabel="Zoho"
                emptyLabel="-- Select or paste to search --"
                searchPlaceholder="Type or paste the PO line / Material code…"
                searchSap={dealIsWcd ? undefined : async (keyword) =>
                  (await searchZohoMaterials(keyword)).materials
                    .filter((m) => (m.code || '').trim())
                    .map((m) => ({
                      value: (m.code || '').trim(),
                      description: m.description || m.name || '',
                      label: `${(m.code || '').trim()} — ${m.description || m.name || ''}`,
                      searchText: [m.name, m.description].filter(Boolean).join(' '),
                      hint: zohoOptionHint(m),
                      group: 'Zoho Materials',
                      source: 'zoho' as const,
                      data: zohoHitAsItem(m),
                    }))}
                onChange={(value, option) => {
                  if (option && (option.source === 'deal' || option.source === 'zoho') && option.data)
                    pickZohoItem(option.data as ZohoDealItem);
                  else onManualLine(i, value);
                }}
              />
            ) : (
            <MaterialSearchSelect
              options={matOpts}
              value={r.code || ''}
              disabled={posted}
              emptyLabel="-- Select master mapping --"
              onChange={(value, option) => {
                if (!isMgt && option) {
                  onUseSapMaterial(i, { materialCode: option.value, materialDescription: option.description });
                } else {
                  onManualLine(i, value);
                }
              }}
            />
            )}
            {r.status === 'fail' && addBtn('Add New Item', () => onQuickAddMaterial(i))}
            {!isMgt && !posted && onSetLineCharge && r.status === 'fail' && (
              <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => onSetLineCharge(i, 'freight')}
                title="Not goods: send this amount as the Freight condition on the Sales Order">
                <i className="fa-solid fa-truck" /> Freight charge
              </button>
            )}
            {!posted && (
              <button
                className={'btn sm' + (matSapOpen[i] ? ' primary' : '')}
                style={{ marginLeft: 6 }}
                onClick={() => setMatSapOpen((prev) => ({ ...prev, [i]: !prev[i] }))}
                title={isMgt ? 'Search for a new item in Zoho (Deal)' : 'Search for a new item in SAP'}
              >
                <i className="fa-solid fa-magnifying-glass" /> {isMgt ? 'Search Zoho' : 'Search SAP'}
              </button>
            )}
          </>
        }
        sapSlot={
          !matSapOpen[i]
            ? (
                // GLC: a row not in Master Mapping yet shows what this customer bought before
                // straight away (one shared lookup per customer), before anyone opens Search SAP.
                !isMgt && !posted && r.status === 'fail' && !r.code ? (
                  <SoldMaterialsSuggestions
                    customer={map.header.customer?.sapCode || map.header.customer?.code}
                    docDescription={l.desc}
                    docCode={l.extCode}
                    disabled={posted}
                    onUse={(m) => onUseSapMaterial(i, m)}
                    fallback={<SideList items={r.sap} side="sap" />}
                  />
                ) : isMgt ? (
                  <>
                    {docOnly && (
                      <div className="hint" style={{ padding: '4px 0' }}>
                        <i className="fa-solid fa-thumbtack" /> <b>{r.text || r.code}</b> — used for this document only.
                        Master Mapping is unchanged, so the next document still gets the usual match.
                      </div>
                    )}
                    <ZohoItemSideList r={r} line={l} dealItems={dealItems} />
                  </>
                ) : undefined
              )
            : isMgt ? (
              <ZohoMaterialPanel
                dealItems={dealItems || []}
                docDescription={l.desc}
                docCode={l.extCode}
                disabled={posted}
                allowZohoSearch={!dealIsWcd}
                accountCode={map.header.customer?.code || undefined}
                docQty={l.qty}
                docUom={l.uom}
                onUse={(it) => {
                  pickZohoItem(it);
                  setMatSapOpen((prev) => ({ ...prev, [i]: false }));
                }}
              />
            ) : (
              <SapMaterialPanel
                docDescription={l.desc}
                docCode={l.extCode}
                plant={plant}
                customer={map.header.customer?.sapCode || map.header.customer?.code}
                disabled={posted}
                onUse={(m) => {
                  onUseSapMaterial(i, m);
                  setMatSapOpen((prev) => ({ ...prev, [i]: false }));
                }}
              />
            )
        }
      >
        {!isMgt && r.code && (
          <div className={'cmp-sub ' + (u.status === 'fail' ? 'bad' : '')}>
            <div className="cmp-head">
              <span className="cmp-no sub">{nMat + 1}</span>
              <b>Relate Unit — Unit Conversion</b>
              <StatusChip st={u.status === 'fail' ? 'unitfail' : u.status} />
              <div className="sp" />
              {/* Shown for every status, not only "fail": a rule that resolves but is WRONG
                  (e.g. KG→KG on a material SAP sells in AU) otherwise left no way to fix it here. */}
              {!posted && onFetchSapUom && (
                <button className="btn sm" onClick={() => onFetchSapUom(i)}>
                  Fetch unit conversion from SAP
                </button>
              )}
              {!posted && (
                <button className="btn sm" onClick={() => onAddUomRule(i)}>
                  {u.status === 'fail'
                    ? '+ Add Unit Conversion Rule'
                    : <><i className="fa-solid fa-pen" /> Edit Unit Conversion</>}
                </button>
              )}
            </div>
            <div className="cmp-body">
              <div className="cmp-col">
                <SideList items={u.doc} side="doc" />
              </div>
              <div className="cmp-arrow">→</div>
              <div className="cmp-col sap">
                <SideList items={u.sap} side="sap" system={isMgt ? 'Zoho CRM' : 'SAP'} />
              </div>
            </div>
          </div>
        )}
        {/* GLC only, per matched line: which sales person handled/verified this line's mapping.
            Auto-filled from the Sales Order history of this customer+material, editable from the full
            list. Persisted per line and sent as the SAP item custom field YY1_SDSalesEmployeeI_SDI. */}
        {!isMgt && r.code && onSetLineSalesEmployee && (
          <SalesEmployeePicker
            value={((l.extra as Record<string, string> | undefined)?.salesEmployee) || ''}
            suggestion={lineSalesEmpSuggest?.[i]}
            list={salesEmployees || []}
            disabled={posted}
            onChange={(personId) => onSetLineSalesEmployee(i, personId)}
          />
        )}
      </CmpCard>
    );
  });

  return (
    <div className="card">
      <div className="card-h">
        <h2>Data matching results with {isMgt ? 'Zoho CRM' : 'SAP'}</h2>
        <div className="sp" />
        {/* The pass/fail badge reflects the SAP material-master check, which an MGT/Zoho document
            doesn't use -- its material matching lives in the Sales Order editor below -- so it's
            shown for the SAP path only. */}
        {!isMgt &&
          (map.pass ? (
            <span className="badge b-ok"><i className="fa-solid fa-check" /> All matched</span>
          ) : (
            <span className="badge b-fail"><i className="fa-solid fa-xmark" /> Not found: {map.errors.length} item(s)</span>
          ))}
      </div>
      <div className="card-b">
        {headerCards}
        {/* Material/UoM mapping belongs to Sales Orders and PO-based Supplier Invoices. An
            Incoming Invoice (II/FB60) posts G/L account items instead, so OCR lines there must not
            be presented as Sales-Order-style materials. */}
        {(doc.module === 'SO' || doc.module === 'AP') && matCards.some(Boolean) && <>
          <p className="sec-title" style={{ marginTop: 20 }}>
            {isMgt
              ? `${nMat}. ITEM (per line)`
              : `${nMat}. ITEM & ${nMat + 1}. RELATE UNIT (per line)`}
          </p>
          {matCards}
        </>}
        {detailContent && (
          <>
            <p className="sec-title" style={{ marginTop: 20 }}>
              DETAIL — Line Items (from the document)
            </p>
            {detailContent}
          </>
        )}
      </div>
      {doc.module !== 'SO' && (
        <CompareModal<Record<string, unknown>>
          open={vendorAiOpen}
          onClose={() => setVendorAiOpen(false)}
          title="AI Suggested Match — Vendor / Supplier"
          docFields={[
            { label: 'Vendor Name', value: doc.header.vendorName },
            { label: 'Tax ID', value: doc.header.vendorTaxId },
          ]}
          candidates={vendorAiCandidates}
          providers={ocrProviders || []}
          onUse={(v) => {
            onManualHeader('vendor', String(v.VendorCode));
            setVendorAiOpen(false);
          }}
        />
      )}
    </div>
  );
}

export { qtyTxt };
