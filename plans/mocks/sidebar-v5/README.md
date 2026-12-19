# Sidebar v5: one place for the view picker

Problem: the Chats section sat above the view picker in every view but Chats, so the picker moved
and the top section lived outside the view system.

## Precedent (brief)

These are from how the shipping apps behave, not re-verified today. Apple's guidance is the only
written source: [HIG, Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars).

| App | Where the switcher sits | Pinned section vs switchable content |
| --- | --- | --- |
| Xcode | Navigator selector bar, fixed at the top of the navigator | Nothing pinned; the whole pane below belongs to the selected navigator |
| Finder | No switcher; fixed sections (Favorites, Locations, Tags) | Sections stay put; the window content changes |
| Mail | Favorites bar or Favorites section at the top | Favorites pinned above Mailboxes; selection drives the message list |
| Linear | Workspace menu fixed top left | Inbox and My issues pinned at the top; teams and views below |
| Slack | Workspace switcher fixed at the far left; Home/DMs/Activity tabs in a fixed rail | Each tab owns the whole sidebar, with nothing left over from another tab |
| Things | No switcher; Inbox, Today, Upcoming, Anytime, Someday fixed at the top | Fixed lists first, Areas and Projects scroll below |
| Arc | Space switcher fixed at the bottom | Favorites stay pinned across spaces; pinned and today tabs change per space |

What they share: the switcher never moves, and anything pinned is either above it as a short,
fixed list (Linear, Things, Arc's favorites) or absent, with the switcher owning the whole pane
(Xcode, Slack).

## Structure (decided: the fixed band)

A fixed band at the top that doesn't scroll, holding the pinned chats ("Running the week" in the mock), the view picker and its +,
with a seam under it. Everything below scrolls and belongs to the view. The other main chats live
in the Chats view, and any that need you also show in Inbox. The two alternatives mocked
(the picker, then the pinned chat; the picker, then the Chats section) are removed.

## View icons

Phosphor regular, the set `src/utils/icons.ts` already uses, so stroke weight matches the app:
Projects `folder-simple`, Inbox `tray`, Machines `desktop` (as the machine headers), Tags `tag`,
Tasks `list-checks`, Chats `chat-circle` (the 3D bubble's round body and lower-left tail, drawn flat).
Shown on the trigger and in each dropdown item.
