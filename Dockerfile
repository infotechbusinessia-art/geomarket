# Multi-arch Dockerfile para Pipeline ETL CNPJ
# Suporta: linux/amd64 (x86_64) e linux/arm64 (Oracle A1)

FROM python:3.11-slim

# Metadados
LABEL maintainer="Info Tech BI Geo Market"
LABEL description="Pipeline ETL para dados CNPJ da Receita Federal"
LABEL version="0.1.0"

# Argumentos de build
ARG TARGETPLATFORM
ARG BUILDPLATFORM

# Variáveis de ambiente
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Instala dependências do sistema
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Cria diretório de trabalho
WORKDIR /app

# Copia arquivos de dependências
COPY pyproject.toml ./
COPY README.md ./

# Instala dependências Python
RUN pip install --upgrade pip && \
    pip install -e ".[dev]"

# Copia código fonte
COPY src/ ./src/

# Cria diretórios de dados
RUN mkdir -p /data/raw /data/processed /data/cache

# Copia .env.example como referência
COPY .env.example ./

# Expõe volumes para dados
VOLUME ["/data/raw", "/data/processed", "/data/cache"]

# Define ponto de entrada
ENTRYPOINT ["python", "-m", "src.cnpj_etl.cli"]

# Comando padrão (pode ser sobrescrito)
CMD ["--help"]

# Health check (verifica se Python está funcionando)
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD python -c "import sys; sys.exit(0)" || exit 1

# Mostra informações de build
RUN echo "Build platform: ${BUILDPLATFORM}" && \
    echo "Target platform: ${TARGETPLATFORM}" && \
    python --version && \
    pip list
