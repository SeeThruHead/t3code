import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Duration from "effect/Duration";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const joined = (...texts: ReadonlyArray<string>) => texts.join("\n\n---\n\n");

describe("Spec: Turn Start Debounce", () => {
  const story = Story.make({
    name: "turn-start-debounce",
    turnStartDebounce: Duration.millis(500),
  });

  it.effect("sends a burst of five messages to an idle thread as one turn", () => {
    const t1 = Thread.ref("debounce-idle-burst");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed"]),

      Story.when(Thread.send(t1, "one")),
      Story.advance("100 millis"),
      Story.when(Thread.send(t1, "two")),
      Story.advance("100 millis"),
      Story.when(Thread.send(t1, "three")),
      Story.advance("100 millis"),
      Story.when(Thread.send(t1, "four")),
      Story.advance("100 millis"),
      Story.when(Thread.send(t1, "five")),
      Story.advance("499 millis"),
      Story.runs(t1, ["completed", "queued", "queued", "queued", "queued", "queued"]),

      Story.advance("1 millis"),
      Story.turnStarts(t1, joined("one", "two", "three", "four", "five")),
      Story.runs(t1, ["completed", "running", "cancelled", "cancelled", "cancelled", "cancelled"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => {
        const batchedRun = p.runs[1];
        assert.isDefined(batchedRun);
        assert.deepEqual(
          p.visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" && item.runId === batchedRun.id ? [item.text] : [],
          ),
          ["one", "two", "three", "four", "five"],
        );
        assert.isFalse(p.runs.some((run) => run.status === "queued"));
      }),
    );
  });

  it.effect("adds messages sent within the wait after a turn ends to its queued batch", () => {
    const t1 = Thread.ref("debounce-after-turn");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "queued"]),

      Story.advance("300 millis"),
      Story.when(Thread.send(t1, "third")),
      Story.advance("300 millis"),
      Story.when(Thread.queue(t1, "fourth")),
      Story.advance("499 millis"),
      Story.runs(t1, ["completed", "queued", "queued", "queued"]),

      Story.advance("1 millis"),
      Story.turnStarts(t1, joined("second", "third", "fourth")),
      Story.runs(t1, ["completed", "running", "cancelled", "cancelled"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("starts a message sent after a quiet wait as its own turn", () => {
    const t1 = Thread.ref("debounce-separate-turns");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),

      Story.when(Thread.send(t1, "one")),
      Story.advance("600 millis"),
      Story.turnStarts(t1, "one"),
      Story.when(Thread.send(t1, "two")),
      Story.runs(t1, ["completed", "running", "queued"]),

      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "queued"]),
      Story.advance("500 millis"),
      Story.turnStarts(t1, "two"),
      Story.runs(t1, ["completed", "completed", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("starts a chosen queued message at once without waiting", () => {
    const t1 = Thread.ref("debounce-start-now");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "one")),
      Story.when(Thread.send(t1, "two")),
      Story.runs(t1, ["completed", "queued", "queued"]),

      Story.when(Thread.startQueued(t1, 1)),
      Story.turnStarts(t1, "two"),
      Story.runs(t1, ["completed", "queued", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.advance("500 millis"),
      Story.turnStarts(t1, "one"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("holds the queue at once when a turn fails, so a message sent after runs", () => {
    const t1 = Thread.ref("debounce-after-failure");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "queued")),
      Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
      Story.runs(t1, ["failed", "queued:held"]),

      Story.advance("100 millis"),
      Story.when(Thread.send(t1, "agent report", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "agent report"),
      Story.runs(t1, ["failed", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("runs a message that names no model on the model picked for the burst", () => {
    const picked = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
    const t1 = Thread.ref("debounce-burst-model");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),

      Story.when(Thread.send(t1, "one", { modelSelection: picked })),
      Story.when(Thread.send(t1, "two")),
      Story.runs(t1, ["completed", "queued", "queued"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(p.runs[2]?.modelSelection, picked);
      }),
    );
  });

  it.effect("starts messages left waiting when the server restarts", () => {
    const t1 = Thread.ref("debounce-restart");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "one")),
      Story.when(Thread.send(t1, "two")),
      Story.runs(t1, ["completed", "queued", "queued"]),

      Story.reconcile("startup"),
      Story.runs(t1, ["completed", "queued", "queued"]),
      Story.resumeQueuedRuns(),
      Story.turnStarts(t1, joined("one", "two")),
      Story.runs(t1, ["completed", "running", "cancelled"]),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("starts the answer to a question the agent left open when its turn ended", () => {
    const t1 = Thread.ref("debounce-late-answer");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(
        Provider.userInputRequest(t1, {
          id: "question",
          responseMode: "message",
          questions: [{ id: "q", header: "Confirm", question: "Continue?", options: [] }],
        }),
      ),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.respond(t1, "question", { answers: { q: "Yes" } })),
      Story.advance("500 millis"),
      Story.turnStarts(t1, /Continue\?\nYes/),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("tells a captain to answer the user whose message joined a worker's report", () => {
    const captainStory = Story.make({
      name: "captain-turn-start-debounce",
      turnStartDebounce: Duration.millis(500),
      settings: { captainModeEnabled: true },
    });
    const captain = Thread.ref("debounce-captain");
    return captainStory(
      Story.runningTurn(captain, "ship it"),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),

      Story.when(Thread.send(captain, "a worker finished", { createdBy: "agent" })),
      Story.when(Thread.send(captain, "how is it going?")),
      Story.advance("500 millis"),
      Story.turnStarts(
        captain,
        /a worker finished\n\n---\n\nhow is it going\?[\s\S]*The user sees only `message_user`/,
      ),
    );
  });
});
