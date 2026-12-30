-- Schema Geo Market (teste) — D1 geomarket-db
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS conta (
  id TEXT PRIMARY KEY,
  cnpj TEXT NOT NULL UNIQUE,
  razao TEXT,
  plano TEXT NOT NULL DEFAULT 'avulso',
  criada_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS membro (
  conta_id TEXT NOT NULL REFERENCES conta(id),
  usuario_id TEXT NOT NULL,
  papel TEXT NOT NULL CHECK (papel IN ('admin','analista','leitor')),
  teto_dia_cr INTEGER,
  PRIMARY KEY (conta_id, usuario_id)
);

CREATE TABLE IF NOT EXISTS credito_lote (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL REFERENCES conta(id),
  origem TEXT NOT NULL CHECK (origem IN ('compra','bonus','assinatura','estorno','ajuste')),
  inicial INTEGER NOT NULL,
  restante INTEGER NOT NULL CHECK (restante >= 0),
  expira_em INTEGER NOT NULL,
  pagamento_id TEXT
);

CREATE INDEX IF NOT EXISTS lote_fifo ON credito_lote (conta_id, expira_em);

CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  usuario_id TEXT,
  lote_id TEXT,
  delta INTEGER NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('credito','debito','expiracao','estorno','reserva','liberacao')),
  produto TEXT,
  referencia TEXT,
  idem TEXT NOT NULL,
  criado_em INTEGER NOT NULL,
  UNIQUE (conta_id, idem, lote_id)
);

CREATE TABLE IF NOT EXISTS pagamento (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  provedor TEXT NOT NULL,
  externo_id TEXT NOT NULL UNIQUE,
  valor_centavos INTEGER NOT NULL,
  pacote TEXT NOT NULL,
  status TEXT NOT NULL,
  atualizado_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS compra (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  usuario_id TEXT NOT NULL,
  versao TEXT NOT NULL,
  filtros_json TEXT,
  qtd_leads INTEGER NOT NULL,
  creditos INTEGER NOT NULL,
  bitmap_key TEXT NOT NULL,
  chaves_json TEXT,
  criada_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS optout (
  cnpj TEXT PRIMARY KEY,
  escopo TEXT NOT NULL CHECK (escopo IN ('tudo','contato')),
  pedido_em INTEGER NOT NULL,
  canal TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ia_uso (
  usuario_id TEXT NOT NULL,
  dia TEXT NOT NULL,
  perguntas INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (usuario_id, dia)
);

CREATE TABLE IF NOT EXISTS assinatura (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  plano TEXT NOT NULL CHECK (plano IN ('solo','radar','equipe')),
  status TEXT NOT NULL CHECK (status IN ('ativa','cancelada')),
  criada_em INTEGER NOT NULL,
  cancelada_em INTEGER
);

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

-- Vitrine pública (sem MEI; EI=pessoa_natural sem contato; sem sócio PF)
CREATE TABLE IF NOT EXISTS lead_vitrine (
  lead_id INTEGER PRIMARY KEY,
  cnpj_mascara TEXT NOT NULL,
  nome_mascara TEXT,
  uf TEXT NOT NULL,
  municipio_ibge INTEGER,
  bairro TEXT,
  setor TEXT,
  lat3 REAL,
  lon3 REAL,
  cnae TEXT,
  porte TEXT,
  natureza TEXT,
  pessoa_natural INTEGER NOT NULL DEFAULT 0,
  simples INTEGER NOT NULL DEFAULT 0,
  abertura TEXT,
  matriz INTEGER NOT NULL DEFAULT 1,
  filiais INTEGER NOT NULL DEFAULT 0,
  score INTEGER,
  niveis INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS lead_uf_cnae ON lead_vitrine (uf, cnae);
CREATE INDEX IF NOT EXISTS lead_score ON lead_vitrine (score);
