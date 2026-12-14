import { AppServerExecution, appServerCommand, SteerNotSentError, uncertainTurn } from "./appServerExecution.js";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { BoundedLineDecoder, BoundedTextTail } from "./boundedOutput.js";
import { resolveWorkingDirectoryFromThreadId } from "./codexSessionMeta.js";
import { existsSync, statSync } from "node:fs";
import type { ReasoningEffort } from "./types.js";
import { reasoningEffortCodexConfigArgs } from "./reasoningEffort.js";
import { processObservationTime, stopWindowsProcessTree } from "./processTermination.js";
import { LivenessWarningGate, ProcessLivenessTracker } from "./processLiveness.js";
const DISCORD_AGENT_SYSTEM_PROMPT = [
  "You are running through DiscordAgent.",
  "DiscordAgent hint commands: !attach (upload local file), !trigger (schedule prompt execution), !help agent (show DiscordAgent command help).",
  "If command usage is unclear, you may run !help agent without asking the user first.",
  "To run it, output a standalone command line: !help agent",
].join("\n");

export interface CodexResult {
  ok: boolean;
  output: string;
  threadId?: string;
  workingDirectoryUsed?: string;
  warnings?: string[];
  errorCode?: string;
  timedOut?: boolean;
}

export interface CodexStreamEvent {
  type: string;
  threadId?: string;
  itemType?: string;
  itemId?: string;
  itemText?: string;
  raw: Record<string, unknown>;
}

function extractEventMsgAgentMessage(
  obj: Record<string, unknown>,
): { itemId: string; text: string } | null {
  if (!isEventMsgAgentMessage(obj)) return null;
  const payload = obj.payload as Record<string, unknown>;
  const message = payload.message;
  if (typeof message !== "string" || !message.trim()) return null;
  const timestamp = typeof obj.timestamp === "string" ? obj.timestamp : "unknown";
  return {
    itemId: `event_msg:agent_message:${timestamp}:${message.length}`,
    text: message,
  };
}

function isEventMsgAgentMessage(obj: Record<string, unknown>): boolean {
  if (obj.type !== "event_msg") return false;
  if (!obj.payload || typeof obj.payload !== "object") return false;
  const payload = obj.payload as Record<string, unknown>;
  return payload.type === "agent_message" && typeof payload.message === "string";
}

export type CodexSandboxMode = "workspace-write" | "danger-full-access";

export function resolveCodexWorkingDirectory(input: {
  forceWorkingDirectory?: string | null;
  codexThreadId?: string | null;
  preferredWorkingDirectory?: string | null;
}): string | undefined {
  if (input.forceWorkingDirectory) {
    try {
      if (statSync(input.forceWorkingDirectory).isDirectory()) {
        return input.forceWorkingDirectory;
      }
    } catch {
      // Explicit overrides must never silently fall back to another project.
    }
    throw new Error(`Configured working directory is unavailable: ${input.forceWorkingDirectory}`);
  }
  if (input.codexThreadId) {
    const cwd = resolveWorkingDirectoryFromThreadId(input.codexThreadId);
    if (cwd && existsSync(cwd)) {
      return cwd;
    }
  }
  if (input.preferredWorkingDirectory && existsSync(input.preferredWorkingDirectory)) {
    return input.preferredWorkingDirectory;
  }
  return undefined;
}

export interface ParsedCodexJsonl {
  threadId?: string;
  agentMessages: string[];
  hasAgentMessage: boolean;
  warnings: string[];
  errors: string[];
}

function isKnownCodexWarning(message: string): boolean {
  return (
    message.includes("Under-development features enabled:")
    || message.includes("suppress_unstable_features_warning")
    || message.includes("state db missing rollout path")
    || message.includes("Falling back from WebSockets to HTTPS transport")
    || message.includes("stream disconnected before completion")
  );
}

function extractTopLevelCodexError(obj: Record<string, unknown>): string | null {
  if (obj.type === "error" && typeof obj.message === "string") {
    return obj.message;
  }
  if (obj.type !== "turn.failed") return null;
  if (typeof obj.error === "string") return obj.error;
  if (obj.error && typeof obj.error === "object") {
    const error = obj.error as Record<string, unknown>;
    if (typeof error.message === "string") return error.message;
  }
  return "Codex turn failed.";
}

