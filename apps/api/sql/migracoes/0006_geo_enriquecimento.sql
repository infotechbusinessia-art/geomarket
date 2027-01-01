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
