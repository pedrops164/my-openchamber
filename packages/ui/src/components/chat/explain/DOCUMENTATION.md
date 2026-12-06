# Explain

## Ownership

This module owns "Explain" on a selected passage of an answer: the toolbar button (`ExplainSelectionButton`), the marks, toggles and boxes drawn over the transcript (`ExplainLayer`, `ExplainBox`), and the screen geometry of the marks (`@/hooks/useExplainMarkLayout`). Thread creation, follow-ups and removal belong to `@/lib/explain/explain`; the record format on the parent session belongs to `@/lib/explain/explainMetadata`; the box's transcript is the BTW thread view (`BtwThread` in `../btw`). Transient state (threads still being created, which boxes are open) belongs to `useExplainStore`.

## Invariants

- Every Explain is its own thread: a fork of the parent session carrying the btw marker (so every list that hides btw forks hides it too), answering one quoted question. Threads never share a session and never take over the parent's single BTW link.
- The parent's `openchamber.explains` list is the authority for which passages are marked. Each entry is parsed on its own; a malformed entry is skipped on read and kept untouched on write.
- An entry holds the anchor of the passage, the fork's id and inherited-history boundary, and the model and agent the thread uses, so a box opened after a reload or on another device shows only the thread's own turns and asks follow-ups with the same model.
- A failed or cancelled start leaves nothing behind: the record is removed and the fork deleted. Removing an Explain that is still being created cancels the creation; it is checked before the record is written and before the question is sent. Removing an Explain drops the record first, so the mark goes even when the fork cannot be deleted. Deleting or archiving the parent deletes its explain forks, and deleting a fork drops its record from the parent. Forking the parent does not copy the list. Session retention never picks a fork its parent still lists; it goes with the parent.
- Once the question is sent the box shows the thread, not the spinner: a first turn that fails or gets no answer shows the session error notice, as the BTW panel does.
- A typed follow-up is kept per Explain in the store, so it survives the box unmounting when the passage scrolls out of view.
- Only answer text in the main transcript offers Explain (`answerSelection`); passages inside a box, a page frame or a tool card do not.
- A passage longer than `EXPLAIN_MAX_QUOTE_LENGTH` is refused before anything is created, because its anchor is stored in the parent's metadata.
- Marks, toggles and boxes are drawn only while the passage is mounted and inside the visible transcript, which ends at the top of a floating composer.

## Decisions

### Why parent metadata and not local storage

Marks have to survive a reload and show on every device and client that opens the session. Session metadata is already where BTW and review links live and is merged with conflict retries, so several Explains started at once do not overwrite each other.

### Why a btw-marked fork and not a new session kind

The fork needs exactly what a BTW side question gets: the parent's history as read-only context, the btw boundary instruction, hidden from the sidebar, switcher and work lists, and deleted with its parent. Reusing the marker reuses every one of those rules instead of adding a second kind to each list.

### Why a CSS highlight and an overlay and not markup in the message

The message is rendered from markdown in a virtualized transcript; wrapping the passage in an element would fight that renderer and be lost on every re-render. A `::highlight()` plus fixed-position toggles and boxes, recomputed from the stored anchor when the message mutates or the transcript scrolls, leaves the message untouched. The same anchor format and resolver serve quoted comments.

### Why the plan agent and the parent's model

An explanation reads, it does not change the workspace, so the thread takes the agent a btw question gets by default (plan when the project has one) with the model the parent session uses.

### Why the box hides the first question

The opening turn is the quoted passage plus "Explain this"; the passage is already marked in the chat right above the box, so the box opens on the answer. Follow-up questions are shown.
