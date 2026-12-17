import { archiveAsset, assetLineage, getAsset, listRevisions } from "@/server/catalog/catalog";
import { api, json } from "@/server/http";

export const GET = api<{ projectId: string; assetId: string }>(async (_req, { params, studio }) =>
  json({
    asset: getAsset(studio.db, params.projectId, params.assetId),
    revisions: listRevisions(studio.db, params.projectId, params.assetId),
    lineage: assetLineage(studio.db, params.projectId, params.assetId),
  }),
);

/** Exclui o asset (arquiva): sai das listas vivas e da exportação; revisões e pacotes já exportados continuam resolvendo. */
export const DELETE = api<{ projectId: string; assetId: string }>(async (_req, { params, studio }) =>
  json({ asset: archiveAsset(studio.db, studio.clock, params.projectId, params.assetId) }),
);
