import { assert, describe, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../Story.ts";

describe("Spec: Steering & Completion Races", () => {
  const story = Story.make({ name: "steering-completion" });

  it.effect(
    "promotes a steering message to the next run when completion wins during delivery",
    () => {
      const t1 = Thread.ref("steer-race-delivery");
      return story(
        Story.runningTurn(t1, "first"),

        // User steers while turn 1 is running; steerTurn suspends at the provider boundary.
        Story.when(Thread.steer(t1, "follow-up")),
        Story.call(Provider.steerTurn, { threadId: t1, text: "follow-up" }),

        // Before steerTurn responds, turn 1 finishes and the provider rejects the late steer.
        Story.emit(Provider.turnCompleted(t1)),
        Story.fail(Provider.steerTurn, Provider.steerError("turn already completed")),

        // Server automatically starts a fresh run for the steering message.
        Story.turnStarts(t1, "follow-up"),
        Story.runs(t1, ["completed", "running"]),
      );
    },
  );

  it.effect(
    "queues a steering message until turn completion when the provider declines steering",
    () => {
      const t1 = Thread.ref("steer-declined");
      return story(
        Story.runningTurn(t1, "first"),

        Story.when(Thread.steer(t1, "second")),
        Story.call(Provider.steerTurn, { threadId: t1, text: "second" }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),

        // Still on turn 1 while running, with the declined steer queued behind it.
        Story.runs(t1, ["running", "queued"]),

        // Once turn 1 finishes, the queued steer starts automatically.
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "second"),
        Story.runs(t1, ["completed", "running"]),
      );
    },
  );

  it.effect(
    "queues a steering message when the provider supports neither native steering nor interrupt-restart",
    () => {
      const noSteerStory = Story.make({
        name: "no-native-steer",
        providers: {
          codex: {
            driver: "codex",
            capabilities: {
              turns: {
                supportsActiveSteering: false,
                supportsSteeringByInterruptRestart: false,
              },
            },
          },
        },
      });
      const t1 = Thread.ref("no-steer");
      return noSteerStory(
        Story.runningTurn(t1, "first"),

        // No steerTurn or interruptTurn call is made; the message queues directly behind the active turn.
        Story.when(Thread.steer(t1, "queued-instead")),
        Story.runs(t1, ["running", "queued"]),

        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "queued-instead"),
        Story.runs(t1, ["completed", "running"]),
      );
    },
  );

  it.effect(
    "restarts the active turn when native steering is unsupported but interrupt-restart is",
    () => {
      const restartStory = Story.make({
        name: "steer-interrupt-restart",
        providers: {
          codex: {
            driver: "codex",
            capabilities: {
              turns: {
                supportsActiveSteering: false,
                supportsSteeringByInterruptRestart: true,
              },
            },
          },
        },
      });
      const t1 = Thread.ref("steer-restart");
      return restartStory(
        Story.runningTurn(t1, "first"),

        Story.when(Thread.steer(t1, "redirect")),
        Story.turnInterrupts(t1),
        Story.turnStarts(t1, "redirect"),
        Story.runs(t1, ["running"]),
      );
    },
  );

  it.effect("sends every message queued during a turn as one turn when it completes", () => {
    const t1 = Thread.ref("batched-queue");
    const sender = Thread.ref("batched-queue-sender");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(
        Thread.queue(t1, "agent note", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: sender,
        }),
      ),
      Story.when(Thread.queue(t1, "third")),
      Story.runs(t1, ["running", "queued", "queued", "queued"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(
        t1,
        [
          "second",
          `[T3 Code: the agent in T3 thread ${JSON.stringify(sender)} sent this message, not the user.]\n\nagent note`,
          "third",
        ].join("\n\n---\n\n"),
      ),
      Story.runs(t1, ["completed", "running", "cancelled", "cancelled"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled", "cancelled"]),
      Story.projection(t1, (p) => {
        const batchedRun = p.runs[1];
        assert.isDefined(batchedRun);
        const userMessages = p.messages.filter((m) => m.role === "user");
        assert.deepEqual(
          userMessages.map((m) => [m.text, m.createdBy, m.senderThreadId ?? null]),
          [
            ["first", "user", null],
            ["second", "user", null],
            ["agent note", "agent", sender],
            ["third", "user", null],
          ],
        );
        assert.deepEqual(
          userMessages.slice(1).map((m) => m.runId),
          [batchedRun.id, batchedRun.id, batchedRun.id],
        );
        assert.deepEqual(
          p.visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" && item.runId === batchedRun.id
              ? [[item.text, item.createdBy, item.senderThreadId ?? null]]
              : [],
          ),
          [
            ["second", "user", null],
            ["agent note", "agent", sender],
            ["third", "user", null],
          ],
        );
        assert.isFalse(p.runs.some((run) => run.status === "queued"));
      }),
    );
  });

  it.effect("sends a hundred messages queued during a turn as one turn in order", () => {
    const t1 = Thread.ref("hundred-queued");
    const sender = Thread.ref("hundred-queued-sender");
    const queued = Array.from({ length: 100 }, (_, index) => ({
      text: `queued ${index + 1}`,
      fromAgent: index % 10 === 4,
    }));
    const providerText = (message: (typeof queued)[number]) =>
      message.fromAgent
        ? `[T3 Code: the agent in T3 thread ${JSON.stringify(sender)} sent this message, not the user.]\n\n${message.text}`
        : message.text;
    return story(
      Story.runningTurn(t1, "first"),
      ...queued.map((message) =>
        Story.when(
          Thread.queue(
            t1,
            message.text,
            message.fromAgent
              ? { createdBy: "agent", creationSource: "mcp", senderThreadId: sender }
              : {},
          ),
        ),
      ),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, queued.map(providerText).join("\n\n---\n\n")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => {
        const batchedRun = p.runs.find((run) => run.status === "completed" && run.ordinal > 1);
        assert.isDefined(batchedRun);
        assert.deepEqual(
          p.runs.map((run) => run.status),
          ["completed", "completed", ...Array.from({ length: 99 }, () => "cancelled")],
        );
        const batchedPrompts = p.visibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message" && item.runId === batchedRun.id ? [item] : [],
        );
        assert.deepEqual(
          batchedPrompts.map((item) => [item.text, item.senderThreadId ?? null]),
          queued.map((message) => [message.text, message.fromAgent ? sender : null]),
        );
        const ordinals = batchedPrompts.map((item) => item.ordinal);
        assert.deepEqual(
          ordinals,
          ordinals.toSorted((a, b) => a - b),
        );
        assert.equal(new Set(ordinals).size, ordinals.length);
        assert.deepEqual(
          p.visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" ? [item.text] : [],
          ),
          ["first", ...queued.map((message) => message.text)],
        );
        assert.isFalse(p.runs.some((run) => run.status === "queued"));
      }),
    );
  });

  it.effect(
    "starts the queued messages that do not fit the provider's input as the next turn",
    () => {
      const t1 = Thread.ref("batch-input-limit");
      const long = (label: string) => `${label} ${"x".repeat(50_000)}`;
      return story(
        Story.runningTurn(t1, "first"),
        Story.when(Thread.queue(t1, long("one"))),
        Story.when(Thread.queue(t1, long("two"))),
        Story.when(Thread.queue(t1, long("three"))),
        Story.when(Thread.queue(t1, "short")),

        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, [long("one"), long("two")].join("\n\n---\n\n")),
        Story.runs(t1, ["completed", "running", "cancelled", "queued", "queued"]),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, [long("three"), "short"].join("\n\n---\n\n")),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "completed", "cancelled", "completed", "cancelled"]),
      );
    },
  );

  it.effect("ends a batch at a queued message that needs its own turn and keeps the order", () => {
    const ownTurnStory = Story.make({
      name: "batch-stops-at-own-turn",
      providers: {
        codex: {
          driver: "codex",
          needsOwnTurn: ({ text }) => Effect.succeed(text.includes("$full-send")),
        },
      },
    });
    const t1 = Thread.ref("batch-own-turn");
    return ownTurnStory(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.queue(t1, "third")),
      Story.when(Thread.queue(t1, "run $full-send now")),
      Story.when(Thread.queue(t1, "fourth")),

      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "second\n\n---\n\nthird"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "run $full-send now"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "fourth"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled", "completed", "completed"]),
    );
  });

  it.effect("starts a selected held message once and preserves the remaining queue order", () => {
    const t1 = Thread.ref("start-selected-held");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.queue(t1, "third")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),

      // Explicitly start the second held message ("third"); starting it releases the hold so "second" runs next.
      Story.when(Thread.startQueued(t1, 1)),
      Story.turnStarts(t1, "third"),
      Story.emit(Provider.turnCompleted(t1)),

      Story.turnStarts(t1, "second"),
      Story.runs(t1, ["interrupted", "completed", "running"]),
    );
  });

  it.effect("keeps a start_immediately send queued when it races an already-running turn", () => {
    const t1 = Thread.ref("send-races-running");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.send(t1, "raced-second")),
      Story.runs(t1, ["running", "queued"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "raced-second"),
      Story.runs(t1, ["completed", "running"]),
    );
  });

  it.effect(
    "moves a promoted message that needs its own turn to the front instead of steering",
    () => {
      const ownTurnStory = Story.make({
        name: "needs-own-turn",
        providers: {
          codex: {
            driver: "codex",
            needsOwnTurn: ({ text }) => Effect.succeed(text.startsWith("/review")),
          },
        },
      });
      const t1 = Thread.ref("promote-own-turn");
      return ownTurnStory(
        Story.runningTurn(t1, "first"),
        Story.when(Thread.queue(t1, "ordinary")),
        Story.when(Thread.queue(t1, "/review changes")),
        Story.runs(t1, ["running", "queued", "queued"]),

        // Promoting "/review changes" does NOT call steerTurn; it jumps ahead of "ordinary".
        Story.when(Thread.promoteQueued(t1, 1)),
        Story.runs(t1, ["running", "queued", "queued"]),

        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "/review changes"),
        Story.emit(Provider.turnCompleted(t1)),

        Story.turnStarts(t1, "ordinary"),
        Story.runs(t1, ["completed", "completed", "running"]),
      );
    },
  );

  it.effect(
    "delivers approval decline with feedback to the provider and rejects responses to expired requests",
    () => {
      const t1 = Thread.ref("runtime-request-respond");
      return story(
        Story.runningTurn(t1, "run command"),
        Story.emit(Provider.approvalRequest(t1, { id: "req-decline", supportsFeedback: true })),
        Story.when(
          Thread.respond(t1, "req-decline", {
            decision: "decline",
            feedback: "Use an explicit path.",
          }),
        ),
        Story.call(Provider.respondToRuntimeRequest, {
          threadId: t1,
          requestId: RuntimeRequestId.make("req-decline"),
          decision: "decline",
          feedback: "Use an explicit path.",
        }),
        Story.succeed(Provider.respondToRuntimeRequest),

        // A pending live request expires when its session stream ends; responding afterwards is rejected.
        Story.emit(Provider.approvalRequest(t1, { id: "req-expired", supportsFeedback: true })),
        Story.emit(Provider.streamEnded(t1)),
        Story.call(Provider.interruptTurn, { threadId: t1 }),
        Story.succeed(Provider.interruptTurn),
        Story.when(
          Thread.respond(t1, "req-expired", {
            decision: "decline",
            feedback: "Too late.",
          }),
        ),
        Story.rejected("OrchestratorDispatchError", /is expired/),
      );
    },
  );
});
