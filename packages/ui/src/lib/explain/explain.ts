import { opencodeClient } from '@/lib/opencode/client';
import { permissionModeForNewSession } from '@/stores/utils/permissionAutoAccept';
import { traitsOf } from '@/lib/locations/traits';
import { useUIStore } from '@/stores/useUIStore';
import * as sessionActions from '@/sync/session-actions';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSelectionStore } from '@/sync/selection-store';
import { registerSessionDirectory } from '@/sync/sync-refs';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { BTW_BOUNDARY_INSTRUCTION, buildBtwInFlightNote } from '@/lib/btw';
import { insertLiveSession } from '@/sync/live-session-writes';
import { withBtwSessionMarker } from '@/lib/sessionBtwMetadata';
import { resolveBtwSelection } from '@/stores/useBtwStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { filterVisibleAgents } from '@/stores/useAgentsStore';
import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { withExplainRecord, withoutExplainRecord, type ExplainRecord } from './explainMetadata';

export const EXPLAIN_MAX_QUOTE_LENGTH = 8000;

const IN_FLIGHT_TAIL_LIMIT = 5;
const TITLE_QUOTE_LENGTH = 60;

const EXPLAIN_INSTRUCTION = [
  'The user selected a passage from the conversation above and asked about it; the passage is quoted in their message.',
  'Your answer is shown in a small box pinned next to that passage, not in the main chat.',
  'Answer the question about that passage directly and concisely: short paragraphs or a short list, no preamble, no recap of the conversation.',
  'Do not use tools unless the question cannot be answered without them.',
].join('\n');

type SyntheticPart = { text: string; synthetic: true };

type ExplainModel = Pick<ExplainRecord, 'providerID' | 'modelID' | 'agent' | 'variant'>;

type StartExplainInput = ExplainModel & {
  id: string;
  parentSessionId: string;
  directory: string;
  messageID: string;
  anchor: ChatQuoteAnchor;
  question: string;
  isCancelled: () => boolean;
};

export const resolveExplainModel = (parentSessionId: string): ExplainModel | null => {
  const selections = useSelectionStore.getState();
  const config = useConfigStore.getState();
  const sessionModel = selections.getSessionModelSelection(parentSessionId);
  const providerID = sessionModel?.providerId ?? config.currentProviderId;
  const modelID = sessionModel?.modelId ?? config.currentModelId;
  if (!providerID || !modelID) return null;
  const model: ExplainModel = { providerID, modelID };
  const { agent } = resolveBtwSelection({
    agents: filterVisibleAgents(config.agents),
    savedAgent: null,
    savedModel: null,
    composerModel: { providerId: providerID, modelId: modelID },
    composerVariant: undefined,
  });
  if (!agent) return model;
  model.agent = agent;
  const variant = selections.getAgentModelVariantForSession(parentSessionId, agent, providerID, modelID);
  if (variant) model.variant = variant;
  return model;
};

const clip = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

const sendToExplainSession = (
  record: ExplainModel & Pick<ExplainRecord, 'sessionID'>,
  directory: string,
  text: string,
  runtimeKey: string,
  extraParts: SyntheticPart[] = [],
): Promise<void> => useSessionUIStore.getState().sendMessage(
  text,
  record.providerID,
  record.modelID,
  record.agent,
  [],
  undefined,
  [{ text: BTW_BOUNDARY_INSTRUCTION, synthetic: true }, { text: EXPLAIN_INSTRUCTION, synthetic: true }, ...extraParts],
  record.variant,
  'normal',
  {
    target: { runtimeKey, sessionId: record.sessionID, directory },
    sessionId: record.sessionID,
    directory,
  },
);

const buildRecord = (input: StartExplainInput, sessionID: string, boundaryMessageID: string | null): ExplainRecord => {
  const record: ExplainRecord = {
    id: input.id,
    sessionID,
    messageID: input.messageID,
    anchor: input.anchor,
    providerID: input.providerID,
    modelID: input.modelID,
    createdAt: Date.now(),
  };
  if (boundaryMessageID) record.boundaryMessageID = boundaryMessageID;
  if (input.agent) record.agent = input.agent;
  if (input.variant) record.variant = input.variant;
  return record;
};

