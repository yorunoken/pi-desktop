type Entry = { id: string; parentId: string | null; type: string; message?: { role: string; timestamp: number } };

export interface MessageVersion {
  id: string;
  index: number;
  count: number;
  previous?: string;
  next?: string;
}

// A new model, system prompt or extension entry can sit between the same answer and two versions of a prompt.
export function messageVersions(entries: readonly Entry[], branch: readonly Entry[]): Record<number, MessageVersion> {
  const lastMessage = new Map<string, string | null>();
  const siblings = new Map<string | null, string[]>();
  const tips = new Map<string, number>();
  for (const entry of entries) {
    const from = entry.parentId ? lastMessage.get(entry.parentId) ?? null : null;
    const role = entry.type === "message" ? entry.message?.role : undefined;
    if (role === "user") {
      const group = siblings.get(from) ?? [];
      group.push(entry.id);
      siblings.set(from, group);
    }
    lastMessage.set(entry.id, role && role !== "system" ? entry.id : from);
  }
  // Last appended descendant wins, including a return to an older nested version.
  for (let i = entries.length - 1; i >= 0; i--) {
    const { id, parentId } = entries[i]!;
    if (parentId) tips.set(parentId, Math.max(tips.get(parentId) ?? -1, tips.get(id) ?? i));
  }
  const result: Record<number, MessageVersion> = {};
  for (const entry of branch) {
    if (entry.message?.role !== "user") continue;
    const group = siblings.get(entry.parentId ? lastMessage.get(entry.parentId) ?? null : null)!;
    const index = group.indexOf(entry.id);
    const tip = (id?: string) => id && entries[tips.get(id) ?? -1]?.id;
    result[entry.message.timestamp] = { id: entry.id, index, count: group.length, previous: tip(group[index - 1]), next: tip(group[index + 1]) };
  }
  return result;
}
