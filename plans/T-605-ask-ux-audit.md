# Ask UX audit

An ask is what an agent's `ouijit ask run` / `ouijit ask script` (and a panel that waits for the user) puts in front of the user: a command, Run or Decline, then the run. This audit covers how it looks from the moment it is asked until long after it ends, in a task chat, in the main Chat, and on a terminal card.

Diagrams are in `plans/ask-audit/`. The `evidence-*.png` sheets there are frames recorded from a real window with the real `claude`, about 80 ms apart; the full frame sets (57 MB, with per-frame measurements) were kept out of the repo.

## Recorded

![](ask-audit/evidence-short-script.png)

- `echo hello`: decision card → grey "Ran echo hello · Did not finish" (+41 ms) → a 41 px Running card between frames → "exit 0" in grey → the same line in the darker tone (+150 ms) → gone for a frame as the agent's work folds (+475 ms) → back, below the agent's one-word reply (+557 ms). Seven states in half a second.
- A failing `exit 3` showed "Did not finish" for one frame, then "Failed · exit 3".

![](ask-audit/evidence-main-chat-long.png)

- A dev server run from the main Chat: a Running card pinned at the end of the main Chat's transcript, pushed down as the main Chat narrated; after Stop it vanished with no line. The main Chat also printed its own "asks you to run" line and a paragraph telling the user to approve it on the task's card, after it had already been run.
- The card's height held at 86 px for `python3 -m http.server`, whose output is one line. The changing height comes from commands that print more: the tail grows to 5 wrapped lines.

![](ask-audit/evidence-streaming.png)

- An ask filed while the agent streamed a long reply showed nothing for 10.7 s, then appeared below the finished text.
- Two asks in one chat stacked as two cards (113 and 141 px); answering the first collapsed it, and the second jumped up 91 px. Asks from a chat not on screen arrived as stacked toasts over the composer.

## What is wrong today

Ranked by how often it is felt.

1. **A quick run flashes.** In a chat, one short script goes through four different views in about 200 ms: the card becomes a "Did not finish" line, then a Running card, then a "Ran … exit 0" line, then the same line with different text. Each is a hard swap and the height jumps three times. ![](ask-audit/now-short-script.png)
   - Main marks the ask running before the renderer has spawned anything (`src/decisions.ts:94-98`, spawn at `src/cardAsks.ts:32`), so for that gap the view falls through to a settled line that says "Did not finish" (`AskView.tsx:181-182, 263-264`).
   - The view is chosen per state with nothing smoothing between them (`AskView.tsx:259-265`); there is no minimum display time anywhere.
   - The run calls it by the script's name (`askRun.ts:40`), the stored node by its command (`askNodes.ts:13`), so the line's text changes when main's update lands; its tone changes then too, grey to full.
   - When the agent's work folds, the ask line is unmounted for a frame and redrawn below the reply.
