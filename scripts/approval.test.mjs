import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import approvals from "../resources/approval-extension.ts";

describe.runIf(process.platform === "linux")("Approve for me", () => {
  let cwd, handlers, confirm;
  const call = (toolName, input, options = {}) =>
    handlers.tool_call({ toolName, input }, { cwd, hasUI: true, ui: { confirm }, ...options });

  beforeEach(() => {
    vi.stubEnv("PIGNA_SANDBOX", "protected");
    cwd = mkdtempSync(join(tmpdir(), "pi-approval-"));
    handlers = {};
    confirm = vi.fn(async () => false);
    approvals({ on: (event, handler) => { handlers[event] = handler; }, getAllTools: () => [] });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  });

  it("allows routine project work and web search without prompting", async () => {
    const bash = { command: "git status --short && ls" };
    await call("bash", bash);
    expect(bash.command).toContain("--ro-bind");
    await call("write", { path: "note.txt", content: "new" });
    await call("web_search", { query: "news" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(["rm -rf /*", "ls && rm -r folder", "find . -delete", "git reset --hard", "python3 cleanup.py", "echo hi > file"])(
    "checks %s before execution and grants approval just once", async command => {
      confirm.mockResolvedValueOnce(true);
      expect(await call("bash", { command })).toBeUndefined();
      expect(await call("bash", { command })).toMatchObject({ block: true });
      expect(confirm).toHaveBeenCalledTimes(2);
    },
  );

  it("guards overwrites, symlinks, credentials, and external writes", async () => {
    writeFileSync(join(cwd, "old.txt"), "keep");
    symlinkSync("..", join(cwd, "link"));
    for (const path of ["old.txt", "link/new", ".env", "../outside", "AGENTS.md"]) {
      expect(await call("write", { path, content: "new" })).toMatchObject({ block: true });
    }
    expect(await call("edit", { path: "old.txt", edits: [{ oldText: "keep", newText: "" }] })).toMatchObject({ block: true });
    expect(await call("read", { path: "~/.ssh/id_ed25519" })).toMatchObject({ block: true });
  });

  it("fails closed on unknown tools and unattended launches", async () => {
    expect(await call("mcp__files__remove", {})).toMatchObject({ block: true });
    expect(await call("subagent_spawn", {}, { hasUI: false })).toMatchObject({ block: true });
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