export function parseCodexJsonl(raw: string): ParsedCodexJsonl {
  const lines = raw
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  const agentMessages: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const errorSet = new Set<string>();
  let hasAgentMessage = false;
  let threadId: string | undefined;

  const pushIssue = (message: string): void => {
    if (isKnownCodexWarning(message)) {
      if (!warnings.includes(message)) warnings.push(message);
      return;
    }
    if (!errorSet.has(message)) {
      errorSet.add(message);
      errors.push(message);
    }
  };

  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type === "thread.started" && typeof obj.thread_id === "string") {
        threadId = obj.thread_id;
        continue;
      }
      const topLevelError = extractTopLevelCodexError(obj);
      if (topLevelError) {
        pushIssue(topLevelError);
        continue;
      }
      if (isEventMsgAgentMessage(obj)) {
        hasAgentMessage = true;
        const eventMsgAgent = extractEventMsgAgentMessage(obj);
        if (eventMsgAgent) agentMessages.push(eventMsgAgent.text);
        continue;
      }
      if (obj.type === "item.completed" && obj.item && typeof obj.item === "object") {
        const item = obj.item as Record<string, unknown>;
        if (item.type === "agent_message" && typeof item.text === "string") {
          hasAgentMessage = true;
          agentMessages.push(item.text);
          continue;
        }
        if (item.type === "error" && typeof item.message === "string") {
          pushIssue(item.message);
        }
      }
    } catch {
      // Allow non-JSON lines mixed into the stream.
    }
  }
  return { threadId, agentMessages, hasAgentMessage, warnings, errors };
}

/** Preserve semantic results, not the unbounded stream of tool and image records. */
export class CodexOutputCollector {
  readonly parsed: ParsedCodexJsonl = { agentMessages: [], hasAgentMessage: false, warnings: [], errors: [] };
  private readonly issues = new Set<string>();
  private retainedChars = 0;
  overflowed = false;
  constructor(private readonly maxChars = 16 * 1024 * 1024) {}
  consume(line: string): void {
    const next = parseCodexJsonl(line);
    if (next.threadId) this.parsed.threadId = next.threadId;
    this.parsed.hasAgentMessage ||= next.hasAgentMessage;
    for (const text of next.agentMessages) this.keep(this.parsed.agentMessages, text);
    for (const [kind, values] of [["warning", next.warnings], ["error", next.errors]] as const) {
      for (const text of values) {
        const key = `${kind}:${text}`;
        if (this.issues.has(key)) continue;
        if (this.keep(kind === "warning" ? this.parsed.warnings : this.parsed.errors, text)) this.issues.add(key);
      }
    }
  }
  private keep(target: string[], text: string): boolean {
    // Include per-entry overhead so even millions of empty messages stay bounded.
    const size = text.length + 64;
    if (this.retainedChars + size > this.maxChars) { this.overflowed = true; return false; }
    this.retainedChars += size;
    target.push(text);
    return true;
  }
}

export function detectLogicalCompletionFromJsonlLine(
  line: string,
): "turn.completed" | "task_complete" | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (obj.type === "turn.completed") {
      return "turn.completed";
    }
    if (
      obj.type === "event_msg"
      && obj.payload
      && typeof obj.payload === "object"
      && (obj.payload as Record<string, unknown>).type === "task_complete"
    ) {
      return "task_complete";
    }
  } catch {
    return null;
  }
  return null;
}

export function decideCloseGraceAction(processAlive: boolean): "finalize" | "terminate_parent" {
  return processAlive ? "terminate_parent" : "finalize";
}

