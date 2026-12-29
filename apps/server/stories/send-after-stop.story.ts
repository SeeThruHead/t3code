import { describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Send After Stop", () => {
  const story = Story.make({
    name: "send-after-stop",
    turnStartDebounce: Duration.millis(500),
  });

  it.effect("starts a message sent after Stop at once and leaves the held queue held", () => {
    const t1 = Thread.ref("send-after-stop");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "held-item")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.runs(t1, ["interrupted", "queued:held"]),

      Story.when(Thread.send(t1, "new")),
      Story.turnStarts(t1, "new"),
      Story.runs(t1, ["interrupted", "queued:held", "running"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.advance("1 second"),
      Story.runs(t1, ["interrupted", "queued:held", "completed"]),

      Story.when(Thread.send(t1, "another")),
      Story.turnStarts(t1, "another"),
      Story.runs(t1, ["interrupted", "queued:held", "completed", "running"]),
      Story.emit(Provider.turnCompleted(t1)),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "held-item"),
      Story.runs(t1, ["interrupted", "completed", "completed", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("starts a message sent while Stop is in flight alone once the turn stops", () => {
    const t1 = Thread.ref("send-during-stop");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "held-item")),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),

      Story.when(Thread.send(t1, "new")),
      Story.runs(t1, ["running", "queued:held", "queued"]),

      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.turnStarts(t1, "new"),
      Story.runs(t1, ["interrupted", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.advance("1 second"),
      Story.runs(t1, ["interrupted", "queued:held", "completed"]),
    );
  });

  it.effect("starts a message sent before an unconfirmed Stop settles at the 2s bound", () => {
    const t1 = Thread.ref("send-during-unconfirmed-stop");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "held-item")),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.when(Thread.send(t1, "new")),
      Story.succeed(Provider.interruptTurn),

      Story.advance("2 seconds"),
      Story.resumeQueuedRuns(),
      Story.turnStarts(t1, "new"),
      Story.runs(t1, ["interrupted", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });
});
