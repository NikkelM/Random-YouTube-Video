// Pages and content scripts wait for synced settings before their modules run
import { configSyncReady } from "./chromeStorage.js";

await configSyncReady;

export * from "./chromeStorage.js";
