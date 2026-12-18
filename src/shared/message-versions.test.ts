import { expect, it } from "vitest";
import { messageVersions } from "./message-versions";

it("restores the last selected continuation of each prompt across nested retries and model changes", () => {
  const entries = [
    { id: "one", parentId: null, type: "message", message: { role: "user", timestamp: 1 } },
    { id: "answer", parentId: "one", type: "message", message: { role: "assistant", timestamp: 2 } },
    { id: "follow", parentId: "answer", type: "message", message: { role: "user", timestamp: 3 } },
    { id: "failed", parentId: "follow", type: "message", message: { role: "assistant", timestamp: 4 } },
    { id: "model", parentId: "answer", type: "model_change" },
    { id: "retry", parentId: "model", type: "message", message: { role: "user", timestamp: 5 } },
    { id: "done", parentId: "retry", type: "message", message: { role: "assistant", timestamp: 6 } },
    { id: "edit", parentId: null, type: "message", message: { role: "user", timestamp: 7 } },
    { id: "other", parentId: "edit", type: "message", message: { role: "assistant", timestamp: 8 } },
    { id: "back", parentId: "failed", type: "custom" },
  ];
  const original = messageVersions(entries, entries.slice(0, 4));
  expect(original[1]).toMatchObject({ index: 0, count: 2, next: "other" });
  expect(original[3]).toMatchObject({ index: 0, count: 2, next: "done" });
  expect(messageVersions(entries, entries.slice(7, 9))[7]).toMatchObject({ index: 1, count: 2, previous: "back" });
});
