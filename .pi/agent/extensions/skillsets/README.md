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

A session remembers its skillset when you resume it, and `/new` keeps the current one. A change applies from your next message.

When a skill is off, the model doesn't see it, and `/skill:name` is blocked and hidden from autocomplete.

## Manage skillsets

| Key | Action |
|---|---|
| `enter` | Use the skillset in this session |
| `ctrl+s` | Make it the default for new sessions |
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

Changes save as you make them. Keys that match a Pi action, such as rename and delete, follow your `keybindings.json`.

## Vary a skill

Press `ctrl+e` on a skill to edit its `SKILL.md` for this skillset only. Press `ctrl+g` to edit it in your external editor, and `ctrl+s` to save. You can change the description too, which changes when the model picks the skill.

When the original skill changes later, its changes are merged into your variation. If both changed the same lines, the model keeps your saved variation and the manager marks the skill **needs review**. Press `ctrl+e` to resolve it.

## Files

Everything is in `~/.pi/agent/skillsets`, ready to commit:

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
