> Applies to `apps/console` and `apps/desktop`.

# Keyboard shortcuts

Every shortcut is one entry in a single registry, so the keymap, the cheat sheet and the hint labels cannot drift apart.

## How it works

- **Registry** (`src/shared/ui/keyboard.ts`): each action has an id, a label, a scope (`global`, `chat`, `graph` or `chatbar`) and a default binding. Some entries are display-only: they appear in the cheat sheet but are never dispatched.
- **Bindings** are strings: `mod` (Cmd or Ctrl), then `alt`, `shift`, then the lowercase key, joined with `+` (`mod+shift+f`). A bare printable key is just the character, so `?` stays `?`. `shift+tab` keeps shift because Tab is not printable.
- **Dispatch**: one window-level listener turns a key event into a binding, finds the action, and fires the window event `wolfpack:kbd-<action-id>`. Each surface listens for its own events.
- **Overrides** live in localStorage under `wolfpack:keymap` as JSON `{actionId: binding}`. They are read on every lookup. Missing, corrupt or non-object data means no overrides.
- **Display**: on Mac a binding shows as glyphs (`⌘B`, `⇧⇥`); elsewhere as `Ctrl+B`, `Shift+Tab`. Arrow keys show as arrows, Enter as `↵`, Tab as `⇥`.

## Actions

| Action | Binding | Scope |
|---|---|---|
| Toggle dictation | ⌘D | global |
| Open settings | ⌘, | global |
| Command palette | ⌘K | global |
| Model selector | ⌘⇧M | global |
| Cycle thinking level | ⇧Tab | global |
| Toggle sessions sidebar | ⌘B | global |
| Search sessions | ⌘⇧F | global |
| Graph view | ⌘G | global |
| New session | ⌘N | global |
| Find | ⌘F | global |
| Shortcut cheat sheet | ? | global |
| Rename session | F2 | chat |
| Toggle all thinking | ⌘T | chat |
| Focus the chat bar | ⌘J | chat bar |
| Chat bar: switch thread | ⌘⇧J | chat bar |

Display-only hints: hold Space in the chat bar to dictate (release sends, a tap toggles); in a question card, Tab moves focus between the thinking and the rows, ↑/↓ move between rows, Space picks a row, Enter submits.

Retired: the session-cycling and open-session shortcuts (Alt+↑, Alt+↓, Alt+Enter) no longer exist.
