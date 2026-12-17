"use client";

import { isLocalized, type Locale, type TextValue, tx } from "@/i18n/locales";

/** Cliente das rotas `/api/v1` com erros estruturados `{code, message, details}`. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(`/api/v1${path}`, {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(body.code ?? "error"), String(body.message ?? res.statusText), body.details as Record<string, unknown>);
  }
  return body as T;
}

/**
 * Modo inseguro (`NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE=1`): gera UUID v4 via
 * `crypto.getRandomValues` quando `crypto.randomUUID` não existe — contexto
 * seguro só tem `randomUUID` (https ou localhost), e o Studio é acessado por
 * http na rede local. Desligado, exige contexto seguro. Variante NEXT_PUBLIC_
 * porque o valor é embutido no bundle do navegador na compilação.
 */
function insecureMode(): boolean {
  return process.env.NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE === "1";
}

function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  if (!insecureMode()) {
    const message = tx(
      "crypto.randomUUID só existe em contexto seguro (https ou localhost); defina NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE=1 na compilação para acessar por http na rede local",
      "crypto.randomUUID only exists in a secure context (https or localhost); set NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE=1 at build time to access over http on the local network",
    );
    throw Object.assign(new Error(message["pt-BR"]), { messages: message });
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // versão 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variante RFC 4122
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function newKey(prefix: string): string {
  return `${prefix}:${uuid()}`;
}

export function formatBytes(n: number, locale: Locale): string {
  const one = (v: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${one(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${one(n / 1024 / 1024)} MB`;
  return `${one(n / 1024 ** 3)} GB`;
}

/**
 * Mensagem de um erro gravado (job, upload, exportação): `messages[idioma]`
 * quando o servidor gravou os dois idiomas, senão `message` (dado antigo).
 */
export function errorMessage(error: unknown, locale: Locale): string | null {
  if (typeof error === "string") return error;
  if (error === null || typeof error !== "object") return null;
  const e = error as { message?: unknown; messages?: unknown };
  if (isLocalized(e.messages)) return e.messages[locale];
  if (isLocalized(e.message)) return e.message[locale];
  return typeof e.message === "string" ? e.message : null;
}

export interface Health {
  ok: boolean;
  sqlite: { version: string; schemaVersion: number; latest: number };
  storage: { dataDir: string; freeBytes: number };
  python: { ok: boolean; pillow?: string; python?: string; error?: TextValue };
  worker: { online: boolean; workers: { worker_id: string; current_job_id: string | null }[] };
}
