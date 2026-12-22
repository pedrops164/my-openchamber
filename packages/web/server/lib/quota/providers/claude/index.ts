import { fetchWithOutboundProxy } from '../../../outbound-proxy.js';

import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import { z } from 'zod';

import { buildResult, reportedNumber } from '../../utils/index.js';
import type { ProviderUsage, QuotaAccountReading, QuotaResult } from '../../utils/contracts.js';
import { readOpenCodeCredentials } from '../../../opencode/auth.js';
import { activeCooldown, clearCooldowns, startCooldown } from '../../utils/cooldown.js';
import type { LegacyAuthFile } from '../../../opencode/auth.js';
import { CLAUDE_ACCESS_EXPIRED_ERROR, CLAUDE_HOME_UNREADABLE_ERROR, CLAUDE_SESSION_EXPIRED_ERROR, claudeAccessState, claudeAccountSource, claudeLoginExpiry, findClaudeCredential, isClaudeConnected, readClaudeCredentialContext } from './auth.js';
import type { ClaudeCredential, ClaudeCredentialContext } from './auth.js';
import { toClaudeUsage } from './transforms.js';
import { claudeHomeLabel, isDefaultClaudeHome, readClaudeAgentHomes } from './homes.js';
import { readClaudeActiveHome } from './active-home.js';

export const providerId = 'claude';
export const providerName = 'Claude';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA_HEADER = 'oauth-2025-04-20';
export const CLAUDE_COOLDOWN = { fallbackMs: 5 * 60 * 1000, maxMs: 60 * 60 * 1000 };
const RATE_LIMITED_ERROR = 'Rate limited. Retrying soon.';
const REQUEST_TIMEOUT_MS = 15_000;
const USAGE_DENIED_ERROR = 'Anthropic does not let this Claude token read usage. A token from `claude setup-token` cannot; a Claude Code sign-in (`/login`) can.';
const ACCOUNT_CHANGED_ERROR = 'Claude usage account changed. Refresh usage again.';

type CachedUsage = { fingerprint: string; usage: ProviderUsage; planLabel: string | null; fetchedAt: number };
const cachedUsageByHome = new Map<string, CachedUsage>();
const homeKeyOf = (context: ClaudeCredentialContext) => context.configDir ?? '';
type PendingFetch = { contexts: ClaudeCredentialContext[]; promise: Promise<QuotaResult> };
let pendingFetch: PendingFetch | null = null;

const fingerprintOf = (credential: ClaudeCredential) =>
  createHash('sha256').update(`${credential.accessToken}\0${credential.refreshToken ?? ''}`).digest('hex');

const accountOf = (credential: ClaudeCredential) => ({ accountLabel: credential.accountLabel ?? null, ...claudeAccountSource(credential) });

const cachedResultFor = (context: ClaudeCredentialContext, fingerprint: string, credential: ClaudeCredential) => {
  const cachedUsage = cachedUsageByHome.get(homeKeyOf(context));
  if (!cachedUsage || cachedUsage.fingerprint !== fingerprint) return null;
  const result = buildResult({
    providerId,
    providerName,
    ok: true,
    configured: true,
    usage: cachedUsage.usage,
    planLabel: credential.planLabel ?? cachedUsage.planLabel,
    ...accountOf(credential),
  });
  return { ...result, fetchedAt: cachedUsage.fetchedAt };
};

const failure = (error: string, { configured = true } = {}) =>
  buildResult({ providerId, providerName, ok: false, configured, error });

const loginExpired = (credential: ClaudeCredential, context: ClaudeCredentialContext) => ({ ...failure(CLAUDE_SESSION_EXPIRED_ERROR), ...claudeLoginExpiry(credential, context) });

const accessExpired = (context: ClaudeCredentialContext, fingerprint: string, credential: ClaudeCredential) => {
  const cachedUsage = cachedUsageByHome.get(homeKeyOf(context));
  const kept = cachedUsage?.fingerprint === fingerprint ? cachedUsage : null;
  const result = buildResult({
    providerId, providerName, ok: false, configured: true, error: CLAUDE_ACCESS_EXPIRED_ERROR,
    usage: kept?.usage ?? null, planLabel: credential.planLabel ?? kept?.planLabel, ...accountOf(credential),
  });
  return kept ? { ...result, fetchedAt: kept.fetchedAt } : result;
};

export const isConfigured = (auth: LegacyAuthFile) => {
  if (!isClaudeConnected(auth)) return false;
  if (readClaudeAgentHomes().length > 0) return true;
  const context = readClaudeCredentialContext();
  return Boolean(context.configDir || context.error || findClaudeCredential(auth, context));
};

const requestUsage = (accessToken: string, signal: AbortSignal, redirect: RequestRedirect = 'follow') => fetchWithOutboundProxy(USAGE_URL, {
  method: 'GET',
  redirect,
  headers: {
    Authorization: `Bearer ${accessToken}`,
    'anthropic-beta': OAUTH_BETA_HEADER
  },
  signal
});

const legacyAccountWindow = z.looseObject({ utilization: reportedNumber });
const accountAmount = z.looseObject({ amount_minor: reportedNumber.nullish() }).nullish();
const accountQuotaPayload = z.looseObject({
  limits: z.array(z.looseObject({ kind: z.string(), percent: z.unknown() }).refine(({ kind, percent }) =>
    !['session', 'weekly_all', 'weekly_scoped'].includes(kind) || reportedNumber.safeParse(percent).success)).nullish(),
  five_hour: legacyAccountWindow.nullish(),
  seven_day: legacyAccountWindow.nullish(),
  spend: z.looseObject({ enabled: z.boolean(), percent: reportedNumber.nullish(), used: accountAmount, limit: accountAmount }).nullish(),
}).refine((payload) => 'limits' in payload || 'five_hour' in payload || 'seven_day' in payload || 'spend' in payload);

