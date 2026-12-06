import React from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { useExplainMarkLayout } from '@/hooks/useExplainMarkLayout';
import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { removeExplain } from '@/lib/explain/explain';
import { getExplainRecords, type ExplainRecord } from '@/lib/explain/explainMetadata';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useExplainStore } from '@/stores/useExplainStore';
import { useSession, useSessionDirectory, useSessionStatus } from '@/sync/sync-context';
import { useChatSessionSelection } from '../chatColumnSession';
import { ExplainBox } from './ExplainBox';

const TOGGLE_SIZE_PX = 18;
const BOX_Z_BASE = 30;

export type ExplainMark = {
  id: string;
  messageID: string;
  anchor: ChatQuoteAnchor;
  record: ExplainRecord | null;
  failed: boolean;
};

const useExplainMarks = (sessionId: string | null, directory: string | undefined): ExplainMark[] => {
  const parent = useSession(sessionId, directory);
  const records = React.useMemo(() => getExplainRecords(parent), [parent]);
  const pending = useExplainStore((state) => state.pending);
  return React.useMemo(() => {
    const marks = new Map<string, ExplainMark>();
    for (const record of records) {
      marks.set(record.id, { id: record.id, messageID: record.messageID, anchor: record.anchor, record, failed: false });
    }
    for (const entry of Object.values(pending)) {
      if (entry.parentSessionId !== sessionId || marks.has(entry.id)) continue;
      marks.set(entry.id, { id: entry.id, messageID: entry.messageID, anchor: entry.anchor, record: null, failed: entry.failed });
    }
    return [...marks.values()];
  }, [pending, records, sessionId]);
};

const ExplainToggle: React.FC<{ mark: ExplainMark; rect: DOMRect; open: boolean; directory: string; onToggle: () => void }> = ({ mark, rect, open, directory, onToggle }) => {
  const { t } = useI18n();
  const status = useSessionStatus(mark.record?.sessionID ?? '', directory);
  const busy = (!mark.record && !mark.failed) || status?.type === 'busy' || status?.type === 'retry';
  const label = open ? t('chat.explain.closeAria') : t('chat.explain.openAria');
  return (
    <button
      type="button"
      data-explain-toggle={mark.id}
      aria-label={label}
      aria-expanded={open}
      title={label}
      onClick={onToggle}
      className={cn(
        'app-region-no-drag pointer-events-auto fixed flex items-center justify-center rounded-full border shadow-sm transition-colors',
        open
          ? 'border-[var(--status-info)] bg-[var(--status-info)] text-[var(--status-info-foreground)]'
          : 'border-[var(--status-info)] bg-[var(--background)] text-[var(--status-info)] hover:bg-[var(--status-info)] hover:text-[var(--status-info-foreground)]',
      )}
      style={{
        left: rect.right - TOGGLE_SIZE_PX / 3,
        top: rect.top - TOGGLE_SIZE_PX + 3,
        width: TOGGLE_SIZE_PX,
        height: TOGGLE_SIZE_PX,
        zIndex: BOX_Z_BASE - 1,
      }}
    >
      <Icon name={busy ? 'loader-4' : 'lightbulb'} className={cn('size-3', busy && 'animate-spin')} />
    </button>
  );
};

export const ExplainLayer = React.memo(function ExplainLayer({ scrollNode }: { scrollNode: HTMLElement | null }) {
  const { t } = useI18n();
  const column = useChatSessionSelection();
  const sessionId = column.sessionId;
  const directory = useSessionDirectory(sessionId) ?? column.directory ?? undefined;
  const marks = useExplainMarks(sessionId, directory);
  const openIds = useExplainStore((state) => state.openIds);
  const setOpen = useExplainStore((state) => state.setOpen);
  const toggle = React.useCallback((id: string) => {
    setOpen(id, !useExplainStore.getState().openIds.includes(id));
  }, [setOpen]);
  const layout = useExplainMarkLayout(scrollNode, marks, toggle);
  const [removing, setRemoving] = React.useState<ReadonlySet<string>>(() => new Set());

  const remove = React.useCallback((mark: ExplainMark) => {
    setOpen(mark.id, false);
    if (!mark.record) {
      if (mark.failed) useExplainStore.getState().dropPending(mark.id);
      else useExplainStore.getState().cancelPending(mark.id);
      return;
    }
    if (!sessionId || !directory) return;
    setRemoving((current) => new Set(current).add(mark.id));
    void removeExplain(sessionId, directory, mark.record)
      .catch(() => toast.error(t('chat.explain.toast.removeFailed')))
      .finally(() => setRemoving((current) => {
        const next = new Set(current);
        next.delete(mark.id);
        return next;
      }));
  }, [directory, sessionId, setOpen, t]);

  const portalTarget = scrollNode?.closest<HTMLElement>('[data-chat-column]') ?? null;
  if (!layout || !portalTarget || !sessionId || !directory) return null;
  const { view, rects } = layout;

  return createPortal(
    <div className="pointer-events-none" data-explain-layer="">
      {marks.map((mark) => {
        const rect = rects.get(mark.id);
        if (!rect || removing.has(mark.id) || rect.bottom <= view.top || rect.top >= view.bottom) return null;
        const openIndex = openIds.indexOf(mark.id);
        return (
          <React.Fragment key={mark.id}>
            <ExplainToggle mark={mark} rect={rect} open={openIndex >= 0} directory={directory} onToggle={() => toggle(mark.id)} />
            {openIndex >= 0 ? (
              <ExplainBox
                mark={mark}
                rect={rect}
                view={view}
                zIndex={BOX_Z_BASE + openIndex}
                parentSessionId={sessionId}
                directory={directory}
                onClose={() => setOpen(mark.id, false)}
                onRemove={() => remove(mark)}
                onRaise={() => {
                  if (useExplainStore.getState().openIds.at(-1) !== mark.id) setOpen(mark.id, true);
                }}
              />
            ) : null}
          </React.Fragment>
        );
      })}
    </div>,
    portalTarget,
  );
});
