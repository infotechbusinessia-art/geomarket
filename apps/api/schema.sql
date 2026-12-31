-- Schema único do D1 geomarket-db: usado pelo deploy, pelo ambiente local e pelos testes.
-- Versão em sql/schema.versao: se divergir, o deploy.sh apaga (sql/reset.sql) e recria.
-- CREATE TABLE IF NOT EXISTS sozinho NÃO altera colunas de tabelas antigas.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  versao TEXT NOT NULL,
  aplicada_em INTEGER NOT NULL
);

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

-- Uma empresa só é cobrada uma vez por conta; a chave impede cobrança dupla em cliques simultâneos.
CREATE TABLE IF NOT EXISTS compra_item (
  conta_id TEXT NOT NULL,
  cnpj TEXT NOT NULL,
  compra_id TEXT NOT NULL,
  PRIMARY KEY (conta_id, cnpj)
) WITHOUT ROWID;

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

CREATE TABLE IF NOT EXISTS metrica_carga (
  versao TEXT PRIMARY KEY,
  competencia TEXT NOT NULL,
  gerado_em TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessao (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expira_em INTEGER NOT NULL,
  criada_em INTEGER NOT NULL
);

-- Consumo do dia medido pelo próprio Geo Market (uma gravação por requisição de API).
CREATE TABLE IF NOT EXISTS uso_dia (
  dia TEXT PRIMARY KEY,
  requisicoes INTEGER NOT NULL DEFAULT 0,
  d1_lidas INTEGER NOT NULL DEFAULT 0,
  d1_gravadas INTEGER NOT NULL DEFAULT 0,
  neurons INTEGER NOT NULL DEFAULT 0
);

-- Código de acesso do /admin já consumido (cada código vale um único login).
CREATE TABLE IF NOT EXISTS admin_codigo_usado (
  codigo_hash TEXT PRIMARY KEY,
  usado_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS carga_aplicada (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  impressao TEXT NOT NULL,
  versao TEXT NOT NULL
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

-- Compra sobre a base do Brasil: uma gravação por pedido, com as linhas do pacote de dados em texto curto.
-- As etiquetas (32 bits por CNPJ, com chave) valem entre meses e impedem cobrar a mesma empresa duas vezes.
-- A sequência única por conta faz a segunda de duas compras simultâneas falhar inteira.
CREATE TABLE IF NOT EXISTS pedido (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  versao TEXT NOT NULL,
  descricao TEXT NOT NULL,
  itens_json TEXT NOT NULL,
  etiquetas TEXT NOT NULL,
  niveis TEXT NOT NULL,
  qtd INTEGER NOT NULL,
  creditos INTEGER NOT NULL,
  criada_em INTEGER NOT NULL,
  UNIQUE (conta_id, seq)
);

CREATE TABLE IF NOT EXISTS sessao (
  token_hash TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  criada_em INTEGER NOT NULL,
  expira_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conta_email (
  email TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  confirmado_em INTEGER NOT NULL
);

-- Um código por e-mail e finalidade. Só o hash fica guardado.
CREATE TABLE IF NOT EXISTS login_codigo (
  email TEXT NOT NULL,
  finalidade TEXT NOT NULL CHECK (finalidade IN ('cliente','admin')),
  codigo_hash TEXT NOT NULL,
  expira_em INTEGER NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0,
  enviados INTEGER NOT NULL DEFAULT 1,
  janela INTEGER NOT NULL,
  PRIMARY KEY (email, finalidade)
);

-- Código pessoal para abrir a mesma conta em outro aparelho enquanto não há envio de e-mail.
CREATE TABLE IF NOT EXISTS acesso (
  conta_id TEXT PRIMARY KEY,
  codigo_hash TEXT NOT NULL UNIQUE,
  criado_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lista (
  id TEXT PRIMARY KEY,
  conta_id TEXT NOT NULL,
  nome TEXT NOT NULL,
  consulta TEXT NOT NULL,
  total INTEGER NOT NULL,
  versao TEXT NOT NULL,
  avisar INTEGER NOT NULL DEFAULT 0,
  criada_em INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lista_da_conta ON lista (conta_id, criada_em);

-- Situação dos robôs (GitHub Actions): uma linha por frente e UF, regravada a cada lote.
CREATE TABLE IF NOT EXISTS robo (
  frente TEXT NOT NULL,
  uf TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL,
  fila INTEGER NOT NULL DEFAULT 0,
  feitos INTEGER NOT NULL DEFAULT 0,
  achados INTEGER NOT NULL DEFAULT 0,
  erros INTEGER NOT NULL DEFAULT 0,
  bloqueios INTEGER NOT NULL DEFAULT 0,
  por_minuto REAL NOT NULL DEFAULT 0,
  detalhe TEXT NOT NULL DEFAULT '',
  ultimo_sucesso INTEGER,
  atualizado_em INTEGER NOT NULL,
  PRIMARY KEY (frente, uf)
);

-- Botões do admin: ia, fonte:<nome> e reprocessar:<UF>. Os robôs leem antes de começar.
CREATE TABLE IF NOT EXISTS controle (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL,
  por TEXT NOT NULL,
  em INTEGER NOT NULL
);

-- Auditoria de mudanças sensíveis (ex.: PUT /api/admin/cotas).
CREATE TABLE IF NOT EXISTS admin_auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  em INTEGER NOT NULL,
  por TEXT NOT NULL,
  acao TEXT NOT NULL,
  de TEXT,
  para TEXT
);
