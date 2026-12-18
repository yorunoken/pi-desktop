import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const routine = new Set([
  "codemode", "tool_search", "ask_user", "get_todo", "update_todo", "get_goal", "get_background_activity", "process_list",
  "web_enable", "web_search", "web_fetch", "fetch_content", "get_search_content", "source_check",
  "memory_search", "session_search", "threads_list", "thread_read", "kanban_list",
  "calendar_info", "calendar_list", "calendar_availability", "agents_catalog",
  "subagent_list", "subagent_output", "subagent_result", "bg_task_list", "bg_task_status", "bg_task_log", "wait_for_operations",
  "browser_snapshot", "browser_console", "browser_wait_for", "browser_hover", "browser_scroll", "browser_viewport", "browser_emulate",
  "computer_list_apps", "computer_get_app_state", "list_mcp_resources", "list_mcp_resource_templates",
]);
const sensitive = /(?:^|[/\s])(?:\.env[^/\s]*|\.ssh|\.gnupg|\.aws|\.kube|\.netrc|\.npmrc|\.git-credentials|id_rsa|id_ed25519|auth\.json|credentials(?:\.json)?|secrets\.json)(?=$|[/\s])|\.(?:key|pem|p12|pfx|kdbx)\b/i;
const controls = /(?:^|\/)(?:\.git|\.pi|\.agents|\.codex|\.config|\.local|\.github|\.vscode|\.bashrc|\.zshrc|\.profile|\.gitconfig|AGENTS\.md|CLAUDE\.md|package\.json|Makefile|scripts|hooks)(?:\/|$)/i;

function fileRisk(name: string, input: Record<string, unknown>, cwd: string) {
  let path = String(input.path ?? ".").replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  if (path.startsWith("file://")) path = fileURLToPath(path);
  if (/^~(?:\/|$)/.test(path)) path = join(homedir(), path.slice(1));
  const target = resolve(cwd, path);
  const local = relative(cwd, target);
  const writing = name === "write" || name === "edit";
  if (sensitive.test(target) || /^\/(?:proc|dev|sys)(?:\/|$)/.test(target)) return "Access to potentially sensitive data";
  if (writing && (/^\.\.(?:\/|$)/.test(local) || cwd === "/" || cwd === homedir())) return "Write outside the project";
  if (writing && controls.test(local)) return "Change to project instructions or configuration";
  let current = "/";
  let info;
  for (const part of target.split("/").filter(Boolean)) {
    current = join(current, part);
    info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) break;
    if (info.isSymbolicLink()) return "File access through a symbolic link";
  }
  if (!writing || !info) return;
  if (!info.isFile() || info.nlink > 1) return "Change to a linked or special file";
  if (name === "write") return "Overwrite an existing file";
  const edits = input.edits as { oldText: string; newText: string }[];
  const replaced = edits.reduce((n, e) => n + Buffer.byteLength(e.oldText), 0);
  if (replaced > 4096 || (replaced >= info.size / 2 && edits.reduce((n, e) => n + Buffer.byteLength(e.newText.trim()), 0) < replaced / 2)) return "Large edit or removal";
}

