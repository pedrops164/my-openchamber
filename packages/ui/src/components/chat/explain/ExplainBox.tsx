import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { cn } from '@/lib/utils';
import { askExplainFollowUp } from '@/lib/explain/explain';
import type { ExplainRecord } from '@/lib/explain/explainMetadata';
import { BtwThread } from '../btw/BtwPanel';
import { useExplainStore } from '@/stores/useExplainStore';
import type { ExplainMark } from './ExplainLayer';

const MAX_WIDTH_PX = 560;
const MAX_HEIGHT_PX = 460;
const MIN_HEIGHT_PX = 140;
const VIEW_MARGIN_PX = 12;
const GAP_PX = 8;
const CHROME_PX = 96;
const MIN_BODY_PX = 48;

type BoxPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

const placeBox = (rect: DOMRect, view: DOMRect, viewportHeight: number): BoxPlacement => {
  const width = Math.max(0, Math.min(MAX_WIDTH_PX, view.width - VIEW_MARGIN_PX * 2));
  const left = Math.max(view.left + VIEW_MARGIN_PX, Math.min(rect.left, view.right - VIEW_MARGIN_PX - width));
  const below = view.bottom - rect.bottom - GAP_PX - VIEW_MARGIN_PX;
  const above = rect.top - view.top - GAP_PX - VIEW_MARGIN_PX;
  const placeBelow = below >= MAX_HEIGHT_PX / 2 || below >= above;
  const maxHeight = Math.min(MAX_HEIGHT_PX, Math.max(MIN_HEIGHT_PX, placeBelow ? below : above));
  if (placeBelow) return { left, width, maxHeight, top: rect.bottom + GAP_PX };
  return { left, width, maxHeight, bottom: viewportHeight - rect.top + GAP_PX };
};

const HeaderButton: React.FC<{ label: string; icon: 'close' | 'delete-bin'; onClick: () => void }> = ({ label, icon, onClick }) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 rounded-lg text-muted-foreground transition-colors hover:text-foreground hover:!bg-transparent active:!bg-transparent"
        onClick={onClick}
        aria-label={label}
      >
        <Icon name={icon} className="size-3.5" />
      </Button>
    </TooltipTrigger>
    <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
  </Tooltip>
);

const StatusLine: React.FC<{ children: React.ReactNode; spinning?: boolean }> = ({ children, spinning }) => (
  <div className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground">
    {spinning ? <Icon name="loader-4" className="size-4 shrink-0 animate-spin" /> : null}
    <span>{children}</span>
  </div>
);

const FollowUpInput: React.FC<{ record: ExplainRecord; directory: string }> = ({ record, directory }) => {
  const { t } = useI18n();
  const text = useExplainStore((state) => state.drafts[record.id] ?? '');
  const setText = (value: string) => useExplainStore.getState().setDraft(record.id, value);
  const [sending, setSending] = React.useState(false);
  const send = () => {
    const question = text.trim();
    if (!question || sending) return;
    setSending(true);
    askExplainFollowUp(record, directory, question)
      .then(() => setText(''))
      .catch(() => toast.error(t('chat.explain.toast.sendFailed')))
      .finally(() => setSending(false));
  };

  return (
    <div className="flex shrink-0 items-end gap-1.5 border-t border-[var(--interactive-border)] px-2 py-2">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || isIMECompositionEvent(event.nativeEvent)) return;
          event.preventDefault();
          send();
        }}
        rows={1}
        placeholder={t('chat.explain.followUpPlaceholder')}
        className="max-h-24 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 rounded-lg"
        onClick={send}
        disabled={!text.trim() || sending}
        aria-label={t('chat.explain.sendAria')}
      >
        <Icon name={sending ? 'loader-4' : 'arrow-up'} className={cn('size-4', sending && 'animate-spin')} />
      </Button>
    </div>
  );
};

export const ExplainBox: React.FC<{
  mark: ExplainMark;
  rect: DOMRect;
  view: DOMRect;
  zIndex: number;
  parentSessionId: string;
  directory: string;
  onClose: () => void;
  onRemove: () => void;
  onRaise: () => void;
}> = ({ mark, rect, view, zIndex, parentSessionId, directory, onClose, onRemove, onRaise }) => {
  const { t } = useI18n();
  const placement = placeBox(rect, view, window.innerHeight);
  const thinking = <StatusLine spinning>{t('chat.explain.thinking')}</StatusLine>;

  let body: React.ReactNode = thinking;
  if (mark.record) {
    body = (
      <BtwThread
        sessionRef={{ parentSessionId, btwSessionId: mark.record.sessionID, directory }}
        boundaryMessageID={mark.record.boundaryMessageID ?? null}
        hideOpeningQuestion
        maxHeight={Math.max(MIN_BODY_PX, placement.maxHeight - CHROME_PX)}
        pending={thinking}
      />
    );
  } else if (mark.failed) {
    body = <StatusLine>{t('chat.explain.failed')}</StatusLine>;
  }

  return (
    <div
      role="dialog"
      aria-label={t('chat.textSelection.actions.explain')}
      data-explain-box={mark.id}
      data-selection-menu-boundary="true"
      className="app-region-no-drag oc-glass-popover oc-glass-floating pointer-events-auto fixed flex flex-col overflow-hidden rounded-xl"
      style={{ ...placement, zIndex }}
      onPointerDownCapture={onRaise}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || isIMECompositionEvent(event.nativeEvent)) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="flex shrink-0 items-center gap-2 py-1 ps-3 pe-1">
        <Icon name="lightbulb" className="size-3.5 shrink-0 text-[var(--status-info)]" />
        <span className="typography-ui-label min-w-0 flex-1 truncate text-muted-foreground">{mark.anchor.text}</span>
        <HeaderButton label={t('chat.explain.removeAria')} icon="delete-bin" onClick={onRemove} />
        <HeaderButton label={t('chat.explain.closeAria')} icon="close" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1">{body}</div>
      {mark.record ? <FollowUpInput record={mark.record} directory={directory} /> : null}
    </div>
  );
};
