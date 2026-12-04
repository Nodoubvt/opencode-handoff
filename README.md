# Handoff — OpenCode TUI plugin

Two-seat driving for OpenCode: a Main model plans, a Worker model executes, and the seat returns automatically. Version: **1.0.0**.

## Install (tell your AI)

> "Install the handoff plugin from https://github.com/Nodoubvt/opencode-handoff — clone it into the OpenCode plugins dir (`~/.config/opencode/plugins/handoff`), then restart the TUI."

Manual equivalent:

```sh
git clone https://github.com/Nodoubvt/opencode-handoff ~/.config/opencode/plugins/handoff
```

Windows path: `C:\Users\<you>\.config\opencode\plugins\handoff`. Requires OpenCode V2. After installing, restart the TUI and run `/model1`, `/model2` (and `/modelvl` for vision) to pick your models.

## What it does

- **Main / Worker seats** — Main plans, Worker executes. `/handoff` sends a mandate (write it to a file first, then pass the path); control auto-returns when the worker's turn ends. `/takeback` pulls the seat back anytime, `/auto` toggles automatic pass-off.
- **Per-model spend tracking** — every row shows `$` server cost, turn count, tokens, and an `≈$` list-price estimate from catalog rates, with a turn-share percentage. A separate ledger keeps Vision-pass spend apart even when it shares a model.
- **Vision pass** — when you attach an image and the driving model can't see images, the seat detours to your Vision model, which writes a description plus ASCII-art presentation to `handoff-vl-*.md`, then the seat returns. Pick it with `/modelvl`, force a pass with `/vl`.
- **Mandate checklist** — multi-line mandates render as steps with completer credit; done steps count down 60s then drop off.
- **Live banner** — full-width bar naming the active model and its live status (`working… Ns` / outcome). Click the `/helphandoff` prefix to open help.
- **Help** — `/helphandoff` lists all commands; the home screen points at it.
- **Keys** — `/reghandoff` stores an access token for supporter builds.
- **Verbose failures** — every error toast carries the seat, in-flight flags, and session status plus the next step.

## Commands

`/handoff` `/takeback` `/auto` `/model1` (`/m1`) `/model2` (`/m2`) `/modelvl` `/vl` `/reghandoff` `/helphandoff`

## Updating

Ask your AI to "check for handoff updates". It compares the remote tip against the stamped version, tells you what's new, and only pulls with your explicit okay — then restart the TUI to load it.

## Automatic update checks

A marker file in your OS temp dir named `handoff-update-check.txt` records the last check time (ISO timestamp plus the remote hash seen). Update checks run at most once per 24 hours — at session start, or whenever you ask your AI to check:
- If the marker is fresher than 24h, no network call happens at all.
- If current, the marker is refreshed and nothing else happens, silently.
- If an update exists, your AI shows you what's new and asks whether to pull. Nothing is pulled without your explicit okay.
- After a pull, restart the TUI to load the new plugin code.
