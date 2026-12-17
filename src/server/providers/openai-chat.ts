import { tx } from "@/i18n/locales";
import { z } from "zod";
import { CostAmount, type Capability, type CostEstimate, type PlanOperation } from "@/contracts";
import { DomainFailure } from "../errors";
import { AdapterProfile, host, join, noPolling, unknownCost } from "./adapters";
import { checkBaseUrl, decodeImage, failOnStatus, providerFetch, resolveSecret, toDataUrl } from "./http";
import { type GenericRoute, genericCanvas, genericCapabilities, genericLimits, genericSupports, genericWantsAlpha, genericWantsOpaque } from "./generic-route";
import { ProviderError, type ProviderAdapter, type ProviderImage, type ProviderResult, type ProviderSubmitRequest, type RemoteStatus, type SubmitOutcome } from "./types";

/**
 * Inferência local de primeira classe: servidor OpenAI-compatível na rede
 * local (ex.: vLLM-Omni em http://192.168.0.30:8099/v1). Sem credencial por
 * padrão; texto→imagem vai em `images/generations` e imagem+referências em
 * `chat/completions` multimodal. Tudo síncrono, sem máscara nativa:
 * estrutura (folha, gabarito, planta, máscara) vai como guia raster e é
 * conferida localmente.
 */

export const OpenAIChatMultimodalConfig = z.strictObject({
  /** Canvas pedido ao servidor quando o plano não fixa um (auto = 1024×1024). */
  size: z.string().regex(/^(auto|\d+x\d+)$/).default("1024x1024"),
  /** Passos de inferência; omitido usa o padrão do servidor (alguns modelos exigem um valor fixo). */
  steps: z.number().int().positive().optional(),
  /** Escala de guidance; omitida usa o padrão do servidor. */
  guidanceScale: z.number().positive().optional(),
  /** Máximo de imagens de entrada nos blocos multimodais do chat. */
  maxReferences: z.number().int().min(0).max(16).default(4),
  /** Alfa nativo: a maioria dos modelos locais pinta fundo opaco; cor-chave vem do plano. */
  transparent: z.boolean().default(false),
  /** Hosts dos quais baixar imagens quando o servidor responde com URL. */
  allowedDownloadHosts: z.array(z.string()).default([]),
  /** Preço por imagem informado pelo operador (0 para servidor próprio). */
  pricePerImage: CostAmount.nullable().default(null),
  /** Geração local é lenta: prazo maior que os provedores remotos. */
  timeoutMs: z.number().int().positive().default(300_000),
});

/** "1024x1024" → [1024, 1024]; "auto" → null (o servidor decide). */
function parseSize(size: string): [number, number] | null {
  if (size === "auto") return null;
  const [w, h] = size.split("x").map(Number) as [number, number];
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? [w, h] : null;
}

interface ChatImageBlock {
  type?: string;
  image_url?: { url?: string };
  b64_json?: string;
}

export class OpenAIChatMultimodalAdapter implements ProviderAdapter {
  readonly transport = "openai_chat_multimodal" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  private readonly config: z.infer<typeof OpenAIChatMultimodalConfig>;
  private readonly route: GenericRoute;

  constructor(
    private readonly profile: AdapterProfile,
    config: unknown,
  ) {
    if (!profile.model) throw new DomainFailure("validation_failed", tx("Perfil de inferência local exige o ID do modelo", "A local inference profile requires the model ID"));
    checkBaseUrl(profile.baseUrl);
    this.config = OpenAIChatMultimodalConfig.parse(config ?? {});
    this.route = { maxReferences: this.config.maxReferences, transparent: this.config.transparent };
  }

  capabilities(operation: PlanOperation): Capability[] {
    return genericCapabilities(operation, this.route);
  }

  limits(operation: PlanOperation) {
    return genericLimits(operation, this.route);
  }

  estimate(_operation: PlanOperation, parts: number): CostEstimate {
    const price = this.config.pricePerImage;
    return price
      ? { kind: "known", amount: { amount: price.amount * parts, unit: price.unit }, basis: tx(`${parts} imagem(ns) × preço informado no perfil`, `${parts} image(s) × price set in the profile`) }
      : unknownCost(tx("Servidor de inferência local sem preço cadastrado; defina pricePerImage (ex.: 0) no perfil para estimar", "Local inference server without a registered price; set pricePerImage (e.g. 0) in the profile to estimate"));
  }

