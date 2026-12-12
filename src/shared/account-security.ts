export const studioOrigin = 'https://narrowsignal.top';

export interface AccountSecurity {
  mailConfigured: boolean;
  emailVerified: boolean;
  emailFactor: boolean;
}

export interface SyncAccountState {
  accountId?:string;
  managed?:boolean;
  base: string;
  email: string;
  connected: boolean;
  totp: boolean;
  liveSupported: boolean;
  security: AccountSecurity | null;
  pendingEmail: string;
  pendingCodeLength?: 6|8;
}
