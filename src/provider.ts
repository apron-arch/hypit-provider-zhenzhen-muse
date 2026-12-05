import { canonicalize, defineEndpoint, wakeAfter } from "@hypit/hypit/endpoint";
import type { AsyncEndpoint, CredentialRef, EndpointRequest } from "@hypit/hypit/endpoint";
import {
  compileWireRequest, generationTypes, mappingSupportsRequest,
  sealGeneratedImageSet, sealGeneratedVideoSet, selectWireModelForRequest,
} from "@hypit/generation";
import type { GenerationRequest, GenerationWireMapping } from "@hypit/generation";
import {
  DEFAULT_BASE_URL, IMAGE_MODEL, IMAGE_SUBMIT_PATH, MAX_IMAGES, MAX_SECONDS, MIN_SECONDS,
  RATIOS, UPLOAD_PATH, USER_AGENT, VIDEO_MODEL, VIDEO_SUBMIT_PATH, asObject, imageExtension,
  object, parseTask, publicFailure, secretOf, serviceAddress, taskId, text, toImagePayload,
  toVideoPayload, validateImage,
} from "./translate.js";

export { IMAGE_MODEL, VIDEO_MODEL, parseTask, toImagePayload, toVideoPayload } from "./translate.js";

export const providerModule = { name: "hypit-provider-zhenzhen-muse", version: "1" } as const;

// The provider publishes Muse through Hypit's established author slots. The SVML
// model name stays ordinary; the configured Endpoint chooses the upstream Muse model.
export const videoCapability = { module: { name: "@hypit/seedance", version: "1" }, name: "seedance-2-mini" } as const;
export const imageCapability = { module: { name: "@hypit/gpt-image", version: "1" }, name: "gpt-image-2" } as const;

const PERSON_REFERENCE = ["personReference"] as const;

export const videoMapping: GenerationWireMapping = {
  capability: videoCapability, result: "video", routes: [{ model: VIDEO_MODEL }],
  fields: {
    prompt: { as: "value", field: "prompt" },
    duration: { as: "value", field: "duration" },
    resolution: { as: "value", field: "resolution" },
    aspectRatio: { as: "value", field: "ratio" },
    generateAudio: { as: "value", field: "audio" },
    webSearch: { as: "value", field: "search" },
    referenceImage: { as: "urlArray", field: "museImages", resourceFields: [...PERSON_REFERENCE] },
    referenceVideo: { as: "urlArray", field: "videoReferences", resourceFields: [...PERSON_REFERENCE] },
    referenceAudio: { as: "urlArray", field: "audioReferences" },
    firstFrame: { as: "url", field: "firstFrame", resourceFields: [...PERSON_REFERENCE] },
    lastFrame: { as: "url", field: "lastFrame", resourceFields: [...PERSON_REFERENCE] },
  },
};

export const imageMapping: GenerationWireMapping = {
  capability: imageCapability, result: "image", routes: [{ model: IMAGE_MODEL }],
  fields: {
    prompt: { as: "value", field: "prompt" },
    aspectRatio: { as: "value", field: "ratio" },
    resolution: { as: "value", field: "resolution" },
    background: { as: "value", field: "background" },
    images: { as: "urlArray", field: "museImages" },
  },
};

type MediaKind = "video" | "image";

function kindFor(request: EndpointRequest): MediaKind | undefined {
  const name = request.capability.name;
  if (name === videoCapability.name) return "video";
  if (name === imageCapability.name) return "image";
  return undefined;
}

function mappingFor(kind: MediaKind): GenerationWireMapping {
  return kind === "video" ? videoMapping : imageMapping;
}

function pathFor(kind: MediaKind): string {
  return kind === "video" ? VIDEO_SUBMIT_PATH : IMAGE_SUBMIT_PATH;
}

function unsupported(reason: string) {
  return { status: "unsupported" as const, reason };
}

