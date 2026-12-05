import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installDistributionPackageResolution } from "../node_modules/@hypit/hypit/packages/loader/src/node/distribution-resolution.ts";
import { verifyPackageContributions } from "../node_modules/@hypit/hypit/packages/loader/src/contribution.ts";

const hypitRoot = fileURLToPath(new URL("../node_modules/@hypit/hypit/", import.meta.url));
installDistributionPackageResolution([hypitRoot]);
const { isRuntimeAdapterFacet } = await import("../node_modules/@hypit/runtime-local/dist/extension.js");

const contribution = (await import("../dist/activation.js")).default;

const context = {
  hostStateRoot: "/tmp/hypit-test-host",
  dataRoot: "/tmp/hypit-test-data",
  instance: "zhenzhen",
  pool: "zhenzhen",
  config: {
    baseUrl: "https://api.seedance.nz",
    apiKey: { store: "local", key: "seedance.apiKey" },
    concurrency: 2,
    pollIntervalMs: 5000,
  },
};

test("activation exports a valid Hypit package contribution", () => {
  assert.equal(contribution.format, "hypit.package@1");
  verifyPackageContributions([contribution]);
  assert.equal(contribution.facets.length, 1);
  assert.ok(isRuntimeAdapterFacet(contribution.facets[0]));
});

test("activation resolves configuration into an Endpoint", async () => {
  const facet = contribution.facets[0];
  const activated = await facet.implementation.activate(context);
  const instance = activated.endpoint;
  assert.deepEqual(instance.offers.map((offer) => offer.capability.name), ["seedance-2-mini", "gpt-image-2"]);
  const endpoints = {};
  await instance.install({
    registerImmediateEndpoint() { throw new Error("unexpected immediate endpoint"); },
    registerAsyncEndpoint(_id, capability, _returns, handler) { endpoints[capability.name] = handler; },
  });
  assert.equal(typeof endpoints["seedance-2-mini"].start, "function");
  assert.equal(typeof endpoints["gpt-image-2"].start, "function");
});

test("activation rejects unknown or invalid configuration", async () => {
  const facet = contribution.facets[0];
  const activate = async (patch) => facet.implementation.activate({ ...context, ...patch });
  await assert.rejects(activate({ config: { ...context.config, unknownOption: true } }), /unknownOption/);
  await assert.rejects(activate({ config: { ...context.config, concurrency: 0 } }), /concurrency/);
  await assert.rejects(activate({ pool: undefined }), /requires apiKey and pool/);
});
