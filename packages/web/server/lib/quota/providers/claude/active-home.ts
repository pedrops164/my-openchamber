import { createRequire } from 'node:module';
import path from 'node:path';

import { z } from 'zod';

import { resolveOpenCodeDbPath } from '../../../opencode/v1-migration-topup.js';

const CLAUDE_AGENT_PLUGIN = 'opencode.provider.claude-agent';
const LAST_ACCOUNT_KEY = `plugin:${Array.from(CLAUDE_AGENT_PLUGIN, (character) => character.charCodeAt(0).toString(16).padStart(4, '0')).join('')}:last-account`;

const rowSchema = z.object({ value: z.string() });
const homeSchema = z.string().min(1);

const readFromOpenCode = (): string | null => {
  const require = createRequire(import.meta.url);
  const { DatabaseSync }: typeof import('node:sqlite') = process.getBuiltinModule?.('node:sqlite') ?? require('node:sqlite');
  const db = new DatabaseSync(resolveOpenCodeDbPath(process.env), { readOnly: true });
  try {
    const row = rowSchema.safeParse(db.prepare('SELECT value FROM kv WHERE key = ?').get(LAST_ACCOUNT_KEY));
    if (!row.success) return null;
    const home = homeSchema.safeParse(JSON.parse(row.data.value));
    return home.success ? path.resolve(home.data) : null;
  } finally {
    db.close();
  }
};

let readActiveHome = readFromOpenCode;

export const configureClaudeActiveHome = (read: typeof readActiveHome) => {
  readActiveHome = read;
};

export const readClaudeActiveHome = (): string | null => {
  try {
    return readActiveHome();
  } catch {
    return null;
  }
};
