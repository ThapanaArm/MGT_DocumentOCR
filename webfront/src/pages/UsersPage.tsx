import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAppState } from '../state/AppState';
import { getLoginLog, getUsers, syncUsers, type LoginLogRow, type UsersStatus } from '../api/users';
import { dt } from '../utils/format';

/* Users (Admin only): OCR's own copy of the users who may sign in (ocr.AppUser), copied from
   MGT_Datawarehouse every night (23:30) and by the Sync button (the only Datawarehouse reads), plus the latest
   sign-ins (ocr.LoginLog). Only this site's company is ever copied.
   See sql/50_user_sync.sql, sql/51_user_sync_run.sql. */

const COMPANY_NAME: Record<string, string> = { '1': 'MGT', '2': 'GLC' };

export default function UsersPage() {
  const { guard, showToast } = useAppState();
  const [data, setData] = useState<UsersStatus | null>(null);
  const [log, setLog] = useState<LoginLogRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [showInactive, setShowInactive] = useState(false);

  const load = useCallback(() => {
    void guard(() => Promise.all([getUsers(), getLoginLog(100)])).then((r) => {
      if (!r) return;
      setData(r[0]);
      setLog(r[1]);
    });
  }, [guard]);
  useEffect(load, [load]);

  const runSync = () => {
    void guard(() => syncUsers()).then((r) => {
      if (!r) return;
      showToast(
        `Synced ${r.total} user(s): ${r.inserted} new, ${r.updated} updated, ${r.deactivated} deactivated` +
          (r.hashed ? `, ${r.hashed} password(s) hashed` : '') +
          (r.hashFailed ? ` (${r.hashFailed} could not be hashed)` : ''),
        r.hashFailed ? 'error' : 'success',
      );
      load();
    });
  };

  const rows = useMemo(() => {
    if (!data) return [];
    const q = filter.trim().toLowerCase();
    return data.users.filter(
      (u) =>
        (showInactive || u.IsActive) &&
        (!q ||
          [u.Username, u.FullName, u.Email, u.Department, u.UserRole]
            .some((v) => (v || '').toLowerCase().includes(q))),
    );
  }, [data, filter, showInactive]);

  return (
    <>
      <div className="card">
        <div className="card-h">
          <h2>Users</h2>
          <div className="sp" />
          <button className="btn sm" onClick={load}>
            <i className="fa-solid fa-arrow-rotate-right" /> Refresh
          </button>
          <button className="btn sm primary" onClick={runSync}>
            <i className="fa-solid fa-rotate" /> Sync from Datawarehouse
          </button>
        </div>
        <div className="card-b">
          {!data ? (
            <div className="empty">Loading…</div>
          ) : (
            <>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
                <span className="badge b-idle">Company {COMPANY_NAME[data.companyId] ?? data.companyId}</span>
                <span className="badge b-ok">Active {data.active}</span>
                <span className="badge b-idle">Inactive {data.total - data.active}</span>
                <span className={'badge ' + (data.autoSync.enabled ? 'b-ok' : 'b-idle')}>
                  Auto sync {data.autoSync.enabled ? `daily ${data.autoSync.time}` : 'OFF'}
                </span>
                {data.autoSync.nextRunAt && <span className="hint">Next {dt(data.autoSync.nextRunAt)}</span>}
                {data.lastRun && (
                  <span className="hint">
                    · Last full sync {dt(data.lastRun.StartedAt)} ({data.lastRun.Trigger === 'AUTO' ? 'auto' : data.lastRun.RunBy || 'manual'})
                    {' '}
                    {data.lastRun.Error ? (
                      <span className="badge b-fail" title={data.lastRun.Error}>Failed</span>
                    ) : !data.lastRun.FinishedAt ? (
                      <span className="badge b-warn">Running</span>
                    ) : (
                      <span className="badge b-ok">OK</span>
                    )}
                  </span>
                )}
                <div className="sp" />
                <label className="master-search">
                  <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="Search users"
                    placeholder="Search name, e-mail, department…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </label>
                <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                  <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
                  Show inactive
                </label>
              </div>
              <div className="tw">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Username</th>
                      <th>E-mail</th>
                      <th>Role</th>
                      <th>Department</th>
                      <th>Company</th>
                      <th>Status</th>
                      <th>Last sign-in</th>
                      <th>Synced</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length ? (
                      rows.map((u) => (
                        <tr key={u.UserID}>
                          <td>{u.FullName || '—'}</td>
                          <td>{u.Username || '—'}</td>
                          <td className="hint">{u.Email || '—'}</td>
                          <td>{u.UserRole || '—'}</td>
                          <td>{u.Department || '—'}</td>
                          <td>{u.Companies || '—'}</td>
                          <td>
                            <span className={'badge ' + (u.IsActive ? 'b-ok' : 'b-idle')}>
                              {u.IsActive ? 'Active' : 'Inactive'}
                            </span>
                            {!u.HasPassword && <span className="hint"> · no password copied yet</span>}
                          </td>
                          <td className="hint">{u.LastLoginAt ? dt(u.LastLoginAt) : '—'}</td>
                          <td className="hint">{u.SyncedAt ? dt(u.SyncedAt) : '—'}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={9} className="empty">
                          {data.total ? 'No user matches' : 'No users yet — press Sync from Datawarehouse'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-h">
          <h2>Sign-in log</h2>
          <div className="sp" />
          <span className="hint">Latest 100</span>
        </div>
        <div className="card-b">
          <div className="tw">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>User</th>
                  <th>Method</th>
                  <th>Result</th>
                  <th>Checked against</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {log && log.length ? (
                  log.map((l) => (
                    <tr key={l.LogId}>
                      <td className="hint">{dt(l.LoggedAt)}</td>
                      <td>
                        {l.FullName || l.LoginName || '—'}
                        {l.FullName && l.LoginName && <div className="hint">{l.LoginName}</div>}
                      </td>
                      <td>{l.Method === 'MICROSOFT' ? 'Microsoft' : 'Password'}</td>
                      <td>
                        <span className={'badge ' + (l.Success ? 'b-ok' : 'b-fail')}>
                          {l.Success ? 'Signed in' : 'Refused'}
                        </span>
                        {l.Reason && <div className="hint">{l.Reason}</div>}
                      </td>
                      <td className="hint">
                        {l.Source === 'LOCAL' ? 'OCR users' : l.Source === 'DW' ? 'Datawarehouse' : '—'}
                      </td>
                      <td className="hint">{l.IpAddress || '—'}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="empty">
                      {log ? 'No sign-ins yet' : 'Loading…'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
