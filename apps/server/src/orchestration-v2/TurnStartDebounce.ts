import * as Context from "effect/Context";
import * as Duration from "effect/Duration";

export const TurnStartDebounce = Context.Reference<Duration.Duration>(
  "t3/orchestration-v2/TurnStartDebounce",
  { defaultValue: () => Duration.millis(500) },
);
