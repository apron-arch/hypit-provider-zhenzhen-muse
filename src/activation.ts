import {
  createRuntimeEndpointAdapterFacet, runtimeConfigCredentialRef, runtimeConfigExact,
  runtimeConfigObject, runtimeConfigPositiveInteger, runtimeConfigString,
} from "@hypit/runtime-local/extension";
import { createZhenzhenMuseProvider, providerModule } from "./provider.js";

export default {
  format: "hypit.package@1" as const,
  facets: [createRuntimeEndpointAdapterFacet({
    use: providerModule.name,
    activate(context) {
      const config = runtimeConfigObject(context.config, "Zhenzhen Muse");
      runtimeConfigExact(config, ["baseUrl", "apiKey", "concurrency", "pollIntervalMs"], "Zhenzhen Muse");
      const apiKey = runtimeConfigCredentialRef(config.apiKey, "Zhenzhen Muse apiKey");
      if (apiKey === undefined || context.pool === undefined) {
        throw new Error("Zhenzhen Muse requires apiKey and pool");
      }
      const baseUrl = runtimeConfigString(config.baseUrl, "baseUrl");
      return { endpoint: createZhenzhenMuseProvider({
        instance: context.instance,
        pool: context.pool,
        apiKey,
        ...(baseUrl === undefined ? {} : { baseUrl }),
        concurrency: runtimeConfigPositiveInteger(config.concurrency, "concurrency") ?? 1,
        pollIntervalMs: runtimeConfigPositiveInteger(config.pollIntervalMs, "pollIntervalMs") ?? 5_000,
      }) };
    },
  })],
};
