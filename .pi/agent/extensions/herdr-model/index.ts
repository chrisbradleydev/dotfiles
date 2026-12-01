import net from "node:net";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SOURCE = "custom:pi-model";

interface HerdrConfig {
  socketEndpoint: string;
  paneId: string;
}

export function getHerdrConfig(env: NodeJS.ProcessEnv = process.env): HerdrConfig | null {
  const socketPath = env.HERDR_SOCKET_PATH;
  const paneId = env.HERDR_PANE_ID;
  if (env.HERDR_ENV !== "1" || !socketPath || !paneId) {
    return null;
  }

  const socketEndpoint =
    process.platform === "win32" ? `\\\\.\\pipe\\${socketPath}` : socketPath;

  return { socketEndpoint, paneId };
}

function sendRequestAttempt(
  socketEndpoint: string,
  request: unknown,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (delivered: boolean) => {
      if (done) return;
      done = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      socket.destroy();
      resolve(delivered);
    };

    const socket = net.createConnection(socketEndpoint);
    socket.on("error", () => finish(false));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", () => finish(true));
    socket.on("end", () => finish(false));
    timeout = setTimeout(() => finish(false), timeoutMs);
    timeout.unref?.();
  });
}

async function sendRequest(socketEndpoint: string, request: unknown): Promise<void> {
  if (await sendRequestAttempt(socketEndpoint, request, 500)) {
    return;
  }
  await sendRequestAttempt(socketEndpoint, request, 1500);
}

export function reportModel(
  config: HerdrConfig,
  modelId: string | undefined,
): Promise<void> {
  return sendRequest(config.socketEndpoint, {
    id: `${SOURCE}:model:${Date.now()}:${Math.random().toString(36).slice(2)}`,
    method: "pane.report_metadata",
    params: {
      pane_id: config.paneId,
      source: SOURCE,
      agent: "pi",
      applies_to_source: "herdr:pi",
      tokens: {
        model: modelId ?? null,
      },
    },
  });
}

export default function herdrModelExtension(pi: ExtensionAPI): void {
  const config = getHerdrConfig();
  if (!config) {
    return;
  }

  let rootSession = false;

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    rootSession = true;
    await reportModel(config, ctx.model?.id);
  });

  pi.on("model_select", async (_event, ctx) => {
    if (!rootSession) {
      return;
    }
    await reportModel(config, ctx.model?.id);
  });
}
