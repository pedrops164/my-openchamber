import os from 'os';
import path from 'path';

import { z } from 'zod';

import { readConfig } from '../../../opencode/config-files.js';
import type { OpenCodeConfigLayer } from '../../../opencode/config-files.js';
import { readSectionEntry } from '../../../opencode/config-v2.js';
import { isRecord } from '../../../shared/guards.js';
import { asNonEmptyString, readJsonFile } from '../../utils/index.js';

const CLAUDE_AGENT_PROVIDER = 'claude-agent';

const configDirSchema = z.union([z.string(), z.array(z.string().catch(''))]).optional().catch(undefined);
const homesSchema = z.object({ configDir: configDirSchema }).optional().catch(undefined);
const claudeAgentSchema = z.object({
  settings: homesSchema,
  models: z.record(z.string(), z.object({ settings: homesSchema }).catch({ settings: undefined })).optional().catch(undefined),
}).catch({ settings: undefined, models: undefined });

const homesOf = (configDir: string | string[] | undefined): string[] => (Array.isArray(configDir) ? configDir : [configDir ?? ''])
  .filter((entry) => entry.length > 0)
  .map((entry) => path.resolve(entry.startsWith('~/') ? path.join(os.homedir(), entry.slice(2)) : entry));

export const claudeAgentHomesOf = (config: OpenCodeConfigLayer): string[] => {
  const { value } = readSectionEntry(config, 'providers', CLAUDE_AGENT_PROVIDER);
  if (value === undefined) return [];
  const provider = claudeAgentSchema.parse(value);
  const homes = homesOf(provider.settings?.configDir);
  for (const model of Object.values(provider.models ?? {})) homes.push(...homesOf(model.settings?.configDir));
  return [...new Set(homes)];
};

let readHomes = () => claudeAgentHomesOf(readConfig());

export const configureClaudeAgentHomes = (read: typeof readHomes) => {
  readHomes = read;
};

export const readClaudeAgentHomes = (): string[] => {
  try {
    return readHomes();
  } catch {
    return [];
  }
};

const defaultClaudeHome = () => path.join(os.homedir(), '.claude');

export const isDefaultClaudeHome = (home: string) => home === defaultClaudeHome();

export const claudeHomeLabel = (home: string | null): string => {
  const resolved = home ?? defaultClaudeHome();
  const config = readJsonFile(isDefaultClaudeHome(resolved) ? path.join(os.homedir(), '.claude.json') : path.join(resolved, '.claude.json'));
  const account = isRecord(config) && isRecord(config.oauthAccount) ? config.oauthAccount : null;
  const relative = path.relative(os.homedir(), resolved);
  return asNonEmptyString(account?.emailAddress)
    ?? (relative && !relative.startsWith('..') ? `~/${relative}` : resolved);
};
