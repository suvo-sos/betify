import { NextResponse } from "next/server";
import { KILO_BASE_URL, KILO_PREFIX } from "@/lib/ai-providers";

type ORModel = {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { modality?: string; input_modalities?: string[]; output_modalities?: string[] };
  top_provider?: { is_moderated?: boolean };
};

type KiloModel = {
  id: string;
  name?: string;
  context_length?: number;
  contextLength?: number;
  is_free?: boolean;
  isFree?: boolean;
  pricing?: { prompt?: string; completion?: string };
};

type ListedModel = {
  id: string;
  name: string;
  contextLength: number | null;
  isFree: boolean;
};

async function fetchOpenRouterModels(): Promise<ListedModel[]> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return [];
  const res = await fetch("https://openrouter.ai/api/v1/models", {
    headers: { Authorization: `Bearer ${apiKey}` },
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) return [];
  return (((data as { data?: ORModel[] } | null)?.data ?? []) as ORModel[])
    .filter((m) => typeof m?.id === "string")
    .filter((m) => {
      const out = m.architecture?.output_modalities ?? [];
      const inp = m.architecture?.input_modalities ?? [];
      // keep text-capable models; allow multimodal that includes text
      const outOk = out.length === 0 || out.includes("text");
      const inOk = inp.length === 0 || inp.includes("text");
      return outOk && inOk;
    })
    .map((m) => {
      const prompt = Number(m.pricing?.prompt ?? "1");
      const completion = Number(m.pricing?.completion ?? "1");
      const isFree = m.id.endsWith(":free") || (prompt === 0 && completion === 0);
      return {
        id: m.id,
        name: m.name || m.id,
        contextLength: m.context_length ?? null,
        isFree,
      };
    });
}

async function fetchKiloModels(): Promise<ListedModel[]> {
  // Kilo's /models needs no authentication. Kilo ids are stored with a
  // "kilo/" prefix so the picker groups them under Kilo and the chat
  // route knows to call the gateway instead of OpenRouter.
  const res = await fetch(`${KILO_BASE_URL}/models`, { cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok) return [];
  return (((data as { data?: KiloModel[] } | null)?.data ?? []) as KiloModel[])
    .filter((m) => typeof m?.id === "string")
    .map((m) => {
      const prompt = Number(m.pricing?.prompt ?? "1");
      const completion = Number(m.pricing?.completion ?? "1");
      const isFree =
        m.is_free === true ||
        m.isFree === true ||
        (m.pricing != null && prompt === 0 && completion === 0);
      return {
        id: `${KILO_PREFIX}${m.id}`,
        name: m.name || m.id,
        contextLength: m.context_length ?? m.contextLength ?? null,
        isFree,
      };
    });
}

export async function GET() {
  const [orModels, kiloModels] = await Promise.all([
    fetchOpenRouterModels().catch(() => []),
    fetchKiloModels().catch(() => []),
  ]);
  const models = [...orModels, ...kiloModels].sort((a, b) => {
    if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  if (models.length === 0) {
    return NextResponse.json(
      { error: "Failed to fetch models from OpenRouter and Kilo Gateway" },
      { status: 500 },
    );
  }
  return NextResponse.json({ models }, { headers: { "Cache-Control": "public, max-age=300" } });
}
