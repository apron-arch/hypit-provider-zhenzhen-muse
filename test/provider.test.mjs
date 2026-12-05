import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installDistributionPackageResolution } from "../node_modules/@hypit/hypit/packages/loader/src/node/distribution-resolution.ts";

const hypitRoot = fileURLToPath(new URL("../node_modules/@hypit/hypit/", import.meta.url));
installDistributionPackageResolution([hypitRoot]);
const { createZhenzhenMuseProvider, serviceSupport } = await import("../dist/provider.js");

const apiKey = { store: "test", key: "seedance.apiKey" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function videoPorts() {
  return {
    prompt: ["A teapot on a wooden table"],
    duration: [5],
    resolution: ["720p"],
    aspectRatio: ["16:9"],
    generateAudio: [false],
    webSearch: [false],
  };
}

function imagePorts() {
  return {
    prompt: ["Combine both references"],
    aspectRatio: ["16:9"],
    resolution: ["1K"],
  };
}

function request(kind = "video", ports = kind === "video" ? videoPorts() : imagePorts(), pendingInputs) {
  const capability = kind === "video"
    ? { module: { name: "@hypit/seedance", version: "1" }, name: "seedance-2-mini" }
    : { module: { name: "@hypit/gpt-image", version: "1" }, name: "gpt-image-2" };
  return {
    capability,
    returns: { module: { name: "@hypit/generation", version: "1" }, name: `${kind}-set` },
    constraints: { ports },
    ...(pendingInputs === undefined ? {} : { pendingInputs }),
  };
}

function invocation(need = request(), resources = {}) {
  return {
    command: {},
    need,
    operation: "op_test",
    credentials: { apiKey: { secret: "sk-test" } },
    resources: {
      get: resources.get ?? (async () => undefined),
      put: resources.put ?? (async () => { throw new Error("unexpected put"); }),
    },
    reportProgress: async () => {},
    checkpoint: async () => {},
  };
}

async function captureEndpoints(fetcher) {
  const instance = createZhenzhenMuseProvider({
    instance: "zhenzhen.muse", pool: "zhenzhen", apiKey, fetch: fetcher,
  });
  const endpoints = {};
  await instance.install({
    registerImmediateEndpoint() { throw new Error("unexpected immediate endpoint"); },
    registerAsyncEndpoint(_id, capability, _returns, handler) { endpoints[capability.name] = handler; },
  });
  assert.ok(endpoints["seedance-2-mini"]);
  assert.ok(endpoints["gpt-image-2"]);
  return endpoints;
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

test("start submits the documented Muse Video payload", async () => {
  let submission;
  let checkpoint;
  const endpoints = await captureEndpoints(async (url, init) => {
    assert.equal(url, "https://api.seedance.nz/v1/video/generations");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.authorization, "Bearer sk-test");
    submission = JSON.parse(init.body);
    return jsonResponse({ data: { task_id: "task_1" } });
  });
  const context = invocation();
  context.checkpoint = async (value) => { checkpoint = value; };

  const outcome = await endpoints["seedance-2-mini"].start(context);
  assert.equal(outcome.status, "pending");
  assert.deepEqual(outcome.handle, { id: "task_1", kind: "video" });
  assert.deepEqual(checkpoint.handle, { id: "task_1", kind: "video" });
  assert.deepEqual(submission, {
    model: "zhenzhen-video-muse",
    prompt: "A teapot on a wooden table",
    size: "16:9",
    duration: 5,
    resolution: "720p",
    n: 1,
    audio: true,
  });
});

test("video uploads references once, polls and collects without leaking the API key", async () => {
  let uploadCount = 0;
  let pollCount = 0;
  let stored;
  let submission;
  const endpoints = await captureEndpoints(async (url, init) => {
    if (url.endsWith("/v1/files/upload")) {
      uploadCount += 1;
      const file = init.body.get("file");
      assert.equal(file.type, "image/png");
      assert.equal(file.name, "reference.png");
      return jsonResponse({ url: "https://cdn.example.com/ref-1" });
    }
    if (url.endsWith("/v1/video/generations") && init.method === "POST") {
      submission = JSON.parse(init.body);
      return jsonResponse({ data: { task_id: "task_2" } });
    }
    if (url.endsWith("/v1/video/generations/task_2")) {
      pollCount += 1;
      return pollCount === 1
        ? jsonResponse({ data: { status: "RUNNING" } })
        : jsonResponse({ data: { status: "SUCCESS", result_url: "https://cdn.example.com/out.mp4" } });
    }
    if (url === "https://cdn.example.com/out.mp4") {
      assert.equal(init.headers.authorization, undefined);
      return new Response(new Uint8Array([0, 0, 0, 24]), { headers: { "content-type": "video/mp4" } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const ports = {
    ...videoPorts(),
    referenceImage: [{
      role: "image",
      artifact: { kind: "blob", resource: "res_image", size: png.byteLength, mediaType: "image/png" },
      fields: { personReference: false },
    }],
  };
  const context = invocation(request("video", ports), {
    get: async (id) => id === "res_image" ? png : undefined,
    put: async (bytes, mediaType) => {
      stored = { bytes, mediaType };
      return { kind: "blob", resource: "res_output", size: bytes.byteLength, mediaType };
    },
  });

  assert.equal((await endpoints["seedance-2-mini"].start(context)).status, "pending");
  const pending = await endpoints["seedance-2-mini"].poll({ ...context, handle: { id: "task_2", kind: "video" } });
  assert.equal(pending.status, "pending");
  assert.equal(pending.progress.phase, "running");
  const ready = await endpoints["seedance-2-mini"].poll({ ...context, handle: { id: "task_2", kind: "video" } });
  assert.equal(ready.status, "ready");
  const completed = await endpoints["seedance-2-mini"].collect({ ...context, handle: ready.handle });
  assert.equal(completed.status, "completed");
  assert.equal(stored.mediaType, "video/mp4");
  assert.equal(uploadCount, 1);
  assert.deepEqual(submission.images, ["https://cdn.example.com/ref-1"]);
});

test("image capability submits, polls and collects through /v1/image/generations", async () => {
  let submission;
  let stored;
  const endpoints = await captureEndpoints(async (url, init) => {
    if (url.endsWith("/v1/image/generations") && init.method === "POST") {
      submission = JSON.parse(init.body);
      return jsonResponse({ id: "task_img" });
    }
    if (url.endsWith("/v1/image/generations/task_img")) {
      return jsonResponse({
        code: "success",
        data: { status: "SUCCESS", data: { content: { image_urls: ["https://cdn.example.com/out.webp"] } } },
      });
    }
    if (url === "https://cdn.example.com/out.webp") {
      assert.equal(init.headers.authorization, undefined);
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp" } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  const context = invocation(request("image"), {
    put: async (bytes, mediaType) => {
      stored = { bytes, mediaType };
      return { kind: "blob", resource: "res_image_out", size: bytes.byteLength, mediaType };
    },
  });
  const endpoint = endpoints["gpt-image-2"];
  const started = await endpoint.start(context);
  assert.equal(started.status, "pending");
  assert.deepEqual(submission, {
    model: "zhenzhen-image-muse", prompt: "Combine both references", size: "16:9", n: 1,
  });
  const ready = await endpoint.poll({ ...context, handle: started.handle });
  assert.equal(ready.status, "ready");
  const completed = await endpoint.collect({ ...context, handle: ready.handle });
  assert.equal(completed.status, "completed");
  assert.equal(stored.mediaType, "image/webp");
});

test("support checks reject inputs Muse cannot preserve before upload", () => {
  assert.equal(serviceSupport(request()).status, "supported");
  assert.equal(serviceSupport(request("image")).status, "supported");
  assert.match(serviceSupport(request("video", { ...videoPorts(), firstFrame: [{}] })).reason, /firstFrame/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), lastFrame: [{}] })).reason, /lastFrame/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), referenceVideo: [{}] })).reason, /referenceVideo/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), referenceAudio: [{}] })).reason, /referenceAudio/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), generateAudio: [true] })).reason, /always generates audio/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), webSearch: [true] })).reason, /web search/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), duration: [11] })).reason, /2 to 10/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), resolution: ["1080p"] })).reason, /720p/);
  assert.match(serviceSupport(request("video", { ...videoPorts(), aspectRatio: ["21:9"] })).reason, /aspect ratio/);
  assert.match(serviceSupport(request("video", videoPorts(), [{ input: "firstFrame", role: "image" }])).reason, /firstFrame/);
  assert.match(serviceSupport(request("image", { ...imagePorts(), background: ["opaque"] })).reason, /background/);
  assert.match(serviceSupport(request("image", { ...imagePorts(), aspectRatio: ["21:9"] })).reason, /aspect ratio/);
});

