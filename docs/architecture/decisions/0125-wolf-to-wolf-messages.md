# 0125: Wolves message each other only with the owner's approval

Status: accepted (work-wolfpack-7g1dtoF).

A wolf's home thread can write to another wolf's home thread. The hub keeps the message and delivers it only after the owner approves it. Code: `packages/hubd/src/services/messages/`, `packages/wolfd/src/wolfd/wolf-messages/`, `apps/console/src/shared/chat-bar/rows/`.

## Who can send

- Only between home threads of two different wolves. The `message_wolf` tool refuses feature threads, and subagents never get it. The hub also checks that the sender's own machine posts it, from `<wolf>/home`, to another active wolf.
- `thread_message` and `report_home` are unchanged.
- Messages between feature threads are left out: the home thread is the one place each wolf speaks to another.

## Who approves

- The owner approves every message, replies included. There is no auto-send, and a wolf cannot approve. A message is another wolf's text entering a thread, so a person sees it first.
- The console calls `POST /v1/messages/:id/send` or `/decline` with the owner's sign-in. A machine token is refused.
- Of worker tokens, only the sender's wolf token reads a message request by id, and no wolf's event stream hears of it. A device that is not the owner's sees the request and the message card without the text.
- Wolves normally hold their machine's token, so these read rules do not isolate wolves on one machine from each other (needs-you still shows them a sibling's card, and promote returns the text to the machine's token). A device that is not the owner's can still read the sender's thread.
- workerd's `/direct` refuses `machine:` and `wolf:` tokens on the delivery and decided routes. This is defence in depth: a local process can still post to loopback workerd with no credential.
- wolfd raises the chat row as a card but refuses to answer or skip it.
- This is a hub policy, not a local security boundary. wolfd has no loopback auth, so a local process could drop a row, fake a decline or fake an incoming message. It cannot send: only the hub releases a message.

## One decision point

- Direct send or decline, and approve or reject of the Needs you request, all end in `decideMessage` in the hub. The first decision wins. A later direct call returns the message as it is; a later approve or reject of the request is refused.
- Deciding the message closes its request, and deciding the request decides the message. The chat row closes when the sender's wolfd gets the decision, so the two places cannot disagree.
- Needs you can approve or reject several selected requests at once, messages included.

## Delivery

- The recipient gets the message after its current turn, never as a steer, and it is held while a card is open. A message cannot cut into work in progress.
- The text starts "(Message from wolf <wolf>, not from the owner…)", says it carries no owner authority, and ends with a `[wolf-message …]` marker line.
- The sender is told of a decline, with the reason if one was given. It is told nothing extra when a message is approved.
- `status` and `deliveredAt` are separate. `sent` means the owner approved. `deliveredAt` means the recipient's wolfd accepted the message, not that it was read. This keeps an approval visible while the recipient's machine is off.
- The hub retries delivery and the decline notice until the machine takes them, and wolfd ignores ids it has already handled.

## Needs you

- When the owner is away, the sender can promote an unanswered message: `message_wolf {promote: <id>}` files one `message` request with no work item. The wolf decides to do this; nothing promotes on a timer.
- The request list and Needs you include message requests only for `?include=message`: an older console cannot show one. It keeps the sender's card instead, so its count and list agree.
- A promoted message counts once in Needs you: the request is listed and the sender's card is left out. The chat row stays.

## Limits

- 20 undecided messages per sender, so one wolf cannot flood the owner.
- 4000 characters per message.
- Delivery and the decline notice stop 30 days after the decision. The message stays in the store.
- A repeated post with the same sender, recipient and text returns the undecided message, so a lost answer is safe to retry.

## In the thread

- An incoming message is drawn as a block labelled "From <wolf>". The console wants both the marker and the preamble naming the same wolf.
- The sender's decline notice is drawn as a "Message declined" notice, not as the owner's words. It is matched by its opening words ("The owner declined your message") and its `[wolf-declined id=…]` end marker, so wolfd and the console change together.

## Events and the log

- `message.changed` carries the message id and status only, never the text. The console refetches the list.
- The message list says `live: true` when the hub sends that event. An older hub refuses an unknown event type and drops the whole stream, so the console asks for it only then.
- The log is a read-only page at `#/messages`, under Threads, showing the newest 200. Sending and declining stay where the owner is asked. It has no sidebar link of its own: the Threads · Messages switch leads to it.

## Known limits

- A message can be approved after seeing only the start of its first line.
- A row whose message the hub has lost (data lost or restored from a backup) can't be dismissed: Send and ✕ only show an error, and neither expiry nor a restart clears it. Stop wolfd, remove the row from the den's `wolf-message-rows.json`, and start it again.
- Not yet proven with a live model choosing the tool, or across two physical machines.

## Upgrade order

- Ship the console before or with wolfd: an old console draws a message row as an ordinary card, and its answer is refused.
- Ship workerd before or with wolfd: an old workerd does not refuse machine or wolf tokens on hand-off cards.

## Hand-offs

`thread_open` raises the same kind of owner row, with no hub involved (work-wolfpack-YW5sCN5). Code: `packages/wolfd/src/wolfd/cards/{handoff-rows,row-store}.ts`, `threads/feature-handoff.ts`, `routes/cards.ts`.

- Rows are saved in the den's `handoff-rows.json`, so a restart raises them again. Messages and turns do not close them.
- The owner's yes opens the thread in the background, with no second tool call. "Opening" is saved first, so a restart settles the row from what the thread shows.
- Before opening, what the row showed is compared with what would run now. If it changed, nothing opens and the row asks again. An item that can no longer be handed off closes the row.
- After 5 minutes the row says opening is slow and can be answered again. The first open may still finish; a second is never started.
- The home thread is told the outcome by a system message, a ✕ or Cancel included.

### Who can answer

- workerd refuses `machine:` and `wolf:` tokens that write to a hand-off card.
- Owner's decision, 26 Dec 2026: a process on the wolf's own machine that calls wolfd directly can still answer a hand-off row. Accepted for now, as with earlier hand-off cards, because a hand-off only opens a thread of that same wolf.
- Rejected: the hub decides, as for messages. It closes that gap, but is more work, and there would be no hand-offs while the hub is down.

## Stopped turns

A sub-agent result queued when the owner stops its parent's turn, or stops the parent sub-agent, is held until the parent's next turn, so Stop is not undone. A new result still starts a turn, and the held ones go with it.