/** Check service limits before any reference is uploaded or any task is submitted. */
export function serviceSupport(request: EndpointRequest) {
  const kind = kindFor(request);
  if (kind === undefined) return unsupported(`Zhenzhen Muse does not implement capability ${request.capability.name}`);
  const constraints = request.constraints as unknown as GenerationRequest;
  const ports = constraints.ports;
  const pending = request.pendingInputs?.map((slot) => slot.input) ?? [];
  const mapping = mappingFor(kind);

  if (kind === "video") {
    const duration = ports.duration?.[0];
    if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration)
      || duration < MIN_SECONDS || duration > MAX_SECONDS)) {
      return unsupported(`Muse Video renders whole-second durations from ${MIN_SECONDS} to ${MAX_SECONDS}`);
    }
    if (ports.resolution?.[0] !== undefined && String(ports.resolution[0]) !== "720p") {
      return unsupported(`Muse Video renders at 720p, not ${String(ports.resolution[0])}`);
    }
    const ratio = ports.aspectRatio?.[0];
    if (ratio !== undefined && String(ratio) !== "adaptive" && !RATIOS.has(String(ratio))) {
      return unsupported(`Muse Video renders aspect ratios ${[...RATIOS].join(", ")}, not ${String(ratio)}`);
    }
    if (ports.generateAudio?.[0] === true) {
      return unsupported("Muse Video always generates audio and has no off switch");
    }
    if (ports.webSearch?.[0] === true) return unsupported("Muse Video does not accept web search");
    for (const port of ["referenceVideo", "referenceAudio", "firstFrame", "lastFrame"]) {
      if ((ports[port]?.length ?? 0) > 0) return unsupported(`Muse Video does not accept ${port}`);
      if (pending.includes(port)) return unsupported(`Muse Video does not accept ${port}`);
    }
    if ((ports.referenceImage?.length ?? 0) > MAX_IMAGES || (pending.filter((item) => item === "referenceImage").length) > MAX_IMAGES) {
      return unsupported(`Muse Video accepts at most ${MAX_IMAGES} reference images`);
    }
  } else {
    const ratio = ports.aspectRatio?.[0];
    if (ratio !== undefined && !RATIOS.has(String(ratio))) {
      return unsupported(`Muse Image renders aspect ratios ${[...RATIOS].join(", ")}, not ${String(ratio)}`);
    }
    if (ports.background?.[0] !== undefined || pending.includes("background")) {
      return unsupported("Muse Image has no background control");
    }
    if ((ports.images?.length ?? 0) > MAX_IMAGES) return unsupported(`Muse Image accepts at most ${MAX_IMAGES} reference images`);
  }

  try {
    selectWireModelForRequest(mapping, constraints, pending);
  } catch (error) {
    return unsupported(error instanceof Error ? error.message : String(error));
  }
  return mappingSupportsRequest(mapping, request.constraints)
    ? { status: "supported" as const }
    : unsupported("Muse does not accept one of the requested inputs");
}

function failureStatus(error: unknown): number | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

