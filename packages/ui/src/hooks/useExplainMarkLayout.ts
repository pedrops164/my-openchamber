import React from 'react';
import { findChatQuoteRoots, resolveChatQuoteRanges, type ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { onNextFrame } from '@/lib/timing/onNextFrame';

export type ExplainMarkTarget = { id: string; messageID: string; anchor: ChatQuoteAnchor };

export type ExplainMarkLayout = { view: DOMRect; rects: ReadonlyMap<string, DOMRect> };

const HIGHLIGHT = 'oc-chat-explain';

const paintedRanges = new Map<symbol, Range[]>();

const paint = (owner: symbol, ranges: Range[]): void => {
  if (!('Highlight' in window) || !('highlights' in CSS)) return;
  if (ranges.length > 0) paintedRanges.set(owner, ranges);
  else paintedRanges.delete(owner);
  const all = [...paintedRanges.values()].flat();
  if (all.length === 0) CSS.highlights.delete(HIGHLIGHT);
  else CSS.highlights.set(HIGHLIGHT, new Highlight(...all));
};

const lineRects = (parts: Range[]): DOMRect[] => parts
  .flatMap((range) => [...range.getClientRects()])
  .filter((rect) => rect.width > 0 && rect.height > 0);

const boundsOf = (parts: Range[]): DOMRect | null => {
  const rects = lineRects(parts);
  if (rects.length === 0) return null;
  let { left, top, right, bottom } = rects[0];
  for (const rect of rects) {
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
};

const visibleTranscript = (scrollNode: HTMLElement): DOMRect => {
  const view = scrollNode.getBoundingClientRect();
  const composerTop = scrollNode.closest('[data-chat-column]')?.querySelector('[data-composer-slot]')?.getBoundingClientRect().top;
  const bottom = composerTop !== undefined && composerTop > view.top && composerTop < view.bottom ? composerTop : view.bottom;
  return new DOMRect(view.left, view.top, view.width, bottom - view.top);
};

const markAtPoint = (ranges: ReadonlyMap<string, Range[]>, x: number, y: number): string | null => {
  for (const [id, parts] of ranges) {
    if (lineRects(parts).some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) return id;
  }
  return null;
};

export function useExplainMarkLayout(
  scrollNode: HTMLElement | null,
  marks: readonly ExplainMarkTarget[],
  onMarkClick: (id: string) => void,
): ExplainMarkLayout | null {
  const [layout, setLayout] = React.useState<ExplainMarkLayout | null>(null);
  const [owner] = React.useState(() => Symbol('explain marks'));
  const onMarkClickRef = React.useRef(onMarkClick);
  React.useLayoutEffect(() => {
    onMarkClickRef.current = onMarkClick;
  });

  React.useEffect(() => {
    if (!scrollNode || marks.length === 0) {
      setLayout(null);
      return;
    }
    const ranges = new Map<string, Range[]>();
    const markedMessageIds = new Set(marks.map((mark) => mark.messageID));
    let cancelFrame: (() => void) | null = null;
    let resolveRanges = true;
    const update = () => {
      cancelFrame = null;
      if (resolveRanges) {
        resolveRanges = false;
        ranges.clear();
        for (const mark of marks) {
          const roots = findChatQuoteRoots(scrollNode, mark.messageID);
          const parts = roots.length > 0 ? resolveChatQuoteRanges(roots, mark.anchor) : null;
          if (parts) ranges.set(mark.id, parts);
        }
        paint(owner, [...ranges.values()].flat());
      }
      const rects = new Map<string, DOMRect>();
      for (const [id, parts] of ranges) {
        const rect = boundsOf(parts);
        if (rect) rects.set(id, rect);
      }
      setLayout({ view: visibleTranscript(scrollNode), rects });
    };
    const schedule = (resolve: boolean) => {
      resolveRanges ||= resolve;
      cancelFrame ??= onNextFrame(update);
    };
    const observer = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        const element = record.target instanceof Element ? record.target : record.target.parentElement;
        const messageId = element?.closest('[data-message-id]')?.getAttribute('data-message-id');
        return messageId == null || markedMessageIds.has(messageId);
      });
      if (relevant) schedule(true);
    });
    const follow = () => schedule(false);
    const handleClick = (event: MouseEvent) => {
      if (window.getSelection()?.isCollapsed === false) return;
      const hit = markAtPoint(ranges, event.clientX, event.clientY);
      if (hit) onMarkClickRef.current(hit);
    };
    observer.observe(scrollNode, { childList: true, subtree: true, characterData: true });
    document.addEventListener('scroll', follow, { capture: true, passive: true });
    window.addEventListener('resize', follow);
    scrollNode.addEventListener('click', handleClick);
    update();
    return () => {
      observer.disconnect();
      document.removeEventListener('scroll', follow, { capture: true });
      window.removeEventListener('resize', follow);
      scrollNode.removeEventListener('click', handleClick);
      cancelFrame?.();
      paint(owner, []);
    };
  }, [marks, owner, scrollNode]);

  return layout;
}
