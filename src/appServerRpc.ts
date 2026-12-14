import type { ChildProcessWithoutNullStreams } from "node:child_process";

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024 * 1024;
const REDACTED_IMAGE = "[image data redacted]";
const MAX_PENDING = 256;
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class AppServerRpc {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private frame: Buffer | undefined;
  private frameBytes = 0;
  private image: { length: number; padding: number; complete: boolean } | undefined;
  private queue: Buffer[] = [];
  private queuedBytes = 0;
  private blocked = false;
  private fault: Error | undefined;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onMessage: (msg: Record<string, unknown>) => void,
    private readonly onFault: (error: Error) => void,
  ) {
    child.stdout.on("data", (chunk: Buffer | string) => this.receive(Buffer.from(chunk)));
    child.stdout.on("end", () => this.disconnect(new Error("RPC stdout ended")));
    child.stdout.on("error", (error) => this.disconnect(error));
    child.stdin.on("error", (error) => this.disconnect(error));
    child.stdin.on("close", () => this.disconnect(new Error("RPC stdin closed")));
    child.stdin.on("drain", () => { this.blocked = false; this.flush(); });
    child.on("error", (error) => this.disconnect(error));
    child.on("exit", () => this.disconnect(new Error("RPC process exited")));
    child.on("close", () => this.disconnect(new Error("RPC process closed")));
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.fault) return Promise.reject(this.fault);
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new Error("RPC pending request limit exceeded"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.disconnect(new Error(`RPC request timed out: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (error) {
        this.disconnect(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.send({ method, params });
  }

  respond(id: number | string, result: unknown): void {
    this.send({ id, result });
  }

  reject(id: number | string, message: string): void {
    this.send({ id, error: { code: -32603, message } });
  }

  private send(message: Record<string, unknown>): void {
    if (this.fault) throw this.fault;
    let frame: Buffer;
    try {
      frame = Buffer.from(`${JSON.stringify(message)}\n`, "utf8");
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
    if (frame.length - 1 > MAX_FRAME_BYTES || this.queuedBytes + frame.length > MAX_QUEUED_BYTES) {
      const error = new Error("RPC outbound buffer limit exceeded");
      this.disconnect(error);
      throw error;
    }
    this.queue.push(frame);
    this.queuedBytes += frame.length;
    this.flush();
    if (this.fault) throw this.fault;
  }

  private flush(): void {
    if (this.fault || this.blocked) return;
    while (!this.blocked && this.queue.length) {
      const frame = this.queue.shift()!;
      this.queuedBytes -= frame.length;
      try {
        this.blocked = !this.child.stdin.write(frame);
      } catch (error) {
        this.disconnect(error instanceof Error ? error : new Error(String(error)));
      }
      if (this.fault) return;
    }
  }

  private receive(chunk: Buffer): void {
    if (this.fault) return;
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      try {
        this.appendFrame(part);
      } catch (error) {
        this.disconnect(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (end < 0) return;
      const frame = this.frame?.subarray(0, this.frameBytes) ?? Buffer.alloc(0);
      this.frame = undefined;
      this.frameBytes = 0;
      const image = this.image;
      this.image = undefined;
      try {
        if (image && !image.complete) throw new Error("Incomplete RPC image result");
        const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame));
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid RPC message");
        const message = value as Record<string, unknown>;
        if (image) {
          const params = message.params;
          const item = params && typeof params === "object" && "item" in params ? params.item : undefined;
          if ("id" in message || (message.method !== "item/started" && message.method !== "item/completed") ||
              !item || typeof item !== "object" || !("type" in item) || item.type !== "imageGeneration" ||
              !("result" in item) || item.result !== REDACTED_IMAGE) {
            throw new Error("Oversized RPC frame is not an image generation notification");
          }
        }
        if (typeof message.id === "number" && !("method" in message) && this.pending.has(message.id)) {
          const pending = this.pending.get(message.id)!;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if ("error" in message) {
            const details = message.error;
            const text = details && typeof details === "object" && "message" in details ? String(details.message) : "RPC request failed";
            pending.reject(new Error(text));
          } else if ("result" in message) pending.resolve(message.result);
          else pending.reject(new Error("Invalid RPC response"));
        } else this.onMessage(message);
      } catch (error) {
        this.disconnect(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (this.fault) return;
      start = end + 1;
    }
  }

  private appendFrame(part: Buffer): void {
    let offset = 0;
    while (offset < part.length) {
      if (this.image && !this.image.complete) {
        const quote = part.indexOf(34, offset);
        const end = quote < 0 ? part.length : quote;
        const data = part.subarray(offset, end).toString("latin1");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || (this.image.padding && /[^=]/.test(data))) {
          throw new Error("Invalid base64 RPC image result");
        }
        this.image.padding += (data.match(/=/g) ?? []).length;
        this.image.length += data.length;
        if (this.image.padding > 2 || this.image.length > MAX_IMAGE_BYTES) throw new Error("RPC image result limit exceeded");
        if (quote < 0) return;
        if (this.image.length % 4 !== 0) throw new Error("Invalid base64 RPC image result");
        this.image.complete = true;
        offset = quote + 1;
        continue;
      }
      const available = MAX_FRAME_BYTES - this.frameBytes;
      const length = Math.min(available, part.length - offset);
      if (length) {
        const required = this.frameBytes + length;
        if (!this.frame || this.frame.length < required) {
          let capacity = this.frame?.length ?? 256;
          while (capacity < required) capacity = Math.min(capacity * 2, MAX_FRAME_BYTES);
          const next = Buffer.allocUnsafe(capacity);
          this.frame?.copy(next, 0, 0, this.frameBytes);
          this.frame = next;
        }
        part.copy(this.frame, this.frameBytes, offset, offset + length);
        this.frameBytes += length;
        offset += length;
      }
      if (offset === part.length) return;
      if (this.image) throw new Error("RPC inbound frame limit exceeded");
      const text = this.frame!.subarray(0, this.frameBytes).toString("latin1");
      const pattern = /"result"\s*:\s*"/g;
      let begin = -1;
      while (pattern.exec(text)) {
        if (/^[A-Za-z0-9+/]*={0,2}$/.test(text.slice(pattern.lastIndex))) begin = pattern.lastIndex;
      }
      if (begin < 0) throw new Error("RPC inbound frame limit exceeded");
      const initial = text.slice(begin);
      const marker = Buffer.from(`${REDACTED_IMAGE}"`, "utf8");
      marker.copy(this.frame!, begin);
      this.frameBytes = begin + marker.length;
      this.image = { length: initial.length, padding: (initial.match(/=/g) ?? []).length, complete: false };
      if (this.frameBytes > MAX_FRAME_BYTES) throw new Error("RPC inbound frame limit exceeded");
    }
  }

  private disconnect(error: Error): void {
    if (this.fault) return;
    this.fault = error;
    this.frame = undefined;
    this.image = undefined;
    this.queue = [];
    this.frameBytes = 0;
    this.queuedBytes = 0;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.onFault(error);
  }
}
