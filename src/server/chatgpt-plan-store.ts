import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Problem } from '../shared/contracts.js';
import { durableJson } from './durable.js';

export interface ChatGptCredentials {
  access: string;
  refresh?: string;
  idToken: string;
  scope: string;
  expires: number;
  refreshAfter?: number;
}

export interface ChatGptAccount {
  id: string;
  clientId: string;
  subject: string;
  label: string;
  credentials?: ChatGptCredentials;
  quotaPaused?: boolean;
}

interface AccountState {
  hostId: string;
  accounts: ChatGptAccount[];
}

export interface ChatGptProtection {
  encrypt(text: string): string;
  decrypt(text: string): string;
}

export function chatGptPlanStore(workspace: string, protection?: ChatGptProtection) {
  const dir = path.join(workspace, 'chatgpt-plan');
  const hostFile = path.join(dir, 'host.json');
  const file = path.join(dir, 'accounts.json');
  const lock = path.join(dir, 'accounts-lock.sqlite');
  const persistent = process.platform !== 'win32' || Boolean(protection);
  let memory: AccountState = { hostId: 'urn:uuid:' + randomUUID(), accounts: [] };
  let tail = Promise.resolve();

  function checkDirectory() {
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0))) {
      throw new Problem(409, 'chatgpt_storage');
    }
  }

  function read(): AccountState {
    try {
      checkDirectory();
      const hostInfo = fs.lstatSync(hostFile, { throwIfNoEntry: false });
      if (hostInfo && (!hostInfo.isFile() || hostInfo.size > 128)) throw Error();
      const hostId: unknown = hostInfo ? JSON.parse(fs.readFileSync(hostFile, 'utf8')) : memory.hostId;
      if (typeof hostId!=='string' || !/^urn:uuid:[a-f0-9-]{36}$/.test(hostId)) throw Error();
      if (!persistent) return { hostId, accounts: structuredClone(memory.accounts) };
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info) return { hostId, accounts: [] };
      if (!info.isFile() || info.size > 2_000_000 || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) throw Error();
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      const state: AccountState = protection ? JSON.parse(protection.decrypt(stored.encrypted)) : stored;
      if (typeof state?.hostId !== 'string' || !/^urn:uuid:[a-f0-9-]{36}$/.test(state.hostId) ||
          !Array.isArray(state.accounts) || state.accounts.length > 32 ||
          !state.accounts.every(account=>typeof account?.id==='string' && typeof account.clientId==='string' &&
            typeof account.subject==='string' && typeof account.label==='string' && (!account.credentials ||
              typeof account.credentials.scope==='string' && typeof account.credentials.access==='string' &&
              typeof account.credentials.idToken==='string' && Number.isFinite(account.credentials.expires)))) throw Error();
      return state;
    } catch { throw new Problem(409, 'chatgpt_storage'); }
  }

  function write(state: AccountState) {
    try {
      if (!fs.existsSync(hostFile)) durableJson(hostFile,state.hostId);
      if (!persistent) { memory = state; return; }
      const stored = protection ? { encrypted: protection.encrypt(JSON.stringify(state)) } : state;
      if (Buffer.byteLength(JSON.stringify(stored)) > 2_000_000) throw Error();
      durableJson(file,stored);
    }
    catch { throw new Problem(409, 'chatgpt_storage'); }
  }

  async function locked<T>(operation: (state: AccountState) => Promise<T> | T, signal: AbortSignal) {
    signal.throwIfAborted();
    let db: DatabaseSync;
    try {
      checkDirectory();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(lock, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error();
      db = new DatabaseSync(lock);
    } catch { throw new Problem(409, 'chatgpt_storage'); }
    try {
      const deadline = Date.now() + 25_000;
      for (;;) {
        try { db.exec('BEGIN IMMEDIATE'); break; }
        catch (error) {
          const code=(error as {errcode?: number}).errcode;
          if (code===undefined || ![5,6].includes(code&255) || Date.now() >= deadline) throw new Problem(409, 'chatgpt_storage');
          await delay(50, undefined, { signal });
        }
      }
      signal.throwIfAborted();
      return await operation(read());
    } finally { db.close(); }
  }

  // Keep a rotating refresh token behind the same lock in the desktop app and scheduled runner.
  function exclusive<T>(operation: (state: AccountState) => Promise<T> | T, signal = AbortSignal.timeout(30_000)) {
    const job = tail.then(() => locked(operation, signal));
    tail = job.then(() => {}, () => {});
    return job;
  }

  return { persistent, read, write, exclusive };
}