// An inspection command can still execute code via flags, aliases or a project Git config.
// Run it against the real project, mounted read-only, with no inherited tokens or host sockets.
function inspection(command: string, cwd: string): string | undefined {
  if (cwd === "/" || cwd === homedir() || sensitive.test(command.replace(/['"]/g, "")) || /[<>$`\\]|-(?:delete|exec|execdir|ok|okdir)\b/.test(command.replace(/2>\/dev\/null/g, ""))) return;
  if (/(^|[^&])&([^&]|$)|\b(?:rm|rmdir|unlink|shred|truncate|rmtree|sudo)\b/.test(command)) return;
  const parts = command.split(/&&|\|\||[;|\n]/).map(s => s.trim()).filter(Boolean);
  if (!parts.length || !parts.every(s => /^(?:pwd|ls|cat|head|tail|wc|sort|uniq|cut|tr|file|stat|du|df|tree|which|dirname|basename|realpath|readlink|echo|printf|grep|rg|fd|find|git\s+(?:status|log|diff|show|ls-files|rev-parse|blame|shortlog|describe)|sed\s+-n)(?:\s|$)/.test(s))) return;
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  return [
    "/usr/bin/bwrap --unshare-all --unshare-user --disable-userns --die-with-parent --new-session --cap-drop ALL",
    "--clearenv --setenv PATH /usr/bin --setenv HOME /tmp/home --setenv LANG C.UTF-8 --setenv GIT_OPTIONAL_LOCKS 0",
    "--ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64",
    "--proc /proc --dev /dev --tmpfs /tmp --dir /tmp/home",
    `--ro-bind ${quote(cwd)} ${quote(cwd)} --chdir ${quote(cwd)} -- /bin/bash --noprofile --norc -c ${quote(command)}`,
  ].join(" ");
}

export default function (pi: ExtensionAPI) {
  // Pi persists the tools removed by an offline turn, including extensions it previously knew.
  function restoreTools(_: unknown, ctx: ExtensionContext) {
    const entries = ctx.sessionManager.getBranch();
    const removed = new Set<string>();
    for (const entry of entries) {
      if (entry.type !== "message" || entry.message.role !== "system") continue;
      const added = entry.message.toolsAdded ?? [];
      if (added.some(t => t.name === "project_bash")) {
        for (const t of entry.message.toolsRemoved ?? []) removed.add(t.name);
      }
      for (const t of added) removed.delete(t.name);
    }
    if (removed.size) pi.setActiveTools([...pi.getActiveTools(), ...removed]);
  }
  pi.on("session_start", restoreTools);
  pi.on("session_tree", restoreTools);
  if (process.env.PIGNA_SANDBOX !== "protected") return;

  pi.on("tool_call", async (event, ctx) => {
    const { toolName: name } = event;
    const input = event.input as Record<string, unknown>;
    let reason: string | undefined;
    if (name === "bash") {
      const command = String(input.command);
      const confined = inspection(command, ctx.cwd);
      if (confined) {
        input.command = confined;
        return;
      }
      reason = /\b(?:rm|rmdir|unlink|shred|truncate|rmtree|delete|clean|reset|restore)\b/i.test(command)
        ? "This command may delete or discard data" : "Run a command with full host access";
    } else if (["read", "grep", "find", "ls", "write", "edit"].includes(name)) {
      reason = fileRisk(name, input, ctx.cwd);
    } else if (name === "browser_open" || name === "browser_window") {
      if (input.url && !/^https?:\/\//i.test(String(input.url))) reason = fileRisk("read", { path: input.url }, ctx.cwd);
    } else if (name === "browser_screenshot") {
      if (input.save) reason = "Save a browser screenshot to disk";
    } else if ((name === "bg_task" || name === "bg_status") && ["status", "list", "log"].includes(String(input.action))) {
      return;
    } else if (!routine.has(name)) {
      const hints = pi.getAllTools().find(t => t.name === name)?.annotations;
      if (name.startsWith("subagent_spawn") || name.startsWith("bg_task_spawn")) reason = "Start a separate task. Its actions may run without further approval";
      else if (hints?.destructiveHint || !hints?.readOnlyHint) reason = "This tool may change data or perform an external action";
    }
    if (!reason) return;
    const details = JSON.stringify(input, null, 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, c => "\\u" + c.charCodeAt(0).toString(16));
    const allowed = ctx.hasUI && !ctx.signal?.aborted && await ctx.ui.confirm(
      `Allow ${name} once?`, `${reason}\n${ctx.cwd}\n\n${details}`, { signal: ctx.signal, timeout: 600_000 },
    );
    if (!allowed || ctx.signal?.aborted) return { block: true, reason: `${name} was not approved. Do not retry it through another tool.` };
  });
  pi.on("session_start", (_, ctx) => ctx.ui.setStatus("pi-desktop-approvals", "ready"));
  pi.on("session_shutdown", (_, ctx) => ctx.ui.setStatus("pi-desktop-approvals", undefined));
}
