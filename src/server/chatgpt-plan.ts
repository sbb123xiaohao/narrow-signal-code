import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Problem } from '../shared/contracts.js';
import { advertisedEfforts } from '../shared/reasoning.js';
import { openAiApi } from '../shared/chatgpt-plan.js';
import type { ChatGptModel, ChatGptPlanView } from '../shared/chatgpt-plan.js';
import { chatGptPlanStore } from './chatgpt-plan-store.js';
import type { ChatGptAccount, ChatGptCredentials, ChatGptProtection } from './chatgpt-plan-store.js';
import { openAiIdentity, openAiIssuer } from './openai-identity.js';
import { AccessExpired, chatGptResponseProblem, rejectedAccess } from './providers.js';
import { modelFetch } from './model-transport.js';

const authorizeEndpoint = openAiIssuer + '/api/accounts/authorize';
const tokenEndpoint = openAiIssuer + '/api/accounts/oauth/token';
const revokeEndpoint = openAiIssuer + '/api/accounts/oauth/revoke';
const dynamicClient = 'dynamic_agent_client';
const directGrant = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + directGrant;
const callbackPath = '/auth/callback';
const expiredRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired',
  'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

type PendingLogin = {
  server: Server; timer: ReturnType<typeof setTimeout>; cancellation: AbortController;
  url: string; redirect: string; state: string; nonce: string; verifier: string;
  clientId: string; accountId?: string; subject?: string; consuming: boolean;
};

const randomSecret = () => randomBytes(32).toString('base64url');
const issuedClient = (value: string) => /^oaiapp_[a-zA-Z0-9_-]{1,200}$/.test(value);
const hasGrant = (credentials?: ChatGptCredentials) => credentials?.scope.split(/\s+/).includes(directGrant) === true;
const credential = (value: unknown): value is string => typeof value === 'string' && value.length <= 32768 && /^[\x21-\x7e]+$/.test(value);

function replaceTokens(data: Record<string, unknown>, previous?: ChatGptCredentials): ChatGptCredentials {
  const { access_token, refresh_token, id_token, token_type, expires_in, scope, earliest_refresh_at } = data;
  if (!credential(access_token) || typeof token_type !== 'string' || token_type.toLowerCase() !== 'bearer' ||
      typeof expires_in !== 'number' || !Number.isFinite(expires_in) || expires_in <= 0 ||
      (!previous && (!credential(id_token) || typeof scope !== 'string')) ||
      (refresh_token !== undefined && !credential(refresh_token))) throw new Problem(502, 'chatgpt_token');
  const refreshAfter = typeof earliest_refresh_at === 'number' ? earliest_refresh_at * 1000 :
    typeof earliest_refresh_at === 'string' ? Date.parse(earliest_refresh_at) : NaN;
  return { access: access_token, refresh: refresh_token ?? previous?.refresh, idToken: previous?.idToken ?? id_token as string,
    scope: typeof scope === 'string' ? scope : previous!.scope, expires: Date.now() + expires_in * 1000,
    ...(Number.isFinite(refreshAfter) ? { refreshAfter } : {}) };
}

function page(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff', 'Connection': 'close',
  });
  response.end('<!doctype html><meta charset="utf-8"><title>Narrow Signal</title><h1>Narrow Signal</h1><p>' + message + '</p>');
}

export class ChatGptPlan {
  private readonly store: ReturnType<typeof chatGptPlanStore>;
  private readonly fetcher: typeof fetch;
  private readonly verifyIdentity: ReturnType<typeof openAiIdentity>;
  private readonly stopped = new AbortController();
  private readonly requests = new Map<string, Set<AbortController>>();
  private readonly signingOut = new Set<string>();
  private pending?: PendingLogin;
  private starting = false;
  private loginIssue?: string;
  private lastAccount?: string;
  private retryClient?: string;

  constructor(workspace: string, protection?: ChatGptProtection, request: typeof fetch = modelFetch) {
    this.store = chatGptPlanStore(workspace, protection);
    this.fetcher = request;
    this.verifyIdentity = openAiIdentity(request);
  }

  view(desktop: boolean): ChatGptPlanView {
    return { accounts: this.store.read().accounts.map(account => ({ id: account.id, label: account.label,
      signedIn: Boolean(account.credentials), sharing: hasGrant(account.credentials), quotaPaused: account.quotaPaused === true })),
    persistent: this.store.persistent, desktop, pending: Boolean(this.pending), loginIssue: this.loginIssue, lastAccount: this.lastAccount };
  }

