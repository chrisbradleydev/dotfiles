import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, RegisteredCommand } from "@earendil-works/pi-coding-agent";
import exitCommandExtension from "../index.ts";

describe("exit-command extension", () => {
  test("registers /exit and calls ctx.shutdown()", async () => {
    const commands = new Map<string, Omit<RegisteredCommand, "name">>();
    const pi = {
      registerCommand(name: string, options: Omit<RegisteredCommand, "name">) {
        commands.set(name, options);
      },
    } as unknown as ExtensionAPI;

    exitCommandExtension(pi);

    const exitCommand = commands.get("exit");
    expect(exitCommand).toBeDefined();
    expect(exitCommand?.description).toBe("Quit pi");

    let shutdownCalls = 0;
    await exitCommand?.handler("", {
      shutdown() {
        shutdownCalls += 1;
      },
    } as never);

    expect(shutdownCalls).toBe(1);
  });
});