export function createZhenzhenMuseProvider(options: {
  instance: string;
  pool: string;
  apiKey: CredentialRef;
  baseUrl?: string;
  concurrency?: number;
  pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
}) {
  const base = serviceAddress(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/u, "");
  const concurrency = options.concurrency ?? 1;
  const interval = options.pollIntervalMs ?? 5_000;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("Muse concurrency must be a positive safe integer");
  if (!Number.isSafeInteger(interval) || interval < 1) throw new Error("Muse pollIntervalMs must be a positive safe integer");
  const fetcher = options.fetch ?? globalThis.fetch;

  async function json(path: string, secret: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const response = await fetcher(`${base}${path}`, {
      ...init,
      headers: {
        "user-agent": USER_AGENT,
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...init.headers,
      },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      let error: ReturnType<typeof publicFailure>;
      try { error = publicFailure(object(await response.json()).error); }
      catch { /* Keep HTTP evidence when the service has no public error body. */ }
      const requestId = response.headers.get("x-request-id");
      throw Object.assign(new Error(`Zhenzhen Muse ${init.method ?? "GET"} ${path} returned HTTP ${response.status}`
        + (requestId === null ? "" : `; request=${requestId}`)
        + (error === undefined ? "" : `; ${error.code}: ${error.message}`)),
      { status: response.status }, error === undefined ? {} : { code: error.code });
    }
    return object(await response.json());
  }

  const endpoint: AsyncEndpoint = {
    async start(context) {
      const supported = serviceSupport(context.need);
      if (supported.status === "unsupported") throw new Error(supported.reason);
      const kind = kindFor(context.need);
      if (kind === undefined) throw new Error("Muse cannot identify the requested capability");
      const secret = secretOf(context.credentials);
      const authored = context.need.constraints as unknown as GenerationRequest;

      const uploads = new Map<string, Promise<string>>();
      let imageBytes = 0;
      await context.reportProgress?.({ phase: `Preparing Muse ${kind} request` });
      const compiled = await compileWireRequest(mappingFor(kind), authored, async (artifact) => {
        const pending = uploads.get(artifact.resource);
        if (pending !== undefined) return pending;
        const bytes = await context.resources.get(artifact.resource);
        if (bytes === undefined) throw new Error("Muse reference image is unavailable");
        const validated = validateImage(bytes, imageBytes);
        imageBytes = validated.totalBytes;

        const upload = (async () => {
          const form = new FormData();
          form.set("file", new Blob([new Uint8Array(bytes)], { type: validated.mediaType }),
            `reference.${imageExtension(validated.mediaType)}`);
          const response = await fetcher(`${base}${UPLOAD_PATH}`, {
            method: "POST",
            headers: { "user-agent": USER_AGENT, authorization: `Bearer ${secret}` },
            body: form,
            signal: AbortSignal.timeout(120_000),
          });
          if (!response.ok) {
            let detail = "";
            try { detail = (await response.text()).slice(0, 500).replace(/https?:\/\/\S+/giu, "[redacted-url]"); }
            catch { /* Keep HTTP status. */ }
            throw new Error(`Zhenzhen Muse POST ${UPLOAD_PATH} returned HTTP ${response.status}${detail === "" ? "" : `; ${detail}`}`);
          }
          const url = object(await response.json()).url;
          if (typeof url !== "string" || url.length === 0) throw new Error("Zhenzhen Muse upload returned no URL");
          const parsed = new URL(url);
          if (parsed.protocol !== "https:") throw new Error("Muse reference media must use a public HTTPS URL");
          return parsed.href;
        })();
        uploads.set(artifact.resource, upload);
        return upload;
      });

      const wire = object(compiled.input);
      const payload = kind === "video" ? toVideoPayload(wire) : toImagePayload(wire);
      const path = pathFor(kind);
      await context.reportProgress?.({ phase: `Submitting Muse ${payload.model} task` });
      let created: Record<string, unknown>;
      try {
        created = await json(path, secret, { method: "POST", body: JSON.stringify(payload) });
      } catch (error) {
        const status = failureStatus(error);
        if (status === undefined || status >= 500) {
          throw new Error("Zhenzhen Muse submission outcome is unknown; the task may already exist. Check the account before retrying.", { cause: error });
        }
        throw error;
      }
      const id = taskId(created);
      const handle = { id, kind };
      await context.checkpoint?.({ handle: canonicalize(handle), receipt: { id } });
      return { ...wakeAfter(canonicalize(handle), interval), receipt: { id } };
    },

    async poll(context) {
      const handle = asObject(context.handle);
      const id = text(handle?.id);
      const kind = handle?.kind === "image" ? "image" : "video";
      const secret = secretOf(context.credentials);
      let response: Record<string, unknown>;
      try {
        response = await json(`${pathFor(kind)}/${encodeURIComponent(id)}`, secret);
      } catch (error) {
        const status = failureStatus(error);
        if (status === 429 || (status !== undefined && status >= 500)) {
          return wakeAfter(context.handle, interval, Date.now(), { phase: "poll-retry" });
        }
        throw error;
      }
      const state = parseTask(response);
      if (state.status === "pending") return wakeAfter(context.handle, interval, Date.now(), { phase: state.phase });
      if (state.status === "failed") {
        return { status: "failed", receipt: { id }, failure: {
          code: state.code, message: `Muse task ${id} failed: ${state.message}`,
        } };
      }
      return { status: "ready", handle: canonicalize({ id, kind, url: state.url }) };
    },

    async collect(context) {
      const handle = asObject(context.handle);
      const url = text(handle?.url);
      const kind = handle?.kind === "image" ? "image" : "video";
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") throw new Error("Muse result URL must be HTTPS");
      await context.reportProgress?.({ phase: `Receiving Muse ${kind}` });
      const response = await fetcher(parsed.href, {
        headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(600_000),
      });
      if (!response.ok) throw new Error(`Muse result download returned HTTP ${response.status}`);
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      const expected = kind === "video" ? "video/" : "image/";
      if (!mediaType.startsWith(expected)) throw new Error(`Muse returned a non-${kind} result`);
      const artifact = await context.resources.put(new Uint8Array(await response.arrayBuffer()), mediaType);
      return { status: "completed", result: { value: {
        kind: "inline",
        value: canonicalize(kind === "video" ? sealGeneratedVideoSet({ videos: [artifact] }) : sealGeneratedImageSet({ images: [artifact] })),
      } }, receipt: { id: text(handle?.id) } };
    },
  };

  return defineEndpoint({
    instance: options.instance,
    pool: options.pool,
    credentials: { apiKey: options.apiKey },
    credentialInputs: { apiKey: { label: "Zhenzhen Muse API key (sk-...)" } },
    defaultConcurrency: concurrency,
    actionLimits: { submit: { concurrency: 1 }, poll: { concurrency: 4 }, collect: { concurrency: 2 } },
    pricing: { kind: "page", url: "https://api.seedance.nz/docs/" },
    async readPricing() {
      return [{ source: "https://api.seedance.nz/docs/", data: canonicalize({
        videoModel: VIDEO_MODEL, imageModel: IMAGE_MODEL,
        videoSeconds: { min: MIN_SECONDS, max: MAX_SECONDS, resolution: "720p" },
        imageReferences: { max: MAX_IMAGES },
        settlement: "charged after task completion; failed tasks are refunded",
      }), summary: "Muse tasks settle after completion from the Zhenzhen account balance; see the service documentation for current prices." }];
    },
    capabilities: [
      {
        capability: videoCapability, returns: generationTypes.videoSet, lifecycle: "asynchronous" as const,
        supports: serviceSupport, endpoint,
      },
      {
        capability: imageCapability, returns: generationTypes.imageSet, lifecycle: "asynchronous" as const,
        supports: serviceSupport, endpoint,
      },
    ],
  });
}
