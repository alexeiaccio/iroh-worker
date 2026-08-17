// Alchemy.Stack — the composition root that replaces wrangler.toml for this
// repo (R6). Declares the iroh-worker Worker resource; the RelayHub DO is
// registered via `yield* RelayHub` inside src/worker.ts's init.

import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Effect from "effect/Effect";

import Worker from "./src/worker.ts";

export default Alchemy.Stack(
  "iroh-worker",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Worker;
    return { url: worker.url };
  }),
);