2. **"exit 0" on the fold line.** Every ended ask says "exit N" (`outcomeOf`, `AskView.tsx:169-193`), including success. A code is a detail; the line should say what happened.
3. **Long runs are noisy, especially in the main Chat.** A followed task's run shows in the main Chat as a Running card with a 5-line live tail (`placement.ts:38-46`). Lines wrap at the runner's 80 columns (`terminalActions.ts:721`), so for a command that prints, the card grows line by line up to five wrapped lines, and it stays at the end of the main Chat for as long as the server runs, pushed down by everything said above it. When the run ends it vanishes with no record (`askRuns.test.tsx:416-444`). ![](ask-audit/now-long-running.png)
4. **Nothing ever moves to a tab on its own.** The only way is the "Open in tab" button (`askRun.ts:97-119`); there is no timeout or output rule.
5. **Cards disappear while text streams.** Asks are drawn only when no message is being revealed (`ChatTurns.tsx:653-658`), so while the agent talks the card is unmounted, losing open output and any open dialog, and comes back somewhere else. ![](ask-audit/now-streaming.png)
6. **Cards move.** An ask is drawn at the end of its turn, after the reply (`ChatTurns.tsx:660-673, 702-703`), not where it was asked, so text and work that arrive later push it down.
7. **Several at once stack without limit.** Every queue item and every followed run is its own card in the footer, every run its own strip on a terminal (`WaitingCards.tsx:21-30`, `AskView.tsx:280-283`). No cap, no grouping.
8. **Two vocabularies.** The line says "exit 0 · 14s", "Failed · exit 3", "Privately · exit 0"; the wake note to the agent says "Ran", "Ran · exit N", "Ran privately" (`src/chat/decisions.ts:33-36`).
9. **The main Chat talks over it.** Following a task, it prints its own "asks you to run" line and narrates the ask (recorded: telling the user to approve on the task's card after it had been run), on top of showing the card.
10. **Run isn't acknowledged at once.** Decline removes the card immediately; Run waits for the main-process round trip (`waitingCopy.ts:16-19`), so the first press can feel ignored.

Not covered by any test: the "Did not finish" interim, the name-to-command swap, an ask hidden while text reveals.

## Principles

From the settled transcript design (cards only when Chat stops for the user; prose carries the story; work folds into one grey line) applied to asks:

- **A card is a decision, nothing else.** Once answered there is no card: no Running card, no tail, no Ended card.
- **One element per ask per place, changed in place.** The line an ask gets in the transcript is the same element from asked to ended; only its words change. Nothing is swapped for a different component.
- **Nothing moves or resizes unless the user expands it.** Lines are one row; output is inside the line and has a fixed height when open.
- **Nothing shown is taken away.** Pacing can delay first appearance, never hide what is already on screen.
- **A run belongs to the card that asked.** Others who decided for it (the main Chat) see the decision, not the run.
- **Short things don't animate.** A state that would last under 400 ms is skipped.

## Proposal

![](ask-audit/proposed-places.png)

### Where things go

- **Waiting area** — a region between the transcript and the composer, outside the transcript's flow, in task chats and the main Chat alike. It holds only decision cards: this chat's own asks and those of work it follows. One card at a time; with more, "1 of 3" with previous and next, as the terminal dialog already lists them. Answering one fades it (150 ms) and shows the next in place. Empty, it takes no space. Streaming text never touches it.
- **Transcript line** — every ask gets one line in its asker's transcript, where it was asked (node order, not end of turn). It's a work-tone line in the existing `SettledLine` shape. It exists from the moment of asking ("Asked to run npm test · Waiting on you"), so answering doesn't insert anything; its words change.
- **Tab** — a run still going after 5 s moves into a tab beside the asking card, behind whatever is on screen (opening never changes the view). Its line then says "Running npm run dev in a tab" with Show and Stop.
- **Terminal card** — keeps its dialog for the decision. The strip follows the same line rules: one row per run, fixed height, no growing tail, the same 5 s move to a tab.

### What the line says

![](ask-audit/proposed-states.png)

| State | Line | Right side | Expanded |
| --- | --- | --- | --- |
| Pending | Asked to run `npm test` | Waiting on you | the command |
| Declined | Declined `npm test` | | |
| Running, under 400 ms | unchanged from Pending | | |
| Running | Running `npm test` | elapsed · Stop | live output, fixed height, scrolls |
| In a tab | Running `npm run dev` in a tab | Show · Stop | |
| Succeeded | Ran `npm test` | duration, omitted under 1 s | last output, "exit 0" |
| Failed | `npm test` failed | duration | last output, exit code; opens itself |
| Stopped | Stopped `npm test` | duration | last output |
| Run privately | same as above | | "Output stayed yours" |

The name is the script's name for `ask script` and the command for `ask run`, the same from first state to last. The wake note to the agent uses the same words.

### Timing

- Press Run: the card starts fading at once (optimistic), the line stays "Asked to run" until the run has lasted 400 ms or ended.
- Run under 400 ms: "Asked to run" → "Ran" — one change. ![](ask-audit/proposed-short-script.png)
- Run over 400 ms: → "Running … · 1s" → "Ran … · 3s".
- Run over 5 s: → moves to a tab; "Running … in a tab".
- Failure: the line opens itself to show the output, once.

### The main Chat following a task

![](ask-audit/proposed-followed.png)

The decision shows in the main Chat's waiting area as today ("{task} asks to run…"). Once answered, from either place, it leaves; the main Chat shows no run, no tail and no ended state. The task's own line and tab carry the run; the main Chat's agent hears the outcome through its usual wake, in the same words.

### Several asks and streaming

![](ask-audit/proposed-several.png)

## Decisions for you

1. **Move this chat's own decision card out of the transcript into the waiting area**, leaving a line where it was asked. Recommended: one place to look for anything waiting, and it can't be pushed or hidden by text. The alternative keeps the card in the transcript and accepts that it moves as the agent writes.
2. **Auto-tab after 5 s.** Too eager for `npm test` that takes 8 s? The alternative is "5 s, or 30 lines of output, whichever is later", which keeps a quiet slow test inline.
3. **The main Chat shows nothing after the decision.** Recommended. The alternative is a single fixed line in its waiting area while the run lasts.

## Work

1. Main: mark running only once the renderer reports the spawn (keep a "starting" sub-state internal).
2. One `AskLine` component replacing `SettledLine`/`Running`/`EndedOnCard` for asks: one element, words and right side from one function shared with the wake note.
3. Waiting area in `ChatView` replacing `WaitingCards`' footer stack, with the "1 of N" stepper; own asks move there.
4. Transcript: asks rendered in node order; never gated by `held` once shown (`ChatTurns.tsx:653-673`).
5. Runs: 400 ms display delay, 5 s auto-tab via `openAskRunInTab`; drop followed runs from the main Chat.
6. Terminal strip: the same line, one row per run.
7. Tests, folded into `askRuns.test.tsx` and `homeChat.test.tsx`: a quick run changes the line once; a long run moves to a tab at 5 s; a streamed reply never unmounts a shown ask; three asks show one card with "1 of 3"; the main Chat drops the run after the decision; the name never changes.
