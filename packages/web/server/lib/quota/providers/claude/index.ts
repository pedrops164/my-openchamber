import { fetchWithOutboundProxy } from '../../../outbound-proxy.js';

import { createHash } from 'crypto';
import os from 'os';
import path from 'path';

import { buildResult } from '../../utils/index.js';
import type { ProviderUsage, QuotaAccountReading, QuotaResult } from '../../utils/contracts.js';
import { readOpenCodeCredentials } from '../../../opencode/auth.js';
import type { LegacyAuthFile } from '../../../opencode/auth.js';
import { findClaudeCredential, isClaudeConnected, readClaudeCredentialContext } from './auth.js';
import type { ClaudeCredential, ClaudeCredentialContext } from './auth.js';
import { toClaudeUsage } from './transforms.js';
import { claudeHomeLabel, isDefaultClaudeHome, readClaudeAgentHomes } from './homes.js';
import { readClaudeActiveHome } from './active-home.js';

export const providerId = 'claude';
export const providerName = 'Claude';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA_HEADER = 'oauth-2025-04-20';
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const SESSION_EXPIRED_ERROR = 'Claude session expired. Open Claude Code to sign in again.';
const USAGE_DENIED_ERROR = 'Anthropic does not let this Claude token read usage. A token from `claude setup-token` cannot; a Claude Code sign-in (`/login`) can.';
const ACCOUNT_CHANGED_ERROR = 'Claude usage account changed. Refresh usage again.';

type HomeState = {
  cachedUsage: { fingerprint: string; usage: ProviderUsage; planLabel: string | null } | null;
  cooldownUntil: number;
  lastFingerprint: string | null;
};
const homeStates = new Map<string, HomeState>();
const stateOf = (context: ClaudeCredentialContext): HomeState => {
  const key = context.configDir ?? '';
  let state = homeStates.get(key);
  if (!state) {
    state = { cachedUsage: null, cooldownUntil: 0, lastFingerprint: null };
    homeStates.set(key, state);
  }
  return state;
};
type PendingFetch = { contexts: ClaudeCredentialContext[]; promise: Promise<QuotaResult> };
let pendingFetch: PendingFetch | null = null;

const fingerprintOf = (credential: ClaudeCredential) =>
  createHash('sha256').update(`${credential.accessToken}\0${credential.refreshToken ?? ''}`).digest('hex');

const cooldownFromHeader = (response: Response) => {
  const raw = response.headers.get('retry-after');
  const retryAfter = raw ? Number(raw) : Number.NaN;
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.min(retryAfter * 1000, MAX_COOLDOWN_MS);
  }
  const retryAt = raw ? Date.parse(raw) : Number.NaN;
  if (Number.isFinite(retryAt) && retryAt > Date.now()) {
    return Math.min(retryAt - Date.now(), MAX_COOLDOWN_MS);
  }
  return DEFAULT_COOLDOWN_MS;
};

const cachedResultFor = ({ cachedUsage }: HomeState, fingerprint: string, planLabel: string | null) => {
  if (!cachedUsage || cachedUsage.fingerprint !== fingerprint) return null;
  return buildResult({
    providerId,
    providerName,
    ok: true,
    configured: true,
    usage: cachedUsage.usage,
    planLabel: planLabel ?? cachedUsage.planLabel
  });
};

const failure = (error: string, { configured = true } = {}) =>
  buildResult({ providerId, providerName, ok: false, configured, error });

export const isConfigured = (auth: LegacyAuthFile) => {
  if (!isClaudeConnected(auth)) return false;
  if (readClaudeAgentHomes().length > 0) return true;
  const context = readClaudeCredentialContext();
  return Boolean(context.configDir || context.error || findClaudeCredential(auth, context));
};

