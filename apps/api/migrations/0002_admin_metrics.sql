-- Métricas de carga / cobertura / operação (sem PII de pessoa natural; MEI só agregado)
CREATE TABLE IF NOT EXISTS metrica_evento (
  id TEXT PRIMARY KEY,
  dia TEXT NOT NULL,
  chave TEXT NOT NULL,
  valor REAL NOT NULL,
  unidade TEXT,
  meta_json TEXT,
  criado_em INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS metrica_evento_dia_chave ON metrica_evento (dia, chave);

CREATE TABLE IF NOT EXISTS metrica_carga (
  versao TEXT PRIMARY KEY,
  competencia TEXT NOT NULL,
  gerado_em TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_login_codigo (
  email TEXT PRIMARY KEY,
  codigo_hash TEXT NOT NULL,
  expira_em INTEGER NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin_sessao (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expira_em INTEGER NOT NULL,
  criada_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cota_uso_dia (
  dia TEXT NOT NULL,
  recurso TEXT NOT NULL,
  usado INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dia, recurso)
);

CREATE TABLE IF NOT EXISTS busca_evento (
  id TEXT PRIMARY KEY,
  dia TEXT NOT NULL,
  query_norm TEXT NOT NULL,
  uf TEXT,
  cnae2 TEXT,
  resultados INTEGER NOT NULL,
  criado_em INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS busca_evento_dia ON busca_evento (dia);
CREATE INDEX IF NOT EXISTS busca_evento_query ON busca_evento (query_norm);

CREATE TABLE IF NOT EXISTS fonte_saude (
  fonte TEXT PRIMARY KEY,
  ligado INTEGER NOT NULL DEFAULT 0,
  ultimo_sucesso TEXT,
  bloqueios_429 INTEGER NOT NULL DEFAULT 0,
  limite_diario INTEGER,
  usado_hoje INTEGER NOT NULL DEFAULT 0,
  motivo_off TEXT,
  atualizado_em INTEGER NOT NULL
);
