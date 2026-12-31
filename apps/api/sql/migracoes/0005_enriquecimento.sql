-- geomarket-schema-4 → geomarket-schema-5. Só acrescenta tabelas e índices: pode rodar de novo sem efeito.
-- Nada aqui apaga, renomeia ou altera tabela existente. O mesmo texto está no fim de schema.sql
-- (apps/api/tests/migracao.test.ts confere que os dois caminhos chegam à mesma estrutura).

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
