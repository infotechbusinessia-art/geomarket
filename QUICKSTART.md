# 🚀 Guia Rápido - Pipeline ETL CNPJ

## Instalação em 3 Passos

### 1️⃣ Instalar Dependências

```bash
# Clone o repositório
git clone <repo-url>
cd cnpj-etl

# Instale o pacote
pip install -e .
```

### 2️⃣ Configurar Ambiente

```bash
# Copie o template de configuração
cp .env.example .env

# Edite conforme necessário (opcional)
# As configurações padrão já funcionam para SP food service
```

### 3️⃣ Executar Pipeline

```bash
# Processar SP + food service (CNAE 56)
python -m src.cnpj_etl.cli \
  --month 2026-11 \
  --uf SP \
  --cnae-divisao 56
```

## Executar com Docker 🐳

```bash
# Build da imagem
./scripts/build-multiarch.sh

# Execute
docker-compose up
```

## Testes ✅

```bash
# Instalar deps de teste
pip install -e ".[dev]"

# Executar testes
pytest tests/unit/ -v
```

## Resultados 📊

Artefatos gerados em `data/processed/2026-11/`:

```
cnpj_SP_56.parquet    # Estabelecimentos SP food service
manifest.json         # Metadados e estatísticas
```

## Próximos Passos 📚

- 📖 Leia o [README.md](README.md) completo
- 🏗️ Veja [ARQUITETURA.md](docs/ARQUITETURA.md) para detalhes técnicos
- 📋 Consulte [RELATORIO_SPRINT1.md](docs/RELATORIO_SPRINT1.md) para status

## Suporte 💬

- Problemas? Verifique a seção "Troubleshooting" no README
- Dúvidas? Consulte a documentação técnica
- Bugs? Abra uma issue no repositório

---

**Info Tech BI Geo Market** - Pipeline ETL CNPJ © 2026
