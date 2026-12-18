import { api, json, readJson } from "@/server/http";
import { SaveCustomPresetInput, listCustomPresets, saveCustomPreset } from "@/server/animation/custom-presets";

/**
 * Modelos salvos do texto livre (um clique): lista as versões ativas mais
 * recentes e grava o texto atual como versão nova — conteúdo idêntico devolve
 * a versão existente em vez de empilhar.
 */
export const GET = api<{ projectId: string }>(async (_req, { params, studio }) => json(listCustomPresets(studio, params.projectId)));

export const POST = api<{ projectId: string }>(async (req, { params, studio }) => {
  const body = await readJson(req, SaveCustomPresetInput);
  const result = saveCustomPreset(studio, params.projectId, body);
  return json(result, result.created ? 201 : 200);
});
