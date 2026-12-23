/** The button that clears the chat: it asks first, and a double click is not a yes. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the chat is called by hand, with what it remembers in this file.
const kept: { current: unknown }[] = [];
let used = 0;
stubModule("react", {
  ...React,
  useRef: (start: unknown) => (kept[used++] ??= { current: start }),
  useEffect: () => {},
  useId: () => "question",
});

type Props = { children?: React.ReactNode; onClick?: () => void };
/** The button with this text on it. */
function button(node: React.ReactNode, text: string): Props | undefined {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement<Props>(child)) continue;
    if (child.type === "button" && child.props.children === text) return child.props;
    const found = button(child.props.children, text);
    if (found) return found;
  }
  return undefined;
}

test("clearing the chat takes two presses on two buttons, with a moment in between", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { ChatScreen } = await import("@/components/ai/AssistantChat");
  let clearing = false;
  let cleared = 0;
  const no = () => assert.fail("only the two buttons are used here");
  const others = { look: no, type: no, ask: no, askFor: no, decide: no, keep: no, undo: no, change: no, stop: no };
  const session = { ...others, askToClear: (now: boolean) => void (clearing = now), clear: async () => void cleared++ };
  const message = { role: "user" as const, content: "Dag" };
  const press = (text: string) => {
    used = 0;
    const chat = { conversationId: "1", messages: [message], before: [], actions: [], answering: false, earlier: null, notice: null, approving: true };
    const screen = { chat, loaded: true, input: "", asked: null, live: null, leaving: null, stopping: false, clearing, note: null, said: "" };
    const found = button(ChatScreen({ portal: false, screen, session: session as never } as never), text);
    assert.ok(found, `no button ${text}`);
    found.onClick!();
  };

  press("Gesprek wissen");
  assert.deepEqual([clearing, cleared], [true, 0]);
  press("Ja, wis het gesprek");
  assert.equal(cleared, 0, "the second half of a double click");
  press("Niet wissen");
  assert.deepEqual([clearing, cleared], [false, 0]);

  press("Gesprek wissen");
  t.mock.timers.tick(1_000);
  press("Ja, wis het gesprek");
  assert.equal(cleared, 1);
});
