import type { Scenario, Send, Sender } from "./Responsiveness.ts";

const every = (input: {
  readonly from: Sender;
  readonly start: number;
  readonly gap: number;
  readonly count: number;
}): ReadonlyArray<Send> =>
  Array.from({ length: input.count }, (_, index) => ({
    at: input.start + input.gap * index,
    from: input.from,
  }));

const opening: Send = { at: 0, from: "user" };

export const evaluation: ReadonlyArray<Scenario> = [
  {
    name: "burst-during-tool-turn",
    firstTurn: { seconds: 600, toolEverySeconds: 20 },
    laterTurns: { seconds: 30, toolEverySeconds: 10 },
    captureSeconds: 1,
    steer: "accept",
    sends: [opening, ...every({ from: "user", start: 60, gap: 3, count: 10 })],
    endAt: 3600,
  },
  {
    name: "one-long-tool-call",
    firstTurn: { seconds: 600, toolEverySeconds: 600 },
    laterTurns: { seconds: 30, toolEverySeconds: 10 },
    captureSeconds: 1,
    steer: "accept",
    sends: [opening, { at: 30, from: "user" }],
    endAt: 3600,
  },
  {
    name: "lead-with-agent-reports",
    firstTurn: { seconds: 300, toolEverySeconds: 30 },
    laterTurns: { seconds: 300, toolEverySeconds: 30 },
    captureSeconds: 31,
    steer: "accept",
    sends: [
      opening,
      ...every({ from: "agent-a", start: 10, gap: 12, count: 10 }),
      ...every({ from: "agent-b", start: 16, gap: 12, count: 10 }),
      { at: 45, from: "user" },
      { at: 75, from: "user" },
      { at: 115, from: "user" },
    ],
    endAt: 7200,
  },
  {
    name: "provider-refuses-steer",
    firstTurn: { seconds: 180, toolEverySeconds: 15 },
    laterTurns: { seconds: 60, toolEverySeconds: 15 },
    captureSeconds: 31,
    steer: "decline",
    sends: [
      opening,
      ...every({ from: "agent-a", start: 20, gap: 30, count: 2 }),
      ...every({ from: "agent-b", start: 35, gap: 30, count: 2 }),
      ...every({ from: "user", start: 50, gap: 25, count: 3 }),
    ],
    endAt: 7200,
  },
  {
    name: "restart-mid-queue",
    firstTurn: { seconds: 600, toolEverySeconds: 600 },
    laterTurns: { seconds: 20, toolEverySeconds: 10 },
    captureSeconds: 1,
    steer: "decline",
    sends: [
      opening,
      ...every({ from: "agent-a", start: 10, gap: 10, count: 3 }),
      ...every({ from: "user", start: 15, gap: 10, count: 2 }),
    ],
    restartAt: 60,
    endAt: 3600,
  },
  {
    name: "idle-after-slow-capture",
    firstTurn: { seconds: 20, toolEverySeconds: 10 },
    laterTurns: { seconds: 20, toolEverySeconds: 10 },
    captureSeconds: 31,
    steer: "accept",
    sends: [opening, ...every({ from: "user", start: 30, gap: 40, count: 6 })],
    endAt: 3600,
  },
  {
    name: "message-during-turn-start",
    firstTurn: { seconds: 180, toolEverySeconds: 15 },
    laterTurns: { seconds: 60, toolEverySeconds: 15 },
    captureSeconds: 1,
    steer: "accept",
    sends: [
      { at: 0, from: "agent-a" },
      { at: 1, from: "user" },
      { at: 1.5, from: "user" },
      { at: 90, from: "agent-a" },
      { at: 91, from: "user" },
    ],
    endAt: 3600,
  },
];

export const heldOut: ReadonlyArray<Scenario> = [
  {
    name: "mixed-lead-day",
    firstTurn: { seconds: 480, toolEverySeconds: 60 },
    laterTurns: { seconds: 120, toolEverySeconds: 10 },
    captureSeconds: 31,
    steer: "accept",
    sends: [
      opening,
      ...every({ from: "agent-a", start: 30, gap: 90, count: 20 }),
      ...every({ from: "agent-b", start: 50, gap: 90, count: 20 }),
      ...every({ from: "user", start: 100, gap: 220, count: 8 }),
    ],
    endAt: 14400,
  },
  {
    name: "codex-queue-only",
    firstTurn: { seconds: 240, toolEverySeconds: 20 },
    laterTurns: { seconds: 30, toolEverySeconds: 10 },
    captureSeconds: 5,
    steer: "accept",
    activeSteering: false,
    sends: [
      opening,
      ...every({ from: "user", start: 20, gap: 30, count: 5 }),
      ...every({ from: "agent-a", start: 30, gap: 30, count: 5 }),
    ],
    endAt: 7200,
  },
];
