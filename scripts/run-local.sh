#!/bin/bash
# Script para executar pipeline localmente (sem Docker)

set -e

# Configuração padrão
MONTH="${TARGET_MONTH:-2026-11}"
UF="${TARGET_UF:-SP}"
CNAE="${TARGET_CNAE_DIVISAO:-56}"
SKIP_DOWNLOAD="${SKIP_DOWNLOAD:-false}"

echo "=== Info Tech BI - Pipeline ETL CNPJ ==="
echo "Mês: ${MONTH}"
echo "UF: ${UF}"
echo "CNAE Divisão: ${CNAE}"
echo ""

# Ativa ambiente virtual se existir
if [ -d "venv" ]; then
    echo "Ativando ambiente virtual..."
    source venv/bin/activate
fi

# Verifica dependências
if ! python -c "import duckdb" 2>/dev/null; then
    echo "Erro: Dependências não instaladas"
    echo "Execute: pip install -e ."
    exit 1
fi

# Cria diretórios
mkdir -p data/raw data/processed data/cache

# Executa pipeline
ARGS="--month ${MONTH} --uf ${UF} --cnae-divisao ${CNAE}"

if [ "$SKIP_DOWNLOAD" = "true" ]; then
    ARGS="${ARGS} --skip-download"
fi

echo "Executando pipeline..."
python -m src.cnpj_etl.cli ${ARGS}

echo ""
echo "=== Pipeline concluído ==="
echo "Artefatos gerados em: data/processed/${MONTH}/"
echo ""
echo "Para inspecionar os dados:"
echo "  python -c \"import pandas as pd; df = pd.read_parquet('data/processed/${MONTH}/cnpj_${UF}_${CNAE}.parquet'); print(df.head())\""
