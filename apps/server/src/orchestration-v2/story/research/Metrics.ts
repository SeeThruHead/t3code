import type { MessageOutcome, ScenarioResult } from "./Responsiveness.ts";

export type Summary = {
  readonly name: string;
  readonly userP95: number;
  readonly agentP95: number;
  readonly userMessages: number;
  readonly agentMessages: number;
  readonly held: number;
  readonly turnsPerMessage: number;
  readonly problems: ReadonlyArray<string>;
};

const LOST = 999_999;

const latencyOf = (message: MessageOutcome) => {
  const first = message.deliveries[0];
  return first === undefined ? LOST : (first.at - message.sentAt) / 1000;
};

export const p95 = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};

const isUser = (message: MessageOutcome) => message.from === "user";
const counted = (message: MessageOutcome) => !message.held;

const deliveryProblems = (messages: ReadonlyArray<MessageOutcome>) => [
  ...messages
    .filter((message) => message.deliveries.length === 0 && !message.held)
    .map((message) => `${message.messageId} never reached the provider`),
  ...messages
    .filter((message) => message.deliveries.length > 1)
    .map(
      (message) => `${message.messageId} reached the provider ${message.deliveries.length} times`,
    ),
];

const orderProblems = (messages: ReadonlyArray<MessageOutcome>) =>
  [...new Set(messages.map((message) => message.from))].flatMap((sender) => {
    const delivered = messages
      .filter((message) => message.from === sender && message.deliveries[0] !== undefined)
      .map((message) => message.deliveries[0]?.at ?? 0);
    return delivered.some((at, index) => index > 0 && at < (delivered[index - 1] ?? 0))
      ? [`${sender}'s messages reached the provider out of order`]
      : [];
  });

export const summarize = (result: ScenarioResult): Summary => ({
  name: result.name,
  userP95: p95(result.messages.filter(isUser).filter(counted).map(latencyOf)),
  agentP95: p95(
    result.messages
      .filter((message) => !isUser(message))
      .filter(counted)
      .map(latencyOf),
  ),
  userMessages: result.messages.filter(isUser).length,
  agentMessages: result.messages.filter((message) => !isUser(message)).length,
  held: result.messages.filter((message) => message.held).length,
  turnsPerMessage: Number((result.turnsStarted / result.messages.length).toFixed(3)),
  problems: [
    ...deliveryProblems(result.messages),
    ...orderProblems(result.messages),
    ...result.transcriptProblems,
  ],
});

export const pooled = (results: ReadonlyArray<ScenarioResult>) => {
  const messages = results.flatMap((result) => result.messages).filter(counted);
  return {
    userP95: p95(messages.filter(isUser).map(latencyOf)),
    agentP95: p95(messages.filter((message) => !isUser(message)).map(latencyOf)),
    turnsPerMessage: Number(
      (
        results.reduce((total, result) => total + result.turnsStarted, 0) /
        results.reduce((total, result) => total + result.messages.length, 0)
      ).toFixed(3),
    ),
    problems: results.reduce((total, result) => total + summarize(result).problems.length, 0),
  };
};
