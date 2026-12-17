import { RegenerateClipInput, regenerateClip } from "@/server/animation/service";
import { api, json, readJson } from "@/server/http";

/**
 * Regera o clipe com o mesmo plano congelado do job que o gerou: nova variação
 * deliberada (novo envio possivelmente pago). 202 com `Location` do job novo.
 */
export const POST = api<{ projectId: string }>(async (req, { params, studio }) => {
  const body = await readJson(req, RegenerateClipInput);
  const result = regenerateClip(studio, params.projectId, body);
  return json(result, 202, { location: `/api/v1/projects/${params.projectId}/jobs/${result.job.id}` });
});
