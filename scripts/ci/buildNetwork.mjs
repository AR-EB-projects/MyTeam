import { observeTestNetworkAttempts } from "./testNetwork.mts";
import { syncBuiltinESMExports } from "node:module";
syncBuiltinESMExports();
observeTestNetworkAttempts(() => {
  console.error("Unexpected external network attempt during test build.");
  process.exitCode = 1;
});
