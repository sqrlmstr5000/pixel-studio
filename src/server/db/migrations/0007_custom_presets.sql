-- Modelos personalizados de um clique (cartão S1): texto livre salvo como
-- preset versionado por projeto. Versões são acrescentadas, nunca editadas —
-- mudar conteúdo cria versão nova, e planos antigos continuam apontando os
-- campos que congelaram (o plano animate_text embute texto e tempos).
-- Arquivar esconde o modelo das listas; clipes e jobs já criados permanecem.
CREATE TABLE custom_presets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key GLOB '[a-z0-9]*' AND key NOT GLOB '*[^a-z0-9_.-]*' AND length(key) BETWEEN 1 AND 64),
  version INTEGER NOT NULL CHECK (version >= 1),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  action_text TEXT NOT NULL CHECK (length(action_text) BETWEEN 1 AND 1000),
  durations_json TEXT NOT NULL CHECK (json_valid(durations_json)),
  playback TEXT NOT NULL CHECK (playback IN ('loop', 'once', 'ping_pong')),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, key, version)
) STRICT;
CREATE INDEX custom_presets_by_project_key ON custom_presets (project_id, key);
