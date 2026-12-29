import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { VcsProcessTimeoutError } from "@t3tools/contracts/vcs";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../../../src/persistence/Sqlite.ts";
import * as EffectWorker from "../../../src/orchestration-v2/EffectWorker.ts";
import * as EventSink from "../../../src/orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../../src/orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "../../../src/orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderReplayHarness from "../../ProviderReplayHarness.ts";
import * as Calls from "../Calls.ts";
import { type ProviderEventBuilder, ProviderEvents } from "../ProviderEvents.ts";
import { makeProviderOps, type ProviderOpName, steerDeclined } from "../ProviderOps.ts";
import * as StubAdapter from "../StubAdapter.ts";

export type Sender = "user" | `agent-${string}`;

export type TurnShape = {
  readonly seconds: number;
  readonly toolEverySeconds: number;
};

export type Send = { readonly at: number; readonly from: Sender };

export type Scenario = {
  readonly name: string;
  readonly firstTurn: TurnShape;
  readonly laterTurns: TurnShape;
  readonly captureSeconds: number;
  readonly steer: "accept" | "decline";
  readonly activeSteering?: boolean;
  readonly sends: ReadonlyArray<Send>;
  readonly restartAt?: number;
  readonly endAt: number;
};

export type Delivery = { readonly at: number; readonly via: "turn" | "steer" };

export type MessageOutcome = {
  readonly messageId: MessageId;
  readonly from: Sender;
  readonly sentAt: number;
  readonly deliveries: ReadonlyArray<Delivery>;
  readonly held: boolean;
};

export type ScenarioResult = {
  readonly name: string;
  readonly messages: ReadonlyArray<MessageOutcome>;
  readonly turnsStarted: number;
  readonly runs: ReadonlyArray<string>;
  readonly transcriptProblems: ReadonlyArray<string>;
};

type ActiveTurn = {
  readonly attemptId: string;
  readonly startedAt: number;
  readonly endsAt: number;
  readonly boundaries: ReadonlyArray<number>;
};

const QUIET_TURNS = 16;
const STEER_FOLLOW_UP_MS = 10_000;
const PROVIDER_START_MS = 2_000;
const LEAD = ThreadId.make("thread:lead");
const ms = (seconds: number) => Math.round(seconds * 1000);

const turnOf = (shape: TurnShape, startedAt: number, attemptId: string): ActiveTurn => {
  const endsAt = startedAt + ms(shape.seconds);
  const every = ms(shape.toolEverySeconds);
  const count = Math.max(1, Math.floor(ms(shape.seconds) / every));
  return {
    attemptId,
    startedAt,
    endsAt,
    boundaries: Array.from({ length: count }, (_, index) =>
      Math.min(endsAt, startedAt + every * (index + 1)),
    ),
  };
};

const WARM_UP = ThreadId.make("thread:warm-up");
const SLOW_CAPTURE_SECONDS = 30;
const WARM_UP_TURNS = 2;

const createCommand = (input: {
  readonly scenario: string;
  readonly threadId: ThreadId;
}): OrchestrationV2Command => ({
  type: "thread.create",
  commandId: CommandId.make(`${input.scenario}:create:${input.threadId}`),
  threadId: input.threadId,
  projectId: ProjectId.make(`project:${input.scenario}`),
  title: input.threadId,
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "m" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
});

const sendCommand = (input: {
  readonly scenario: string;
  readonly seq: number | string;
  readonly from: Sender;
  readonly threadId?: ThreadId;
}): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> => ({
  type: "message.dispatch",
  commandId: CommandId.make(`${input.scenario}:send:${input.seq}`),
  threadId: input.threadId ?? LEAD,
  messageId: MessageId.make(`${input.scenario}:msg:${input.seq}`),
  text: `${input.from} [msg:${input.seq}]`,
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  deliveryIntent: input.from === "user" ? "steer" : "auto",
  createdBy: input.from === "user" ? "user" : "agent",
  creationSource: input.from === "user" ? "web" : "mcp",
});

