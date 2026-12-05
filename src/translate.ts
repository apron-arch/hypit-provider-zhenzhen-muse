export const DEFAULT_BASE_URL = "https://api.seedance.nz";
export const VIDEO_MODEL = "zhenzhen-video-muse";
export const IMAGE_MODEL = "zhenzhen-image-muse";
export const VIDEO_SUBMIT_PATH = "/v1/video/generations";
export const IMAGE_SUBMIT_PATH = "/v1/image/generations";
export const UPLOAD_PATH = "/v1/files/upload";
export const USER_AGENT = "hypit-provider-zhenzhen-muse/0.1.0";

export const MIN_SECONDS = 2;
export const MAX_SECONDS = 10;
export const MAX_IMAGES = 9;
/** Muse accepts at most 11 MiB of original image bytes per request. */
export const MAX_IMAGE_TOTAL_BYTES = 11 * 1024 * 1024;
export const RATIOS = new Set(["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]);

export function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function object(value: unknown): Record<string, unknown> {
  const result = asObject(value);
  if (result === undefined) throw new Error("Expected a Zhenzhen Muse response object");
  return result;
}

export function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Expected nonempty Zhenzhen Muse text");
  return value;
}

function redact(value: string): string {
  return value.replace(/https?:\/\/\S+/giu, "[redacted-url]");
}

/** Provider addresses use HTTPS; loopback HTTP is allowed for local gateway development. */
export function serviceAddress(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Zhenzhen Muse baseUrl must use HTTPS or loopback HTTP");
  }
  return url.href;
}

/** Upload and result URLs are public HTTPS capabilities, never API credentials to echo. */
export function publicMediaAddress(value: unknown): string {
  const raw = text(value);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Zhenzhen Muse media must be a valid public HTTPS URL"); }
  if (url.protocol !== "https:") throw new Error("Zhenzhen Muse media must use a public HTTPS URL");
  return url.href;
}

export function publicFailure(value: unknown): { code: string; message: string } | undefined {
  const error = asObject(value);
  if (error === undefined) return undefined;
  const code = error.code ?? error.type;
  const message = error.message ?? error.fail_reason;
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return { code, message: redact(message) };
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** Zhenzhen's /v1/files/upload accepts JPG/JPEG/PNG/WEBP; detect by signature, not filename. */
export function imageMediaType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  throw new Error("Muse reference images must be PNG, JPEG or WebP");
}

export function imageExtension(mediaType: string): string {
  switch (mediaType) {
    case "image/png": return "png";
    case "image/jpeg": return "jpg";
    case "image/webp": return "webp";
    default: throw new Error(`Muse has no upload extension for ${mediaType}`);
  }
}

export function validateImage(bytes: Uint8Array, accumulatedBytes: number): { mediaType: ReturnType<typeof imageMediaType>; totalBytes: number } {
  const mediaType = imageMediaType(bytes);
  const totalBytes = accumulatedBytes + bytes.byteLength;
  if (totalBytes > MAX_IMAGE_TOTAL_BYTES) {
    throw new Error(`Muse reference images must total at most ${MAX_IMAGE_TOTAL_BYTES} bytes`);
  }
  return { mediaType, totalBytes };
}

export function secretOf(credentials: Readonly<Record<string, { secret: string } | undefined>>): string {
  return text(credentials.apiKey?.secret);
}

function urlValues(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => urlValues(item));
  }
  if (typeof value !== "string" || value.trim().length === 0) return [];
  try { return [publicMediaAddress(value)]; } catch { return []; }
}

/** Submit responses use either the legacy generic envelope or the OpenAI-style video envelope. */
export function taskId(payload: Record<string, unknown>): string {
  const data = asObject(payload.data) ?? {};
  for (const candidate of [payload.id, payload.task_id, data.id, data.task_id]) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  throw new Error("Zhenzhen Muse submission returned no task id");
}

export type MuseTaskState =
  | { readonly status: "pending"; readonly phase: string }
  | { readonly status: "failed"; readonly code: string; readonly message: string }
  | { readonly status: "ready"; readonly url: string };

