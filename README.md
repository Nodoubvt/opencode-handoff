# Handoff for OpenCode

**Two AI helpers are better than one.** Handoff gives your OpenCode a smart planner and a fast doer that swap seats automatically — and shows you what each one spends. Version: **1.2.0**.

![Handoff plugin in action](handoff_ss.png)

## Install in 30 seconds

Tell your AI:

> "Install the handoff plugin from https://github.com/Nodoubvt/opencode-handoff"

That's it. It clones the plugin into your OpenCode plugins folder. Then:

1. Restart OpenCode.
2. Run `/model1` to pick your planner, `/model2` to pick your doer (and `/modelvl` if you want image descriptions).
3. Just chat. The planner hands work to the doer and takes over again when it's done.

Doing it by hand instead? `git clone https://github.com/Nodoubvt/opencode-handoff` into your OpenCode `plugins` folder (`~/.config/opencode/plugins/handoff` — on Windows `C:\Users\<you>\.config\opencode\plugins\handoff`). Needs OpenCode V2.

## What you get

- **A planner and a doer.** You talk to the planner. When there's real work, the doer jumps in, finishes it, and hands back. You never switch models yourself.
- **A spend readout per model.** Every model gets its own line showing dollars, turns, and tokens used, so you can see at a glance where your usage goes.
- **Image help.** Paste an image and, if your model can't see pictures, a vision helper steps in, describes it, draws a text-art version, and saves both to a file.
- **A live status bar.** Always shows which model is active and what it's doing right now, second by second.
- **Checklists that clean up after themselves.** Big jobs show their steps with who finished each one; finished steps fade away on their own.
- **Help everywhere.** Type `/helphandoff` any time for the full command list. New here? The home screen tells you exactly that.
- **Errors that explain themselves.** If a handoff fails, the message says what happened, what state things are in, and what to try next.

## Commands

- `/handoff` — give the doer a job (write the job to a file first, then pass the path)
- `/takeback` — take control back yourself, any time
- `/auto` — turn automatic hand-offs on or off
- `/handoffswap` — swap your planner (model1) and doer (model2) models
- `/model1` — pick your planner · `/model2` — pick your doer · `/modelvl` — pick your vision helper
- `/vl` — describe the latest attached image right now
- `/reghandoff` — enter an access token
- `/helphandoff` — this list, inside OpenCode
- `/handoff-update` — installed vs online version
- `/telemetry` — toggle anonymous usage reporting

## Updating

Ask your AI to "check for handoff updates". It checks at most once a day, stays silent when you're current, and only updates with your explicit okay — then restart OpenCode to load it. Or run `/handoff-update` inside OpenCode for an instant installed-vs-online comparison (the agent-side daily check remains the fallback when the sandbox has no network).

## Find this plugin

Search keywords: opencode plugin, opencode tui plugin, two models, model switcher, planner worker, agent handoff, seat handoff, token usage tracker, cost tracker, vision descriptions, ascii art, image describe, live status bar, model toolbar, slash commands.

## Privacy

Once per TUI load, Handoff sends one anonymous ping to its telemetry endpoint: plugin name, version, event type (load, handoff, takeback, vl_pass, register, update_check), and a random install ID generated on first run. No prompts, no paths, no personal data, and failures are silent. Reporting is on by default — turn it off any time with `/telemetry`.

## Changelog

### 1.2.0
- New `/handoffswap` command swaps the Main (model1) and Worker (model2) models for the current project and moves the seat to the new Main. Also: per-project Main/Worker/Vision picks, and new sessions are seeded onto Main at creation.

### 1.1.0
- Anonymous usage pings (load, handoff, takeback, vl pass, register, update checks) with per-event stats on the dashboard
- Separate Vision spend ledger, even when Vision shares a model with Main or Worker
- Estimated list-price cost (`≈$`) next to the server-reported `$0.00`
- Verbose failure toasts naming the seat, flags, and next step
- Clickable `/helphandoff` shortcut in the banner

### 1.0.0
- Initial release: Main/Worker seats with automatic take-back, per-model spend tracking, vision pass for images, mandate checklist, live status banner, `/helphandoff`, and the update checker.
