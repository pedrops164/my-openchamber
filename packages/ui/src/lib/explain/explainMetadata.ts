import { z } from 'zod';
import type { JsonValue, Metadata, Session } from '@/lib/opencode/model';
import { chatQuoteAnchorSchema, type ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { getSessionMetadata, type SessionMetadataRecord } from '@/lib/sessionReviewMetadata';
import { getBtwSessionID, withoutBtwSessionLink } from '@/lib/sessionBtwMetadata';

export type ExplainRecord = {
  id: string;
  sessionID: string;
  messageID: string;
  boundaryMessageID?: string;
  anchor: ChatQuoteAnchor;
  providerID: string;
  modelID: string;
  agent?: string;
  variant?: string;
  createdAt: number;
};

const explainRecordSchema = z.object({
  id: z.string().min(1),
  sessionID: z.string().min(1),
  messageID: z.string().min(1),
  boundaryMessageID: z.string().optional(),
  anchor: chatQuoteAnchorSchema,
  providerID: z.string().min(1),
  modelID: z.string().min(1),
  agent: z.string().optional(),
  variant: z.string().optional(),
  createdAt: z.number(),
});

const namespaceSchema = z.record(z.string(), z.json());
const entriesSchema = z.array(z.json());

const namespaceOf = (metadata: SessionMetadataRecord): Metadata =>
  namespaceSchema.safeParse(metadata.openchamber).data ?? {};

const rawEntries = (metadata: SessionMetadataRecord): JsonValue[] =>
  entriesSchema.safeParse(namespaceOf(metadata).explains).data ?? [];

const fieldOf = (entry: JsonValue, key: 'id' | 'sessionID'): JsonValue | undefined =>
  entry && typeof entry === 'object' && !Array.isArray(entry) ? entry[key] : undefined;

export const getExplainRecords = (session: Session | null | undefined): ExplainRecord[] =>
  rawEntries(getSessionMetadata(session)).flatMap((entry) => {
    const parsed = explainRecordSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });

const withEntries = (metadata: SessionMetadataRecord, entries: JsonValue[]): SessionMetadataRecord => {
  const namespace = { ...namespaceOf(metadata) };
  if (entries.length > 0) namespace.explains = entries;
  else delete namespace.explains;
  const next: SessionMetadataRecord = { ...metadata };
  if (Object.keys(namespace).length > 0) next.openchamber = namespace;
  else delete next.openchamber;
  return next;
};

export const withExplainRecord = (metadata: SessionMetadataRecord, record: ExplainRecord): SessionMetadataRecord =>
  withEntries(metadata, [
    ...rawEntries(metadata).filter((entry) => fieldOf(entry, 'id') !== record.id),
    z.json().parse(JSON.parse(JSON.stringify(record))),
  ]);

export const withoutExplainRecord = (
  metadata: SessionMetadataRecord,
  match: { id: string } | { sessionID: string },
): SessionMetadataRecord => {
  const entries = rawEntries(metadata);
  const kept = entries.filter((entry) => ('id' in match
    ? fieldOf(entry, 'id') !== match.id
    : fieldOf(entry, 'sessionID') !== match.sessionID));
  return kept.length === entries.length ? metadata : withEntries(metadata, kept);
};

export const linkedForkIDs = (session: Session | null | undefined): string[] => {
  const btwSessionID = getBtwSessionID(session);
  const explainSessionIDs = getExplainRecords(session).map((record) => record.sessionID);
  return btwSessionID ? [btwSessionID, ...explainSessionIDs] : explainSessionIDs;
};

export const withoutLinkedFork = (metadata: SessionMetadataRecord, forkSessionID: string): SessionMetadataRecord =>
  withoutExplainRecord(withoutBtwSessionLink(metadata, forkSessionID), { sessionID: forkSessionID });

export const explainForkIDs = (sessions: Iterable<Session>): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const session of sessions) for (const record of getExplainRecords(session)) ids.add(record.sessionID);
  return ids;
};
