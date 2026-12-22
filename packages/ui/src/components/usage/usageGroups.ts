import React from 'react';
import { useI18n } from '@/lib/i18n';
import { formatWindowLabel } from '@/lib/quota';
import { useQuotaDropdownProviderIds, useQuotaProviders, useQuotaScope, useQuotaStore, type QuotaMachine } from '@/stores/useQuotaStore';
import type { ProviderResult, QuotaProviderId, UsageWindow } from '@/types';
import { selectVisibleModelEntries } from './usageModelSelection';

export type UsageLimitRow = {
  key: string;
  label: string;
  subtitle?: string;
  window: UsageWindow;
};

type GroupReading = Pick<ProviderResult, 'usage' | 'ok' | 'error' | 'planLabel' | 'accountLabel' | 'accountSource' | 'loginExpired'> & { fetchedAt?: number };

export type UsageProviderGroup = {
  key: string;
  active: boolean;
  limitResets: boolean;
  providerId: QuotaProviderId;
  providerName: string;
  planLabel?: string | null;
  accountLabel?: string | null;
  accountSource?: ProviderResult['accountSource'];
  providers: string[];
  rows: UsageLimitRow[];
  /** Provider-level message: a fetch error, or "nothing reported". */
  status: string | null;
  staleSince: number | null;
  loginExpired: ProviderResult['loginExpired'] | null;
};

export function providerOrderAfterDrag(groups: readonly Pick<UsageProviderGroup, 'providerId'>[], from: number, to: number): QuotaProviderId[] | null {
  const providerIds = [...new Set(groups.map((group) => group.providerId))];
  const source = groups[from];
  const target = groups[to];
  if (!source || !target) return null;
  const fromIndex = providerIds.indexOf(source.providerId);
  const toIndex = providerIds.indexOf(target.providerId);
  if (fromIndex === toIndex) return null;
  const order = [...providerIds];
  order.splice(toIndex, 0, ...order.splice(fromIndex, 1));
  return order;
}

export function usageRows(
  providerId: QuotaProviderId,
  usage: ProviderResult['usage'] | undefined,
  selectedModels: readonly string[],
): UsageLimitRow[] {
  const rows = Object.entries(usage?.windows ?? {}).map(([label, window]): UsageLimitRow =>
    ({ key: `window-${label}`, label: formatWindowLabel(label), window }),
  );
  const modelEntries = Object.entries(usage?.models ?? {});
  for (const [modelName, modelUsage] of selectVisibleModelEntries(providerId, modelEntries, selectedModels)) {
    const first = Object.entries(modelUsage.windows ?? {})[0];
    if (!first) continue;
    const [label, window] = first;
    rows.push({
      key: `model-${modelName}-${label}`,
      label: formatWindowLabel(label),
      subtitle: modelName,
      window,
    });
  }
  return rows;
}

/**
 * Quota windows grouped by provider, shaped for the compact usage list.
 *
 * Shared by the mobile session-metadata popover and the work-status panel so
 * the two cannot drift on which providers appear, how model rows are filtered,
 * or what counts as a provider-level status.
 *
 * Include selected, configured providers and first-load failures whose
 * configuration is still unknown. Confirmed unconfigured providers stay hidden.
 * Providers follow the saved list's order, which Work status lets people drag.
 */
export const useUsageProviderGroups = (machine: QuotaMachine): UsageProviderGroup[] => {
  const { t } = useI18n();
  const quotaResults = useQuotaScope(machine, (scope) => scope.results);
  const refreshErrors = useQuotaScope(machine, (scope) => scope.refreshErrors);
  const dropdownProviderIds = useQuotaDropdownProviderIds(machine);
  const selectedQuotaModels = useQuotaStore((state) => state.selectedModels);
  const providers = useQuotaProviders(machine);

  return React.useMemo<UsageProviderGroup[]>(() => {
    const resultsByProvider = new Map(quotaResults.map((result) => [result.providerId, result]));
    const providerById = new Map(providers.map((providerMeta) => [providerMeta.id, providerMeta]));
    return dropdownProviderIds
      .flatMap((id) => providerById.get(id) ?? [])
      .filter((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        return result?.configured === true || (!result && Boolean(refreshErrors[providerMeta.id]));
      })
      .flatMap((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        const refreshError = refreshErrors[providerMeta.id];
        const groupOf = (key: string, reading: GroupReading | undefined, active: boolean, limitResets: boolean): UsageProviderGroup => {
          const rows = usageRows(providerMeta.id, reading?.usage, selectedQuotaModels[providerMeta.id] ?? []);
          let status: string | null = null;
          if (refreshError) {
            status = reading?.usage
              ? t('header.services.usageRefreshFailedStale', { error: refreshError })
              : refreshError;
          } else if (!reading?.ok && reading?.error) {
            status = reading.error;
          } else if (rows.length === 0) {
            status = t('header.services.noRateLimitsReported');
          }

          return {
            key,
            active,
            limitResets,
            providerId: providerMeta.id,
            providerName: providerMeta.name,
            planLabel: reading?.planLabel,
            accountLabel: reading?.accountLabel,
            accountSource: reading?.accountSource,
            providers: providerMeta.providers ?? [],
            rows,
            status,
            staleSince: providerMeta.id === 'claude' && refreshError && reading?.usage && reading.fetchedAt !== undefined && rows.length > 0 ? reading.fetchedAt : null,
            loginExpired: reading?.loginExpired ?? null,
          };
        };

        const accounts = result?.accounts ?? [];
        if (accounts.length < 2) return [groupOf(providerMeta.id, result, true, true)];
        return accounts.map((account) => groupOf(
          `${providerMeta.id}:${account.key}`,
          account.active
            ? { ...account, accountLabel: account.label, accountSource: result?.accountSource, loginExpired: result?.loginExpired, fetchedAt: result?.fetchedAt }
            : { ...account, accountLabel: account.label },
          account.active,
          account.limitResets === true,
        ));
      });
  }, [dropdownProviderIds, providers, quotaResults, refreshErrors, selectedQuotaModels, t]);
};
