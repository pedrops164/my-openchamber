import React from 'react';
import { useI18n } from '@/lib/i18n';
import { formatWindowLabel } from '@/lib/quota';
import { useQuotaProviders, useQuotaStore } from '@/stores/useQuotaStore';
import type { ProviderResult, QuotaProviderId, UsageWindow } from '@/types';
import { selectVisibleModelEntries } from './usageModelSelection';

export type UsageLimitRow = {
  key: string;
  label: string;
  subtitle?: string;
  window: UsageWindow;
};

type GroupReading = Pick<ProviderResult, 'usage' | 'ok' | 'error' | 'planLabel' | 'accountLabel'>;

export type UsageProviderGroup = {
  key: string;
  active: boolean;
  providerId: QuotaProviderId;
  providerName: string;
  planLabel?: string | null;
  accountLabel?: string | null;
  providers: string[];
  rows: UsageLimitRow[];
  /** Provider-level message: a fetch error, or "nothing reported". */
  status: string | null;
};

/**
 * Quota windows grouped by provider, shaped for the compact usage list.
 *
 * Shared by the mobile session-metadata popover and the work-status panel so
 * the two cannot drift on which providers appear, how model rows are filtered,
 * or what counts as a provider-level status.
 *
 * Include selected, configured providers and first-load failures whose
 * configuration is still unknown. Confirmed unconfigured providers stay hidden.
 */
export const useUsageProviderGroups = (): UsageProviderGroup[] => {
  const { t } = useI18n();
  const quotaResults = useQuotaStore((state) => state.results);
  const refreshErrors = useQuotaStore((state) => state.refreshErrors);
  const dropdownProviderIds = useQuotaStore((state) => state.dropdownProviderIds);
  const selectedQuotaModels = useQuotaStore((state) => state.selectedModels);
  const providers = useQuotaProviders();

  return React.useMemo<UsageProviderGroup[]>(() => {
    const resultsByProvider = new Map(quotaResults.map((result) => [result.providerId, result]));
    return providers
      .filter((providerMeta) => dropdownProviderIds.includes(providerMeta.id))
      .filter((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        return result?.configured === true || (!result && Boolean(refreshErrors[providerMeta.id]));
      })
      .flatMap((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        const refreshError = refreshErrors[providerMeta.id];
        const groupOf = (key: string, reading: GroupReading | undefined, active: boolean): UsageProviderGroup => {
          const rows: UsageLimitRow[] = [];

          for (const [label, window] of Object.entries(reading?.usage?.windows ?? {})) {
            rows.push({ key: `window-${label}`, label: formatWindowLabel(label), window });
          }

          const modelEntries = Object.entries(reading?.usage?.models ?? {});
          const providerSelectedModels = selectedQuotaModels[providerMeta.id] ?? [];
          const visibleModelEntries = selectVisibleModelEntries(providerMeta.id, modelEntries, providerSelectedModels);
          for (const [modelName, modelUsage] of visibleModelEntries) {
            const entries = Object.entries(modelUsage.windows ?? {});
            if (entries.length === 0) continue;
            const [label, window] = entries[0];
            rows.push({
              key: `model-${modelName}-${label}`,
              label: formatWindowLabel(label),
              subtitle: modelName,
              window,
            });
          }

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
            providerId: providerMeta.id,
            providerName: providerMeta.name,
            planLabel: reading?.planLabel,
            accountLabel: reading?.accountLabel,
            providers: providerMeta.providers ?? [],
            rows,
            status,
          };
        };

        const accounts = result?.accounts ?? [];
        if (accounts.length < 2) return [groupOf(providerMeta.id, result, true)];
        return accounts.map((account) => groupOf(
          `${providerMeta.id}:${account.key}`,
          { ...account, accountLabel: account.label },
          account.active,
        ));
      });
  }, [dropdownProviderIds, providers, quotaResults, refreshErrors, selectedQuotaModels, t]);
};
