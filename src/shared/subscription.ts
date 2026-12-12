export interface SyncSubscription {
  membership: { plan: string; name: string; expires: number; active: boolean } | null;
  backupLimit: number;
}
