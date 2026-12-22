# Raycast Tools

| Command | What it does |
| --- | --- |
| Move Files to Folder | Move or copy the Finder selection |
| Search Rex Panes | Find a pane by what it printed; Enter jumps to it |
| Search Agent Sessions | Find a Claude Code or pi session; Enter resumes it in a new Rex tab |
| Jump to Repository | Git repos with changed and unpushed counts; Enter jumps to its open pane or opens a tab, Cmd+Enter always opens a tab |

Pane text and session prompts are embedded only by Ollama on this Mac, whatever the server setting says.
Panes are never saved. Session prompts are cached in the extension's support folder.

## Install

    git clone https://github.com/MaxIvanyshen/raycast-tools && raycast-tools/scripts/install.sh

Machine-only preference defaults (such as your own Ollama server) go in `~/.config/raycast-tools.json`;
run `scripts/build.sh` after changing it.

Needs macOS, Raycast (running) and Node. The installed extension no longer depends on the clone.
Meaning search needs [Ollama](https://ollama.com) with `bge-m3`; without it, search by words still works.
Rex Panes, resuming sessions and opening repos need [Rex](https://www.superlogical.com/rex).

## Move Files to Folder

Raycast extension: select files in Finder, run **Move Files to Folder**, pick a destination by fuzzy or meaning-based search.

Folders and depths are set in the extension preferences, e.g. `~/Documents:6, ~/Downloads:2`.

### Setup

    npm install
    ollama pull bge-m3   # on whichever machine serves embeddings
    npm run dev          # registers the extension in Raycast; it stays after you stop it

Then give the command a hotkey in Raycast settings. For a homelab server, set **Ollama Server** to Homelab and fill in its URL.
Folder paths and up to 10 file names per folder are sent to that server. Ollama has no authentication, so keep it on a private network.

The folder you pick for a search comes first the next time you type it.

### Keys

| Key | Action |
| --- | --- |
| ↵ | Move here |
| ⌘↵ | Copy here |
| ⌘D | Bookmark / remove |
| ⌘E | Alias: your own name for a folder, which also matches everything inside it |
| ⌘N | Move into a new folder, named by the search text, inside the highlighted one |
| ⌘O | Show in Finder |

### Terminal file managers

Put `scripts/raycast-move` on your PATH. For yazi, in `keymap.toml`:

    [[mgr.prepend_keymap]]
    on = ["g", "m"]
    run = 'shell --block -- raycast-move "$@"'

The first launch asks Raycast for permission to open the link.

## Development

    npm test
    npm run typecheck
    npm run build
