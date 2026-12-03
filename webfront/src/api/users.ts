import { api } from './client';

/* Users admin — see UserAdminController.cs (Admin only) and sql/50_user_sync.sql.
   Rows come straight from SQL, so their keys keep the column names (PascalCase). */

export interface AppUserRow {
  UserID: number;
  Username: string | null;
  FullName: string | null;
  Email: string | null;
  UserRole: string | null;
  Department: string | null;
  Position: string | null;
  IsActive: boolean;
  HasPassword: boolean;
  SyncedAt: string | null;
  LastLoginAt: string | null;
  Companies: string | null;
}

export interface UserSyncRun {
  RunId: number;
  Trigger: 'AUTO' | 'MANUAL' | string;
  StartedAt: string;
  FinishedAt: string | null;
  Hashed: number | null;
  Inserted: number | null;
  Updated: number | null;
  Deactivated: number | null;
  Total: number | null;
  Error: string | null;
  RunBy: string | null;
}

export interface UsersStatus {
  companyId: string;
  total: number;
  active: number;
  lastSyncedAt: string | null;
  autoSync: { enabled: boolean; time: string; nextRunAt: string | null };
  lastRun: UserSyncRun | null;
  users: AppUserRow[];
}

export interface UserSyncResult {
  hashed: number;
  hashFailed: number;
  inserted: number;
  updated: number;
  deactivated: number;
  total: number;
  syncedAt: string;
}

export interface LoginLogRow {
  LogId: number;
  LoggedAt: string;
  UserID: number | null;
  LoginName: string | null;
  FullName: string | null;
  Method: string;
  Success: boolean;
  Reason: string | null;
  Source: string | null;
  IpAddress: string | null;
}

export const getUsers = () => api.get<UsersStatus>('/api/admin/users');
export const syncUsers = () => api.post<UserSyncResult>('/api/admin/users/sync');
export const getLoginLog = (take = 100) => api.get<LoginLogRow[]>(`/api/admin/login-log?take=${take}`);
