// AI providers. OpenRouter is the default; Kilo Gateway is a second
// provider, OpenAI-compatible, reached through the same Vercel AI SDK
// via createOpenAI with a custom base URL.
//
// Kilo models are stored with a "kilo/" prefix (e.g.
// "kilo/anthropic/claude-sonnet-4.5") so the route knows which provider
// to call. The prefix is stripped before the model ID is sent to the
// gateway. The model is fixed server-side — there is no model picker
// or API-key UI anywhere in the app.

export const KILO_BASE_URL = "https://ai-gateway.kilo.ai/api/v1";
export const KILO_PREFIX = "kilo/";

export function isKiloModel(model: string | null | undefined): boolean {
  return typeof model === "string" && model.startsWith(KILO_PREFIX);
}

export function stripKiloPrefix(model: string): string {
  return isKiloModel(model) ? model.slice(KILO_PREFIX.length) : model;
}
