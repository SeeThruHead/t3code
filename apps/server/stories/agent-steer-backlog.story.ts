import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Agent sends steer past a backlog", () => {
  const story = Story.make({ name: "agent-steer-backlog" });
  const agentAuto = {
    createdBy: "agent",
    creationSource: "mcp",
    deliveryIntent: "auto",
  } as const;
  const steers = (threadId: ReturnType<typeof Thread.ref>, texts: ReadonlyArray<string>) =>
    texts.flatMap((text) => [
      Story.call(Provider.steerTurn, { threadId, text: new RegExp(text) }),
      Story.succeed(Provider.steerTurn),
    ]);
  const sendAndSteer = (threadId: ReturnType<typeof Thread.ref>, text: string) => [
    Story.when(Thread.send(threadId, text, agentAuto)),
    ...steers(threadId, [text]),
  ];
  const userMessagesOfFirstRun = (threadId: ReturnType<typeof Thread.ref>) =>
    Story.projection(threadId, (p) => {
      const firstRun = p.runs[0];
      assert.isDefined(firstRun);
      assert.deepEqual(
        p.visibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message" && item.runId === firstRun.id ? [item.text] : [],
        ),
        ["first", "agent-1", "agent-2", "agent-3", "agent-4"],
      );
    });

  it.effect(
    "steers a send that arrived while the turn was starting, then every later send, in order",
    () => {
      const t1 = Thread.ref("steer-backlog-turn-start");
      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.send(t1, "first")),
        Story.call(Provider.startTurn, { threadId: t1, text: "first" }),

        Story.when(Thread.send(t1, "agent-1", agentAuto)),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        ...steers(t1, ["agent-1"]),

        ...sendAndSteer(t1, "agent-2"),
        ...sendAndSteer(t1, "agent-3"),
        ...sendAndSteer(t1, "agent-4"),
        Story.runs(t1, ["running", "cancelled"]),

        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "cancelled"]),
        userMessagesOfFirstRun(t1),
      );
    },
  );

  it.effect("steers agent sends past a queued background notification", () => {
    const t1 = Thread.ref("steer-backlog-notification");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(
        Thread.queue(t1, "Background task completed.", {
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
        }),
      ),
      ...sendAndSteer(t1, "agent-1"),
      ...sendAndSteer(t1, "agent-2"),
      ...sendAndSteer(t1, "agent-3"),
      ...sendAndSteer(t1, "agent-4"),
      Story.runs(t1, ["running", "queued"]),
      userMessagesOfFirstRun(t1),

      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /Background task completed/),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("steers an agent's queued backlog ahead of its next send, in order", () => {
    const t1 = Thread.ref("steer-backlog-queued");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "agent-1", { createdBy: "agent", creationSource: "mcp" })),
      Story.when(Thread.queue(t1, "agent-2", { createdBy: "agent", creationSource: "mcp" })),
      Story.runs(t1, ["running", "queued", "queued"]),

      Story.when(Thread.send(t1, "agent-3", agentAuto)),
      ...steers(t1, ["agent-1", "agent-2", "agent-3"]),
      ...sendAndSteer(t1, "agent-4"),
      Story.runs(t1, ["running", "cancelled", "cancelled"]),
      userMessagesOfFirstRun(t1),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("keeps a sender's own-turn message ahead of its later sends", () => {
    const t1 = Thread.ref("steer-backlog-own-turn");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(
        Thread.queue(t1, "fresh", {
          createdBy: "agent",
          creationSource: "mcp",
          freshContext: true,
        }),
      ),
      Story.when(Thread.send(t1, "after-fresh", agentAuto)),
      Story.runs(t1, ["running", "queued", "queued"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /fresh/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /after-fresh/),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("never sends a message Stop held into a later running turn", () => {
    const t1 = Thread.ref("steer-backlog-held");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "held-item")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.runs(t1, ["interrupted", "queued:held"]),

      Story.when(Thread.send(t1, "next")),
      Story.turnStarts(t1, "next"),
      ...sendAndSteer(t1, "agent-live"),
      Story.runs(t1, ["interrupted", "queued:held", "running"]),
      Story.projection(t1, (p) => {
        assert.isFalse(
          p.visibleTurnItems.some(
            ({ item }) => item.type === "user_message" && item.text === "held-item",
          ),
        );
      }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["interrupted", "queued:held", "completed"]),
    );
  });
});
