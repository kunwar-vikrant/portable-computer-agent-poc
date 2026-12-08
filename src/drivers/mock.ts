import { randomUUID } from "node:crypto";
import type {
  ActionReceipt,
  ComputerAction,
  ComputerEnvironment,
  EnvironmentIdentity,
  Observation,
} from "../protocol.ts";

export class CounterMockDriver implements ComputerEnvironment {
  readonly identity: EnvironmentIdentity = {
    id: "counter-mock",
    kind: "mock",
    platform: "portable",
  };
  count = 0;

  async observe(): Promise<Observation> {
    return {
      id: randomUUID(),
      capturedAt: new Date().toISOString(),
      environment: this.identity,
      capabilities: ["semantic_ui"],
      availableActions: ["activate", "request_user", "finish"],
      title: "Portable counter",
      visibleText: `Count: ${this.count}`,
      semanticTree: `- button "Increment"\n- text "Count: ${this.count}"`,
    };
  }

  async execute(action: ComputerAction): Promise<ActionReceipt> {
    const startedAt = new Date().toISOString();
    const matches = action.kind === "activate" && action.target?.name === "Increment";
    if (matches) this.count += 1;
    return {
      id: randomUUID(),
      action,
      ok: matches,
      startedAt,
      finishedAt: new Date().toISOString(),
      message: matches ? "Incremented counter" : "Unsupported mock action",
      changed: matches,
    };
  }

  async close(): Promise<void> {}
}
