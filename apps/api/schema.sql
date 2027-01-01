-- Schema único do D1 geomarket-db: usado pelo deploy, pelo ambiente local e pelos testes.
-- Cria um banco vazio. Banco que já existe recebe só sql/migracoes/NNNN_*.sql, sempre aditivas: o deploy nunca apaga.
-- Mudou algo aqui? Crie a migração correspondente e aumente sql/schema.versao.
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

-- Resultado do enriquecimento por empresa. Só pessoa jurídica: nunca MEI nem empresário individual.
-- Telefone e e-mail não ficam aqui: o admin lê o registro cifrado pela posição (versao, uf e linha).
CREATE TABLE IF NOT EXISTS enriquecimento (
  cnpj TEXT PRIMARY KEY,
  versao TEXT NOT NULL,
  linha INTEGER NOT NULL,
  uf TEXT NOT NULL,
  municipio INTEGER NOT NULL,
  cnae TEXT NOT NULL,
  nome TEXT NOT NULL,
  nome_busca TEXT NOT NULL,
  subtipo INTEGER NOT NULL DEFAULT 0,
  subtipo_conf INTEGER NOT NULL DEFAULT 0,
  subtipo_origem TEXT NOT NULL DEFAULT '',
  subtipo_versao INTEGER NOT NULL DEFAULT 0,
  site TEXT,
  cardapio_url TEXT,
  cardapio_itens INTEGER NOT NULL DEFAULT 0,
  preco_faixa INTEGER NOT NULL DEFAULT 0,
  nota REAL,
  avaliacoes INTEGER,
  sancao INTEGER,
  divida INTEGER,
  frentes_ok INTEGER NOT NULL DEFAULT 0,
  atualizado_em INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS enriq_recentes ON enriquecimento (atualizado_em DESC, cnpj);
CREATE INDEX IF NOT EXISTS enriq_uf_subtipo ON enriquecimento (uf, subtipo, atualizado_em DESC);
CREATE INDEX IF NOT EXISTS enriq_nome ON enriquecimento (nome_busca);

-- Uma linha por frente: o que achou, de onde e quando.
CREATE TABLE IF NOT EXISTS enriquecimento_frente (
  cnpj TEXT NOT NULL,
  frente TEXT NOT NULL CHECK (frente IN ('A','B','C','D')),
  estado TEXT NOT NULL CHECK (estado IN ('achou','nao_achou','pendente','erro','bloqueada')),
  fonte TEXT NOT NULL DEFAULT '',
  fonte_url TEXT,
  dados_json TEXT,
  motivo TEXT NOT NULL DEFAULT '',
  em INTEGER NOT NULL,
  PRIMARY KEY (cnpj, frente)
) WITHOUT ROWID;

-- Subtipo corrigido pelo admin. Os robôs leem e a correção prevalece.
CREATE TABLE IF NOT EXISTS subtipo_correcao (
  cnpj TEXT PRIMARY KEY,
  subtipo INTEGER NOT NULL,
  por TEXT NOT NULL,
  em INTEGER NOT NULL
) WITHOUT ROWID;

-- Pedido do admin para refazer uma empresa.
CREATE TABLE IF NOT EXISTS enriquecimento_pedido (
  cnpj TEXT PRIMARY KEY,
  por TEXT NOT NULL,
  em INTEGER NOT NULL,
  atendido_em INTEGER
) WITHOUT ROWID;

-- Histórico de execuções dos robôs, com o uso de IA e de buscas.
CREATE TABLE IF NOT EXISTS robo_execucao (
  id TEXT NOT NULL,
  uf TEXT NOT NULL,
  inicio INTEGER NOT NULL,
  fim INTEGER,
  estado TEXT NOT NULL,
  resumo_json TEXT NOT NULL,
  PRIMARY KEY (id, uf)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS execucao_recentes ON robo_execucao (inicio DESC);

-- Situação que o comprador dá a cada empresa comprada. Guarda a etiqueta, não o CNPJ. Sem linha = novo.
CREATE TABLE IF NOT EXISTS acompanhamento (
  conta_id TEXT NOT NULL,
  etiqueta INTEGER NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('em_contato','cliente','sem_interesse','contato_errado')),
  em INTEGER NOT NULL,
  PRIMARY KEY (conta_id, etiqueta)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS auditoria_recentes ON admin_auditoria (em DESC);

-- Migração 0005 → 0006: tabela aditiva para geocodificação lenta (Nominatim).
-- Só cria tabela e índice se não existirem. Nenhum dado existente é alterado ou apagado.

CREATE TABLE IF NOT EXISTS geo_enriquecimento (
  cnpj TEXT PRIMARY KEY,
  uf TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  nivel INTEGER NOT NULL CHECK (nivel BETWEEN 1 AND 5),
  precisao TEXT NOT NULL,
  fonte TEXT NOT NULL DEFAULT 'nominatim',
  atualizado_em INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS geo_uf_nivel ON geo_enriquecimento (uf, nivel);