  /** Credencial opcional: servidor próprio na LAN normalmente não exige chave. */
  private auth(): Record<string, string> {
    return this.profile.secretRef ? { authorization: `Bearer ${resolveSecret(this.profile.secretRef)}` } : {};
  }

  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    if (!genericSupports(req.operation)) {
      throw new DomainFailure("capability_missing", tx(`Operação ${req.operation} não suportada pela inferência local`, `Operation ${req.operation} is not supported by local inference`));
    }
    if (req.references.length > this.config.maxReferences) {
      throw new DomainFailure("capability_missing", tx(`A rota aceita até ${this.config.maxReferences} referências; o pedido tem ${req.references.length}`, `The route accepts up to ${this.config.maxReferences} references; the request has ${req.references.length}`));
    }
    const alpha = genericWantsAlpha(req, this.route);
    const opaque = genericWantsOpaque(req, alpha, this.route);
    const common = { allowedHost: host(this.profile.baseUrl), signal, timeoutMs: this.config.timeoutMs };
    const canvas = genericCanvas(req) ?? parseSize(this.config.size) ?? [1024, 1024];
    const [width, height] = canvas;
    const extra: Record<string, unknown> = {
      width,
      height,
      ...(this.config.steps ? { num_inference_steps: this.config.steps } : {}),
      ...(this.config.guidanceScale ? { guidance_scale: this.config.guidanceScale } : {}),
    };
    if (opaque) {
      // Rota com alfa declarado em operação de borda a borda: pede fundo pintado (remoção local cuida do alfa).
      extra.background = "opaque";
    }
    let res;
    if (req.references.length === 0) {
      res = await providerFetch(join(this.profile.baseUrl, "images/generations"), {
        ...common,
        method: "POST",
        headers: { ...this.auth(), "content-type": "application/json" },
        body: JSON.stringify({
          model: this.profile.model,
          prompt: req.prompt,
          size: `${width}x${height}`,
          response_format: "b64_json",
          ...(this.config.steps ? { num_inference_steps: this.config.steps } : {}),
          ...(this.config.guidanceScale ? { guidance_scale: this.config.guidanceScale } : {}),
        }),
      });
    } else {
      res = await providerFetch(join(this.profile.baseUrl, "chat/completions"), {
        ...common,
        method: "POST",
        headers: { ...this.auth(), "content-type": "application/json" },
        body: JSON.stringify({
          model: this.profile.model,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: req.prompt },
                ...req.references.map((r) => ({ type: "image_url", image_url: { url: toDataUrl(r.bytes, r.mime) } })),
              ],
            },
          ],
          extra_body: extra,
        }),
      });
    }
    failOnStatus(res);
    const body = res.json<{ data?: { b64_json?: string; url?: string }[] }>();
    const images = req.references.length === 0
      ? await this.imagesFromGenerations(body, signal)
      : [await this.imageFromChat(res.json(), signal)];
    if (images.length === 0) throw new ProviderError("rejected", tx("A resposta não trouxe imagem", "The response contained no image"));
    const price = this.config.pricePerImage;
    return { kind: "sync", images, cost: price ? { amount: price.amount * images.length, unit: price.unit } : null };
  }

  /** `data[]` de images/generations: b64_json direto ou URL de host autorizado. */
  private async imagesFromGenerations(body: { data?: { b64_json?: string; url?: string }[] }, signal: AbortSignal): Promise<ProviderImage[]> {
    const images: ProviderImage[] = [];
    for (const item of body.data ?? []) {
      if (item.b64_json) images.push(decodeImage(item.b64_json));
      else if (item.url) images.push(await this.download(item.url, signal));
    }
    return images;
  }

  /** Imagem da resposta de chat: bloco multimodal, data URL ou base64 cru no texto. */
  private async imageFromChat(body: unknown, signal: AbortSignal): Promise<ProviderImage> {
    const { choices } = body as { choices?: { message?: { content?: unknown } }[] };
    const content = choices?.[0]?.message?.content;
    if (typeof content === "string") {
      const marker = content.indexOf(";base64,");
      if (marker >= 0) return decodeImage(content.slice(marker + ";base64,".length));
    } else if (Array.isArray(content)) {
      for (const block of content as ChatImageBlock[]) {
        const url = block?.image_url?.url;
        if (block?.type === "image_url" && url) {
          if (url.startsWith("data:")) return decodeImage(url);
          if (/^https?:/i.test(url)) return await this.download(url, signal);
        }
        if (block?.type === "image" && block.b64_json) return decodeImage(block.b64_json);
      }
    }
    throw new ProviderError("rejected", tx("A resposta de chat não trouxe imagem (possível recusa ou resposta só com texto)", "The chat response contained no image (possible refusal or a text-only response)"));
  }

  /** URL de resultado: só de host autorizado, sem repassar a credencial. */
  private async download(url: string, signal: AbortSignal): Promise<ProviderImage> {
    let target: URL;
    try {
      target = checkBaseUrl(url);
    } catch {
      throw new ProviderError("rejected", tx(`URL de resultado insegura: ${url.slice(0, 80)}`, `Unsafe result URL: ${url.slice(0, 80)}`));
    }
    if (!this.config.allowedDownloadHosts.includes(target.host)) {
      throw new ProviderError("rejected", tx(`Resposta aponta para host não autorizado para download: ${target.host}`, `Response points to a host not allowed for download: ${target.host}`));
    }
    const res = await providerFetch(url, { allowedHost: target.host, signal, timeoutMs: this.config.timeoutMs });
    failOnStatus(res);
    return decodeImage(Buffer.from(res.bytes).toString("base64"));
  }

  poll(): Promise<RemoteStatus> {
    return Promise.resolve(noPolling());
  }

  fetchResult(): Promise<ProviderResult> {
    return Promise.resolve(noPolling());
  }
}