export const readClaudeAccountUsage = async ({ accessToken }: { accessToken: string }, deadline: AbortSignal) => {
  const cooldown = activeCooldown(providerId, accessToken);
  if (cooldown) return { status: 'cooldown', ...cooldown } as const;
  const response = await requestUsage(accessToken, AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]), 'error');
  if (response.status === 401) return { status: 'expired' } as const;
  if (response.status === 403) return { status: 'unsupported' } as const;
  if (response.status === 429) return { status: 'cooldown', ...startCooldown(providerId, accessToken, response, CLAUDE_COOLDOWN) } as const;
  if (!response.ok) return { status: 'transient' } as const;
  const payload = accountQuotaPayload.safeParse(await response.json());
  if (!payload.success) return { status: 'transient' } as const;
  const usage = toClaudeUsage(payload.data);
  if (payload.data.spend?.enabled && !usage.windows.extra_usage) return { status: 'transient' } as const;
  return { status: 'fresh', usage, planLabel: null } as const;
};

const fetchQuotaUncoalesced = async (context: ClaudeCredentialContext, isCurrent: () => boolean, onCredential?: (fingerprint: string) => void) => {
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
    if (context.configDir) return failure(CLAUDE_HOME_UNREADABLE_ERROR);
    return failure('Not configured', { configured: false });
  }
  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  const fingerprint = fingerprintOf(credential);
  onCredential?.(fingerprint);

  const access = claudeAccessState(credential);
  if (access === 'renewable') return accessExpired(context, fingerprint, credential);
  if (access === 'login-expired') return loginExpired(credential, context);

  if (activeCooldown(providerId, credential.accessToken)) {
    return cachedResultFor(context, fingerprint, credential)
      ?? failure(RATE_LIMITED_ERROR);
  }

  let response;
  try {
    response = await requestUsage(credential.accessToken, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') return failure('Request timed out');
    return failure(error instanceof Error ? error.message : 'Request failed');
  }

  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  if (response.status === 429) {
    startCooldown(providerId, credential.accessToken, response, CLAUDE_COOLDOWN);
    return cachedResultFor(context, fingerprint, credential)
      ?? failure(RATE_LIMITED_ERROR);
  }

  if (response.status === 401) {
    return loginExpired(credential, context);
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
  cachedUsageByHome.set(homeKeyOf(context), { fingerprint, usage, planLabel: credential.planLabel, fetchedAt: Date.now() });

  return buildResult({
    providerId,
    providerName,
    ok: true,
    configured: true,
    usage,
    planLabel: credential.planLabel,
    ...accountOf(credential),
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

const accountReadingOf = ({ context, result, fingerprint }: HomeReading, active: boolean, resetFingerprint: string | null): QuotaAccountReading => {
  const account: QuotaAccountReading = {
    key: selectionOf([context]),
    label: claudeHomeLabel(context.configDir),
    active,
    ok: result.ok,
    usage: result.usage,
  };
  if (result.error) account.error = result.error;
  if (result.planLabel) account.planLabel = result.planLabel;
  if (resetFingerprint !== null && fingerprint === resetFingerprint) account.limitResets = true;
  return account;
};

type HomeReading = { context: ClaudeCredentialContext; result: QuotaResult; fingerprint: string | null };

const limitResetFingerprint = async () => {
  try {
    const auth = await readOpenCodeCredentials();
    const context = readClaudeCredentialContext();
    const credential = isClaudeConnected(auth) && !context.error ? findClaudeCredential(auth, context) : null;
    return credential ? fingerprintOf(credential) : null;
  } catch {
    return null;
  }
};

const combine = (readings: HomeReading[], resetFingerprint: string | null): QuotaResult => {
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
    accounts: readings.map((reading) => accountReadingOf(reading, reading === active, resetFingerprint)),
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
    promise: Promise.all([
      Promise.all(contexts.map(async (context) => {
        let fingerprint: string | null = null;
        const result = await fetchQuotaUncoalesced(context, isCurrent, (seen) => { fingerprint = seen; });
        return { context, result, fingerprint };
      })),
      contexts.length > 1 ? limitResetFingerprint() : Promise.resolve(null),
    ])
      .then(([readings, resetFingerprint]): QuotaResult => {
        const current = readSelection();
        if (readings.some(({ result }) => result.error === ACCOUNT_CHANGED_ERROR) || selectionKeyOf(current) !== key) {
          return { ...failure(ACCOUNT_CHANGED_ERROR), selection: selectionOf(current) };
        }
        return { ...combine(readings, resetFingerprint), selection };
      })
      .finally(() => {
        if (pendingFetch === pending) pendingFetch = null;
      }),
  };
  pendingFetch = pending;
  return pending.promise;
};

export const forgetClaudeUsage = () => {
  cachedUsageByHome.clear();
  clearCooldowns(providerId);
  pendingFetch = null;
};

export const resetClaudeQuotaCache = () => {
  cachedUsageByHome.clear();
  clearCooldowns(providerId);
  pendingFetch = null;
};
