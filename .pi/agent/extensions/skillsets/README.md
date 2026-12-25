# pi-skillsets

Group [Pi](https://pi.dev) skills into named skillsets and switch between them. You can also vary a skill in one skillset without changing the original.

Pi starts with two skillsets, and you can rename or delete both:

- **beefcake**: every skill on, including skills you install later. This is the default.
- **nakedsnake**: every skill off, for testing a bare model.

## Install

In this dotfiles repository, Pi loads the extension from `~/.pi/agent/extensions/skillsets`. Elsewhere, install the folder as a package:

```sh
pi install ./path/to/skillsets
```

## Use a skillset

Press `alt+s` or `ctrl+shift+s` to open the manager. Type to filter, then press `enter` to use the selected skillset in this session. The footer shows the skillset in use.

You can also switch without the manager:

```text
/skillset nakedsnake
```

To start Pi with a skillset, including in print mode:

```sh
pi --skillset nakedsnake -p "Explain this repository"
```

If you switch during a session, the change applies from your next message.

## Sessions are independent

Each Pi session has its own skillset and its own copy of what is in it. You can keep several sessions open, and switch, toggle, or vary skills in one without changing the others.

- **Edits stay in the session.** The footer marks an edited skillset with `*`, and the manager tags it **edited**. New sessions don't see the edit until you save it.
- **`ctrl+s` saves.** It writes the skillset to `~/.pi/agent/skillsets`, ready to commit. In the skillsets list, it also makes the skillset the default. New sessions start from the saved version.
- **Open sessions keep their version.** When another session saves the skillset you use, the manager tags yours **outdated**. Press `ctrl+r` in the skills list to take the saved version. If you also edited yours, the tag is **conflict**, and Pi asks before a save overwrites the other version.
- **Rename and delete change the saved skillset.** Another open session that uses it keeps its copy, tagged **unsaved**.

A session gets its skillset back when you resume it, even after a crash. `/new` and `/clone` start with the current one, and later changes don't affect the original session. `/fork` and `/tree` go back to the skillset that was in use at the message you pick.

When a skill is off, the model doesn't see it, and `/skill:name` is blocked and hidden from autocomplete.

## Manage skillsets

| Key | Action |
|---|---|
| `enter` | Use the skillset in this session |
| `ctrl+s` | Save it, and make it the default for new sessions |
| `ctrl+n` | Create a skillset |
| `ctrl+y` | Copy a skillset and its variations |
| `ctrl+r` | Rename |
| `ctrl+d` | Delete |
| `tab` | Move between skillsets and skills |
| `ctrl+o` | Show more or less detail |

When you create a skillset, Pi suggests a name such as `loudbeaver`. Press `tab` for another name, `shift+tab` to go back, or type your own.

In the skills list:

| Key | Action |
|---|---|
| `space` | Turn the skill on or off |
| `ctrl+a`, `ctrl+x` | Turn all skills on or off. With a filter, only the matching skills change |
| `ctrl+e` | Vary the skill in this skillset |
| `ctrl+d` | Drop the variation and go back to the original |
| `ctrl+s` | Save the skillset for new sessions |
| `ctrl+r` | Drop this session's edits and use the saved version |

Keys that match a Pi action, such as rename and delete, follow your `keybindings.json`.

## Vary a skill

Press `ctrl+e` on a skill to edit its `SKILL.md` for this skillset only. Press `ctrl+g` to edit it in your external editor, and `ctrl+s` to keep it in this session. Save the skillset to use the variation in new sessions. You can change the description too, which changes when the model picks the skill.

When the original skill changes later, its changes are merged into your variation. If both changed the same lines, the model keeps your saved variation and the manager marks the skill **needs review**. Press `ctrl+e` to resolve it.

## Files

Saved skillsets are in `~/.pi/agent/skillsets`, ready to commit:

```text
skillsets/
├── config.json                  # default skillset, optional shortcut
├── loudbeaver/
│   ├── skillset.json            # which skills are on
│   └── variations/
│       └── unslop/
│           ├── SKILL.md         # your version
│           └── BASE.md          # the original you started from, used to merge
└── .generated/                  # what the model reads, rebuilt when needed, ignored by git
```

The skillset that a session uses, and its unsaved edits, are in that session's own file under `~/.pi/agent/sessions`, as [custom entries](https://docs.earendil.com/pi/latest/session-format). Git ignores that directory, so they stay on this device, and deleting a session deletes them too. The model never sees these entries. Pi writes a session file at the first message, so a session you close before that leaves nothing behind.

To share a skillset, copy its folder. The other person also needs the skills it lists, and the manager shows any that are missing.

`skills` in `skillset.json` takes names and patterns. The last match wins:

```json
{
  "version": 1,
  "description": "Everything for writing, nothing for shipping",
  "skills": ["*", "!principle-*", "principle-report-plainly", "!land"]
}
```

To change the shortcut, set `shortcut` in `config.json` to a key or a list of keys, then run `/reload`:

```json
{
  "default": "beefcake",
  "shortcut": "ctrl+shift+k"
}
```

On macOS, `alt+s` needs a terminal that sends Option as Alt.

## Develop

```sh
bun test
```
