import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import type { CodexAdapter } from "./codexAdapter.js";
import { AppServerRpc } from "./appServerRpc.js";

type Input = Parameters<CodexAdapter["run"]>[0];
type ObjectValue = Record<string, unknown>;
const object = (v: unknown): ObjectValue => v && typeof v === "object" ? v as ObjectValue : {};
const uuid = (v: unknown): v is string => typeof v === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
export const uncertainTurn = "送信後に実行結果を確認できませんでした。処理が実行済みの可能性があります。自動再送していません。";
const textInput = (text: string) => [{ type: "text", text, text_elements: [] }];

export function appServerCommand(): string {
  if (process.platform !== "win32") return "codex";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const triple = arch === "arm64" ? "aarch64" : "x86_64";
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    const vendor = join(dir, "node_modules", "@openai", "codex", "node_modules",
      "@openai", `codex-win32-${arch}`, "vendor", `${triple}-pc-windows-msvc`);
    for (const exe of [join(dir, "codex.exe"), join(vendor, "bin", "codex.exe"), join(vendor, "codex", "codex.exe")]) {
      if (existsSync(exe)) return exe;
    }
  }
  throw new Error("Native codex.exe not found on PATH or in the npm Codex installation.");
}

export class SteerNotSentError extends Error {
  constructor(message: string, readonly preparing = false, readonly ended = false) { super(message); }
}

const STEER_START_WAIT_MS = 5000;

export class AppServerExecution {
  private readonly rpc: AppServerRpc;
  private thread?: string;
  private turn?: string;
  private ended = false;
  private cancelling = false;
  private starting = false;
  private pendingSteer = false;
  private turnStarted = false;
  private wakeSteer?: () => void;
  private denied = false;
  private progressAt = 0;

  constructor(child: ChildProcessWithoutNullStreams, private readonly input: Input,
    private readonly cwd: string | undefined, private readonly bind: (id: string) => void,
    private readonly emit: (event: ObjectValue) => void, private readonly finish: (failure?: string, terminal?: boolean) => void) {
    this.rpc = new AppServerRpc(child, msg => this.message(msg), e => this.fault(e));
  }

  private end(failure?: string, terminal = false): void {
    if (this.ended) return;
    this.ended = true;
    this.wakeSteer?.();
    this.finish(failure === undefined ? undefined : failure.slice(0, 4096) || "App-server execution failed.", terminal);
  }

  private fault(error: unknown): void {
    this.end(this.starting ? uncertainTurn : error instanceof Error ? error.message : String(error));
  }