const fetchQuotaUncoalesced = async (context: ClaudeCredentialContext, isCurrent: () => boolean) => {
  let auth;
  try {
    auth = await readOpenCodeCredentials();
  } catch (error) {
    return failure(error instanceof Error ? error.message : 'Request failed');
  }
  if (!isClaudeConnected(auth)) return failure('Not configured', { configured: false });
  if (context.error) return failure(context.error);
  const credential = findClaudeCredential(auth, context);
  if (!credential) {
    if (context.configDir) return failure('Claude usage is unavailable for CLAUDE_CONFIG_DIR. Sign in to Claude Code using that directory.');
    return failure('Not configured', { configured: false });
  }
  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  const state = stateOf(context);
  const fingerprint = fingerprintOf(credential);
  if (state.lastFingerprint !== null && state.lastFingerprint !== fingerprint) {
    state.cachedUsage = null;
    state.cooldownUntil = 0;
  }
  state.lastFingerprint = fingerprint;

  const expiresAt = credential.expiresAt;
  if (expiresAt !== null && Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now()) {
    return failure(SESSION_EXPIRED_ERROR);
  }

  if (Date.now() < state.cooldownUntil) {
    return cachedResultFor(state, fingerprint, credential.planLabel)
      ?? failure('Rate limited. Retrying soon.');
  }

  let response;
  try {
    response = await fetchWithOutboundProxy(USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        'anthropic-beta': OAUTH_BETA_HEADER
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') return failure('Request timed out');
    return failure(error instanceof Error ? error.message : 'Request failed');
  }

  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  if (response.status === 429) {
    state.cooldownUntil = Date.now() + cooldownFromHeader(response);
    return cachedResultFor(state, fingerprint, credential.planLabel)
      ?? failure('Rate limited. Retrying soon.');
  }

  if (response.status === 401) {
    return failure(SESSION_EXPIRED_ERROR);
  }

  if (response.status === 403) {
    return failure(USAGE_DENIED_ERROR);
  }

  if (!response.ok) {
    return failure(`API error: ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') return failure('Request timed out');
    return failure('Unexpected response from Anthropic');
  }
  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  const { windows, models } = toClaudeUsage(payload);
  const usage = Object.keys(models).length > 0 ? { windows, models } : { windows };
  state.cachedUsage = { fingerprint, usage, planLabel: credential.planLabel };

  return buildResult({
    providerId,
    providerName,
    ok: true,
    configured: true,
    usage,
    planLabel: credential.planLabel
  });
};

const readSelection = (): ClaudeCredentialContext[] => {
  const homes = readClaudeAgentHomes();
  return homes.length > 0
    ? homes.map((home) => ({ configDir: isDefaultClaudeHome(home) ? null : home, error: null }))
    : [readClaudeCredentialContext()];
};

const selectionKeyOf = (contexts: ClaudeCredentialContext[]) =>
  JSON.stringify(contexts.map((context) => [context.configDir, context.error]));

const selectionOf = (contexts: ClaudeCredentialContext[]) =>
  createHash('sha256').update(selectionKeyOf(contexts)).digest('hex').slice(0, 16);

const homeOf = (context: ClaudeCredentialContext) => context.configDir ?? path.join(os.homedir(), '.claude');

const accountOf = ({ context, result }: HomeReading, active: boolean): QuotaAccountReading => {
  const account: QuotaAccountReading = {
    key: selectionOf([context]),
    label: claudeHomeLabel(context.configDir),
    active,
    ok: result.ok,
    usage: result.usage,
  };
  if (result.error) account.error = result.error;
  if (result.planLabel) account.planLabel = result.planLabel;
  return account;
};

type HomeReading = { context: ClaudeCredentialContext; result: QuotaResult };

const combine = (readings: HomeReading[]): QuotaResult => {
  const [first] = readings;
  if (!first) return failure('Not configured', { configured: false });
  if (readings.length === 1) return first.result;
  const activeHome = readClaudeActiveHome();
  const inUse = readings.find((reading) => homeOf(reading.context) === activeHome);
  const active = (inUse?.result.ok ? inUse : undefined)
    ?? readings.find((reading) => reading.result.ok)
    ?? inUse
    ?? first;
  return {
    ...active.result,
    accountLabel: claudeHomeLabel(active.context.configDir),
    accounts: readings.map((reading) => accountOf(reading, reading === active)),
  };
};

export const fetchQuota = () => {
  const contexts = readSelection();
  const key = selectionKeyOf(contexts);
  if (pendingFetch && selectionKeyOf(pendingFetch.contexts) === key) return pendingFetch.promise;

  const selection = selectionOf(contexts);
  const isCurrent = () => pendingFetch === pending && selectionKeyOf(readSelection()) === key;
  const pending: PendingFetch = {
    contexts,
    promise: Promise.all(contexts.map(async (context) => ({ context, result: await fetchQuotaUncoalesced(context, isCurrent) })))
      .then((readings): QuotaResult => {
        const current = readSelection();
        if (readings.some(({ result }) => result.error === ACCOUNT_CHANGED_ERROR) || selectionKeyOf(current) !== key) {
          return { ...failure(ACCOUNT_CHANGED_ERROR), selection: selectionOf(current) };
        }
        return { ...combine(readings), selection };
      })
      .finally(() => {
        if (pendingFetch === pending) pendingFetch = null;
      }),
  };
  pendingFetch = pending;
  return pending.promise;
};

export const resetClaudeQuotaCache = () => {
  homeStates.clear();
  pendingFetch = null;
};