test("factory rejects invalid scheduler values", () => {
  const options = { instance: "zhenzhen", pool: "zhenzhen", apiKey };
  assert.throws(() => createZhenzhenMuseProvider({ ...options, concurrency: 0 }), /concurrency/);
  assert.throws(() => createZhenzhenMuseProvider({ ...options, pollIntervalMs: 0 }), /pollIntervalMs/);
  assert.throws(() => createZhenzhenMuseProvider({ ...options, baseUrl: "http://example.com" }), /HTTPS/);
});

test("submission transport failures warn that the remote task may already exist", async () => {
  const endpoints = await captureEndpoints(async () => { throw new TypeError("timeout"); });
  await assert.rejects(endpoints["seedance-2-mini"].start(invocation()), /outcome is unknown.*may already exist/);
});

test("known submission rejections remain ordinary HTTP errors", async () => {
  const endpoints = await captureEndpoints(async () => jsonResponse({
    error: { code: "invalid_request", message: "bad prompt" },
  }, 400));
  await assert.rejects(endpoints["seedance-2-mini"].start(invocation()), /HTTP 400.*invalid_request/);
});

test("poll treats rate limits and server errors as retryable pending states", async () => {
  const endpoints = await captureEndpoints(async () => jsonResponse({ error: { code: "busy", message: "busy" } }, 429));
  const outcome = await endpoints["seedance-2-mini"].poll({
    ...invocation(), handle: { id: "task_1", kind: "video" },
  });
  assert.equal(outcome.status, "pending");
  assert.equal(outcome.progress.phase, "poll-retry");
});

test("collect rejects a result with the wrong media type", async () => {
  const endpoints = await captureEndpoints(async () => new Response("not video", { headers: { "content-type": "text/plain" } }));
  await assert.rejects(endpoints["seedance-2-mini"].collect({
    ...invocation(), handle: { id: "task_1", kind: "video", url: "https://cdn.example.com/out.mp4" },
  }), /non-video/);
});
