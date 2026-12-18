import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { messageVersions } from "../src/shared/message-versions";

export default function (pi: ExtensionAPI) {
  const report = (ctx: ExtensionContext) => {
    const manager = ctx.sessionManager;
    ctx.ui.setStatus("pi-desktop-versions", JSON.stringify(messageVersions(manager.getEntries(), manager.getBranch())));
  };
  pi.on("session_start", (_, ctx) => report(ctx));
  pi.on("agent_settled", (_, ctx) => report(ctx));

  pi.registerCommand("desktop-version", {
    description: "Switch message versions from Pi Desktop",
    handler: async (args, ctx) => {
      const [id, request] = args.split(" ");
      const manager = ctx.sessionManager;
      const target = manager.getEntry(id);
      if (!target || !request || !ctx.isIdle()) return;
      const rewind = target.type === "message" && target.message.role === "user";
      // Save a return point even for interrupted runs whose leaf is itself a prompt.
      if (rewind) pi.appendEntry("pi-desktop-version", {});
      const previous = manager.getLeafId();
      const result = await ctx.navigateTree(id, { summarize: false });
      if (result.cancelled) return;
      if (!rewind) {
        // Pi only persists a new leaf when an entry is appended.
        pi.appendEntry("pi-desktop-version", {});
        report(ctx);
      }
      ctx.ui.setStatus("pi-desktop-navigation", request + ":" + previous);
    },
  });
}
