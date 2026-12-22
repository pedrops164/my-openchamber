import { expect, test } from 'bun:test';
import type { QuotaProviderId } from '@/types';
import { providerOrderAfterDrag } from './usageGroups';

const rows = (...ids: QuotaProviderId[]) => ids.map((providerId) => ({ providerId }));

test('a drag saves the provider order, and a provider with several account rows moves as one', () => {
  expect(providerOrderAfterDrag(rows('claude', 'codex', 'openrouter'), 0, 2)).toEqual(['codex', 'openrouter', 'claude']);
  expect(providerOrderAfterDrag(rows('claude', 'claude', 'codex'), 0, 2)).toEqual(['codex', 'claude']);
  expect(providerOrderAfterDrag(rows('codex', 'claude', 'claude'), 2, 0)).toEqual(['claude', 'codex']);
  expect(providerOrderAfterDrag(rows('claude', 'claude', 'codex'), 0, 1)).toBeNull();
});
