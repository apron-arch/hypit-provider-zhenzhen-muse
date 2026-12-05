import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installDistributionPackageResolution } from "../node_modules/@hypit/hypit/packages/loader/src/node/distribution-resolution.ts";

const hypitRoot = fileURLToPath(new URL("../node_modules/@hypit/hypit/", import.meta.url));
installDistributionPackageResolution([hypitRoot]);
const {
  IMAGE_MODEL, VIDEO_MODEL, imageMediaType, parseTask, taskId, toImagePayload, toVideoPayload,
  validateImage,
} = await import("../dist/translate.js");

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

test("toVideoPayload writes the documented Muse Video body", () => {
  assert.deepEqual(toVideoPayload({
    prompt: "Ocean waves at sunset, natural wave sounds",
    duration: 5,
    resolution: "720p",
    ratio: "9:16",
    museImages: ["https://cdn.example.com/a.png"],
  }), {
    model: VIDEO_MODEL,
    prompt: "Ocean waves at sunset, natural wave sounds",
    size: "9:16",
    duration: 5,
    resolution: "720p",
    n: 1,
    audio: true,
    images: ["https://cdn.example.com/a.png"],
  });
});

test("toVideoPayload applies defaults and rejects out-of-range inputs", () => {
  const base = { prompt: "a cat", ratio: "auto" };
  assert.deepEqual(toVideoPayload(base), {
    model: VIDEO_MODEL, prompt: "a cat", size: "auto", duration: 10,
    resolution: "720p", n: 1, audio: true,
  });
  assert.throws(() => toVideoPayload({ ...base, duration: 1 }), /2 to 10/);
  assert.throws(() => toVideoPayload({ ...base, duration: 11 }), /2 to 10/);
  assert.throws(() => toVideoPayload({ ...base, resolution: "1080p" }), /720p/);
  assert.throws(() => toVideoPayload({ ...base, ratio: "21:9" }), /aspect ratio/);
  assert.throws(() => toVideoPayload({ ...base, firstFrame: "https://x.example/a.png" }), /first-frame/);
  assert.throws(() => toVideoPayload({ ...base, search: true }), /web search/);
});

test("toImagePayload writes the documented Muse Image body", () => {
  assert.deepEqual(toImagePayload({
    prompt: "Combine both references", ratio: "16:9",
    museImages: ["https://cdn.example.com/a.png", "https://cdn.example.com/b.jpg"],
  }), {
    model: IMAGE_MODEL,
    prompt: "Combine both references",
    size: "16:9",
    n: 1,
    images: ["https://cdn.example.com/a.png", "https://cdn.example.com/b.jpg"],
  });
  assert.throws(() => toImagePayload({ prompt: "x", ratio: "auto", background: "opaque" }), /background/);
});

test("parseTask handles generic and OpenAI-style task records", () => {
  assert.deepEqual(parseTask({ data: { status: "IN_PROGRESS" } }), { status: "pending", phase: "in_progress" });
  assert.deepEqual(parseTask({ status: "queued" }), { status: "pending", phase: "queued" });
  assert.deepEqual(parseTask({ data: { status: "SUCCESS", result_url: "https://cdn.example.com/out.mp4" } }), {
    status: "ready", url: "https://cdn.example.com/out.mp4",
  });
  assert.deepEqual(parseTask({
    data: { status: "SUCCESS", data: { content: { image_urls: ["https://cdn.example.com/out.webp"] } } },
  }), { status: "ready", url: "https://cdn.example.com/out.webp" });
  assert.deepEqual(parseTask({
    status: "completed", metadata: { url: "https://cdn.example.com/out.mp4" },
  }), { status: "ready", url: "https://cdn.example.com/out.mp4" });
  assert.deepEqual(parseTask({ data: { status: "FAILURE", fail_reason: "bad prompt" } }), {
    status: "failed", code: "MUSE_TASK_FAILED", message: "bad prompt",
  });
  assert.throws(() => parseTask({ data: { status: "SUCCESS" } }), /without a media URL/);
});

test("taskId reads both submit envelopes", () => {
  assert.equal(taskId({ id: "task_1" }), "task_1");
  assert.equal(taskId({ data: { task_id: "task_2" } }), "task_2");
  assert.throws(() => taskId({}), /no task id/);
});

test("reference images are detected by signature and bounded in total", () => {
  assert.equal(imageMediaType(png), "image/png");
  assert.equal(imageMediaType(jpeg), "image/jpeg");
  assert.throws(() => imageMediaType(new Uint8Array([1, 2, 3])), /PNG, JPEG or WebP/);
  const oversizedPng = new Uint8Array(11 * 1024 * 1024 + 1);
  oversizedPng.set(png);
  assert.throws(() => validateImage(oversizedPng, 0), /at most/);
});
