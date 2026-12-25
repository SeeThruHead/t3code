import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { pooled, summarize } from "./Metrics.ts";
import * as Responsiveness from "./Responsiveness.ts";
import { evaluation, heldOut } from "./scenarios.ts";

const setName = process.env.RESEARCH_SET === "heldout" ? "heldout" : "evaluation";
const only = process.env.RESEARCH_ONLY;
const output = process.env.RESEARCH_OUT;
const chosen = (setName === "heldout" ? heldOut : evaluation).filter(
  (scenario) => only === undefined || scenario.name === only,
);

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const report = Effect.fn("ResponsivenessResearch.report")(function* (line: string) {
  if (output === undefined) return yield* Effect.log(line);
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.writeFileString(output, `${line}\n`, { flag: "a" });
});

describe("Research: responsiveness", () => {
  it.effect(`measures ${setName} scenarios`, () =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach(chosen, (scenario) =>
        Responsiveness.run(scenario).pipe(
          Effect.tap((result) =>
            toJson(summarize(result)).pipe(
              Effect.flatMap((summary) => report(`RESULT ${summary}`)),
              Effect.andThen(toJson(result)),
              Effect.flatMap((detail) => report(`DETAIL ${detail}`)),
            ),
          ),
        ),
      );
      yield* report(`POOLED ${yield* toJson(pooled(results))}`);
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie),
  );
});
