import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { claudeAgentHomesOf } from './homes.js';

const home = (relative) => path.join(os.homedir(), relative);

describe('Claude Agent homes from the OpenCode config', () => {
  it('reads a list or a single home, expands ~/ and adds model homes after the provider ones without repeats', () => {
    const config = {
      providers: {
        'claude-agent': {
          settings: { configDir: ['~/.claude-team', '/abs/personal'] },
          models: {
            team: { settings: { configDir: '~/.claude-team' } },
            other: { settings: { configDir: '~/.claude-other' } },
            plain: { name: 'no home' },
          },
        },
      },
    };
    expect(claudeAgentHomesOf(config)).toEqual([home('.claude-team'), '/abs/personal', home('.claude-other')]);
    expect(claudeAgentHomesOf({ providers: { 'claude-agent': { settings: { configDir: '~/.claude-one' } } } })).toEqual([home('.claude-one')]);
  });

  it('reads the legacy provider key and ignores entries that are not paths', () => {
    expect(claudeAgentHomesOf({ provider: { 'claude-agent': { settings: { configDir: ['', 3, '~/.claude-a'] } } } })).toEqual([home('.claude-a')]);
    expect(claudeAgentHomesOf({ providers: { anthropic: { settings: { configDir: '~/.x' } } } })).toEqual([]);
    expect(claudeAgentHomesOf({})).toEqual([]);
  });
});