export const run = Effect.fn("Responsiveness.run")(function* (scenario: Scenario) {
  const quiescence = Quiescence.makeController();
  const calls = Calls.make(quiescence.tracker);
  const turns = new Map<ThreadId, StubAdapter.StubTurn>();
  const adapter = StubAdapter.make({
    key: "claude",
    config: {
      driver: "codex",
      ...(scenario.activeSteering === false
        ? { capabilities: { turns: { supportsActiveSteering: false } } }
        : {}),
    },
    calls,
    turns,
  });
  const layerDatabase = SqlitePersistence.layerMemory;
  const runtime = yield* Layer.build(
    Layer.merge(
      layerDatabase,
      ProviderReplayHarness.layerWithRegistry(
        { name: scenario.name },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        {
          databaseLayer: layerDatabase,
          turnStartDebounce: Duration.millis(500),
          runEffectWorker: false,
          settings: {
            providerInstances: { [adapter.instanceId]: { driver: adapter.driver, enabled: true } },
          },
          wrapCheckpointStore: (store) => ({
            ...store,
            resolveCleanHead: () => Effect.succeed(null),
            captureCheckpoint: (input) =>
              quiescence.tracker.waiting(Effect.sleep(ms(scenario.captureSeconds))).pipe(
                Effect.andThen(
                  scenario.captureSeconds >= 30
                    ? Effect.fail(
                        new VcsProcessTimeoutError({
                          operation: "GitVcsDriver.checkpoints.captureCheckpoint",
                          command: "git",
                          cwd: input.cwd,
                          timeoutMs: 30_000,
                        }),
                      )
                    : store.captureCheckpoint(input),
                ),
              ),
          }),
        },
      ),
    ).pipe(Layer.provide(Layer.succeed(Quiescence.Quiescence, quiescence.tracker))),
  ).pipe(Effect.orDie);
  const orchestrator = Context.get(runtime, Orchestrator.OrchestratorV2);
  const eventSink = Context.get(runtime, EventSink.EventSinkV2);
  const worker = Context.get(runtime, EffectWorker.OrchestrationEffectWorkerV2);
  const recovery = Context.get(
    runtime,
    ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService,
  );

  const recorded: Array<OrchestrationV2StoredEvent> = [];
  let recordedSignal = Deferred.makeUnsafe<void>();
  yield* eventSink.stream({ afterSequence: 0 }).pipe(
    Stream.runForEach((stored) =>
      Effect.sync(() => {
        recorded.push(stored);
        Deferred.doneUnsafe(recordedSignal, Exit.void);
        recordedSignal = Deferred.makeUnsafe<void>();
      }),
    ),
    Effect.orDie,
    Effect.forkScoped,
  );
  const awaitRecorded = Effect.fn("Responsiveness.awaitRecorded")(function* (
    afterSequence: number,
    matches: (event: OrchestrationV2DomainEvent) => boolean,
  ) {
    while (!recorded.some((stored) => stored.sequence > afterSequence && matches(stored.event))) {
      yield* Deferred.await(recordedSignal);
    }
  });

  const workers = yield* FiberSet.make<void, never>();
  let workerFailure: string | undefined;
  const startWorker = Effect.suspend(() => {
    const handoff = quiescence.tracker.enqueue();
    return FiberSet.run(
      workers,
      quiescence.tracker.busy(Effect.sync(handoff).pipe(Effect.andThen(worker.runOnce()))).pipe(
        Effect.provideService(Quiescence.Quiescence, quiescence.tracker),
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (!Cause.hasInterruptsOnly(cause)) workerFailure ??= String(Cause.squash(cause));
          }),
        ),
        Effect.ensuring(Effect.sync(handoff)),
      ),
    );
  });
  const absoluteNow = TestClock.testClockWith((clock) => clock.currentTimeMillis);
  let origin = yield* absoluteNow;
  const now = Effect.map(absoluteNow, (at) => at - origin);
  const nextClaimable = worker
    .nextClaimableAt()
    .pipe(Effect.orDie, Effect.map(Option.map((at) => at.epochMilliseconds)));
  const claimable = Effect.gen(function* () {
    const next = yield* nextClaimable;
    return Option.isSome(next) && next.value <= (yield* absoluteNow);
  });
  const quiet = Effect.gen(function* () {
    const before = yield* eventSink.latestSequence().pipe(Effect.orDie);
    for (let turn = 0; turn < QUIET_TURNS; turn += 1) {
      yield* Effect.yieldNow;
      if (!quiescence.isIdle()) return false;
    }
    const after = yield* eventSink.latestSequence().pipe(Effect.orDie);
    return before === after && !(yield* claimable);
  });
  const settle = Effect.gen(function* () {
    for (;;) {
      if (workerFailure !== undefined) return yield* Effect.die(workerFailure);
      if (yield* claimable) yield* startWorker;
      yield* quiescence.awaitIdle;
      if (workerFailure === undefined && (yield* quiet)) return;
    }
  });

  const emit = Effect.fn("Responsiveness.emit")(function* (builder: ProviderEventBuilder) {
    const turn = turns.get(builder.threadId);
    if (turn === undefined) return;
    const built = yield* builder
      .build(turn, {
        orchestrator,
        nextMessageId: (prefix) => MessageId.make(`${scenario.name}:${prefix}:${recorded.length}`),
      })
      .pipe(Effect.orDie);
    const afterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
    yield* Queue.offerAll(turn.session, built.events);
    if (built.ingested !== undefined) yield* awaitRecorded(afterSequence, built.ingested);
    yield* settle;
  });

  const ops = makeProviderOps();
  const outcomes = new Map<
    MessageId,
    { from: Sender; sentAt: number; deliveries: Array<Delivery> }
  >();
  let active: ActiveTurn | undefined;
  let starting: { readonly dueAt: number; readonly attemptId: string } | undefined;
  let turnsStarted = 0;

  const deliverAll = (text: string, delivery: Delivery) =>
    [...text.matchAll(/\[msg:(\d+)\]/g)].forEach(([, seq]) =>
      outcomes.get(MessageId.make(`${scenario.name}:msg:${seq}`))?.deliveries.push(delivery),
    );

  const answerOne = Effect.fn("Responsiveness.answerOne")(function* () {
    const pending = calls.pending().find((call) => !call.checked);
    if (pending === undefined) return false;
    const op = ops[pending.op as ProviderOpName];
    yield* calls.check(op, undefined).pipe(Effect.orDie);
    const at = yield* now;
    switch (pending.op) {
      case "startTurn": {
        const view = pending.view;
        if (view.threadId !== LEAD) {
          yield* calls.answer(op, () => Exit.succeed(undefined)).pipe(Effect.orDie);
          yield* settle;
          yield* emit(ProviderEvents.turnRunning(view.threadId));
          yield* emit(ProviderEvents.turnCompleted(view.threadId));
          return true;
        }
        deliverAll(view.text, { at, via: "turn" });
        turnsStarted += 1;
        starting = { dueAt: at + PROVIDER_START_MS, attemptId: String(view.raw.attemptId) };
        return true;
      }
      case "steerTurn": {
        if (scenario.steer === "decline") {
          yield* calls
            .answer(ops.steerTurn, (view) => Exit.fail(steerDeclined()(view)))
            .pipe(Effect.orDie);
          yield* settle;
          return true;
        }
        const seen =
          active === undefined ? at : (active.boundaries.find((boundary) => boundary >= at) ?? at);
        deliverAll(pending.view.text, { at: seen, via: "steer" });
        if (active !== undefined) {
          active = { ...active, endsAt: Math.max(active.endsAt, seen + STEER_FOLLOW_UP_MS) };
        }
        yield* calls.answer(op, () => Exit.succeed(undefined)).pipe(Effect.orDie);
        yield* settle;
        return true;
      }
      case "interruptTurn": {
        yield* calls.answer(op, () => Exit.succeed(undefined)).pipe(Effect.orDie);
        yield* settle;
        active = undefined;
        yield* emit(ProviderEvents.turnInterrupted(LEAD));
        return true;
      }
      default: {
        yield* calls.answer(op, () => Exit.succeed(undefined)).pipe(Effect.orDie);
        yield* settle;
        return true;
      }
    }
  });

  const finishStart = Effect.fn("Responsiveness.finishStart")(function* (attemptId: string) {
    const at = yield* now;
    starting = undefined;
    yield* calls.answer(ops.startTurn, () => Exit.succeed(undefined)).pipe(Effect.orDie);
    yield* settle;
    const shape = turnsStarted === 1 ? scenario.firstTurn : scenario.laterTurns;
    active = turnOf(shape, at, attemptId);
    yield* emit(ProviderEvents.turnRunning(LEAD));
  });

  const answerAll = Effect.gen(function* () {
    while (yield* answerOne()) {
      yield* settle;
    }
  });

  const pendingSends = scenario.sends
    .map((send, index) => ({ ...send, seq: index + 1 }))
    .toSorted((a, b) => a.at - b.at || a.seq - b.seq);
  let restartDone = scenario.restartAt === undefined;

  const dueSends = (at: number) => pendingSends.filter((send) => ms(send.at) <= at);

  const runUntilQuiet = Effect.fn("Responsiveness.runUntilQuiet")(function* (horizon: number) {
    for (;;) {
      yield* settle;
      yield* answerAll;
      const at = yield* absoluteNow;
      const clockState = yield* TestClock.testClockWith((clock) =>
        Effect.sync(() => clock.stateUnsafe()),
      );
      const claimAt = yield* nextClaimable;
      const upcoming = [
        ...clockState.sleeps.map(([timestamp]) => timestamp),
        ...(Option.isSome(claimAt) ? [claimAt.value] : []),
      ].filter((timestamp) => timestamp > at && timestamp <= horizon);
      if (upcoming.length === 0) return;
      yield* TestClock.setTime(Math.min(...upcoming));
    }
  });

  if (scenario.captureSeconds >= SLOW_CAPTURE_SECONDS) {
    yield* orchestrator
      .dispatch(createCommand({ scenario: scenario.name, threadId: WARM_UP }))
      .pipe(Effect.orDie);
    yield* Effect.forEach(
      Array.from({ length: WARM_UP_TURNS }, (_, index) => index + 1),
      (turn) =>
        orchestrator
          .dispatch(
            sendCommand({
              scenario: scenario.name,
              seq: `warm-up-${turn}`,
              from: "user",
              threadId: WARM_UP,
            }),
          )
          .pipe(
            Effect.orDie,
            Effect.andThen(absoluteNow),
            Effect.flatMap((start) => runUntilQuiet(start + ms(300))),
          ),
      { discard: true },
    );
    origin = yield* absoluteNow;
  }

  for (;;) {
    yield* settle;
    yield* answerAll;
    const at = yield* now;

    const sends = dueSends(at);
    if (sends.length > 0) {
      for (const send of sends) {
        pendingSends.splice(pendingSends.indexOf(send), 1);
        outcomes.set(MessageId.make(`${scenario.name}:msg:${send.seq}`), {
          from: send.from,
          sentAt: at,
          deliveries: [],
        });
        if (send.seq === 1) {
          yield* orchestrator
            .dispatch(createCommand({ scenario: scenario.name, threadId: LEAD }))
            .pipe(Effect.orDie);
        }
        yield* orchestrator
          .dispatch(sendCommand({ scenario: scenario.name, seq: send.seq, from: send.from }))
          .pipe(Effect.orDie);
        yield* settle;
        yield* answerAll;
      }
      continue;
    }

    if (!restartDone && scenario.restartAt !== undefined && ms(scenario.restartAt) <= at) {
      restartDone = true;
      yield* FiberSet.clear(workers);
      active = undefined;
      starting = undefined;
      yield* recovery.reconcile("startup").pipe(Effect.orDie);
      yield* orchestrator.recoverDelegatedTasks;
      continue;
    }

    if (starting !== undefined && starting.dueAt <= at) {
      yield* finishStart(starting.attemptId);
      continue;
    }

    if (active !== undefined && active.endsAt <= at) {
      active = undefined;
      yield* emit(ProviderEvents.turnCompleted(LEAD));
      continue;
    }

    const clockState = yield* TestClock.testClockWith((clock) =>
      Effect.sync(() => clock.stateUnsafe()),
    );
    const claimAt = yield* nextClaimable;
    const candidates = [
      ...pendingSends.map((send) => ms(send.at)),
      ...(restartDone || scenario.restartAt === undefined ? [] : [ms(scenario.restartAt)]),
      ...(active === undefined ? [] : [active.endsAt]),
      ...(starting === undefined ? [] : [starting.dueAt]),
      ...clockState.sleeps
        .map(([timestamp]) => timestamp - origin)
        .filter((timestamp) => timestamp > at),
      ...(Option.isSome(claimAt) && claimAt.value - origin > at ? [claimAt.value - origin] : []),
    ].filter((timestamp) => timestamp <= ms(scenario.endAt));
    if (candidates.length === 0) break;
    yield* TestClock.setTime(origin + Math.min(...candidates));
  }

  const projection = yield* orchestrator.getThreadProjection(LEAD).pipe(Effect.orDie);
  const heldMessageIds = new Set(
    projection.runs
      .filter((candidate) => candidate.status === "queued" && candidate.queueHeld === true)
      .map((candidate) => candidate.userMessageId),
  );
  const transcriptProblems = [...outcomes.entries()].flatMap(([messageId, outcome]) => {
    const message = projection.messages.find((candidate) => candidate.id === messageId);
    if (message === undefined) return [`${messageId} missing from the transcript`];
    const expected = outcome.from === "user" ? "user" : "agent";
    return message.createdBy === expected
      ? []
      : [`${messageId} shows createdBy ${message.createdBy}, sent by ${expected}`];
  });

  return {
    name: scenario.name,
    messages: [...outcomes.entries()].map(([messageId, outcome]) => ({
      messageId,
      from: outcome.from,
      sentAt: outcome.sentAt,
      deliveries: outcome.deliveries,
      held: heldMessageIds.has(messageId),
    })),
    turnsStarted,
    runs: projection.runs.map(
      (candidate) =>
        `${candidate.ordinal}:${candidate.status}${candidate.queueHeld === true ? ":held" : ""} req=${DateTime.toEpochMillis(candidate.requestedAt) - origin} start=${candidate.startedAt === null ? "-" : DateTime.toEpochMillis(candidate.startedAt) - origin} msg=${candidate.userMessageId.split(":").at(-1)}`,
    ),
    transcriptProblems,
  } satisfies ScenarioResult;
}, Effect.scoped);
