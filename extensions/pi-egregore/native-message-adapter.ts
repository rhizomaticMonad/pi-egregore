import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

export type NativeMessageNode = UserMessageComponent | AssistantMessageComponent;
export type NativeMessageFacts = { kind: "user"; text: string } | {
  kind: "assistant"; firstVisible?: "thinking" | "text"; timestamp?: number; streaming: boolean;
  calls: ReadonlyArray<{ id: string }>;
  /** Whether the native message will draw any rows at all. Absent when the host's
   * content container shape is unknown; callers must then assume it draws. */
  drawsRows?: boolean;
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The only boundary for guarded Pi-native message internals. Read-only facts,
 * not a cast that makes a private host API public. Revalidate on each render so
 * streaming/host shape changes fail back to the original native renderer.
 */
export function nativeMessageFacts(node: Component): NativeMessageFacts | undefined {
  try {
    if (typeof node.render !== "function" || typeof node.invalidate !== "function" || typeof node.handleMouse !== "function") return;
    if (node instanceof UserMessageComponent) {
      const text: unknown = Reflect.get(node, "text");
      return typeof text === "string" ? { kind: "user", text } : undefined;
    }
    if (!(node instanceof AssistantMessageComponent)) return;
    const streaming: unknown = Reflect.get(node, "isStreaming");
    if (typeof streaming !== "boolean" || !Reflect.has(node, "lastMessage")) return;
    // The host's own content container decides whether a message draws rows: a
    // tool-call-only or empty turn has no children, while visible thinking, text
    // or a terminal error row does. Hidden thinking with an empty label is the
    // host's call too, so this stays correct across versions that skip it.
    const content: unknown = Reflect.get(node, "contentContainer");
    const children: unknown = record(content) ? Reflect.get(content, "children") : undefined;
    const drawn = Array.isArray(children) ? { drawsRows: children.length > 0 } : {};
    const message: unknown = Reflect.get(node, "lastMessage");
    if (message === undefined) return { kind: "assistant", streaming, calls: [], ...drawn };
    if (!record(message) || message.role !== "assistant" || !Array.isArray(message.content)) return;
    let firstVisible: "thinking" | "text" | undefined;
    const calls: Array<{ id: string }> = [];
    for (const block of message.content as unknown[]) {
      if (!record(block)) return;
      if (block.type === "text" || block.type === "thinking") {
        const value = block.type === "text" ? block.text : block.thinking;
        if (typeof value !== "string") return;
        if (!firstVisible && value.trim()) firstVisible = block.type;
      } else if (block.type === "toolCall") {
        if (typeof block.id !== "string" || typeof block.name !== "string" || !record(block.arguments)) return;
        calls.push({ id: block.id });
      } else return; // Unsupported future content stays native, including graphics.
    }
    const timestamp = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) && message.timestamp > 0 ? message.timestamp : undefined;
    return { kind: "assistant", firstVisible, timestamp, streaming, calls, ...drawn };
  } catch { return; } // Throwing accessors are an incompatible host shape, not an empty message.
}
