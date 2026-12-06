import { describe, expect, test } from 'bun:test';
import type { Metadata, Session } from '@/lib/opencode/model';
import { getExplainRecords, linkedForkIDs, withExplainRecord, withoutExplainRecord, withoutLinkedFork, type ExplainRecord } from './explainMetadata';

const record = (id: string, sessionID = `ses_${id}`): ExplainRecord => ({
  id,
  sessionID,
  messageID: 'msg_1',
  boundaryMessageID: 'msg_9',
  anchor: { text: 'base commit', prefix: 'fails on the ', suffix: ', don’t', start: 42 },
  providerID: 'anthropic',
  modelID: 'claude',
  agent: 'plan',
  createdAt: 1,
});

const sessionWith = (metadata: Metadata): Session => ({
  id: 'ses_parent',
  projectID: 'proj_1',
  directory: '/repo',
  title: 'Parent',
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  metadata,
});

describe('explain records on the parent session', () => {
  test('a written record reads back unchanged, next to the other OpenChamber metadata', () => {
    const metadata = withExplainRecord({ other: 1, openchamber: { btwSessionID: 'ses_btw' } }, record('a'));
    expect(metadata.other).toBe(1);
    expect(getExplainRecords(sessionWith(metadata))).toEqual([record('a')]);
    expect(metadata.openchamber).toMatchObject({ btwSessionID: 'ses_btw' });
  });

  test('records keep their order and writing the same id replaces it', () => {
    let metadata = withExplainRecord({}, record('a'));
    metadata = withExplainRecord(metadata, record('b'));
    metadata = withExplainRecord(metadata, { ...record('a'), createdAt: 2 });
    expect(getExplainRecords(sessionWith(metadata)).map((entry) => [entry.id, entry.createdAt])).toEqual([['b', 1], ['a', 2]]);
  });

  test('a malformed entry is skipped on read and kept as it was on write', () => {
    const broken = { id: 'x', note: 'written by something else' };
    const metadata = withExplainRecord({ openchamber: { explains: [broken] } }, record('a'));
    expect(getExplainRecords(sessionWith(metadata))).toEqual([record('a')]);
    expect(metadata.openchamber).toEqual({ explains: [broken, record('a')] });
  });

  test('removing by id or by answering session drops only that thread', () => {
    let metadata = withExplainRecord(withExplainRecord({}, record('a')), record('b', 'ses_shared'));
    metadata = withExplainRecord(metadata, record('c', 'ses_shared'));
    expect(getExplainRecords(sessionWith(withoutExplainRecord(metadata, { id: 'a' }))).map((entry) => entry.id)).toEqual(['b', 'c']);
    expect(getExplainRecords(sessionWith(withoutExplainRecord(metadata, { sessionID: 'ses_shared' }))).map((entry) => entry.id)).toEqual(['a']);
  });

  test('removing the last thread leaves no empty namespace behind, and a miss changes nothing', () => {
    const metadata = withExplainRecord({ other: 1 }, record('a'));
    expect(withoutExplainRecord(metadata, { id: 'a' })).toEqual({ other: 1 });
    expect(withoutExplainRecord(metadata, { id: 'missing' })).toBe(metadata);
  });

  test('the parent lists its btw and explain forks for cleanup, and a deleted fork leaves no link behind', () => {
    const metadata = withExplainRecord({ openchamber: { btwSessionID: 'ses_btw' } }, record('a'));
    expect(linkedForkIDs(sessionWith(metadata))).toEqual(['ses_btw', 'ses_a']);
    expect(linkedForkIDs(sessionWith({}))).toEqual([]);
    expect(getExplainRecords(sessionWith(withoutLinkedFork(metadata, 'ses_a')))).toEqual([]);
    expect(withoutLinkedFork(metadata, 'ses_btw').openchamber).toEqual({ explains: [record('a')] });
  });
});
