# Sidebar

What makes today's sidebar painful:

- Every open terminal carries a dot, idle ones green, so the one blue "needs you" dot sits in a column of green and magenta.
- Group headers put the caret before the tile, so a project's name sits right of its own rows' glyphs and the hierarchy reads backwards.
- Every project is expanded, each led by a "To do" row with a count pill, so backlog furniture comes before live work.
- A task with two terminals fans out into `└` sub-rows, a fourth glyph vocabulary.
- Groups sit 6px apart and headers are the same 28px row as their children, so projects run together.
- A terminal at an unregistered remote path heads its group with the raw `ssh://` URL; the only view switch is a Projects/Tags tab pair.

`npm exec vite -- --config plans/mocks/sidebar/vite.config.mts`, then http://localhost:5681.

All variants share the subtractions: dots only for working, failed and wants-you; tile in the rows' glyph column with the caret on hover at the far end; projects with nothing open fold to their header; To do last, its count as plain text; sub-terminals indented without `└`; groups 12px apart; a remote project shows its machine as a quiet suffix. The view switch is the project settings dropdown (`SettingsTrigger` + `MenuPopover` + `MenuItem`): Projects, Machines, Tags, then Inbox, Tasks.

- **A** — dropdown at the top of the list; project headers stay rows.
- **B** — as A, but project headers recede to section labels (12px semibold, secondary, 14px tile).
- **C** — as A, but the dropdown moves into the footer, with Add project and Settings as icons beside it.
