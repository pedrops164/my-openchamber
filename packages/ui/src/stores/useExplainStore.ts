import { create } from 'zustand';
import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
type PendingExplain = {
  id: string;
  parentSessionId: string;
  messageID: string;
  anchor: ChatQuoteAnchor;
  failed: boolean;
};

type ExplainStore = {
  pending: Record<string, PendingExplain>;
  openIds: string[];
  cancelledIds: string[];
  drafts: Record<string, string>;
  addPending: (entry: Omit<PendingExplain, 'failed'>) => void;
  failPending: (id: string) => void;
  dropPending: (id: string) => void;
  cancelPending: (id: string) => void;
  forgetCancelled: (id: string) => void;
  setDraft: (id: string, text: string) => void;
  setOpen: (id: string, open: boolean) => void;
};

export const useExplainStore = create<ExplainStore>()((set) => ({
  pending: {},
  openIds: [],
  cancelledIds: [],
  drafts: {},
  addPending: (entry) => set((state) => ({
    pending: { ...state.pending, [entry.id]: { ...entry, failed: false } },
    openIds: [...state.openIds.filter((id) => id !== entry.id), entry.id],
  })),
  failPending: (id) => set((state) => {
    const entry = state.pending[id];
    return entry ? { pending: { ...state.pending, [id]: { ...entry, failed: true } } } : state;
  }),
  dropPending: (id) => set((state) => {
    if (!(id in state.pending)) return state;
    const pending = { ...state.pending };
    delete pending[id];
    return { pending };
  }),
  cancelPending: (id) => set((state) => {
    const pending = { ...state.pending };
    delete pending[id];
    return { pending, cancelledIds: [...state.cancelledIds, id] };
  }),
  forgetCancelled: (id) => set((state) => ({ cancelledIds: state.cancelledIds.filter((entry) => entry !== id) })),
  setDraft: (id, text) => set((state) => {
    const drafts = { ...state.drafts };
    if (text) drafts[id] = text;
    else delete drafts[id];
    return { drafts };
  }),
  setOpen: (id, open) => set((state) => ({
    openIds: open ? [...state.openIds.filter((entry) => entry !== id), id] : state.openIds.filter((entry) => entry !== id),
  })),
}));
