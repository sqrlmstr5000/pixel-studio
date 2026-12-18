import { api, json } from "@/server/http";
import { archiveCustomPreset } from "@/server/animation/custom-presets";

/** Arquivar o modelo salvo (exclusão suave): sai das listas; clipes e jobs permanecem. */
export const DELETE = api<{ projectId: string; key: string }>(async (_req, { params, studio }) => json(archiveCustomPreset(studio, params.projectId, params.key)));
