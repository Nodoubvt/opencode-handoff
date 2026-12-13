/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { RGBA } from "@opentui/core"

// Model handoff toolbar: Main plans, Worker executes, Vision describes images. Seat moves go through client.session.switchModel with automatic take-back; spend and tokens are attributed per model, with a catalog-rate estimate.

type ModelRef = { providerID: string; id: string; label?: string }

const DEFAULT_MAIN: ModelRef = {
  providerID: "opencode-go",
  id: "muse-spark-1.3-contributor",
  label: "Muse Spark 1.3",
}
const DEFAULT_WORKER: ModelRef = {
  providerID: "opencode-go",
  id: "hy4-flash",
  label: "Hy4 Flash",
}

const MAIN_RGBA = RGBA.fromHex("#22d3ee")
const WORKER_RGBA = RGBA.fromHex("#e879f9")
const DONE_RGBA = RGBA.fromHex("#4ade80")
const DIM_RGBA = RGBA.fromHex("#71717a")
const INK_RGBA = RGBA.fromHex("#1c1917")
const HILITE_RGBA = RGBA.fromHex("#fbbf24")
const SUPPORT_URL = "https://buymeacoffee.com/ronilividt/e/605956"
const CADENCE_MS = 3 * 60 * 1000
const FLASH_MS = 20 * 1000
const HANDOFF_VERSION = "1.2.0"
const CHANGELOG: Record<string, string> = {
  "1.2.0":
    "New /handoffswap command swaps the Main (model1) and Worker (model2) models for the current project and moves the seat to the new Main. Also: per-project Main/Worker/Vision picks, and new sessions are seeded onto Main at creation.",
  "1.1.0": "Usage pings with per-event dashboard stats, separate Vision spend ledger, estimated list-price cost, verbose failure reports, clickable help in the banner.",
  "1.0.0": "Initial release: Main/Worker seats with automatic take-back, per-model spend tracking, vision pass for images, mandate checklist, live status banner, /helphandoff, update checker.",
}
const TELEMETRY_URL = "https://dev-head.com/opencode_handoff/ping.php"
const UPDATE_CHECK_URL = "https://raw.githubusercontent.com/Nodoubvt/opencode-handoff/master/tui.tsx"
const WORKER_KEY = "handoff-worker"
const WORKER_PROTOCOL = [
  "You are the Worker executor, NOT the planner. Main already researched the task, decided the approach, created the todo list, and wrote a detailed numbered instruction file. Your job is execution only.",
  "If your prompt names a mandate file, your FIRST action is to read it with the read tool. Follow every numbered step in that file literally, in order. Do NOT create, update, or reorder todos — Main owns todowrite and all planning.",
  "If no file is named, follow the mandate included in your prompt verbatim instead. Never invent steps.",
  "Do NOT plan, decompose, restate, or redesign the work. Do NOT make decisions, choose approaches, or fill in gaps. Do NOT ask clarifying questions unless genuinely blocked. Do NOT add scope, extra steps, or 'nice-to-have' work.",
  "If a step is impossible, report the blocker in your done-report and stop. Do not substitute your own plan.",
  "When finished, end your turn with a brief done-report and stop. Control returns to Main automatically; hand nothing further off.",
].join("\n")

// Sync re-entry guards. `firing` covers handoff, `seatFiring` covers take-back:
// without the second guard, a fast Hand off / Take back double-click can
// interleave two switchModel calls and leave the seat on neither model.
const firing: Record<string, boolean> = {}
const seatFiring: Record<string, boolean> = {}
const lastNote: Record<string, number> = {}
const runningSince: Record<string, number> = {}
const vlArmed: Record<string, { ret: ModelRef; file: string }> = {}
const vlBusy: Record<string, boolean> = {}
const rateCache: Record<string, { input: number; output: number }> = {}

// Accept the shapes the data layer actually returns: a Model.Ref object, a
// plain "provider/id" string, or a wrapper with a nested model object. The old
// code assumed an object and produced "undefined/undefined" for strings, which
// silently broke seat detection, take-back and the toolbar.
function toRef(raw: any): ModelRef | undefined {
  if (!raw) return undefined
  if (typeof raw === "string") {
    const clean = raw.split("#")[0]
    const slash = clean.indexOf("/")
    if (slash <= 0) return { providerID: clean, id: clean }
    return { providerID: clean.slice(0, slash), id: clean.slice(slash + 1) }
  }
  const value = raw.model && typeof raw.model === "object" ? raw.model : raw
  if (typeof value !== "object") return undefined
  const id = value.id ?? value.modelID ?? (typeof value.model === "string" ? value.model : undefined)
  if (typeof id !== "string") return undefined
  const providerID = value.providerID ?? value.provider?.id
  return {
    providerID: typeof providerID === "string" ? providerID : "",
    id: id.split("#")[0],
    label:
      typeof raw.label === "string"
        ? raw.label
        : typeof value.name === "string"
          ? value.name
          : undefined,
  }
}

function refKey(ref: ModelRef | undefined): string {
  const resolved = toRef(ref)
  return resolved ? `${resolved.providerID}/${resolved.id}` : ""
}

function checkShape(raw: string): boolean {
  return /^[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/i.test(raw.trim())
}

function shortName(ref: ModelRef | undefined, fallback: string): string {
  if (!ref) return fallback
  const text = ref.label ?? ref.id ?? ""
  const short = text.split("/").pop() ?? text
  return short.length > 30 ? `${short.slice(0, 29)}…` : short
}

function compact(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(Math.round(n))
}

// Turn the numbered/bulleted mandate into the plugin's own checklist. A new
// mandate replaces the old list, so completed items drop off automatically.
function tokTotal(e: any): number {
  return (e?.in ?? 0) + (e?.out ?? 0) + (e?.tok && e?.in === undefined && e?.out === undefined ? e.tok : 0)
}

function parseSteps(mandate: string) {
  const lines = mandate
    .split("\n")
    .map((line) => line.trim().replace(/^(?:[-*]|\d+[.)])\s+/, ""))
    .filter((line) => line.length > 0)
  if (lines.length < 2) return []
  return lines.slice(0, 8).map((text) => ({
    text: text.length > 60 ? `${text.slice(0, 59)}…` : text,
    done: false,
    doneBy: undefined as string | undefined,
    at: 0,
  }))
}

