# Orbit Orchestrator

A visual map of all your Claude Code projects, on your own computer. See what is running, what is waiting for you and what broke, read any chat, and give each project a board for ideas and its own to-dos.

![The map: projects with their chats, subagents and to-dos](docs/map.png)

*All pictures here use the made-up projects from the demo.*

## Try it

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/Simojali/orbit-orchestrator.git
cd orbit-orchestrator
npm install
npm run demo
```

Open http://127.0.0.1:4320. The demo uses invented projects and keeps nothing when you stop it.

For your own projects, run this and open http://127.0.0.1:4317:

```bash
npm start
```

## What it does

**Map.** Every project, its chats, the chats those started, and their subagents. View it across, down or as boxes. Projects stay where they are, and you choose each one's name, color, icon and cover.

**Live chats.** Click a chat to read it as it happens. Questions Claude is waiting on appear at the top.

![A chat waiting for an answer](docs/chat.png)

**Idea boards.** Each project has an endless board for notes, drawings, pictures and embedded links. Its chats are on the board too, as live cards.

![A project's idea board](docs/board.png)

**Your structure.** Orbit follows the folders you already have. See [Any folder structure](#any-folder-structure).

**To-dos.** One-time or repeating, each linked to a project. **Today** lists what is due across all of them.

![Today's to-dos beside the boxes view](docs/today.png)

## Any folder structure

You don't need to move or rename anything. Orbit reads where each chat ran and builds the map from that.

- **One repository, many folders.** Chats in its subfolders and git worktrees show as one project. To see every folder on its own instead, open **Projects** in the bottom bar.
- **No git.** Each folder you ran Claude in is a project.
- **Your own grouping.** Use the pencil on a card to put one project inside another, for example after moving a folder. You can separate them again at any time. This changes only the map.
- **Too many projects.** Hide the ones you don't need, from the same pencil.
- **Sessions in another place.** Orbit looks in `~/.claude`, `~/.config/claude` and `CLAUDE_CONFIG_DIR`. For anywhere else, or several accounts, set `CLAUDE_PROJECTS_DIR` in `.env`.
- **Terminal, editor or app.** Chats from all of them appear. **Open in Claude** opens the ones from the Claude app, and **Copy resume command** continues the others in a terminal.

## Your data

- Orbit only reads Claude Code's session files. It never changes or deletes them, and a test checks this.
- It listens on `127.0.0.1`, so other devices can't open it. There is no login, so keep it that way: it can show all of your chats.
- Boards, covers, to-dos and settings are saved in `data/`, which git ignores.
- Orbit sends your chats nowhere. A board loads other websites only if you embed a link from them.

## Good to know

- Orbit shows chats but can't write to them. Answer in the Claude app or terminal where the chat runs.
- It is used daily on a Mac. On Windows and Linux only the automatic tests have been run.
- It reads files that Claude Code keeps for itself, so a Claude Code update can break something here.

## Settings

Everything works without settings. To change the port, the computer's name or where sessions are read from, copy `.env.example` to `.env` and edit it.

## Use it from a Claude chat

With Orbit running, these commands give a Claude Code chat, or you, a quick overview:

```bash
node scripts/boss.js status
node scripts/boss.js board "My project"
node scripts/boss.js todo add "My project" "Reply to emails" --daily
```

## Development

```bash
npm test
npm run build
```

Run the build after changing `board/`, or a file in `web/` that it imports. The server is Node with Express and ws, the map is plain JavaScript, and the boards use [Excalidraw](https://github.com/excalidraw/excalidraw).

## License

[MIT](LICENSE). This is a personal project, not made or endorsed by Anthropic.
