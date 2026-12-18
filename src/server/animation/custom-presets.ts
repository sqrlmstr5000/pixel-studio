import { z } from "zod";
import { CostAmount, Direction, DurationMs, Playback, Slug } from "@/contracts";
import { tx } from "@/i18n/locales";
import { findPreset } from "@/domain/animation/presets";
import { getProject } from "../catalog/catalog";
import type { Db } from "../db/connection";
import { DomainFailure } from "../errors";
import type { Studio } from "../studio";
import { iso, newId, slugify } from "../util";
import type { AnimateTextPlanInput } from "./plans";

/**
 * Modelos personalizados de um clique (cartão S1): o texto livre da aba
 * "Texto livre" salvo como preset versionado por projeto. Rodar um modelo
 * reenvia um plano `animate_text` com os campos congelados da versão — o
 * digest, o teto de custo e a idempotência do atalho de um clique valem
 * exatamente como nos presets embutidos.
 *
 * Versões são acrescentadas, nunca editadas: mudar conteúdo cria v(N+1) e os
 * planos antigos continuam apontando os campos que congelaram. Arquivar só
 * esconde o modelo das listas; clipes e jobs já criados permanecem. A
 * identidade de conteúdo é (chave + texto + tempos + repetição): salvar de
 * novo com o mesmo conteúdo devolve a versão existente (e reativa a versão
 * arquivada) em vez de empilhar versões.
 */

export const SaveCustomPresetInput = z.strictObject({
  label: z.string().trim().min(1).max(60),
  actionText: z.string().trim().min(1).max(1000),
  durationsMs: z.array(DurationMs).min(1).max(16),
  playback: Playback,
});
export type SaveCustomPresetInput = z.input<typeof SaveCustomPresetInput>;

/** Versão ativa mais recente de uma chave, como a visão da página traz. */
export interface CustomPresetView {
  key: string;
  version: number;
  label: string;
  actionText: string;
  durationsMs: number[];
  playback: z.infer<typeof Playback>;
  /** Versões totais da chave, incluindo arquivadas. */
  versions: number;
  createdAt: string;
}

interface CustomPresetRow {
  id: string;
  key: string;
  version: number;
  label: string;
  action_text: string;
  durations_json: string;
  playback: string;
  archived_at: string | null;
  created_at: string;
}

const StoredDurations = z.array(DurationMs).min(1).max(16);

/** Lê a linha gravada; corrupção manual responde como interno, não como dado novo. */
function parseRow(row: CustomPresetRow): Omit<CustomPresetView, "versions"> {
  let durations: unknown = null;
  try {
    durations = JSON.parse(row.durations_json);
  } catch {
    /* tratado abaixo */
  }
  const durationsMs = StoredDurations.safeParse(durations);
  const playback = Playback.safeParse(row.playback);
  if (!durationsMs.success || !playback.success) {
    throw new DomainFailure("internal", tx("Modelo gravado ilegível; regrave o modelo", "Stored template is unreadable; save the template again"));
  }
  return { key: row.key, version: row.version, label: row.label, actionText: row.action_text, durationsMs: durationsMs.data, playback: playback.data, createdAt: row.created_at };
}

function versionsCount(db: Db, projectId: string, key: string): number {
  return db.get<{ n: number }>("SELECT COUNT(*) AS n FROM custom_presets WHERE project_id = :p AND key = :key", { p: projectId, key })!.n;
}

/** Mesmo conteúdo (chave + texto + tempos + repetição): não empilha versão. */
function sameContent(row: CustomPresetRow, input: z.infer<typeof SaveCustomPresetInput>): boolean {
  return row.action_text === input.actionText && row.durations_json === JSON.stringify(input.durationsMs) && row.playback === input.playback;
}