  private async selection(config: ObjectValue): Promise<{ model?: string; effort?: string }> {
    let model = this.input.modelOverride ?? undefined;
    let effort: string | undefined = this.input.reasoningEffortOverride ?? undefined;
    if (!this.input.codexThreadId || (model && effort)) return { model, effort };
    if (!model && typeof config.model === "string") model = config.model;
    if (!effort && typeof config.model_reasoning_effort === "string") effort = config.model_reasoning_effort;
    if (model && effort) return { model, effort };
    let cursor: string | undefined;
    for (let page = 0; page < 16; ++page) {
      const result = object(await this.rpc.request("model/list", { cursor, limit: 100, includeHidden: true }));
      if (this.ended) throw new Error("Execution stopped.");
      if (!Array.isArray(result.data)) break;
      const match = result.data.map(object).find(row => model ? row.model === model || row.id === model : row.isDefault === true);
      if (match && typeof match.model === "string" && typeof match.defaultReasoningEffort === "string") {
        return { model: model ?? match.model, effort: effort ?? match.defaultReasoningEffort };
      }
      if (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    throw new Error("再開時の既定モデルまたは推論強度を確認できないため、送信しませんでした。");
  }

  cancel(): boolean {
    if (this.ended || !this.turn) {
      this.ended = true;
      this.wakeSteer?.();
      return false;
    }
    if (!this.cancelling) {
      this.cancelling = true;
      this.wakeSteer?.();
      void this.rpc.request("turn/interrupt", { threadId: this.thread, turnId: this.turn }).catch(() => {});
    }
    return true;
  }

  async start(): Promise<void> {
    try {
      await this.rpc.request("initialize", { clientInfo: { name: "discord_agent", version: "1" },
        capabilities: { experimentalApi: true } });
      if (this.ended) return;
      this.rpc.notify("initialized");
      const { sandboxMode = "workspace-write", additionalReadDirs = [],
        codexThreadId } = this.input;
      if (codexThreadId && !uuid(codexThreadId)) throw new Error("Invalid resume UUID.");
      if (sandboxMode !== "workspace-write" && sandboxMode !== "danger-full-access") throw new Error("Invalid sandbox.");
      const workspace = sandboxMode === "workspace-write";
      const cwd = resolve(this.cwd ?? process.cwd());
      const runtimeWorkspaceRoots = [...new Set([cwd, ...(workspace ? additionalReadDirs.map(d => resolve(cwd, d)) : [])])];
      const read = object(await this.rpc.request("config/read", { cwd, includeLayers: false }));
      if (this.ended) return;
      if (!read.config || typeof read.config !== "object") throw new Error("Codex の有効設定を確認できません。");
      const config = object(read.config);
      const selected = config.default_permissions;
      if (workspace && ((selected != null && selected !== ":workspace" && selected !== ":danger-full-access")
        || config.sandbox_mode === "read-only")) {
        throw new Error("設定済みの権限を workspace-write に安全に置き換えられないため、送信しませんでした。");
      }
      const { model, effort } = await this.selection(config);
      if (this.ended) return;
      const policy = { cwd, runtimeWorkspaceRoots, permissions: workspace ? ":workspace" : ":danger-full-access",
        approvalPolicy: workspace ? "on-request" : "never", approvalsReviewer: "user", ...(model ? { model } : {}) };
      const result = object(await this.rpc.request(codexThreadId ? "thread/resume" : "thread/start",
        { ...policy, ...(effort ? { config: { model_reasoning_effort: effort } } : {}), ...(codexThreadId ? { threadId: codexThreadId, excludeTurns: true } : {}) }));
      if (this.ended) return;
      const id = object(result.thread).id;
      if (!uuid(id) || (codexThreadId && id !== codexThreadId)) throw new Error("Unexpected app-server thread ID.");
      this.thread = id;
      this.bind(id);
      const roots = result.runtimeWorkspaceRoots;
      const samePath = (left: unknown, right: string) => typeof left === "string" && isAbsolute(left) && relative(left, right) === "";
      const legacy = object(config.sandbox_workspace_write);
      const sandbox = object(result.sandbox);
      const configuredRoots = legacy.writable_roots ?? [];
      const actualRoots = sandbox.writableRoots ?? [];
      let turnPolicy: ObjectValue = policy;
      if (workspace) {
        if (!Array.isArray(configuredRoots) || !configuredRoots.every(root => typeof root === "string" && isAbsolute(root))
          || !Array.isArray(actualRoots) || !actualRoots.every(actual => [...configuredRoots, ...runtimeWorkspaceRoots]
            .some(expected => samePath(actual, expected)))
          || ["network_access", "exclude_tmpdir_env_var", "exclude_slash_tmp"].some(key =>
            legacy[key] != null && typeof legacy[key] !== "boolean")) {
          throw new Error("workspace の有効権限を確認できないため、送信しませんでした。");
        }
        const customLegacy = configuredRoots.length > 0 || legacy.network_access === true
          || legacy.exclude_tmpdir_env_var === true || legacy.exclude_slash_tmp === true;
        if (customLegacy && selected == null) {
          // Named permissions and sandboxPolicy are mutually exclusive. Keep server-side
          // configuration constraints; never promote a custom named profile to a legacy one.
          turnPolicy = { ...policy, permissions: undefined, sandboxPolicy: { type: "workspaceWrite",
            writableRoots: [...new Set([...runtimeWorkspaceRoots, ...configuredRoots])],
            networkAccess: legacy.network_access === true,
            excludeTmpdirEnvVar: legacy.exclude_tmpdir_env_var === true || sandbox.excludeTmpdirEnvVar === true,
            excludeSlashTmp: legacy.exclude_slash_tmp === true || sandbox.excludeSlashTmp === true } };
        } else if (Boolean(sandbox.networkAccess) !== Boolean(legacy.network_access)
          || (legacy.exclude_tmpdir_env_var === true && !sandbox.excludeTmpdirEnvVar)
          || (legacy.exclude_slash_tmp === true && !sandbox.excludeSlashTmp)
          || !configuredRoots.every(root => [...actualRoots, ...runtimeWorkspaceRoots].some(actual => samePath(actual, root)))) {
          throw new Error("名前付きプロファイルと旧 workspace 設定が一致しないため、送信しませんでした。");
        }
      }
      if (!samePath(result.cwd, cwd) || !Array.isArray(roots)
        || !runtimeWorkspaceRoots.every(expected => roots.some(actual => samePath(actual, expected)))
        || !roots.every(actual => runtimeWorkspaceRoots.some(expected => samePath(actual, expected)))
        || result.approvalPolicy !== policy.approvalPolicy || result.approvalsReviewer !== "user"
        || object(result.activePermissionProfile).id !== policy.permissions
        || object(result.sandbox).type !== (workspace ? "workspaceWrite" : "dangerFullAccess")) {
        throw new Error("App-server did not confirm the required permissions.");
      }
      this.starting = true;
      const reply = object(await this.rpc.request("turn/start", { ...turnPolicy, threadId: id,
        input: textInput(this.input.prompt), ...(effort ? { effort } : {}) }));
      if (!this.ended) this.identify(object(reply.turn).id);
    } catch (error) { this.fault(error); }
  }

  private identify(id: unknown): void {
    if (!this.thread || !this.starting || !uuid(id) || (this.turn && this.turn !== id)) throw new Error("Unexpected turn identity.");
    if (this.turn) return;
    this.turn = id;
    this.input.onTurnIdentified?.(this.thread, id);
    this.emit({ type: "thread.started", thread_id: this.thread });
    this.emit({ type: "turn.started", thread_id: this.thread, turn_id: id });
  }

  async steer(text: string, expectedSandbox: NonNullable<Input["sandboxMode"]>): Promise<void> {
    if (!this.input.allowSteer || (this.input.sandboxMode ?? "workspace-write") !== expectedSandbox
      || this.ended || this.cancelling || this.pendingSteer || this.denied || !text.trim()) {
      throw new SteerNotSentError("Steering is not available for this turn.", false, this.ended);
    }
    this.pendingSteer = true;
    try {
      if (!this.turnStarted) {
        const deadline = performance.now() + STEER_START_WAIT_MS;
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => this.wakeSteer?.(), STEER_START_WAIT_MS);
          this.wakeSteer = () => {
            clearTimeout(timer);
            this.wakeSteer = undefined;
            resolve();
          };
        });
        if (!this.ended && performance.now() >= deadline) throw new SteerNotSentError("Turn start wait expired.", true);
      }
      if (this.ended || this.cancelling || this.denied) throw new SteerNotSentError("Steering is not available for this turn.", false, this.ended);
      if (!this.thread || !this.turn || !this.turnStarted) throw new SteerNotSentError("Turn is preparing.", true);
      const reply = object(await this.rpc.request("turn/steer", { threadId: this.thread,
        expectedTurnId: this.turn, input: textInput(text) }));
      if (reply.turnId !== this.turn) throw new Error("Unconfirmed steer response; not replayed.");
    } catch (error) {
      if (error instanceof SteerNotSentError) throw error;
      throw new Error("追加入力の反映を確認できませんでした。自動再送していません。", { cause: error });
    } finally { this.pendingSteer = false; }
  }

  private message(msg: ObjectValue): void {
    const p = object(msg.params);
    const method = msg.method;
    const own = !this.ended && this.starting && p.threadId === this.thread;
    if (typeof msg.id === "number" || typeof msg.id === "string") {
      const approval = method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval";
      const permissions = method === "item/permissions/requestApproval";
      if (approval) this.rpc.respond(msg.id, { decision: "decline" });
      else if (permissions) this.rpc.respond(msg.id, { permissions: {}, scope: "turn" });
      else this.rpc.reject(msg.id, "Unsupported server request");
      if (own && (approval || permissions)) {
        this.denied = true;
        this.identify(p.turnId);
        this.emit({ type: "item.completed", thread_id: this.thread, item: { id: p.itemId,
          type: "command_execution", status: "failed", aggregated_output: "Permission denied: app-server requested approval." } });
      }
      return;
    }
    if (!own) return;
    const turn = object(p.turn);
    if (method === "turn/started" || method === "turn/completed") {
      if (this.turn && this.turn !== turn.id) return;
      this.identify(turn.id);
      if (method === "turn/started") {
        this.turnStarted = true;
        this.wakeSteer?.();
      }
      if (method === "turn/completed") {
        const ok = turn.status === "completed";
        this.emit({ type: ok ? "turn.completed" : "turn.failed", thread_id: this.thread, turn_id: this.turn });
        this.end(ok ? undefined : String(object(turn.error).message ?? `Turn ${turn.status}`).slice(0, 4096), ["completed", "interrupted", "failed"].includes(String(turn.status)));
      }
      return;
    }
    if (!p.turnId || (this.turn && p.turnId !== this.turn)) return;
    if (method === "item/started" || method === "item/completed") {
      this.identify(p.turnId);
      const item = object(p.item);
      if (typeof item.type !== "string" || typeof item.id !== "string") return;
      const type = item.type.replace(/[A-Z]/g, c => "_" + c.toLowerCase());
      const text = type === "user_message" && Array.isArray(item.content)
        ? item.content.map(x => object(x).type === "text" ? object(x).text : "").join("")
        : typeof item.text === "string" ? item.text : undefined;
      this.emit({ type: method.replace("/", "."), thread_id: this.thread, turn_id: this.turn,
        item: { id: item.id, type, text, status: item.status,
          command: typeof item.command === "string" ? item.command.slice(0, 4096) : undefined,
          aggregated_output: typeof item.aggregatedOutput === "string" ? item.aggregatedOutput.slice(-8192) : undefined,
          exit_code: item.exitCode } });
    } else if (method === "item/agentMessage/delta" && typeof p.delta === "string" && Date.now() - this.progressAt >= 1000) {
      this.identify(p.turnId);
      this.progressAt = Date.now();
      this.emit({ type: "item.updated", thread_id: this.thread, item: { id: p.itemId, type: "agent_message", text: p.delta.slice(-1024) } });
    }
  }
}
