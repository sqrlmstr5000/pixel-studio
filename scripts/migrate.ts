/** Aplica as migrações pendentes no banco de `PIXEL_STUDIO_DATA_DIR` (uma única vez). */
import { mkdirSync } from "node:fs";
import { loadConfig } from "@/server/config";
import { Db } from "@/server/db/connection";
import { migrate, migrationStatus } from "@/server/db/migrate";
import { ensureLocalInferenceProfile, ensureSimulatedProfile } from "@/server/providers/registry";
import { systemClock } from "@/server/util";

export function runMigrations(): { applied: string[]; version: number; sqlite: string } {
  const config = loadConfig();
  mkdirSync(config.paths.dataDir, { recursive: true });
  const db = new Db(config.paths.database);
  try {
    const applied = migrate(db).map((m) => `${String(m.version).padStart(4, "0")}_${m.name}`);
    return { applied, version: migrationStatus(db).current, sqlite: db.sqliteVersion() };
  } finally {
    db.close();
  }
}

/** Perfis de provedor de primeira classe no lançamento de produção (idempotente). */
export function seedProviderProfiles(): void {
  const config = loadConfig();
  const db = new Db(config.paths.database);
  try {
    if (config.simulatedProvider) {
      ensureSimulatedProfile(db, systemClock);
      console.log("Perfil de provedor simulado disponível (PIXEL_STUDIO_SIMULATED_PROVIDER=0 desliga)");
    }
    ensureLocalInferenceProfile(db, systemClock);
    console.log(`Perfil de inferência local disponível em ${process.env.PIXEL_STUDIO_LOCAL_INFERENCE_BASE_URL ?? "http://192.168.0.30:8099/v1"} (PIXEL_STUDIO_LOCAL_INFERENCE_BASE_URL / _MODEL / _SECRET_REF ajustam)`);
    console.log(process.env.PIXEL_STUDIO_INSECURE_MODE === "1" ? "Modo inseguro do servidor: http aceito para servidores na rede local" : "http fora do loopback recusado; defina PIXEL_STUDIO_INSECURE_MODE=1 para servidores http na rede local");
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const result = runMigrations();
  console.log(
    result.applied.length
      ? `Migrações aplicadas: ${result.applied.join(", ")} (schema v${result.version}, SQLite ${result.sqlite})`
      : `Banco já atualizado (schema v${result.version}, SQLite ${result.sqlite})`,
  );
  seedProviderProfiles();
}