export function saveCustomPreset(studio: Studio, projectId: string, raw: z.input<typeof SaveCustomPresetInput>): { preset: CustomPresetView; created: boolean } {
  const input = SaveCustomPresetInput.parse(raw);
  getProject(studio.db, projectId);
  const key = slugify(input.label);
  if (findPreset(key)) {
    throw new DomainFailure("validation_failed", tx(`"${input.label}" já é um preset embutido de um clique; escolha outro nome`, `"${input.label}" is already a builtin one-click preset; pick another name`), { key });
  }
  if (!Slug.safeParse(key).success) {
    throw new DomainFailure("validation_failed", tx(`O nome não gera uma chave válida (${key}); use letras, dígitos e _.-`, `The name does not produce a valid key (${key}); use letters, digits and _.-`), { key });
  }
  return studio.db.transaction(() => {
    const latest = studio.db.get<CustomPresetRow>("SELECT * FROM custom_presets WHERE project_id = :p AND key = :key ORDER BY version DESC LIMIT 1", { p: projectId, key });
    if (latest && sameContent(latest, input)) {
      if (latest.archived_at) {
        // Reativar a mesma versão em vez de empilhar: arquivar é estado, não conteúdo.
        studio.db.run("UPDATE custom_presets SET archived_at = NULL WHERE id = :id", { id: latest.id });
        return { preset: { ...parseRow({ ...latest, archived_at: null }), versions: versionsCount(studio.db, projectId, key) }, created: false };
      }
      return { preset: { ...parseRow(latest), versions: versionsCount(studio.db, projectId, key) }, created: false };
    }
    const row: CustomPresetRow = {
      id: newId("cpr"),
      key,
      version: (latest?.version ?? 0) + 1,
      label: input.label,
      action_text: input.actionText,
      durations_json: JSON.stringify(input.durationsMs),
      playback: input.playback,
      archived_at: null,
      created_at: iso(studio.clock.now()),
    };
    studio.db.run(
      "INSERT INTO custom_presets (id, project_id, key, version, label, action_text, durations_json, playback, archived_at, created_at) VALUES (:id, :p, :key, :version, :label, :action_text, :durations, :playback, NULL, :at)",
      { id: row.id, p: projectId, key: row.key, version: row.version, label: row.label, action_text: row.action_text, durations: row.durations_json, playback: row.playback, at: row.created_at },
    );
    return { preset: { ...parseRow(row), versions: versionsCount(studio.db, projectId, key) }, created: true };
  });
}

/** Versão ativa mais recente por chave (máximo 50 modelos mais novos primeiro). */
export function listCustomPresets(studio: Studio, projectId: string): CustomPresetView[] {
  const rows = studio.db.all<CustomPresetRow & { versions: number }>(
    `SELECT c.id, c.key, c.version, c.label, c.action_text, c.durations_json, c.playback, c.archived_at, c.created_at,
            (SELECT COUNT(*) FROM custom_presets a WHERE a.project_id = c.project_id AND a.key = c.key) AS versions
     FROM custom_presets c
     WHERE c.project_id = :p AND c.archived_at IS NULL
       AND c.version = (SELECT MAX(b.version) FROM custom_presets b WHERE b.project_id = c.project_id AND b.key = c.key AND b.archived_at IS NULL)
     ORDER BY c.created_at DESC, c.key
     LIMIT 50`,
    { p: projectId },
  );
  return rows.map((r) => ({ ...parseRow(r), versions: r.versions }));
}

/** Arquivar (exclusão suave): sai das listas; clipes e jobs já criados permanecem. Idempotente. */
export function archiveCustomPreset(studio: Studio, projectId: string, key: string): { archived: boolean } {
  const { changes } = studio.db.run("UPDATE custom_presets SET archived_at = :at WHERE project_id = :p AND key = :key AND archived_at IS NULL", {
    at: iso(studio.clock.now()),
    p: projectId,
    key,
  });
  if (changes > 0) return { archived: true };
  if (!studio.db.get<{ id: string }>("SELECT id FROM custom_presets WHERE project_id = :p AND key = :key", { p: projectId, key })) {
    throw new DomainFailure("not_found", tx(`Modelo ${key} não existe neste projeto`, `Template ${key} does not exist in this project`), { key });
  }
  return { archived: true };
}

/**
 * Campos congelados da versão → entrada de plano `animate_text` para o atalho
 * de um clique (mesma forma que a aba de texto livre envia). O teto de custo
 * vem da configuração do atalho, como nos presets embutidos.
 */
export function customPresetPlanInput(
  preset: Pick<CustomPresetView, "actionText" | "durationsMs" | "playback">,
  opts: { providerProfileId: string; baseRevisionId: string; direction: Direction; costCeiling?: z.infer<typeof CostAmount> | null },
): AnimateTextPlanInput {
  return {
    operation: "animate_text",
    providerProfileId: opts.providerProfileId,
    baseRevisionId: opts.baseRevisionId,
    direction: opts.direction,
    actionText: preset.actionText,
    durationsMs: preset.durationsMs,
    playback: preset.playback,
    ...(opts.costCeiling !== undefined ? { costCeiling: opts.costCeiling } : {}),
  };
}
