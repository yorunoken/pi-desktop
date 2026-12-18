import { createBashToolDefinition, createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const helper = join(dirname(fileURLToPath(import.meta.url)), "project-sandbox.py");

export default function (pi: ExtensionAPI) {
  const mode = process.env.PIGNA_SANDBOX;
  if (mode !== "strict") throw new Error("Missing sandbox mode");
  const cwd = process.cwd();
  let state: string | undefined;
  let queue = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task);
    queue = next.then(() => {}, () => {});
    return next;
  }

  async function worker(action: string, args: string[], input = "", signal?: AbortSignal, timeout = 60, onData?: (data: Buffer) => void) {
    if (!state) throw new Error("Private workspace unavailable");
    const child = spawn("/usr/bin/python3", ["-I", helper, action, state, ...args], { cwd, signal });
    const output: Buffer[] = [];
    let bytes = 0;
    let exceeded = false;
    const timer = setTimeout(() => { exceeded = true; child.kill("SIGKILL"); }, timeout * 1000);
    const collect = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 12 * 1024 * 1024) {
        exceeded = true;
        child.kill("SIGKILL");
      } else if (onData) onData(chunk);
      else output.push(chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
      });
      if (exceeded) throw new Error("Sandbox time or output limit reached");
      const data = Buffer.concat(output);
      if (code !== 0 && !onData) throw new Error(data.toString().trim().split("\n").at(-1) || "Sandbox operation failed");
      return { data, exitCode: code };
    } finally {
      clearTimeout(timer);
    }
  }

  async function discard() {
    if (state) await rm(state, { recursive: true, force: true });
    state = undefined;
  }

  async function start() {
    if (state) return;
    state = await mkdtemp("/tmp/pi-desktop-");
    try {
      await worker("snapshot", []);
    } catch (error) {
      await discard();
      throw error;
    }
  }

  function file(...args: string[]) {
    return serial(async () => {
      await start();
      const [action, path, input] = args;
      const script = {
        read: 'test -f "$1" && head -c 8388609 -- "$1"',
        access: 'test -f "$1" && test -r "$1"',
        write: 'cat > "$1"',
        mkdir: 'mkdir -p -- "$1"',
      }[action]!;
      const { data } = await worker("run", ["/bin/bash", "-ec", script, "file", path], input);
      if (data.length > 8388608) throw new Error("File exceeds 8 MiB");
      return data;
    });
  }
  const operations = {
    access: async (path: string) => { await file("access", path); },
    readFile: (path: string) => file("read", path),
    writeFile: async (path: string, text: string) => { await file("write", path, text); },
    mkdir: async (path: string) => { await file("mkdir", path); },
  };
  const bash = createBashToolDefinition(cwd, { operations: {
    exec(command, _cwd, { signal, timeout, onData }) {
      return serial(async () => {
        await start();
        return worker("run", ["/bin/bash", "--noprofile", "--norc", "-c", command], "", signal, Math.min(timeout || 120, 600), onData);
      });
    },
  } });
  // Distinct names keep the allowlist closed even if this extension fails to load.
  for (const tool of [createReadToolDefinition(cwd, { operations }), createWriteToolDefinition(cwd, { operations }), createEditToolDefinition(cwd, { operations }), bash]) {
    pi.registerTool({ ...tool, name: "project_" + tool.name, executionMode: "sequential" });
  }
  pi.on("user_bash", () => ({ result: { output: "Direct shell access is disabled.", exitCode: 1, cancelled: false, truncated: false } }));
  pi.on("before_agent_start", (event) => ({
    systemPrompt: event.systemPrompt + "\nYour project tools run in a private Linux copy. Use project_bash for shell commands. No network, desktop, git metadata or outside files. Changes are reviewed locally after the run. Report edits as pending until applied.",
  }));
  pi.on("agent_settled", async (event, ctx) => {
    await serial(async () => {
      if (!state) return;
      try {
        if (event.aborted) {
          ctx.ui.notify("Interrupted. Discarded the private project copy.", "info");
          return;
        }
        if (await realpath(ctx.cwd) !== cwd) throw new Error("Workspace changed");
        const result = await worker("finish", [], "", undefined, 620);
        const message = result.data.toString().trim();
        if (message) ctx.ui.notify(message, "info");
      } catch (error) {
        ctx.ui.notify("Sandbox review failed: " + String(error), "error");
      } finally {
        await discard();
      }
    });
  });
  pi.on("session_shutdown", () => serial(discard));
}