  async start(accountId?: string, consent = false) {
    if (this.pending || this.starting || accountId && this.signingOut.has(accountId)) throw new Problem(409, 'chatgpt_pending');
    this.starting = true;
    this.loginIssue = undefined;
    this.lastAccount = undefined;
    const server = createServer((req, res) => { void this.callback(req, res); });
    try {
      const snapshot = await this.store.exclusive(state => {
        const account = state.accounts.find(item => item.id === accountId);
        if (accountId && !account) throw new Problem(404, 'chatgpt_account');
        if (!account && state.accounts.length >= 32) throw new Problem(409, 'chatgpt_storage');
        this.store.write(state);
        return { hostId: state.hostId, account };
      }, this.stopped.signal);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
      });
      this.stopped.signal.throwIfAborted();
      const redirect = 'http://127.0.0.1:' + (server.address() as { port: number }).port + callbackPath;
      const state = randomSecret(), nonce = randomSecret(), verifier = randomSecret();
      const clientId = snapshot.account?.clientId ?? this.retryClient ?? dynamicClient;
      const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: scopes,
        resource: openAiApi, state, nonce, code_challenge_method: 'S256', ext_agent_host_id: snapshot.hostId,
        code_challenge: createHash('sha256').update(verifier).digest('base64url') });
      if (clientId === dynamicClient) params.set('agent_name_hint', 'Narrow Signal');
      else if (consent) params.set('prompt', 'consent');
      const url = authorizeEndpoint + '?' + params;
      const timer = setTimeout(() => this.cancel('chatgpt_expired'), 5 * 60_000);
      timer.unref();
      this.pending = { server, timer, cancellation: new AbortController(), url, redirect, state, nonce, verifier,
        clientId, accountId, subject: snapshot.account?.subject, consuming: false };
      return url;
    } catch (error) { server.close(); throw error; }
    finally { this.starting = false; }
  }

  loginUrl() { return this.pending?.url; }

  cancel(issue?: string) {
    const login = this.pending;
    if (!login) return;
    this.pending = undefined;
    this.loginIssue = issue;
    clearTimeout(login.timer);
    login.cancellation.abort();
    login.server.close();
  }

  private async callback(req: IncomingMessage, res: ServerResponse) {
    const login = this.pending;
    if (!login || req.socket.localPort !== Number(new URL(login.redirect).port)) {
      return page(res, 410, 'This sign-in attempt has expired. 请回到 Narrow Signal 重试。');
    }
    const redirect = new URL(login.redirect);
    let incoming: URL;
    try { incoming = new URL(req.url?.startsWith('/') ? req.url : '/', redirect); }
    catch { return page(res,400,'This sign-in response is invalid. 请回到 Narrow Signal。'); }
    const query = incoming.searchParams;
    if (req.method !== 'GET' || req.headers.host !== redirect.host || incoming.origin !== redirect.origin || incoming.pathname !== callbackPath ||
        query.getAll('state').length !== 1 || query.get('state') !== login.state || login.consuming) {
      return page(res, 400, 'This sign-in response is invalid. 请回到 Narrow Signal。');
    }
    login.consuming = true;
    let issue: string | undefined;
    try {
      if (query.has('error')) throw new Problem(400, query.get('error') === 'access_denied' ? 'chatgpt_denied' : 'chatgpt_token');
      const code = query.get('code'), returnedClient = query.get('client_id');
      const clientId = login.clientId === dynamicClient ? returnedClient ?? '' : login.clientId;
      if (!credential(code) || query.getAll('code').length !== 1 || query.getAll('client_id').length > 1 || !issuedClient(clientId) ||
          (returnedClient !== null && returnedClient !== clientId)) throw new Problem(400, 'chatgpt_token');
      const signal = login.cancellation.signal;
      let data: Record<string, unknown>;
      try {
        data = await this.token({ grant_type: 'authorization_code', client_id: clientId, code,
          code_verifier: login.verifier, redirect_uri: login.redirect, resource: openAiApi }, signal);
      } catch (error) {
        if (!login.accountId && error instanceof Problem && ['chatgpt_expired', 'chatgpt_unavailable'].includes(error.code)) this.retryClient = clientId;
        throw error;
      }
      const credentials = replaceTokens(data);
      const identity = await this.verifyIdentity(credentials.idToken, clientId, login.nonce);
      if (login.subject && login.subject !== identity.subject) throw new Problem(401, 'chatgpt_identity');
      const id = await this.store.exclusive(state => {
        const previous = state.accounts.find(account => account.clientId === clientId);
        if ((previous && (previous.subject !== identity.subject || login.accountId && previous.id !== login.accountId)) ||
            (login.accountId && !previous)) throw new Problem(401, 'chatgpt_identity');
        if (!previous && state.accounts.length >= 32) throw new Problem(409, 'chatgpt_storage');
        const account = { id: previous?.id ?? randomUUID(), clientId, ...identity, credentials };
        state.accounts = [account, ...state.accounts.filter(item => item.id !== account.id)];
        this.store.write(state);
        return account.id;
      }, signal);
      this.retryClient = undefined;
      this.lastAccount = id;
      page(res, 200, 'You can return to Narrow Signal. 已完成授权，可以返回 Narrow Signal。');
    } catch (error) {
      issue = error instanceof Problem ? error.code : 'chatgpt_token';
      page(res, 400, 'Sign-in did not finish. 请回到 Narrow Signal 查看状态。');
    } finally { if (this.pending === login) this.cancel(issue); }
  }

  private async token(fields: Record<string, string>, signal: AbortSignal) {
    const response = await this.fetcher(tokenEndpoint, { method: 'POST', body: new URLSearchParams(fields), redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) }).catch(() => { signal.throwIfAborted(); throw new Problem(503, 'chatgpt_unavailable'); });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      if (typeof body?.error === 'string' && expiredRefresh.has(body.error)) {
        throw fields.grant_type === 'refresh_token' ? new Problem(401, 'chatgpt_sign_in') : new Problem(401, 'chatgpt_expired');
      }
      if (response.status === 429 || response.status >= 500) throw new Problem(503, 'chatgpt_unavailable');
      throw new Problem(401, 'chatgpt_token');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Problem(502, 'chatgpt_token');
    return body as Record<string, unknown>;
  }

  private session(accounts: ChatGptAccount[], id: string, inference: boolean) {
    const account = accounts.find(item => item.id === id);
    const current = account?.credentials;
    if (!account || !current || this.signingOut.has(id)) throw new Problem(401, 'chatgpt_sign_in');
    if (!hasGrant(current)) throw new Problem(403, 'chatgpt_scope');
    if (inference && account.quotaPaused) throw new Problem(429, 'chatgpt_quota');
    const now = Date.now();
    const usable = current.expires > now && (!current.refresh || Math.max(current.expires - 60_000, current.refreshAfter ?? 0) > now);
    return { account,current,usable };
  }

  private async access(id: string, signal: AbortSignal, inference: boolean, rejectedToken?: string) {
    signal.throwIfAborted();
    const initial=this.session(this.store.read().accounts,id,inference);
    if (initial.usable && initial.current.access !== rejectedToken) return initial.current.access;
    return this.store.exclusive(async state => {
      const {account,current,usable}=this.session(state.accounts,id,inference);
      // Concurrent requests may have observed the same early expiry. Reuse
      // a replacement saved by another window while waiting for the lock.
      if (usable && current.access !== rejectedToken) return current.access;
      if (!current.refresh || (current.refreshAfter ?? 0) > Date.now()) throw new Problem(401, 'chatgpt_sign_in');
      try {
        const updated = await this.token({ grant_type: 'refresh_token', client_id: account.clientId,
          refresh_token: current.refresh, resource: openAiApi }, AbortSignal.timeout(12_000));
        const credentials = replaceTokens(updated, current);
        account.credentials = credentials;
        this.store.write(state);
        if (!hasGrant(credentials)) throw new Problem(403, 'chatgpt_scope');
        return credentials.access;
      } catch (error) {
        if (error instanceof Problem && error.code === 'chatgpt_sign_in') {
          delete account.credentials;
          this.store.write(state);
        }
        throw error;
      }
    }, signal);
  }

  private async pauseQuota(id: string, paused: boolean) {
    await this.store.exclusive(state => {
      const account = state.accounts.find(item => item.id === id);
      if (!account?.credentials || Boolean(account.quotaPaused) === paused) return;
      account.quotaPaused = paused;
      this.store.write(state);
    }, this.stopped.signal);
  }

  resume(id: string) { return this.pauseQuota(id, false); }

  async use<T>(id: string | undefined, signal: AbortSignal, operation: (token: string, signal: AbortSignal) => Promise<T>, inference = true) {
    if (!id || this.signingOut.has(id)) throw new Problem(401, 'chatgpt_sign_in');
    const controller = new AbortController();
    const requests = this.requests.get(id) ?? new Set<AbortController>();
    requests.add(controller);
    this.requests.set(id, requests);
    const combined = AbortSignal.any([signal, controller.signal, this.stopped.signal]);
    try {
      const token = await this.access(id, combined, inference);
      combined.throwIfAborted();
      try {
        return await operation(token, combined);
      } catch (error) {
        if (!(error instanceof AccessExpired)) throw error;
        const renewed = await this.access(id, combined, inference, token);
        combined.throwIfAborted();
        if (renewed === token) throw error;
        return await operation(renewed, combined);
      }
    } catch (error) {
      if (error instanceof Problem && error.code === 'chatgpt_quota' && !combined.aborted) {
        await this.pauseQuota(id, true).catch(() => {});
      }
      throw error;
    } finally {
      requests.delete(controller);
      if (!requests.size) this.requests.delete(id);
    }
  }

  models(id: string, signal: AbortSignal) {
    return this.use(id, signal, async (token, signal) => {
      const response = await this.fetcher(openAiApi + '/models', { headers: { Authorization: 'Bearer ' + token },
        signal, redirect: 'error' }).catch(() => { signal.throwIfAborted(); throw new Problem(503, 'chatgpt_unavailable'); });
      const body = await response.json().catch(() => { signal.throwIfAborted(); return null; });
      if (rejectedAccess(response, body?.error?.code ?? body?.error?.type ?? body?.error)) throw new AccessExpired();
      if (!response.ok) throw chatGptResponseProblem(response.status, body?.error?.code);
      const entries = Array.isArray(body?.models) ? body.models : body?.data;
      if (!Array.isArray(entries)) throw new Problem(502, 'provider_format');
      const models = new Map<string, ChatGptModel>();
      for (const item of entries) {
        if (!item || (item.visibility !== undefined && item.visibility !== 'list') || item.hidden === true ||
            item.disabled === true || item.enabled === false) continue;
        const id = item.slug ?? item.id;
        if (typeof id !== 'string' || !id.trim() || id.length > 160 || /[\x00-\x1f\x7f]/.test(id)) continue;
        const slug = id.trim();
        if (models.has(slug)) continue;
        const label = item.display_name ?? item.name;
        const name = typeof label === 'string' && label.trim() ? label.trim().slice(0, 120) : slug;
        const context = item.context_window ?? item.context_length;
        const supportedEfforts = advertisedEfforts(item);
        models.set(slug, { slug, name, ...(supportedEfforts ? {supportedEfforts} : {}), ...(Number.isInteger(context) && context >= 1024 && context <= 2_000_000 ? { context } : {}) });
        if (models.size >= 250) break;
      }
      return [...models.values()];
    }, false).catch(error => {
      if (signal.aborted && signal.reason?.name==='TimeoutError') throw new Problem(504,'chatGptModelsTimeout');
      throw error;
    });
  }

  async signOut(id: string) {
    if (this.signingOut.has(id)) throw new Problem(409, 'chatgpt_pending');
    this.signingOut.add(id);
    if (this.pending?.accountId === id) this.cancel();
    for (const request of this.requests.get(id) ?? []) request.abort();
    try {
      return await this.store.exclusive(async state => {
        const account = state.accounts.find(item => item.id === id);
        if (!account) throw new Problem(404, 'chatgpt_account');
        const refresh = account.credentials?.refresh;
        let revoked = !account.credentials;
        if (refresh) {
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) await delay(250);
            const answer = await this.fetcher(revokeEndpoint, { method: 'POST', redirect: 'error',
              signal: AbortSignal.timeout(5_000), body: new URLSearchParams({ token: refresh,
                token_type_hint: 'refresh_token', client_id: account.clientId }) }).catch(() => null);
            await answer?.body?.cancel().catch(() => {});
            revoked = answer?.status === 200;
            if (revoked || (answer && answer.status < 500)) break;
          }
        }
        delete account.credentials;
        delete account.quotaPaused;
        this.store.write(state);
        return { revoked };
      }, this.stopped.signal);
    } finally { this.signingOut.delete(id); }
  }

  close() { this.stopped.abort(); this.cancel(); }
}
