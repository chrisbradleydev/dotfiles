import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import herdrModelExtension from "../index.ts";

interface RecordedRequest {
  id: string;
  method: string;
  params: {
    pane_id: string;
    source: string;
    agent: string;
    applies_to_source: string;
    tokens: { model: string | null };
  };
}

type EventHandler = (event: unknown, ctx: unknown) => Promise<void> | void;

function createMockPi() {
  const handlers = new Map<string, EventHandler[]>();
  const pi = {
    on(event: string, handler: EventHandler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
  } as unknown as ExtensionAPI;

  async function emit(event: string, payload: unknown, ctx: unknown) {
    for (const handler of handlers.get(event) ?? []) {
      await handler(payload, ctx);
    }
  }

  return { pi, emit };
}

function startMockHerdrServer(socketPath: string): Promise<{
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as RecordedRequest;
        requests.push(parsed);
        socket.write(`${JSON.stringify({ id: parsed.id, result: { ok: true } })}\n`);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      resolve({
        requests,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}

describe("herdr-model extension", () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempDir: string;
  let socketPath: string;
  let server: Awaited<ReturnType<typeof startMockHerdrServer>>;

  beforeEach(async () => {
    for (const key of ["HERDR_ENV", "HERDR_SOCKET_PATH", "HERDR_PANE_ID"]) {
      savedEnv[key] = process.env[key];
    }
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-model-test-"));
    socketPath = path.join(tempDir, "herdr.sock");
    server = await startMockHerdrServer(socketPath);

    process.env.HERDR_ENV = "1";
    process.env.HERDR_SOCKET_PATH = socketPath;
    process.env.HERDR_PANE_ID = "w1:p99";
  });

  afterEach(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  test("reports initial model on session_start and updated model on model_select", async () => {
    const { pi, emit } = createMockPi();
    herdrModelExtension(pi);

    await emit("session_start", {}, { mode: "tui", model: { id: "claude-sonnet-4-5" } });
    await emit("model_select", {}, { mode: "tui", model: { id: "gemini-4-neon" } });

    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]?.method).toBe("pane.report_metadata");
    expect(server.requests[0]?.params).toEqual({
      pane_id: "w1:p99",
      source: "custom:pi-model",
      agent: "pi",
      applies_to_source: "herdr:pi",
      tokens: { model: "claude-sonnet-4-5" },
    });
    expect(server.requests[1]?.params.tokens).toEqual({ model: "gemini-4-neon" });
  });

  test("clears model token when model becomes undefined", async () => {
    const { pi, emit } = createMockPi();
    herdrModelExtension(pi);

    await emit("session_start", {}, { mode: "tui", model: { id: "gemini-4-neon" } });
    await emit("model_select", {}, { mode: "tui", model: undefined });

    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.params.tokens).toEqual({ model: null });
  });

  test("ignores non-tui sessions", async () => {
    const { pi, emit } = createMockPi();
    herdrModelExtension(pi);

    await emit("session_start", {}, { mode: "rpc", model: { id: "gemini-4-neon" } });
    await emit("model_select", {}, { mode: "rpc", model: { id: "claude-sonnet-4-5" } });

    expect(server.requests).toHaveLength(0);
  });

  test("does nothing when HERDR_ENV is not enabled", async () => {
    process.env.HERDR_ENV = "0";
    const { pi, emit } = createMockPi();
    herdrModelExtension(pi);

    await emit("session_start", {}, { mode: "tui", model: { id: "gemini-4-neon" } });
    await emit("model_select", {}, { mode: "tui", model: { id: "claude-sonnet-4-5" } });

    expect(server.requests).toHaveLength(0);
  });
});
