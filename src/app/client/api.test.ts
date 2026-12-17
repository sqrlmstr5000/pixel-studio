import { afterEach, describe, expect, it } from "vitest";
import { tx } from "@/i18n/locales";
import { errorMessage, formatBytes, newKey } from "./api";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("chaves idempotentes do cliente", () => {
  const originalRandomUUID = crypto.randomUUID;
  afterEach(() => {
    Object.defineProperty(crypto, "randomUUID", { value: originalRandomUUID, writable: true, configurable: true });
    delete process.env.NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE;
  });

  it("gera UUID v4 sem crypto.randomUUID em modo inseguro (http na rede local)", () => {
    Object.defineProperty(crypto, "randomUUID", { value: undefined, writable: true, configurable: true });
    process.env.NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE = "1";
    const a = newKey("job");
    const b = newKey("job");
    expect(a).toMatch(/^job:[0-9a-f-]{36}$/);
    expect(a.slice(4)).toMatch(UUID_V4);
    expect(b.slice(4)).toMatch(UUID_V4);
    expect(a).not.toBe(b);
  });

  it("sem modo inseguro explica como habilitar em vez de lançar TypeError cru", () => {
    Object.defineProperty(crypto, "randomUUID", { value: undefined, writable: true, configurable: true });
    expect(() => newKey("job")).toThrow(/NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE=1/);
  });

  it("usa crypto.randomUUID quando o contexto é seguro", () => {
    Object.defineProperty(crypto, "randomUUID", { value: () => "0123abcd-4b5c-4d6e-8f90-112233445566", writable: true, configurable: true });
    expect(newKey("plan")).toBe("plan:0123abcd-4b5c-4d6e-8f90-112233445566");
  });
});

describe("textos de erro gravados e tamanhos", () => {
  it("prefere messages[idioma]; dado antigo só com message passa como está", () => {
    const bilingual = { code: "internal", message: "Erro interno inesperado", messages: tx("Erro interno inesperado", "Unexpected internal error") };
    expect(errorMessage(bilingual, "en")).toBe("Unexpected internal error");
    expect(errorMessage(bilingual, "pt-BR")).toBe("Erro interno inesperado");
    expect(errorMessage({ code: "x", message: "só português" }, "en")).toBe("só português");
    expect(errorMessage({ message: tx("a", "b") }, "en")).toBe("b");
    expect(errorMessage(null, "en")).toBeNull();
    expect(errorMessage({}, "en")).toBeNull();
  });

  it("bytes com o separador decimal do idioma", () => {
    expect(formatBytes(512, "en")).toBe("512 B");
    expect(formatBytes(1536, "en")).toBe("1.5 KB");
    expect(formatBytes(1536, "pt-BR")).toBe("1,5 KB");
  });
});
