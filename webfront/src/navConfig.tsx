import type { ModuleCode } from './api/types';
import type { Me } from './api/me';

/* =====================================================================
   Sidebar navigation — mirrors the grouped nav in the old index.html
   exactly, including the unicode glyph icons (.ic) used there.
   Routes are declared in App.tsx and must stay in sync with `to` here.
   ===================================================================== */

export interface NavItem {
  label: string;
  to: string;
  icon: string; // unicode glyph, matches the old .ic spans
  module?: ModuleCode;
  adminOnly?: boolean; // shown only to UserRole = Admin (the API checks it too)
}

export interface NavSection {
  title?: string;
  items: NavItem[];
}

export const MODULE_LABEL: Record<ModuleCode, string> = {
  AP: 'Supplier Invoice',
  PODP: 'PO Down Payment',
  II: 'Incoming Invoice',
  SO: 'Sales Order',
};

const IMPORT = 'fa-solid fa-file-import';
const LIST = 'fa-solid fa-list';
const OVERVIEW = 'fa-solid fa-gauge-high';
const MASTER = 'fa-solid fa-flag';
const LOG = 'fa-solid fa-clock-rotate-left';
const AUDIT = 'fa-solid fa-clipboard-check';
const ARCHIVE = 'fa-solid fa-cloud-arrow-up';
const USERS = 'fa-solid fa-users';

export const navSections: NavSection[] = [
  {
    items: [{ label: 'Overview', to: '/', icon: OVERVIEW }],
  },
  {
    // Single Liability-Recording (AP) reading flow. On read, a PO number routes to
    // Supplier Invoice (MIRO / with PO); no PO routes to Incoming Invoice (FB60 / no PO).
    title: 'INVOICE (LIABILITY RECORDING)',
    items: [
      { label: 'Import Invoice', to: '/import/AP', icon: IMPORT, module: 'AP' },
      { label: 'Invoice List', to: '/list/AP', icon: LIST, module: 'AP' },
    ],
  },
  {
    title: 'SALES ORDER',
    items: [
      { label: 'Import Sales Order', to: '/import/SO', icon: IMPORT, module: 'SO' },
      { label: 'Sales Order List', to: '/list/SO', icon: LIST, module: 'SO' },
    ],
  },
  {
    title: 'MASTER DATA',
    items: [{ label: 'Master Mapping', to: '/master', icon: MASTER }],
  },
  {
    title: 'LOG',
    items: [
      { label: 'SAP Submission History', to: '/log', icon: LOG },
      { label: 'Activity Log', to: '/audit-log', icon: AUDIT },
      { label: 'SharePoint Archive', to: '/admin/sharepoint', icon: ARCHIVE, adminOnly: true },
      { label: 'Users', to: '/admin/users', icon: USERS, adminOnly: true },
    ],
  },
];

/* =====================================================================
   Department-based visibility — mirrors the server policy in
   DepartmentAccess.cs. The nav keys off the *tab* modules (AP, PODP, SO);
   II is folded into the AP / Invoice tab, so it needs no nav entry.
   ===================================================================== */

const DEPARTMENT_MODULES: Record<string, ModuleCode[]> = {
  finance: ['AP', 'II'],
  account: ['AP', 'II'], // Ms_User stores the finance department as "Account"
  purchase: ['PODP'],
  csr: ['SO'],
};

type Access = Pick<Me, 'role' | 'department'>;

// Modules this user may access. Admin => all; a mapped department => its set; anyone else => none.
export function allowedModules(me: Access): ModuleCode[] {
  if ((me.role || '').trim().toLowerCase() === 'admin') return ['AP', 'PODP', 'II', 'SO'];
  return DEPARTMENT_MODULES[(me.department || '').trim().toLowerCase()] ?? [];
}

// Nav sections this user should see: sections whose items carry a module are kept only when that
// module is allowed; module-less sections (Overview, Master Data, Log) always show.
export function visibleNavSections(me: Access | null): NavSection[] {
  if (!me) return navSections; // still resolving — routes stay API-guarded regardless
  const allow = new Set<ModuleCode>(allowedModules(me));
  const admin = (me.role || '').trim().toLowerCase() === 'admin';
  return navSections
    .map((s) => ({
      ...s,
      items: s.items.filter((it) => (!it.module || allow.has(it.module)) && (!it.adminOnly || admin)),
    }))
    .filter((s) => s.items.length > 0);
}