/** Parse both the generic `{ code, data }` task record and the OpenAI-style video task record. */
export function parseTask(payload: Record<string, unknown>): MuseTaskState {
  const data = asObject(payload.data) ?? payload;
  const nested = asObject(data.data);
  const content = asObject(nested?.content) ?? asObject(data.content);
  const metadata = asObject(payload.metadata) ?? asObject(data.metadata);
  const status = text(data.status ?? nested?.status ?? payload.status).toUpperCase();

  if (["NOT_START", "SUBMITTED", "PENDING", "QUEUED", "RUNNING", "IN_PROGRESS", "PROCESSING"].includes(status)) {
    return { status: "pending", phase: status.toLowerCase() };
  }
  if (["FAILURE", "FAILED", "CANCELLED", "CANCELED"].includes(status)) {
    const reason = typeof data.fail_reason === "string" ? data.fail_reason
      : typeof nested?.fail_reason === "string" ? nested.fail_reason : undefined;
    const failure = publicFailure(data.error)
      ?? publicFailure(nested?.error)
      ?? publicFailure(payload.error)
      ?? (reason === undefined ? undefined : { code: "MUSE_TASK_FAILED", message: redact(reason) });
    return { status: "failed", code: failure?.code ?? "MUSE_TASK_FAILED",
      message: failure?.message ?? `Muse task ended in ${status.toLowerCase()}` };
  }
  if (["SUCCESS", "SUCCEEDED", "COMPLETED"].includes(status)) {
    const candidates = [
      data.result_url, data.url, nested?.result_url, nested?.url,
      content?.video_url, content?.image_url, content?.image_urls, content?.url,
      metadata?.url,
    ];
    for (const candidate of candidates) {
      const [url] = urlValues(candidate);
      if (url !== undefined) return { status: "ready", url };
    }
    throw new Error("Zhenzhen Muse task succeeded without a media URL");
  }
  throw new Error(`Zhenzhen Muse returned an unknown task state: ${status}`);
}

function authoredSize(value: unknown): string {
  const ratio = value === undefined ? "auto" : String(value);
  if (ratio === "adaptive") return "auto";
  if (!RATIOS.has(ratio)) throw new Error(`Muse does not render aspect ratio ${ratio}`);
  return ratio;
}

function authoredImages(value: unknown): string[] {
  const images = Array.isArray(value) ? urlValues(value) : [];
  if (images.length > MAX_IMAGES) throw new Error(`Muse accepts at most ${MAX_IMAGES} reference images`);
  return images;
}

/** Translate a compiled Hypit video request into the documented Muse Video payload. */
export function toVideoPayload(wire: Record<string, unknown>): Record<string, unknown> {
  const prompt = text(wire.prompt);
  if (prompt.trim().length === 0) throw new Error("Muse requires a nonempty prompt");

  const duration = wire.duration === undefined ? MAX_SECONDS : Number(wire.duration);
  if (!Number.isInteger(duration) || duration < MIN_SECONDS || duration > MAX_SECONDS) {
    throw new Error(`Muse Video requires a whole-second duration from ${MIN_SECONDS} to ${MAX_SECONDS}`);
  }
  const resolution = wire.resolution === undefined ? "720p" : String(wire.resolution);
  if (resolution !== "720p") throw new Error(`Muse Video renders at 720p, not ${resolution}`);

  if (wire.firstFrame !== undefined || wire.lastFrame !== undefined) {
    throw new Error("Muse Video has no first-frame or last-frame control; use reference images");
  }
  if (Array.isArray(wire.videoReferences) && wire.videoReferences.length > 0) {
    throw new Error("Muse Video does not accept reference video");
  }
  if (Array.isArray(wire.audioReferences) && wire.audioReferences.length > 0) {
    throw new Error("Muse Video does not accept reference audio");
  }
  if (wire.search === true) throw new Error("Muse Video does not accept web search");

  const images = authoredImages(wire.museImages);
  const payload: Record<string, unknown> = {
    model: VIDEO_MODEL,
    prompt,
    size: authoredSize(wire.ratio),
    duration,
    resolution: "720p",
    n: 1,
    audio: true,
  };
  if (images.length > 0) payload.images = images;
  return payload;
}

/** Translate a compiled Hypit image request into the documented Muse Image payload. */
export function toImagePayload(wire: Record<string, unknown>): Record<string, unknown> {
  const prompt = text(wire.prompt);
  if (prompt.trim().length === 0) throw new Error("Muse requires a nonempty prompt");
  if (wire.background !== undefined) throw new Error("Muse Image has no background control");

  const images = authoredImages(wire.museImages);
  const payload: Record<string, unknown> = {
    model: IMAGE_MODEL,
    prompt,
    size: authoredSize(wire.ratio),
    n: 1,
  };
  if (images.length > 0) payload.images = images;
  return payload;
}