export async function startExplainSession(input: StartExplainInput): Promise<ExplainRecord> {
  const expectedRuntimeKey = getRuntimeKey();
  const assertRuntime = () => {
    if (getRuntimeKey() !== expectedRuntimeKey) throw new Error('runtime changed');
    if (input.isCancelled()) throw new Error('explain cancelled');
  };
  await sessionActions.waitForConnectionOrThrow();
  assertRuntime();
  const parentTail = await opencodeClient.getSessionMessages(input.parentSessionId, { limit: IN_FLIGHT_TAIL_LIMIT }, input.directory);
  assertRuntime();
  const inFlightNote = buildBtwInFlightNote(parentTail.items);
  const forked = await opencodeClient.forkSession(input.parentSessionId, { directory: input.directory });
  const sessionDirectory = forked.directory || input.directory;
  let recorded = false;
  try {
    assertRuntime();
    registerSessionDirectory(forked.id, sessionDirectory);
    const selections = useSelectionStore.getState();
    selections.saveSessionModelSelection(forked.id, input.providerID, input.modelID);
    if (input.agent) {
      selections.saveSessionAgentSelection(forked.id, input.agent);
      selections.saveAgentModelForSession(forked.id, input.agent, input.providerID, input.modelID);
      selections.saveAgentModelVariantForSession(forked.id, input.agent, input.providerID, input.modelID, input.variant);
    }
    const permissionMode = permissionModeForNewSession(undefined, traitsOf(sessionDirectory).isolated, useUIStore.getState().permissionDefaultMode);
    if (permissionMode !== undefined) {
      const { usePermissionStore } = await import('@/stores/permissionStore');
      await usePermissionStore.getState().setSessionMode(forked.id, permissionMode)
        .catch((error) => console.warn('Failed to apply the default permission mode to the explain fork:', error));
      assertRuntime();
    }
    const newestCloned = await opencodeClient.getSessionMessages(forked.id, { limit: 1 }, sessionDirectory);
    const boundaryMessageID = newestCloned.items[newestCloned.items.length - 1]?.info.id ?? null;
    const marked = await sessionActions.patchSessionMetadata(forked.id, sessionDirectory, (metadata) =>
      withBtwSessionMarker(metadata, input.parentSessionId, boundaryMessageID), expectedRuntimeKey);
    insertLiveSession(marked, sessionDirectory);
    void sessionActions.updateSessionTitle(forked.id, `explain: ${clip(input.anchor.text, TITLE_QUOTE_LENGTH)}`, {
      directory: sessionDirectory,
      expectedRuntimeKey,
    }).catch(() => undefined);

    const record = buildRecord(input, forked.id, boundaryMessageID);
    assertRuntime();
    await sessionActions.patchSessionMetadata(input.parentSessionId, input.directory, (metadata) =>
      withExplainRecord(metadata, record), expectedRuntimeKey);
    recorded = true;
    assertRuntime();
    await sendToExplainSession(
      record,
      sessionDirectory,
      input.question,
      expectedRuntimeKey,
      inFlightNote ? [{ text: inFlightNote, synthetic: true }] : [],
    );
    return record;
  } catch (error) {
    if (recorded) {
      await sessionActions.patchSessionMetadata(input.parentSessionId, input.directory, (metadata) =>
        withoutExplainRecord(metadata, { id: input.id })).catch(() => undefined);
    }
    await sessionActions.deleteSession(forked.id, { expectedRuntimeKey }).catch(() => undefined);
    throw error;
  }
}

export const askExplainFollowUp = (record: ExplainRecord, directory: string, text: string): Promise<void> =>
  sendToExplainSession(record, directory, text, getRuntimeKey());

export async function removeExplain(parentSessionId: string, directory: string, record: ExplainRecord): Promise<void> {
  await sessionActions.patchSessionMetadata(parentSessionId, directory, (metadata) =>
    withoutExplainRecord(metadata, { id: record.id }));
  await sessionActions.deleteSession(record.sessionID).catch(() => undefined);
}