export function isCodexRuntimeCommandLine(commandLine: string | null | undefined): boolean {
  if (!commandLine) return false;
  const tokens = (commandLine.toLowerCase().match(/"[^"]*"|\S+/g) ?? [])
    .map(token => token.replace(/^"|"$/g, "").replaceAll("\\", "/"));
  const executable = tokens[0]?.split("/").pop();
  if (executable === "codex.exe" || executable === "codex") return true;
  return (executable === "node.exe" || executable === "node")
    && /(?:^|\/)@openai\/codex\/bin\/codex\.js$/.test(tokens[1] ?? "");
}

export function selectCodexUserOutput(input: {
  agentMessages: string[];
  hasAgentMessage: boolean;
  fallback: string;
}): string {
  if (input.hasAgentMessage) {
    // 空文字も Codex が正常に agent_message を返した結果として扱う。
    return input.agentMessages.join("\n").trim();
  }
  return input.fallback || "(no output)";
}

export class CodexAdapter {
  private readonly executions = new Map<symbol, {
    sessionId: string; executionId?: string; threadId?: string | null; steer?: (text: string, expectedSandbox: CodexSandboxMode) => Promise<void>; stop: () => Promise<boolean>;
  }>();

  constructor(
    private readonly mode: "cli" | "template",
    private readonly commandTemplate: string,
    private readonly livenessCheckIntervalMs: number,
    private readonly closeGraceMs: number,
    private readonly onDiagnostic?: (info: {
      type: string;
      sessionId: string;
      executionId?: string;
      codexThreadId?: string | null;
      pid?: number; code?: number | null; errors?: string[];
    }) => void,
    private readonly templateTimeoutMs = 1800_000,
  ) {}

  async run(input: {
    onTurnIdentified?: (threadId: string, turnId: string) => void;
    allowSteer?: boolean;
    signal?: AbortSignal;
    prompt: string;
    sessionId: string;
    executionId?: string;
    codexThreadId?: string | null;
    modelOverride?: string | null;
    reasoningEffortOverride?: ReasoningEffort | null;
    sandboxMode?: CodexSandboxMode;
    additionalReadDirs?: string[];
    preferredWorkingDirectory?: string | null;
    forceWorkingDirectory?: string | null;
    includeDiscordAgentSystemPrompt?: boolean;
    onEvent?: (event: CodexStreamEvent) => void | Promise<void>;
    onAgentMessage?: (message: { itemId: string; text: string }) => void | Promise<void>;
    onStdErrLine?: (line: string) => void | Promise<void>;
    onClose?: (info: { code: number | null; signal: NodeJS.Signals | null }) => void | Promise<void>;
    onLifecycle?: (
      info: {
        type: "logical_complete" | "close_grace_expired" | "process_exit" | "stop_requested" | "stop_confirmed" | "stop_failed" | "liveness_unknown";
        source?: "turn.completed" | "task_complete";
        graceMs?: number;
        pid?: number;
        code?: number | null;
        errors?: string[];
      },
    ) => void | Promise<void>;
  }): Promise<CodexResult> {
    if (input.signal?.aborted) {
      return { ok: false, output: "Execution stopped.", errorCode: "ERR_EMERGENCY_STOP" };
    }
    const promptWithSystem = input.includeDiscordAgentSystemPrompt === false
      ? input.prompt
      : this.buildPromptWithSystem(input.prompt);
    if (this.mode === "cli") {
      if ([...this.executions.values()].some(entry => entry.sessionId === input.sessionId
        || (input.codexThreadId && entry.threadId === input.codexThreadId))) {
        return { ok: false, output: "前の実行の終了を確認できていません。送信しませんでした。", errorCode: "ERR_CODEX_EXECUTION_LOCKED" };
      }
      return this.runWithCodexCli({
        ...input,
        prompt: promptWithSystem,
      });
    }
    return this.runWithTemplate({
      ...input,
      prompt: promptWithSystem,
    });
  }

  async steer(sessionId: string, threadId: string, text: string, expectedSandbox: CodexSandboxMode = "workspace-write"): Promise<void> {
    const owners = [...this.executions.values()].filter(entry => entry.threadId === threadId);
    const owner = owners[0];
    if (owners.length !== 1 || owner.sessionId !== sessionId || !owner.steer) throw new SteerNotSentError("No matching active turn.");
    await owner.steer(text, expectedSandbox);
  }

  async emergencyStopAllRunning(): Promise<{ requested: number; confirmed: number; unconfirmed: number }> {
    const requests = [...this.executions.values()];
    const results = await Promise.all(requests.map(entry => entry.stop().catch(() => false)));
    const confirmed = results.filter(Boolean).length;
    return { requested: requests.length, confirmed, unconfirmed: requests.length - confirmed };
  }

  async emergencyStopExecutions(ids: ReadonlySet<string>): Promise<{ requested: number; confirmed: number; unconfirmed: number }> {
    const requests = [...this.executions.values()].filter(entry => entry.executionId && ids.has(entry.executionId));
    const results = await Promise.all(requests.map(entry => entry.stop().catch(() => false)));
    const confirmed = results.filter(Boolean).length;
    return { requested: requests.length, confirmed, unconfirmed: requests.length - confirmed };
  }

  getActiveCodexThreadIds(): string[] {
    // Keep unresolved executions protected even when their wrapper PID has exited.
    return [...new Set([...this.executions.values()].flatMap(entry => entry.threadId ? [entry.threadId] : []))];
  }

  getUnresolvedExecutionLockKeys(): Set<string> {
    return new Set([
      ...this.getActiveCodexThreadIds().map(id => `codex:${id}`),
      ...[...this.executions.values()].map(entry => `session:${entry.sessionId}`),
    ]);
  }

  async requestStopSession(sessionId: string): Promise<void> {
    await Promise.all([...this.executions.values()]
      .filter(entry => entry.sessionId === sessionId).map(entry => entry.stop()));
  }

  private async runWithTemplate(input: Parameters<CodexAdapter["run"]>[0]): Promise<CodexResult> {
    return this.runWithCodexCli(input, true);
  }

  private async runWithCodexCli(input: Parameters<CodexAdapter["run"]>[0], template = false): Promise<CodexResult> {
    let resolvedCwd: string | undefined;
    try {
      resolvedCwd = resolveCodexWorkingDirectory(input);
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : String(error),
        errorCode: "ERR_WORKING_DIRECTORY_INVALID",
      };
    }
    return new Promise<CodexResult>((resolve) => {
      if (input.signal?.aborted) {
        resolve({ ok: false, output: "Execution stopped.", errorCode: "ERR_EMERGENCY_STOP" });
        return;
      }
      const isWin = process.platform === "win32";
      const command = template ? this.commandTemplate
        .replaceAll("{input}", this.escapeForShell(input.prompt)).replaceAll("{sessionId}", input.sessionId)
        : appServerCommand();
      const spawnArgs = template ? [] : ["app-server", "--listen", "stdio://",
        "-c", "suppress_unstable_features_warning=true", ...reasoningEffortCodexConfigArgs(input.reasoningEffortOverride)];
      const spawnStartedAt = processObservationTime();
      // Windows CreationDate uses wall time, not Node's monotonic clock origin.
      const spawnWallTime = Date.now();
      const child = spawn(command, spawnArgs, {
        shell: template,
        windowsHide: true,
        cwd: resolvedCwd,
      });
      if (child.pid) {
        this.onDiagnostic?.({ type: "process_spawned", sessionId: input.sessionId, executionId: input.executionId, codexThreadId: input.codexThreadId, pid: child.pid });
      }
      const executionKey = Symbol(input.executionId);
      let server: AppServerExecution | undefined;
      let serverFailure: string | undefined;
      const execution = { sessionId: input.sessionId, executionId: input.executionId, threadId: input.codexThreadId,
        steer: template ? undefined : async (text: string, expectedSandbox: CodexSandboxMode) => {
          if (!server || stopping || settled || stopReason) throw new SteerNotSentError("Turn is unavailable.");
          await server.steer(text, expectedSandbox);
        },
        stop: (): Promise<boolean> => requestStop("ERR_EMERGENCY_STOP") };
      const stdoutTail = new BoundedTextTail();
      const stderrTail = new BoundedTextTail();
      const stdoutTextDecoder = new StringDecoder("utf8");
      const stderrTextDecoder = new StringDecoder("utf8");
      const outputCollector = new CodexOutputCollector();
      let outputLimitExceeded = false;
      let stopReason: "ERR_CODEX_TIMEOUT" | "ERR_EMERGENCY_STOP" | null = null;
      let logicalComplete = false;
      let forcedCloseAfterLogicalComplete = false;
      let settled = false;
      let rootExited = false;
      let stopping: Promise<boolean> | null = null;
      let templateTimer: NodeJS.Timeout | null = null;
      let exitGraceTimer: NodeJS.Timeout | null = null;
      let livenessTimer: NodeJS.Timeout | null = null;
      let closeGraceTimer: NodeJS.Timeout | null = null;
      const tracker = child.pid && isWin
        ? new ProcessLivenessTracker(child.pid, isCodexRuntimeCommandLine, undefined, spawnStartedAt, spawnWallTime) : null;
      let checking = false;
      let checkAgain = false;
      let appServerTurnEnded = false;
      let interruptWait: Promise<boolean> | undefined;
      let interruptTimer: NodeJS.Timeout | undefined;
      let resolveInterrupt: ((stopped: boolean) => void) | undefined;
      let closeReceived = false;
      let closedCode: number | null = null;
      let processDisappeared = false;
      let lastLivenessState: string | null = null;
      const livenessWarning = new LivenessWarningGate();

      const clearLivenessTimer = (): void => {
        if (!livenessTimer) return;
        clearTimeout(livenessTimer);
        livenessTimer = null;
      };
      const clearCloseGrace = (): void => {
        if (!closeGraceTimer) return;
        clearTimeout(closeGraceTimer);
        closeGraceTimer = null;
      };
      const finalize = (code: number | null): void => {
        if (settled) return;
        settled = true;
        if (interruptTimer) clearTimeout(interruptTimer);
        resolveInterrupt?.(true);
        clearLivenessTimer();
        clearCloseGrace();
        if (exitGraceTimer) clearTimeout(exitGraceTimer);
        if (templateTimer) clearTimeout(templateTimer);
        input.signal?.removeEventListener("abort", onAbort);
        this.executions.delete(executionKey);
        if (stopReason) {
          resolve({
            ok: false,
            output: stopReason === "ERR_EMERGENCY_STOP" ? "Execution stopped." : "Codex execution timed out.",
            errorCode: stopReason,
            timedOut: stopReason === "ERR_CODEX_TIMEOUT",
          });
          return;
        }
        stdoutLines.end();
        stderrLines.end();
        stdoutTail.append(stdoutTextDecoder.end());
        stderrTail.append(stderrTextDecoder.end());
        if (outputLimitExceeded || outputCollector.overflowed) {
          resolve({ ok: false, output: "ERR_CODEX_OUTPUT_LIMIT: Codex output exceeded the safe capture limit; the complete result could not be retained.",
            errorCode: "ERR_CODEX_OUTPUT_LIMIT", threadId: outputCollector.parsed.threadId,
            workingDirectoryUsed: resolvedCwd });
          return;
        }
        if (!template && (serverFailure || !logicalComplete)) {
          resolve({ ok: false, errorCode: serverFailure === uncertainTurn ? "ERR_CODEX_RESULT_UNKNOWN" : "ERR_CODEX_AGENT_ERROR", output: serverFailure ?? "App-server exited without turn completion.",
            threadId: execution.threadId ?? undefined, workingDirectoryUsed: resolvedCwd }); return;
        }
        if (processDisappeared && !logicalComplete) {
          resolve({ ok: false, output: "Codex process exited without a completion notification.",
            errorCode: "ERR_CODEX_PROCESS_DISAPPEARED" });
          return;
        }
        const parsed = outputCollector.parsed;
        const fallback = !template ? "" : this.sanitizeOutput(
          [stdoutTail.text, stderrTail.text].filter(Boolean).join("\n").trim(),
        );
        if (!parsed.hasAgentMessage && fallback.length === 0) {
          resolve({
            ok: false,
            output: "No output from codex.",
            errorCode: "ERR_CODEX_EMPTY_OUTPUT",
          });
          return;
        }
        if (parsed.errors.length > 0 && !parsed.hasAgentMessage) {
          resolve({
            ok: false,
            output: parsed.errors.join("\n"),
            errorCode: "ERR_CODEX_AGENT_ERROR",
            threadId: parsed.threadId,
            workingDirectoryUsed: resolvedCwd,
            warnings: parsed.warnings,
          });
          return;
        }
        if (code !== null && code !== 0 && !parsed.hasAgentMessage) {
          resolve({
            ok: false,
            output: fallback,
            errorCode: "ERR_CODEX_EXEC_FAILED",
            threadId: parsed.threadId,
            workingDirectoryUsed: resolvedCwd,
            warnings: parsed.warnings,
          });
          return;
        }
        const mergedWarnings = parsed.errors.length > 0
          ? [...parsed.warnings, ...parsed.errors]
          : parsed.warnings;
        const output = this.selectUserOutput(
          parsed.agentMessages,
          fallback,
          parsed.hasAgentMessage,
        );
        const outputWithCode = code && code !== 0 && !forcedCloseAfterLogicalComplete
          ? `${output}\n\n[warning] codex exited with code ${code}, but a response was received.`
          : output;
        resolve({
          ok: true,
          output: outputWithCode,
          threadId: parsed.threadId,
          workingDirectoryUsed: resolvedCwd,
          warnings: mergedWarnings,
        });
      };
      const stopAndFinalize = (): Promise<boolean> => {
        if (stopping) return stopping;
        if (settled) return Promise.resolve(true);
        const notify = (type: "stop_requested" | "stop_confirmed" | "stop_failed", errors?: string[]): void => {
          this.onDiagnostic?.({ type, sessionId: input.sessionId, executionId: input.executionId,
            codexThreadId: input.codexThreadId, pid: child.pid, errors });
          if (input.onLifecycle) {
            void Promise.resolve(input.onLifecycle({ type, pid: child.pid, errors })).catch(() => {});
          }
        };
        notify("stop_requested");
        stopping = (async () => {
          try {
            let result: { stopped: boolean; errors: string[] };
            if (tracker) {
              result = await stopWindowsProcessTree({ observe: notBefore => tracker.check(
                () => rootExited, execution.threadId, () => closeReceived,
                { includeDescendants: true, notBefore, forTermination: true },
              ) });
            } else if (child.pid) {
              child.kill("SIGKILL");
              for (let i = 0; i < 20 && this.isProcessAlive(child.pid); i += 1) {
                await new Promise(resolve => setTimeout(resolve, 100));
              }
              result = { stopped: !this.isProcessAlive(child.pid), errors: [] };
            } else {
              result = { stopped: true, errors: [] };
            }
            if (!result.stopped && !template && !child.stdin.writableEnded) child.stdin.end();
            if (!result.stopped || (!template && child.pid && !rootExited)) {
              notify("stop_failed", result.errors);
              return false;
            }
            notify("stop_confirmed", result.errors);
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin?.destroy();
            finalize(child.exitCode);
            return true;
          } catch (error) {
            notify("stop_failed", [error instanceof Error ? error.message : String(error)]);
            return false;
          } finally {
            stopping = null;
            if (!settled) scheduleCheck(5000);
          }
        })();
        return stopping;
      };
      const requestStop = (reason: "ERR_EMERGENCY_STOP" | "ERR_CODEX_TIMEOUT"): Promise<boolean> => {
        if (settled) return Promise.resolve(true);
        if (interruptWait) return interruptWait;
        if (reason === "ERR_EMERGENCY_STOP" || !stopReason) stopReason = reason;
        if (templateTimer) clearTimeout(templateTimer);
        clearCloseGrace();
        if (!server?.cancel() || rootExited || stopping) return stopAndFinalize();
        interruptWait = new Promise<boolean>(resolve => {
          resolveInterrupt = resolve;
          interruptTimer = setTimeout(() => {
            void stopAndFinalize().then(resolve);
          }, Math.max(1000, Math.min(5000, this.closeGraceMs)));
        });
        return interruptWait;
      };
      const onAbort = (): void => { void requestStop("ERR_EMERGENCY_STOP"); };
      this.executions.set(executionKey, execution);
      input.signal?.addEventListener("abort", onAbort, { once: true });
      const scheduleCheck = (delayMs = this.livenessCheckIntervalMs): void => {
        clearLivenessTimer();
        if (!settled) {
          livenessTimer = setTimeout(() => { void checkLiveness(); }, delayMs);
        }
      };
      const checkLiveness = async (): Promise<void> => {
        if (settled) return;
        if (stopping) { scheduleCheck(5000); return; }
        if (checking) { checkAgain = true; return; }
        checking = true;
        let retrySoon = false;
        try {
          const status = tracker
            ? await tracker.check(() => rootExited, execution.threadId, () => closeReceived,
              { includeDescendants: true, forTermination: Boolean(stopReason) })
            : { state: child.pid && this.isProcessAlive(child.pid) ? "alive" as const
              : rootExited ? "dead" as const : "unknown" as const, errors: [] };
          if (settled || stopping) return;
          const warning = livenessWarning.observe(status.state);
          retrySoon = warning.retrySoon;
          if (status.state !== lastLivenessState) {
            this.onDiagnostic?.({ type: `liveness_${status.state}`, sessionId: input.sessionId,
              executionId: input.executionId, codexThreadId: execution.threadId,
              pid: child.pid, errors: status.errors });
            lastLivenessState = status.state;
          }
          if (status.state === "unknown") {
            if (warning.notify) {
              if (input.onLifecycle) {
                void Promise.resolve(input.onLifecycle({ type: "liveness_unknown", pid: child.pid,
                  errors: status.errors })).catch(() => {});
              }
            }
          } else if (status.state === "dead" && (template || rootExited || !child.pid)) {
            // No kill: the independently observed execution is already gone.
            processDisappeared = !closeReceived;
            child.stdout.destroy(); child.stderr.destroy(); child.stdin?.destroy();
            finalize(closeReceived ? closedCode : child.exitCode);
          }
        } finally {
          checking = false;
          const delayMs = checkAgain ? 1000 : retrySoon ? 5000 : this.livenessCheckIntervalMs;
          checkAgain = false;
          scheduleCheck(delayMs);
        }
      };
      // Observe process identity early, before a short-lived wrapper can disappear.
      void checkLiveness();
      const startLogicalCompletionGrace = (
        source: "turn.completed" | "task_complete",
      ): void => {
        if (logicalComplete) return;
        logicalComplete = true;
        if (input.onLifecycle) {
          void Promise.resolve(
            input.onLifecycle({ type: "logical_complete", source, graceMs: this.closeGraceMs }),
          ).catch(() => {});
        }
        if (template && this.closeGraceMs <= 0) return;
        closeGraceTimer = setTimeout(() => {
          forcedCloseAfterLogicalComplete = true;
          if (input.onLifecycle) {
            void Promise.resolve(
              input.onLifecycle({ type: "close_grace_expired", source, graceMs: this.closeGraceMs }),
            ).catch(() => {});
          }
          void stopAndFinalize();
        }, this.closeGraceMs);
      };

      const markOutputLimit = (): void => {
        if (outputLimitExceeded) return;
        outputLimitExceeded = true;
        this.onDiagnostic?.({ type: "output_limit_exceeded", sessionId: input.sessionId,
          executionId: input.executionId, codexThreadId: execution.threadId, pid: child.pid,
          errors: ["ERR_CODEX_OUTPUT_LIMIT"] });
      };
      const stdoutLines = new BoundedLineDecoder((line) => {
          outputCollector.consume(line);
          if (outputCollector.overflowed) markOutputLimit();
          if (child.pid && line.includes('"thread.started"')) {
            try {
              const event = JSON.parse(line) as { type?: string; thread_id?: string };
              if (event.type === "thread.started" && typeof event.thread_id === "string") {
                execution.threadId = event.thread_id;
              }
            } catch { /* handled as a non-JSON line below */ }
          }
          if (!outputLimitExceeded) this.handleStdoutJsonlLine(line, input.onEvent, input.onAgentMessage);
          const logicalCompletionSource = detectLogicalCompletionFromJsonlLine(line);
          if (logicalCompletionSource) {
            if (settled) logicalComplete = true;
            else startLogicalCompletionGrace(logicalCompletionSource);
          }
      }, markOutputLimit);
      const stderrLines = new BoundedLineDecoder((line) => {
          const text = line.trim();
          if (!text) return;
          if (input.onStdErrLine) {
            void Promise.resolve(input.onStdErrLine(text)).catch(() => {});
          }
      }, markOutputLimit);
      if (template) child.stdout.on("data", (buf: Buffer) => {
        stdoutTail.append(stdoutTextDecoder.write(buf));
        stdoutLines.write(buf);
      });
      child.stderr.on("data", (buf: Buffer) => {
        stderrTail.append(stderrTextDecoder.write(buf));
        stderrLines.write(buf);
      });
      const onProcessError = (err: Error): void => {
        if (settled) return;
        if (child.pid) {
          this.onDiagnostic?.({ type: "process_error", sessionId: input.sessionId,
            executionId: input.executionId, codexThreadId: execution.threadId,
            pid: child.pid, errors: [err.message] });
          scheduleCheck(1000);
          return;
        }
        settled = true;
        clearLivenessTimer();
        clearCloseGrace();
        if (exitGraceTimer) clearTimeout(exitGraceTimer);
        if (templateTimer) clearTimeout(templateTimer);
        input.signal?.removeEventListener("abort", onAbort);
        this.executions.delete(executionKey);
        resolve({
          ok: false,
          output: err.message,
          errorCode: stopReason ?? "ERR_CODEX_EXEC_FAILED",
          timedOut: stopReason === "ERR_CODEX_TIMEOUT",
        });
      };
      child.on("error", onProcessError);
      child.stdin?.on("error", onProcessError);
      child.stdout.on("error", onProcessError);
      child.stderr.on("error", onProcessError);
      child.on("close", (code, signal) => {
        if (input.onClose) {
          void Promise.resolve(input.onClose({ code, signal })).catch(() => {});
        }
        closeReceived = true;
        closedCode = code;
        // A confirmed native app-server turn and clean close need no helper scan.
        if (!template && appServerTurnEnded && code === 0 && !signal) finalize(code);
        else if (!isWin && !stopReason) finalize(code);
        else void checkLiveness();
      });
      child.on("exit", (code) => {
        rootExited = true;
        this.onDiagnostic?.({ type: "process_exit", sessionId: input.sessionId, executionId: input.executionId,
          codexThreadId: input.codexThreadId, pid: child.pid, code });
        if (input.onLifecycle) {
          void Promise.resolve(input.onLifecycle({ type: "process_exit", pid: child.pid, code })).catch(() => {});
        }
        if (settled || stopping) return;
        // A wrapper exit is not permission to kill a still-running native Codex.
        exitGraceTimer = setTimeout(() => { void checkLiveness(); }, 1000);
      });
      if (this.mode === "template" && this.templateTimeoutMs > 0) {
        templateTimer = setTimeout(() => { void requestStop("ERR_CODEX_TIMEOUT"); }, this.templateTimeoutMs);
      }
      if (input.signal?.aborted) onAbort();
      if (child.stdin && !input.signal?.aborted) {
        if (template) child.stdin.end();
        else {
          server = new AppServerExecution(child, input, resolvedCwd, id => { execution.threadId = id; }, event => {
            const line = JSON.stringify(event);
            outputCollector.consume(line);
            if (outputCollector.overflowed) { markOutputLimit(); return; }
            this.handleStdoutJsonlLine(line, input.onEvent, input.onAgentMessage);
          }, (failure, terminal) => {
            serverFailure = failure;
            appServerTurnEnded = terminal === true;
            if (!appServerTurnEnded) {
              void stopAndFinalize().then(stopped => resolveInterrupt?.(stopped));
              return;
            }
            if (!stopReason) startLogicalCompletionGrace("turn.completed");
            child.stdin.end();
          });
          void server.start();
        }
      }
    }).catch((error: Error) => ({ ok: false, output: error.message, errorCode: "ERR_CODEX_EXEC_FAILED" }));
  }

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EPERM") return true;
      return false;
    }
  }

  private handleStdoutJsonlLine(
    line: string,
    onEvent?: (event: CodexStreamEvent) => void | Promise<void>,
    onAgentMessage?: (message: { itemId: string; text: string }) => void | Promise<void>,
  ): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!obj || typeof obj !== "object") return;
    const eventType = typeof obj.type === "string" ? obj.type : "unknown";
    let threadId: string | undefined;
    if (typeof obj.thread_id === "string") {
      threadId = obj.thread_id;
    }
    let itemType: string | undefined;
    let itemId: string | undefined;
    let itemText: string | undefined;
    if (obj.item && typeof obj.item === "object") {
      const item = obj.item as Record<string, unknown>;
      if (typeof item.type === "string") itemType = item.type;
      if (typeof item.id === "string") itemId = item.id;
      if (typeof item.text === "string") itemText = item.text;
    }
    if (onEvent) {
      void Promise.resolve(
        onEvent({
          type: eventType,
          threadId,
          itemType,
          itemId,
          itemText,
          raw: obj,
        }),
      ).catch(() => {});
    }
    const eventMsgAgent = extractEventMsgAgentMessage(obj);
    if (onAgentMessage && eventMsgAgent) {
      void Promise.resolve(onAgentMessage(eventMsgAgent)).catch(() => {});
      return;
    }
    if (onAgentMessage && eventType === "item.completed" && itemType === "agent_message" && itemId && itemText) {
      void Promise.resolve(onAgentMessage({ itemId, text: itemText })).catch(() => {});
    }
  }

  private sanitizeOutput(text: string): string {
    const lines = text.split(/\r?\n/);
    const cleaned = lines.filter((line) => !isKnownCodexWarning(line.trim()));
    return cleaned.join("\n").trim();
  }

  private selectUserOutput(
    agentMessages: string[],
    fallback: string,
    hasAgentMessage = agentMessages.length > 0,
  ): string {
    return selectCodexUserOutput({ agentMessages, hasAgentMessage, fallback });
  }

  private escapeForShell(text: string): string {
    // 最低限の安全策としてダブルクォートで囲み、内部のダブルクォートをエスケープする。
    return `"${text.replaceAll(`"`, `\\"`)}"`;
  }

  private buildPromptWithSystem(userPrompt: string): string {
    return `${DISCORD_AGENT_SYSTEM_PROMPT}\n\n---\n\n${userPrompt}`;
  }
}
