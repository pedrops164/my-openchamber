import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { EXPLAIN_MAX_QUOTE_LENGTH, resolveExplainModel, startExplainSession } from '@/lib/explain/explain';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { generateUuid } from '@/lib/uuid';
import { useExplainStore } from '@/stores/useExplainStore';
import { wrapMarkdownSelectionForChat } from '../message/selectionMarkdown';

export const ExplainSelectionButton: React.FC<{
  mobile: boolean;
  sessionId: string;
  directory: string | null | undefined;
  messageId: string;
  markdown: string;
  captureAnchor: () => ChatQuoteAnchor | null;
  onStarted: () => void;
}> = ({ mobile, sessionId, directory, messageId, markdown, captureAnchor, onStarted }) => {
  const { t } = useI18n();

  const handleExplain = () => {
    const anchor = captureAnchor();
    if (!anchor || anchor.page || !markdown) {
      onStarted();
      return;
    }
    if (anchor.text.length > EXPLAIN_MAX_QUOTE_LENGTH) {
      toast.error(t('chat.explain.toast.tooLong'));
      return;
    }
    const model = resolveExplainModel(sessionId);
    if (!directory || !model) {
      toast.error(t('chat.explain.toast.noModel'));
      return;
    }
    const id = generateUuid();
    useExplainStore.getState().addPending({ id, parentSessionId: sessionId, messageID: messageId, anchor });
    onStarted();
    window.getSelection()?.removeAllRanges();
    startExplainSession({
      ...model,
      id,
      parentSessionId: sessionId,
      directory,
      messageID: messageId,
      anchor,
      question: `${wrapMarkdownSelectionForChat(markdown)}\n\n${t('chat.explain.defaultQuestion')}`,
      isCancelled: () => useExplainStore.getState().cancelledIds.includes(id),
    })
      .then(() => useExplainStore.getState().dropPending(id))
      .catch((error: unknown) => {
        const store = useExplainStore.getState();
        if (store.cancelledIds.includes(id)) {
          store.forgetCancelled(id);
          return;
        }
        store.failPending(id);
        toast.error(t('chat.explain.toast.failed'), error instanceof Error ? { description: error.message } : undefined);
      });
  };

  if (mobile) {
    return (
      <button
        onClick={handleExplain}
        className={cn(
          'flex min-w-0 items-center gap-2 rounded-xl px-3 py-2.5 text-start',
          'text-sm font-medium leading-tight',
          'bg-foreground/[0.04] text-foreground',
          'active:opacity-80',
          'transition-opacity duration-150',
        )}
        title={t('chat.textSelection.title.explain')}
        type="button"
      >
        <Icon name="lightbulb" className="h-5 w-5 flex-shrink-0" />
        <span className="min-w-0 whitespace-normal">{t('chat.textSelection.actions.explain')}</span>
      </button>
    );
  }

  return (
    <>
      <div className="mx-0.5 h-5 w-px shrink-0 bg-[var(--interactive-border)]" />
      <HoverTooltip label={t('chat.textSelection.title.explain')}>
        <button
          onClick={handleExplain}
          className={cn(
            'px-3.5 py-1.5 rounded-full',
            'text-sm font-medium',
            'text-foreground',
            'hover:bg-[var(--interactive-hover)]',
            'transition-colors duration-150',
          )}
          type="button"
        >
          {t('chat.textSelection.actions.explain')}
        </button>
      </HoverTooltip>
    </>
  );
};