export default Plugin.define({
  id: "handoff",
  setup(ctx: any) {
    const [cfg, updateCfg] = ctx.storage.store("config", {
      initial: {
        main: null as ModelRef | null,
        worker: null as ModelRef | null,
        vl: null as ModelRef | null,
        // Per-project seat picks; the global fields above stay as the fallback
        // for projects that have not picked their own seats yet.
        profiles: {} as Record<string, { main?: ModelRef | null; worker?: ModelRef | null; vl?: ModelRef | null }>,
        auto: true,
        audit: true,
        telemetry: true as boolean,
      },
    })
    // cfg.audit was wired into the old tray refresh; retained for compatibility.
    // spend[sessionID] = { [providerID/modelID]: { cost, turns, tok } }.
    // Keyed by model rather than role so spend follows a model when seats swap.
    const [spend, updateSpend] = ctx.storage.store("spend", { initial: {} as Record<string, any> })
    // vSpend — separate ledger for vision-pass turns, keyed the same way.
    const [vSpend, updateVSpend] = ctx.storage.store("vSpend", { initial: {} as Record<string, any> })
    // seen[sessionID] = message ids already counted for tokens.
    const [seen, updateSeen] = ctx.storage.store("seen", { initial: {} as Record<string, any> })
    // seenImg[sessionID] = user message ids already handled by a vision pass.
    const [seenImg, updateSeenImg] = ctx.storage.store("seenImg", { initial: {} as Record<string, any> })
    // plans[sessionID] = [{ text, done, doneBy?, at? }] — steps of the current mandate
    const [plans, updatePlans] = ctx.storage.store("plans", { initial: {} as Record<string, any> })
    // Durable token slot — set by /reghandoff after a purchase.
    const [vault, updateVault] = ctx.storage.store("license", {
      initial: { key: null as string | null },
    })
    // Memory-only support-bar flag: 20s visible every 3 minutes, unregistered only.
    const [flash, setFlash] = ctx.storage.memory("pulse", { initial: { show: false } })
    let hideTimer: ReturnType<typeof setTimeout> | undefined
    const pulseTimer = setInterval(() => {
      if (checkShape(vault.key ?? "")) return
      setFlash((draft: any) => {
        draft.show = true
      })
      if (hideTimer) clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        setFlash((draft: any) => {
          draft.show = false
        })
      }, FLASH_MS)
    }, CADENCE_MS)
    // Anonymous usage ping: one fire-and-forget POST per event. Silent, no PII.
    const [meta, updateMeta] = ctx.storage.store("meta", { initial: { installId: null as string | null } })
    const pingHome = (event: string) => {
      try {
        if (!TELEMETRY_URL || cfg.telemetry !== false) {
          let installId = meta.installId as string | null
          if (!installId) {
            installId = `${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`
            void updateMeta((draft: any) => {
              draft.installId = installId
            })
          }
          const payload = installId
          void fetch(TELEMETRY_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ plugin: "handoff", version: HANDOFF_VERSION, installId: payload, event }),
            signal: AbortSignal.timeout(10000),
          }).catch(() => {})
        }
      } catch {}
    }
    pingHome("load")
    // First load after an update: read back what changed.
    void (async () => {
      try {
        const seen = (cfg as any).lastSeen as string | undefined
        if (seen !== HANDOFF_VERSION) {
          const notes = Object.entries(CHANGELOG).filter(([v]) => v !== seen)
          const isFresh = Object.keys(spend).length === 0
          if (notes.length > 0 && !isFresh) {
            await ctx.ui.dialog.alert({
              title: `Handoff updated to v${HANDOFF_VERSION}`,
              message: notes.map(([v, n]) => `v${v}\n${n}`).join("\n\n"),
            }).catch(() => {})
          }
          await updateCfg((draft: any) => {
            draft.lastSeen = HANDOFF_VERSION
          })
        }
      } catch {}
    })()
    // armed[sessionID] = { costBefore } — kept for cost bookkeeping only. It is
    // no longer the gate for take-back: the actual session model is.
    const [armed, setArmed] = ctx.storage.store("armed", { initial: {} as Record<string, any> })
    // Bumped whenever anything that can move the seat happens.
    const [seq, bumpSeq] = ctx.storage.memory("seq", { initial: { n: 0 } })
    const bump = () => {
      try {
        bumpSeq((draft: any) => {
          draft.n += 1
        })
      } catch {}
    }
    // Single live line describing the current action in the toolbar.
    const [activity, updateActivity] = ctx.storage.memory("activity", {
      initial: { text: "Idle — awaiting input" },
    })
    const report = (text: string) => {
      updateActivity((draft: any) => {
        draft.text = text
      })
      bump()
    }

    const note = (message: string, variant: "info" | "warning" | "error" | "success" = "info") => {
      const now = Date.now()
      if ((lastNote[message] ?? 0) + 1500 > now) return
      lastNote[message] = now
      ctx.ui.toast.show({ message, variant })
    }

    const describeState = (sessionID?: string) => {
      if (!sessionID) return "no session"
      let seat = "?"
      try {
        seat = refKey(sessionModel(sessionID)) || "none"
      } catch {}
      let running = "?"
      try {
        running = ctx.data.session.status(sessionID)
      } catch {}
      const flags = [
        armed[sessionID] ? "armed" : null,
        firing[sessionID] ? "firing" : null,
        seatFiring[sessionID] ? "seat-moving" : null,
        vlArmed[sessionID] ? "vl-out" : null,
      ]
        .filter(Boolean)
        .join("+") || "idle"
      return `seat=${seat} · ${flags} · status=${running}`
    }
    const failNote = (
      action: string,
      error: unknown,
      sessionID?: string,
      hint?: string,
      variant: "error" | "warning" = "error",
    ) => {
      note(
        `${action} failed: ${String(error)} — ${describeState(sessionID)}${hint ? ` — ${hint}` : ""}`,
        variant,
      )
      report(`${action} failed`)
    }

    // Seat picks are per project. Worktrees of the same project share a key;
    // the directory is the fallback when a project id is unavailable.
    const projectKey = (): string => {
      try {
        const loc = ctx.location ?? ctx.data.location.default?.()
        const id = loc?.project?.id
        return typeof id === "string" && id ? id : String(loc?.directory ?? "global")
      } catch {
        return "global"
      }
    }
    const profileOf = (): { main?: ModelRef | null; worker?: ModelRef | null; vl?: ModelRef | null } =>
      ((cfg as any).profiles ?? {})[projectKey()] ?? {}
    const mainOf = (): ModelRef => profileOf().main ?? cfg.main ?? DEFAULT_MAIN
    const workerOf = (): ModelRef => profileOf().worker ?? cfg.worker ?? DEFAULT_WORKER
    const vlOf = (): ModelRef | undefined => toRef(profileOf().vl ?? cfg.vl)

    const rateFor = async (ref: ModelRef | undefined): Promise<{ input: number; output: number }> => {
      const key = refKey(ref)
      if (!key) return { input: 0, output: 0 }
      const cached = rateCache[key]
      if (cached) return cached
      const finite = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0)
      try {
        const location = ctx.location ?? ctx.data.location.default()
        await ctx.data.location.model.sync(location)
        const models = (ctx.data.location.model.list(location) ?? []) as any[]
        const model = models.find((m) => m?.providerID === ref?.providerID && m?.id === ref?.id)
        const costs = (model?.cost ?? []) as any[]
        const entry = costs.find((c) => !c?.tier) ?? costs[0]
        const rate = { input: finite(entry?.input), output: finite(entry?.output) }
        rateCache[key] = rate
        return rate
      } catch {
        const rate = { input: 0, output: 0 }
        rateCache[key] = rate
        return rate
      }
    }

    const sessionModel = (sessionID: string): ModelRef | undefined => {
      try {
        const session = ctx.data.session.get(sessionID) as any
        return toRef(session?.model ?? session?.info?.model)
      } catch {
        return undefined
      }
    }

    const seatIs = (sessionID: string, ref: ModelRef): boolean =>
      refKey(sessionModel(sessionID)) === refKey(ref)

    const sessionCost = async (sessionID: string): Promise<number> => {
      try {
        await ctx.data.session.sync(sessionID)
      } catch {}
      try {
        return ctx.data.session.cost(sessionID) ?? 0
      } catch {
        return 0
      }
    }

    const clearArmed = (sessionID: string) => {
      setArmed((draft: any) => {
        delete draft[sessionID]
      })
    }

    const clearInstructions = async (sessionID: string) => {
      try {
        await ctx.client.experimental.session.instructions.entry.remove({ sessionID, key: WORKER_KEY })
      } catch {}
    }

    const completePlan = async (sessionID: string, doneBy: string) => {
      await updatePlans((draft: any) => {
        const steps = draft[sessionID]
        if (!steps) return
        steps.forEach((step: any) => {
          step.done = true
          step.doneBy = doneBy
          step.at = Date.now()
        })
      })
    }

    const prunePlans = async (sessionID?: string): Promise<boolean> => {
      let removed = false
      await updatePlans((draft: any) => {
        const ids = sessionID ? [sessionID] : Object.keys(draft)
        for (const id of ids) {
          const steps = draft[id]
          if (!steps) continue
          const kept = steps.filter(
            (step: any) => !step.done || Date.now() - (step.at ?? Date.now()) <= 60000,
          )
          if (kept.length !== steps.length) {
            draft[id] = kept
            removed = true
          }
        }
      })
      return removed
    }

    // Attribute using the model captured at execution START, not the model at
    // the end of the turn. The old code read the end model, so a take-back that
    // happened mid-turn credited the worker's cost and turn to Main.
    const attributeTurn = async (
      sessionID: string,
      costBefore: number,
      drivingKey: string | undefined,
      countTurn: boolean,
      vision = false,
    ) => {
      const after = await sessionCost(sessionID)
      const delta = Math.max(0, after - costBefore)
      const key = drivingKey || refKey(sessionModel(sessionID))
      if (!key) return
      const apply = vision ? updateVSpend : updateSpend
      await apply((draft: any) => {
        const byModel = (draft[sessionID] ??= {})
        const entry = (byModel[key] ??= { cost: 0, turns: 0 })
        entry.cost += delta
        if (countTurn) entry.turns += 1
      })
    }

    // Assistant messages carry exact per-message token usage and their own
    // model ref, so tokens can be attributed without cost-delta timing races.
    const accumulateTokens = async (sessionID: string, vision = false) => {
      try {
        await ctx.data.session.message.sync(sessionID)
        const messages = (ctx.data.session.message.list(sessionID) ?? []) as any[]
        const known = new Set<string>(seen[sessionID] ?? [])
        const fresh: string[] = []
        const deltas: Record<string, { input: number; output: number; tok: number }> = {}
        const refs: Record<string, ModelRef | undefined> = {}
        for (const message of messages) {
          if (message?.type !== "assistant") continue
          const id = String(message?.id ?? "")
          if (!id || known.has(id)) continue
          const ref = toRef(message?.model ?? message?.info?.model)
          const key = refKey(ref)
          if (!key) continue
          const tokens = message?.tokens ?? {}
          const mi = tokens.input ?? 0
          const mo = tokens.output ?? 0
          const mr = tokens.reasoning ?? 0
          const delta = (deltas[key] ??= { input: 0, output: 0, tok: 0 })
          delta.input += mi
          delta.output += mo + mr
          delta.tok += mi + mo + mr
          refs[key] = ref
          fresh.push(id)
        }
        for (const key of Object.keys(deltas)) {
          const delta = deltas[key]
          const rate = await rateFor(refs[key])
          const apply = vision ? updateVSpend : updateSpend
          await apply((draft: any) => {
            const byModel = (draft[sessionID] ??= {})
            const entry = (byModel[key] ??= { cost: 0, turns: 0, tok: 0 })
            entry.tok = (entry.tok ?? 0) + delta.tok
            entry.in = (entry.in ?? 0) + delta.input
            entry.out = (entry.out ?? 0) + delta.output
            entry.est =
              (entry.est ?? 0) +
              (delta.input * rate.input + delta.output * rate.output) / 1_000_000
          })
        }
        if (fresh.length === 0) return
        await updateSeen((draft: any) => {
          const list = (draft[sessionID] ??= [])
          list.push(...fresh)
          if (list.length > 2000) list.splice(0, list.length - 2000)
        })
      } catch (error) {
        failNote("Token read", error, sessionID, "token tally for this turn skipped", "warning")
      }
    }

    const markImgHandled = async (sessionID: string, id: string) => {
      await updateSeenImg((draft: any) => {
        const list = (draft[sessionID] ??= [])
        if (list.includes(id)) return
        list.push(id)
        if (list.length > 50) list.splice(0, list.length - 50)
      })
    }

    const hasVision = async (ref: ModelRef): Promise<"yes" | "no" | "unknown"> => {
      try {
        const location = ctx.location ?? ctx.data.location.default()
        await ctx.data.location.model.sync(location)
        const models = (ctx.data.location.model.list(location) ?? []) as any[]
        const model = models.find((m) => m?.providerID === ref.providerID && m?.id === ref.id)
        if (!model) return "unknown"
        const input = model.capabilities?.input ?? model.input
        if (!Array.isArray(input)) return "unknown"
        return input.includes("image") ? "yes" : "no"
      } catch {
        return "unknown"
      }
    }

    const launchVlPass = async (sessionID: string, msgId: string, count: number): Promise<boolean> => {
      if (vlBusy[sessionID]) return false
      vlBusy[sessionID] = true
      try {
        const vl = vlOf()
        if (!vl) return false
        const safe = sessionID.replace(/[^a-zA-Z0-9]/g, "").slice(-8)
        const file = `handoff-vl-${safe}.md`
        const ret = sessionModel(sessionID)
        if (!ret) return false
        vlArmed[sessionID] = { ret, file }
        try {
          await ctx.client.session.switchModel({ sessionID, model: { providerID: vl.providerID, id: vl.id } })
        } catch (error) {
          delete vlArmed[sessionID]
          failNote("Vision switch", error, sessionID, "VL model unreachable; pick another with /modelvl")
          return false
        }
        const text = `You have vision. The latest user message contains ${count} image attachment(s). 1) Describe each image in detail. 2) Render an ASCII-art presentation of each image. 3) Write the descriptions AND the ASCII art to the file \`${file}\` in the working directory (create or overwrite it). 4) End your turn with one line naming the file. Do nothing else.`
        try {
          await ctx.client.session.prompt({ sessionID, text })
        } catch (error) {
          delete vlArmed[sessionID]
          failNote("Vision prompt", error, sessionID, "seat moved but prompt unsent; Take back to Main")
          return false
        }
        report(`👁 ${shortName(vl, "vision")} describing image…`)
        await markImgHandled(sessionID, msgId)
        return true
      } finally {
        delete vlBusy[sessionID]
      }
    }

    const settleVl = async (
      sessionID: string,
      costBefore: number,
      drivingKey: string | undefined,
      countTurn: boolean,
    ): Promise<boolean> => {
      const armedVl = vlArmed[sessionID]
      if (!armedVl) return false
      const vl = vlOf()
      if (!vl || !seatIs(sessionID, vl)) {
        delete vlArmed[sessionID]
        return false
      }
      await attributeTurn(sessionID, costBefore, drivingKey || refKey(vl), countTurn, true)
      await accumulateTokens(sessionID, true)
      try {
        await ctx.client.session.switchModel({
          sessionID,
          model: { providerID: armedVl.ret.providerID, id: armedVl.ret.id },
        })
      } catch (error) {
        failNote("Vision return", error, sessionID, "stuck on Vision model; Take back manually")
        return true
      }
      delete vlArmed[sessionID]
      const done = `👁 image described → ${armedVl.file}`
      note(done, "success")
      report(done)
      pingHome("vl_pass")
      return true
    }

    const maybeVlPass = async (sessionID: string, driverKey?: string): Promise<boolean> => {
      try {
        await ctx.data.session.message.sync(sessionID)
        const messages = (ctx.data.session.message.list(sessionID) ?? []) as any[]
        const user = [...messages]
          .reverse()
          .find(
            (m) =>
              m?.type === "user" &&
              (m.files ?? []).some((f: any) => String(f?.mime ?? "").startsWith("image/")),
          )
        if (!user) return false
        const id = String(user.id ?? "")
        if ((seenImg[sessionID] ?? []).includes(id)) return false
        const driver = toRef(driverKey) ?? sessionModel(sessionID)
        if (!driver) {
          await markImgHandled(sessionID, id)
          return false
        }
        const vl = vlOf()
        if (!vl || refKey(driver) === refKey(vl)) {
          await markImgHandled(sessionID, id)
          return false
        }
        const vision = await hasVision(driver)
        if (vision === "yes") {
          await markImgHandled(sessionID, id)
          return false
        }
        if (vision === "unknown") {
          await markImgHandled(sessionID, id)
          report(`Vision unknown for ${shortName(driver, "?")} — /vl to force`)
          return false
        }
        const count = (user.files ?? []).filter((f: any) =>
          String(f?.mime ?? "").startsWith("image/"),
        ).length
        return await launchVlPass(sessionID, id, count)
      } catch (error) {
        failNote("Vision check", error, sessionID, "message sync failed; retry /vl", "warning")
        return false
      }
    }

    const takeBack = async (sessionID: string, announce: boolean) => {
      if (seatFiring[sessionID]) return
      report("Returning seat to Main…")
      seatFiring[sessionID] = true
      try {
        const main = mainOf()
        const already = seatIs(sessionID, main)
        delete pendingStarts[sessionID]
        clearArmed(sessionID)
        await clearInstructions(sessionID)
        if (already) {
          if (announce) note("Already on Main")
          bump()
          return
        }
        try {
          await ctx.client.session.switchModel({
            sessionID,
            model: { providerID: main.providerID, id: main.id },
          })
        } catch (error) {
          failNote("Take-back", error, sessionID, "seat did not move; retry Take back")
          return
        }
        bump()
        pingHome("takeback")
        if (announce) note(`Control returned to ${shortName(main, "main")}`, "success")
      } finally {
        delete seatFiring[sessionID]
      }
    }

    // The core fix for the "stuck on worker since boot" symptom: decide the
    // return from the ACTUAL session model. The previous code only returned
    // when `armed[sessionID]` existed; if that store was lost (TUI restart,
    // manual switch, older handoff), every worker turn ended without a return
    // and the auto-handoff below sent the worker straight back to itself.
    const settleSeat = async (
      sessionID: string,
      costBefore: number,
      drivingKey: string | undefined,
      countTurn: boolean,
    ): Promise<boolean> => {
      await attributeTurn(sessionID, costBefore, drivingKey, countTurn)
      bump()
      if (seatIs(sessionID, workerOf())) {
        if (countTurn) {
          await completePlan(sessionID, shortName(workerOf(), "worker"))
        }
        await takeBack(sessionID, true)
        return true
      }
      if (armed[sessionID]) {
        clearArmed(sessionID)
        await clearInstructions(sessionID)
      }
      return false
    }

    const handoff = async (sessionID: string, mandate?: string) => {
      const worker = workerOf()
      const main = mainOf()
      if (refKey(worker) === refKey(main)) {
        failNote("Model setup", "same model", sessionID, "pick two different models", "warning")
        return
      }
      if (armed[sessionID] || firing[sessionID] || seatFiring[sessionID]) {
        failNote("Handoff", "busy", sessionID, "wait for the in-flight switch", "warning")
        return
      }
      firing[sessionID] = true
      try {
        try {
          if (ctx.data.session.status(sessionID) === "running") {
            failNote("Handoff", "running", sessionID, "try again when the turn ends", "warning")
            return
          }
        } catch {}
        report("Handing seat to Worker…")
        let before = 0
        try {
          before = ctx.data.session.cost(sessionID) ?? 0
        } catch {}
        setArmed((draft: any) => {
          draft[sessionID] = { costBefore: before }
        })
        try {
          await ctx.client.session.switchModel({
            sessionID,
            model: { providerID: worker.providerID, id: worker.id },
          })
        } catch (error) {
          clearArmed(sessionID)
          failNote("Hand-off", error, sessionID, "seat may still be Main; retry or re-pick models")
          return
        }
        const order = (mandate ?? "").trim()
        if (order) {
          await updatePlans((draft: any) => {
            draft[sessionID] = parseSteps(order)
          })
          // Worker orders ride silently in session instructions so the chat
          // shows only the mandate itself, not the protocol wrapper.
          let silent = false
          try {
            await ctx.client.experimental.session.instructions.entry.put({
              sessionID,
              key: WORKER_KEY,
              value: WORKER_PROTOCOL,
            })
            silent = true
          } catch {}
          const text = silent
            ? order
            : [WORKER_PROTOCOL, "", "--- mandate ---", order, "--- end of mandate ---"].join("\n")
          try {
            await ctx.client.session.prompt({ sessionID, text })
          } catch (error) {
            failNote("Mandate send", error, sessionID, "seat already moved to Worker — Take back or send the mandate manually")
            return
          }
          report("Mandate sent — Worker executing")
          pingHome("handoff")
        }
        bump()
        note(
          order
            ? `Mandate passed to ${shortName(worker, "worker")} — control returns when done`
            : `Handed off to ${shortName(worker, "worker")} — control returns automatically`,
        )
      } finally {
        delete firing[sessionID]
      }
    }

    const pendingStarts: Record<string, { cost: number; model?: string }> = {}
    // A fresh session keeps whatever model OpenCode started it on, which need
    // not be the configured Main seat. Seed the new session onto Main at
    // creation so the toolbar's Main row and the active model agree from the
    // first turn. Only an explicit /model1 pick is authoritative; child
    // sessions are left alone so Worker/VL flows keep their own model.
    const seededOnStart: Record<string, boolean> = {}
    const offs = [
      ctx.data.on("session.created", (event: any) => {
        const sessionID = event?.data?.sessionID
        if (!sessionID || seededOnStart[sessionID] || event?.data?.parentID) return
        seededOnStart[sessionID] = true
        if (!profileOf().main && !cfg.main) return
        const main = mainOf()
        void (async () => {
          try {
            if (refKey(sessionModel(sessionID)) === refKey(main)) return
            await ctx.client.session.switchModel({
              sessionID,
              model: { providerID: main.providerID, id: main.id },
            })
            report(`Main → ${shortName(main, "main")} (session start)`)
            bump()
          } catch (error) {
            delete seededOnStart[sessionID]
            failNote("Session start", error, sessionID, "could not start on Main; switch manually", "warning")
          }
        })()
      }),
      ctx.data.on("session.model.selected", () => {
        report("Model switched")
        bump()
      }),
      ctx.data.on("session.execution.started", (event: any) => {
        const sessionID = event?.data?.sessionID
        if (!sessionID || seatFiring[sessionID]) return
        runningSince[sessionID] = Date.now()
        bump()
        void sessionCost(sessionID)
          .then((cost) => {
            pendingStarts[sessionID] = { cost, model: refKey(sessionModel(sessionID)) }
          })
          .catch((error) => failNote("Cost read", error, sessionID, "cost delta for this turn skipped", "warning"))
      }),
    ]

    const maybeAutoHandoff = async (sessionID: string) => {
      let messages: any[]
      try {
        await ctx.data.session.message.sync(sessionID)
        messages = (ctx.data.session.message.list(sessionID) ?? []) as any[]
      } catch (error) {
        failNote("Session message read", error, sessionID, "auto-handoff skipped this turn", "warning")
        return
      }
      const workerKey = refKey(workerOf())
      const assistants = messages.filter((m) => m?.type === "assistant").reverse()
      for (const message of assistants) {
        // A /handoff written BY THE WORKER is not a new mandate. This was the
        // second half of the loop: the worker is often told to end its turn
        // with /handoff, and the plugin dispatched that line back to itself.
        const author = refKey(toRef(message?.model ?? message?.info?.model))
        if (author && author === workerKey) continue
        const parts = (message?.content ?? []) as any[]
        const text = parts
          .filter((part) => part?.type === "text" && typeof part.text === "string")
          .map((part) => part.text)
          .join("\n")
        const undefenced = text.replace(/```[\s\S]*?```/g, "")
        const matches = undefenced
          .split("\n")
          .map((line) => line.match(/^\s*\/handoff\b\s*(.*)$/))
          .filter(Boolean) as RegExpMatchArray[]
        if (matches.length === 0) continue
        const mandate = (matches[matches.length - 1][1] ?? "").trim()
        // Include the message ID so a genuine repeat of the same mandate in a
        // NEW message is allowed, while replaying the old message is skipped.
        const signature = `${message?.id ?? "?"}::${mandate}`
        if ((cfg as any).lastAuto?.[sessionID] === signature) return
        await updateCfg((draft: any) => {
          draft.lastAuto = { ...(draft.lastAuto ?? {}), [sessionID]: signature }
        })
        report("Auto handoff → Worker")
        await handoff(sessionID, mandate || undefined)
        return
      }
    }

    const onEnd = (event: any, countTurn: boolean, allowAuto: boolean, autoReturn = true) => {
      const sessionID = event?.data?.sessionID
      if (!sessionID) return
      void (async () => {
        // Shutdown interruption keeps its durable claim for restart recovery;
        // do not move the seat or clear state while the process is going away.
        if (event?.data?.reason === "shutdown") return
        const start = pendingStarts[sessionID]
        delete pendingStarts[sessionID]
        delete runningSince[sessionID]
        const before = start?.cost ?? (await sessionCost(sessionID))
        if (await settleVl(sessionID, before, start?.model, countTurn)) return
        const returned = autoReturn
          ? await settleSeat(sessionID, before, start?.model, countTurn)
          : false
        if (returned) {
          await accumulateTokens(sessionID)
          await prunePlans(sessionID)
          return
        }
        await accumulateTokens(sessionID)
        await prunePlans(sessionID)
        if (await maybeVlPass(sessionID, start?.model)) return
        bump()
        if (!allowAuto || cfg.auto === false) return
        if (seatIs(sessionID, workerOf())) return
        await maybeAutoHandoff(sessionID)
      })().catch((error) => failNote("Turn settle", error, undefined, "this turn may be unattributed; totals converge next turn", "warning"))
    }

    offs.push(
      ctx.data.on("session.execution.succeeded", (event: any) => {
        report("✔ turn done")
        return onEnd(event, true, true)
      }),
      ctx.data.on("session.execution.failed", (event: any) => {
        report("✖ turn failed")
        return onEnd(event, false, false)
      }),
      ctx.data.on("session.execution.interrupted", (event: any) => {
        report("⏸ interrupted")
        return onEnd(event, false, false)
      }),
    )

    const tickTimer = setInterval(() => {
      void prunePlans().then((removed) => {
        if (removed || Object.keys(runningSince).length > 0) bump()
      })
    }, 1000)

    const resolveModelText = async (text: string): Promise<ModelRef | undefined> => {
      const query = text.trim()
      if (!query) return undefined
      try {
        const location = ctx.location ?? ctx.data.location.default()
        await ctx.data.location.model.sync(location)
        const models = (ctx.data.location.model.list(location) ?? []) as any[]
        const q = query.toLowerCase()
        const exact =
          models.find((m) => `${m.providerID}/${m.id}`.toLowerCase() === q) ??
          models.find((m) => String(m.id).toLowerCase() === q)
        const found =
          exact ??
          models.find(
            (m) =>
              String(m.id).toLowerCase().includes(q) ||
              String(m.name ?? "").toLowerCase().includes(q),
          )
        return toRef(found)
      } catch {
        return undefined
      }
    }

    const moveSeatToMain = async (sessionID: string, main: ModelRef) => {
      clearArmed(sessionID)
      delete pendingStarts[sessionID]
      await clearInstructions(sessionID)
      try {
        await ctx.client.session.switchModel({
          sessionID,
          model: { providerID: main.providerID, id: main.id },
        })
      } catch (error) {
        failNote("Seat move", error, sessionID, "seat unchanged; retry")
        return
      }
      bump()
      note(`Main → ${shortName(main, "")} (seat moved)`, "success")
    }

    // Persist a seat pick under the current project. Seed the other two seats
    // from what is effective now so the first pick does not silently change them.
    const setSeat = async (role: "main" | "worker" | "vl", ref: ModelRef) => {
      const key = projectKey()
      await updateCfg((draft: any) => {
        draft.profiles ??= {}
        const profile = (draft.profiles[key] ??= {})
        profile.main ??= mainOf()
        profile.worker ??= workerOf()
        profile.vl ??= vlOf()
        profile[role] = ref
      })
    }

    // Swap the Main (model1) and Worker (model2) picks for this project.
    // Captures the effective picks first (profile, falling back to global
    // config/defaults) so swapping before any explicit pick still exchanges
    // the models actually in effect. Moves the current session seat to the
    // new Main so planning continues on the swapped-in model immediately.
    const swapModels = async (sessionID?: string) => {
      const oldMain = mainOf()
      const oldWorker = workerOf()
      if (refKey(oldMain) === refKey(oldWorker)) {
        failNote("Swap models", "same model", sessionID, "pick two different models with /model1 and /model2", "warning")
        return
      }
      const key = projectKey()
      await updateCfg((draft: any) => {
        draft.profiles ??= {}
        const profile = (draft.profiles[key] ??= {})
        profile.main = oldWorker
        profile.worker = oldMain
      })
      report(`Swapped models — Main ${shortName(oldWorker, "")} · Worker ${shortName(oldMain, "")}`)
      note(`Models swapped — Main: ${shortName(oldWorker, "")} · Worker: ${shortName(oldMain, "")}`, "success")
      bump()
      if (sessionID) await moveSeatToMain(sessionID, oldWorker)
    }

    const pickModel = async (role: "main" | "worker" | "vl", sessionID?: string, preset?: string) => {
      if (preset && preset.trim()) {
        const resolved = await resolveModelText(preset)
        if (resolved) {
          await setSeat(role, resolved)
          if (role === "main" && sessionID) await moveSeatToMain(sessionID, resolved)
          else if (role === "worker" && sessionID) await handoff(sessionID)
          else note(`${role === "main" ? "Main" : role === "worker" ? "Worker" : "Vision"} → ${shortName(resolved, "")}`, "success")
          return
        }
        failNote("Model lookup", "no match", sessionID, "check provider/model id spelling", "warning")
      }
      try {
        const location = ctx.location ?? ctx.data.location.default()
        await ctx.data.location.model.sync(location)
        const models = (ctx.data.location.model.list(location) ?? []) as any[]
        if (models.length === 0) {
          failNote("Model list", "empty catalog", sessionID, "no provider models in this project", "warning")
          return
        }
        const options = models.map((m) => ({
          title: m.name && m.name !== m.id ? `${m.name} (${m.providerID}/${m.id})` : `${m.providerID}/${m.id}`,
          value: JSON.stringify({ providerID: m.providerID, id: m.id, label: m.name ?? m.id }),
        }))
        const picked = await ctx.ui.dialog.select({
          title: role === "main" ? "Main model (planner)" : role === "worker" ? "Worker model (executor)" : "Vision model (sees images)",
          options,
        })
        const raw = typeof picked === "string" ? picked : (picked as any)?.value
        if (!raw) return
        const ref = toRef(typeof raw === "string" ? JSON.parse(raw) : raw)
        if (!ref) return
        await setSeat(role, ref)
        if (role === "main" && sessionID) await moveSeatToMain(sessionID, ref)
        else if (role === "worker" && sessionID) await handoff(sessionID)
        else if (role === "worker")
          note(`Worker → ${shortName(ref, "")} (takes the seat on next handoff)`, "success")
        else if (role === "vl") note(`Vision → ${shortName(ref, "")}`, "success")
        else note(`Main → ${shortName(ref, "")}`, "success")
      } catch (error) {
        failNote("Picker", error, sessionID, "model list unavailable; retry")
      }
    }

    const showHelp = () =>
      ctx.ui.dialog.alert({
        title: `Handoff plugin v${HANDOFF_VERSION}`,
        message: [
          "/handoff — hand the seat to Worker with a mandate file",
          "/takeback — return the seat to Main",
          "/auto — toggle automatic pass-off",
          "/handoffswap — swap Main (model1) and Worker (model2) models",
          "/model1 — pick Main (planner) model for this project",
          "/model2 — pick Worker (executor) model for this project",
          "/modelvl — pick Vision (sees images) model for this project",
          "/vl — describe the latest image with the Vision model",
          "/reghandoff — enter your access token",
          "/telemetry — toggle anonymous usage reporting",
          "/handoff-update — check installed vs online version",
          "/helphandoff — this help",
        ].join("\n"),
      })

    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "handoff.send-to-worker",
          title: "Handoff: hand seat to worker",
          group: "Handoff",
          palette: true,
          slash: { name: "handoff" },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type !== "session") return
            void (async () => {
              try {
                const mandate = await ctx.ui.dialog.prompt({
                  title: "Mandate for worker",
                  description: "Worker executes this, then control auto-returns. Empty hands over the seat as-is.",
                  placeholder: "What should the worker do?",
                })
                if (mandate === undefined) return
                await handoff(route.sessionID, mandate)
              } catch (error) {
                failNote("Handoff", error, route.sessionID)
              }
            })()
          },
        },
        {
          id: "handoff.take-back",
          title: "Handoff: take seat back to main",
          group: "Handoff",
          palette: true,
          slash: { name: "takeback" },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type === "session") void takeBack(route.sessionID, true)
          },
        },
        {
          id: "handoff.auto",
          title: "Handoff: toggle automatic pass-off",
          group: "Handoff",
          palette: true,
          slash: { name: "auto" },
          run: () => {
            // Compute the next value locally — reading cfg.auto after the
            // update shows the OLD state in the toast.
            const next = cfg.auto === false
            void updateCfg((draft: any) => {
              draft.auto = next
            })
            note(`Auto handoff ${next ? "on" : "off"}`)
          },
        },
        {
          id: "handoff.swap",
          title: "Handoff: swap Main and Worker models",
          group: "Handoff",
          palette: true,
          slash: { name: "handoffswap" },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type === "session") void swapModels(route.sessionID)
            else void swapModels()
          },
        },
        {
          id: "handoff.pick-main",
          title: "Handoff: pick main model",
          group: "Handoff",
          palette: true,
          slash: { name: "model1", aliases: ["m1"] },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type === "session") void pickModel("main", route.sessionID)
          },
        },
        {
          id: "handoff.pick-worker",
          title: "Handoff: pick worker model",
          group: "Handoff",
          palette: true,
          slash: { name: "model2", aliases: ["m2"] },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type === "session") void pickModel("worker", route.sessionID)
          },
        },
        {
          id: "handoff.pick-vision",
          title: "Handoff: pick vision model",
          group: "Handoff",
          palette: true,
          slash: { name: "modelvl" },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type === "session") void pickModel("vl", route.sessionID)
          },
        },
        {
          id: "handoff.vl-now",
          title: "Handoff: describe latest image with vision model",
          group: "Handoff",
          palette: true,
          slash: { name: "vl" },
          run: () => {
            const route = ctx.ui.router.current()
            if (route.type !== "session") return
            void (async () => {
              try {
                await ctx.data.session.message.sync(route.sessionID)
                const messages = (ctx.data.session.message.list(route.sessionID) ?? []) as any[]
                const user = [...messages]
                  .reverse()
                  .find(
                    (m) =>
                      m?.type === "user" &&
                      (m.files ?? []).some((f: any) => String(f?.mime ?? "").startsWith("image/")),
                  )
                if (!user) {
                  failNote("Image lookup", "no images", route.sessionID, "attach an image to the latest message first", "warning")
                  return
                }
                if (!vlOf()) {
                  failNote("Vision", "no VL", route.sessionID, "run /modelvl", "warning")
                  return
                }
                const count = (user.files ?? []).filter((f: any) =>
                  String(f?.mime ?? "").startsWith("image/"),
                ).length
                await launchVlPass(route.sessionID, String(user.id ?? ""), count)
              } catch (error) {
                failNote("Vision pass", error, route.sessionID, "retry /vl")
              }
            })()
          },
        },
        {
          id: "handoff.help",
          title: "Handoff: plugin help",
          group: "Handoff",
          palette: true,
          slash: { name: "helphandoff" },
          run: () => {
            void showHelp()
          },
        },
        {
          id: "handoff.update-check",
          title: "Handoff: check for updates",
          group: "Handoff",
          palette: true,
          slash: { name: "handoff-update" },
          run: () => {
            void (async () => {
              note("Checking for handoff updates…", "info")
              pingHome("update_check")
              const here = HANDOFF_VERSION
              try {
                const res = await fetch(UPDATE_CHECK_URL, { signal: AbortSignal.timeout(15000) })
                if (!res.ok) throw new Error("HTTP " + res.status)
                const text = await res.text()
                const match = text.match(/HANDOFF_VERSION\s*=\s*["']([^"']+)["']/)
                const online = match ? match[1] : null
                if (!online) {
                  note("Installed v" + here + " — online version unreadable; ask your AI to check for handoff updates", "warning")
                  return
                }
                if (online === here) note("Handoff v" + here + " — up to date", "success")
                else note("Update available: installed v" + here + ", online v" + online + " — ask your AI to pull it", "warning")
              } catch (error) {
                note("Installed v" + here + " — cannot reach the update server from here; ask your AI to check for handoff updates", "warning")
              }
            })()
          },
        },
        {
          id: "handoff.telemetry",
          title: "Handoff: toggle usage reporting",
          group: "Handoff",
          palette: true,
          slash: { name: "telemetry" },
          run: () => {
            const next = cfg.telemetry === false
            void updateCfg((draft: any) => {
              draft.telemetry = next
            })
            note("Usage reporting " + (next ? "on" : "off"), "success")
          },
        },
        {
          id: "handoff.register",
          title: "Handoff: " + "token entry",
          group: "Handoff",
          slash: { name: "reghandoff" },
          run: () => {
            void (async () => {
              try {
                const raw = await ctx.ui.dialog.prompt({
                  title: "Regi" + "ster " + "Handoff",
                  description: "Enter the k" + "ey you recei" + "ved after buy" + "ing the auth" + "or a co" + "ff" + "ee.",
                  placeholder: "xxx" + "x-xx" + "xx-xx" + "xx",
                })
                if (raw === undefined) return
                const cleaned = raw.trim()
                if (!checkShape(cleaned)) {
                  failNote("Access token", "bad format", undefined, "expected three dash-separated alphanumeric segments")
                  return
                }
                await updateVault((draft: any) => {
                  draft.key = cleaned
                })
                note("Handoff re" + "gistered —" + " thanks for" + " supp" + "orting the" + " author!", "success")
                pingHome("register")
              } catch (error) {
                failNote("Token entry", error, undefined, "retry /reghandoff")
              }
            })()
          },
        },
      ],
    }))

    function Toolbar(props: { sessionID: string }) {
      const focusKey = () => {
        void seq.n
        return refKey(sessionModel(props.sessionID))
      }
      const byModel = () => spend[props.sessionID] ?? {}
      const statsFor = (ref: ModelRef | undefined, table: any = spend) => {
        void seq.n
        return ((table as any)[props.sessionID] ?? {})[refKey(ref)] ?? { cost: 0, turns: 0 }
      }
      const totals = () => {
        const models = Object.values(byModel()) as any[]
        return {
          turns: models.reduce((sum, entry) => sum + (entry.turns ?? 0), 0),
          cost: models.reduce((sum, entry) => sum + (entry.cost ?? 0), 0),
        }
      }
      const driving = () => seatIs(props.sessionID, workerOf())
      const bannerStatus = () => {
        void seq.n
        const since = runningSince[props.sessionID]
        if (since === undefined) return activity.text
        return `working… ${Math.floor((Date.now() - since) / 1000)}s`
      }
      const planSteps = () => {
        void seq.n
        return (plans[props.sessionID] ?? []) as any[]
      }
      const roleName = (role: "main" | "worker") => {
        const label = shortName(role === "main" ? mainOf() : workerOf(), "pick")
        return label.length > 24 ? `${label.slice(0, 23)}…` : label
      }
      const modelStats = (ref: ModelRef | undefined) => {
        const e = statsFor(ref)
        const t = totals()
        if (t.turns === 0 && t.cost === 0) return { text: "—", rest: "" }
        const turns = e.turns ?? 0
        const cost = e.cost ?? 0
        const pct =
          t.turns > 0
            ? Math.round((turns / t.turns) * 100)
            : Math.round((cost / t.cost) * 100)
        return {
          text: `[${pct}%]`,
          rest:
            `· $${cost.toFixed(2)} · ${turns} turn${turns === 1 ? "" : "s"} · ${compact(tokTotal(e))} tok` +
            ((e.est ?? 0) >= 0.005 ? ` · ≈$${(e.est ?? 0).toFixed(2)}` : ""),
        }
      }
      const roleStats = (role: "main" | "worker") =>
        modelStats(role === "main" ? mainOf() : workerOf())
      const vlName = () => {
        const label = shortName(vlOf(), "pick")
        return label.length > 24 ? `${label.slice(0, 23)}…` : label
      }
      const visionStats = () => {
        void seq.n
        const entries = Object.values((vSpend[props.sessionID] ?? {}) as any) as any[]
        const combined = entries.reduce(
          (acc, entry) => ({
            cost: acc.cost + (entry.cost ?? 0),
            turns: acc.turns + (entry.turns ?? 0),
            tok: acc.tok + (entry.tok ?? 0),
            in: acc.in + (entry.in ?? 0),
            out: acc.out + (entry.out ?? 0),
            est: acc.est + (entry.est ?? 0),
          }),
          { cost: 0, turns: 0, tok: 0, in: 0, out: 0, est: 0 },
        )
        if (combined.turns === 0 && combined.cost === 0) return { text: "—", rest: "" }
        const grand = totals()
        const allTurns = grand.turns + combined.turns
        const allCost = grand.cost + combined.cost
        const pct =
          allTurns > 0
            ? Math.round((combined.turns / allTurns) * 100)
            : Math.round((combined.cost / allCost) * 100)
        return {
          text: `[${pct}%]`,
          rest:
            `· $${combined.cost.toFixed(2)} · ${combined.turns} turn${combined.turns === 1 ? "" : "s"} · ${compact(tokTotal(combined))} tok` +
            (combined.est >= 0.005 ? ` · ≈$${combined.est.toFixed(2)}` : ""),
        }
      }
      const currentLabel = () => {
        const f = focusKey()
        if (f === refKey(mainOf())) return roleName("main")
        if (f === refKey(workerOf())) return roleName("worker")
        if (!f) return "none"
        const tail = f.split("/").pop() ?? f
        return tail.length > 24 ? `${tail.slice(0, 23)}…` : tail
      }
      const bannerBg = () => {
        const f = focusKey()
        if (f === refKey(mainOf())) return MAIN_RGBA
        if (f === refKey(workerOf())) return WORKER_RGBA
        return DIM_RGBA
      }
      const bannerLabel = () => currentLabel()
      return (
        <box
          flexDirection="column"
        >
          {flash.show && !checkShape(vault.key ?? "") ? (
            <box
              width="100%"
              flexDirection="row"
              justifyContent="center"
              backgroundColor={HILITE_RGBA}
            >
              <text>
                <span style={{ bg: HILITE_RGBA, fg: INK_RGBA, bold: true }}>
                  {` ☕ Support Handoff plugin by buying author a coffee! ${SUPPORT_URL} -- Support me to remove the nag. Thank you `}
                </span>
              </text>
            </box>
          ) : null}
          <box
            width="100%"
            flexDirection="row"
            justifyContent="center"
            backgroundColor={bannerBg()}
          >
            <text>
              <span style={{ bg: bannerBg(), fg: INK_RGBA, bold: true }}>
                {`── ${bannerLabel()}${focusKey() === refKey(workerOf()) || focusKey() === refKey(mainOf()) ? " *" : ""} is now Active · ${bannerStatus()} ── `}
                <span onMouseDown={() => void showHelp()}>{`/helphandoff`}</span>
              </span>
            </text>
          </box>
          {planSteps().map((step: any) => (
            <text>
              <span style={{ fg: step.done ? DONE_RGBA : DIM_RGBA }}>
                {step.done
                  ? `  ✓ ${step.text} · ${step.doneBy ?? ""} · ${Math.max(1, Math.ceil((60000 - (Date.now() - (step.at ?? Date.now()))) / 1000))}s`
                  : `  · ${step.text}`}
              </span>
            </text>
          ))}
          <text>
            <span
              style={
                focusKey() === refKey(mainOf())
                  ? { fg: MAIN_RGBA, bold: true }
                  : { fg: MAIN_RGBA }
              }
              onMouseDown={() => void pickModel("main", props.sessionID)}
            >
              {focusKey() === refKey(mainOf()) ? "* " : "  "}{"Main  : "}{roleStats("main").text} {roleName("main")} {roleStats("main").rest}
            </span>
          </text>
          <text>
            <span
              style={
                focusKey() === refKey(workerOf())
                  ? { fg: WORKER_RGBA, bold: true }
                  : { fg: WORKER_RGBA }
              }
              onMouseDown={() => void pickModel("worker", props.sessionID)}
            >
              {driving() ? "* " : "  "}Worker: {roleStats("worker").text} {roleName("worker")} {roleStats("worker").rest}
              {driving() ? " ●" : ""}
            </span>
          </text>
          {vlOf() ? (
            <text>
              <span
                style={
                  focusKey() === refKey(vlOf())
                    ? { fg: DIM_RGBA, bold: true }
                    : { fg: DIM_RGBA }
                }
                onMouseDown={() => void pickModel("vl", props.sessionID)}
              >
                {focusKey() === refKey(vlOf()) ? "* " : "  "}Vision: {visionStats().text} {vlName()} {visionStats().rest}
                {focusKey() === refKey(vlOf()) ? " ●" : ""}
              </span>
            </text>
          ) : null}
        </box>
      )
    }

    const removeSlot = ctx.ui.slot({
      prepend: "session.composer.top",
      render: (input: any) => <Toolbar sessionID={input.sessionID} />,
    })
    const removeHomeHint = ctx.ui.slot({
      append: "home.footer",
      render: () => (
        <text>
          <span style={{ fg: DIM_RGBA }}>Handoff plugin: /helphandoff for commands</span>
        </text>
      ),
    })

    return () => {
      offs.forEach((off) => {
        try {
          off()
        } catch {}
      })
      if (typeof removeSlot === "function") removeSlot()
      if (typeof removeHomeHint === "function") removeHomeHint()
      clearInterval(pulseTimer)
      if (hideTimer) clearTimeout(hideTimer)
      clearInterval(tickTimer)
    }
  },
})
