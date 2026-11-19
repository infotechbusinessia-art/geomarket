# Info Tech BI Geo Market - Pipeline ETL CNPJ

Pipeline ETL (Extract, Transform, Load) para processamento de dados CNPJ da Receita Federal, gerando leads enriquecidos com inteligência de mercado para o portal Info Tech BI Geo Market.

## 📋 Visão Geral

Este motor de dados transforma os dados abertos do CNPJ da Receita Federal em artefatos Parquet versionados, prontos para serem servidos pelo portal. O pipeline implementa:

- ✅ Download resiliente com retomada automática
- ✅ Validação de CNPJ alfanumérico (novo formato desde 31/07/2026)
- ✅ Filtragem LGPD (MEI excluído, dados pessoais protegidos)
- ✅ Processamento streaming para memória limitada (2 OCPU / 12 GB RAM)
- ✅ Saída em Parquet particionado por UF e CNAE
- ✅ Docker multi-arch (arm64 + x86_64)

## 🏗️ Arquitetura

```
┌─────────────────┐
│ Receita Federal │  ~7.9 GB de dados públicos (37 ZIPs)
│  dados abertos  │  https://arquivos.receitafederal.gov.br/...
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│   Downloader    │  Download com retomada + verificação
│  (streaming)    │  Processa um ZIP por vez
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│     Parser      │  Leitura streaming de CSV dentro dos ZIPs
│   (streaming)   │  Economia de memória
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│   DuckDB ETL    │  Processamento SQL eficiente
│  + Filtro LGPD  │  MEI excluído, dados pessoais protegidos
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│    Parquet      │  Artefatos <= 256 MB (limite Cloudflare)
│  Particionado   │  Particionado por UF e divisão CNAE
└─────────────────┘
```

## 🚀 Início Rápido

### Pré-requisitos

- Python 3.11+
- 12 GB de RAM disponível
- ~10 GB de espaço em disco (para dados brutos)
- Docker (opcional, para execução em container)

### Instalação Local

```bash
# Clone o repositório
git clone <repo-url>
cd cnpj-etl

# Crie ambiente virtual
python -m venv venv
source venv/bin/activate  # Linux/Mac
# ou: venv\Scripts\activate  # Windows

# Instale dependências
pip install -e .

# Instale dependências de desenvolvimento (opcional)
pip install -e ".[dev]"
```

### Configuração

Copie o arquivo de exemplo e ajuste as variáveis:

```bash
cp .env.example .env
```

Variáveis principais:

```bash
# Mês para processar
TARGET_MONTH=2026-11

# Escopo (deixe vazio para Brasil inteiro)
TARGET_UF=SP                # UF específica ou vazio
TARGET_CNAE_DIVISAO=56      # Divisão CNAE ou vazio

# Performance
MAX_MEMORY_MB=10240         # Limite de memória DuckDB (10 GB)
CHUNK_SIZE=10000            # Registros por chunk
```

## 🎯 Execução

### Opção 1: Local (Python direto)

Processa apenas SP + food service (CNAE 56):

```bash
python -m src.cnpj_etl.cli \
  --month 2026-11 \
  --uf SP \
  --cnae-divisao 56 \
  --log-level INFO
```

Ou use o script auxiliar:

```bash
./scripts/run-local.sh
```

### Opção 2: Docker

Construa a imagem multi-arch:

```bash
./scripts/build-multiarch.sh
```

Execute com Docker Compose:

```bash
docker-compose up
```

Ou execute manualmente:

```bash
docker run --rm \
  -v $(pwd)/data:/data \
  -e TARGET_MONTH=2026-11 \
  -e TARGET_UF=SP \
  -e TARGET_CNAE_DIVISAO=56 \
  info-tech-bi/cnpj-etl:latest \
  --month 2026-11 --uf SP --cnae-divisao 56
```

## 📊 Saída

Os artefatos são gerados em `data/processed/{YYYY-MM}/`:

```
data/processed/2026-11/
├── cnpj_SP_56.parquet        # Estabelecimentos SP food service
├── manifest.json             # Metadados e estatísticas
└── ...
```

### Formato Parquet

Cada arquivo contém:

| Campo                     | Tipo   | Descrição                          |
|---------------------------|--------|------------------------------------|
| cnpj_completo             | string | CNPJ alfanumérico completo (14)    |
| cnpj_basico               | string | CNPJ base (12 caracteres)          |
| matriz_filial             | string | 1=Matriz, 2=Filial                 |
| nome_fantasia             | string | Nome fantasia                      |
| situacao_cadastral        | string | Situação (02=Ativa)                |
| data_inicio_atividade     | string | Data de início                     |
| cnae_fiscal_principal     | string | CNAE principal                     |
| cnae_fiscal_secundaria    | string | CNAEs secundários                  |
| logradouro                | string | Endereço (sem número para EI*)     |
| complemento               | string | Complemento                        |
| bairro                    | string | Bairro                             |
| cep                       | string | CEP                                |
| uf                        | string | Unidade Federativa                 |
| municipio                 | string | Código do município                |
| telefone_1, telefone_2    | string | Telefones (vazio para EI*)         |
| email                     | string | E-mail (vazio para EI*)            |

**EI* = Empresário Individual (não MEI)**

### Manifest JSON

O arquivo `manifest.json` contém:

```json
{
  "version": "1.0",
  "month": "2026-11",
  "generated_at": "2026-11-19T10:30:00Z",
  "filters": {
    "uf": "SP",
    "cnae_divisao": "56"
  },
  "statistics": {
    "empresas_processadas": 5234567,
    "estabelecimentos_processados": 8901234,
    "estabelecimentos_vendaveis": 186928,
    "mei_excluidos": 2345678
  },
  "lgpd_filters": {
    "mei_excluidos": 2345678,
    "ei_sanitizados": 45678,
    "socios_pf_excluidos": 567890
  },
  "artifacts": [
    {
      "filename": "cnpj_SP_56.parquet",
      "size_bytes": 45678901,
      "record_count": 186928,
      "uf": "SP"
    }
  ]
}
```

## 🔒 Conformidade LGPD

O pipeline implementa as seguintes proteções de dados pessoais:

### 1. MEI Totalmente Excluído
- **Regra**: MEI (Microempreendedor Individual) nunca entra na base vendável
- **Identificação**: Opção MEI ativa no Simples Nacional
- **Uso**: Apenas para agregações estatísticas de mercado

### 2. Empresário Individual Sanitizado
- **Dados removidos**:
  - Telefones (DDD + número)
  - E-mail
  - Número do endereço
  - Nome do titular (se contiver CPF)
- **Dados mantidos**:
  - Localização por setor censitário/bairro
  - CNAE e natureza jurídica
  - Razão social

### 3. Sócios
- **Excluídos**: Todos os sócios pessoa física
- **Incluídos**: Apenas sócios pessoa jurídica
- **Sanitização**: Remoção de CPF de nomes

### 4. Validações de Segurança
Duas checagens automáticas bloqueiam a publicação se:
- Algum MEI escapar para a base vendável
- Algum dado pessoal de EI não for removido

## 🧪 Testes

Execute os testes unitários:

```bash
pytest tests/unit/ -v
```

Execute todos os testes:

```bash
pytest tests/ -v --cov=src/cnpj_etl
```

Testes incluem:
- ✅ Validação de CNPJ alfanumérico
- ✅ Filtros LGPD (MEI, EI, PF)
- ✅ Geração de dígitos verificadores
- ✅ Sanitização de dados pessoais

## 📦 Estrutura do Projeto

```
.
├── src/cnpj_etl/
│   ├── downloader/         # Download com retomada
│   ├── parser/             # Parse de CSVs (streaming)
│   ├── validators/         # Validação CNPJ alfanumérico
│   ├── transformers/       # Filtros LGPD
│   ├── pipeline.py         # Pipeline principal (DuckDB)
│   └── cli.py              # Interface linha de comando
├── tests/
│   ├── unit/               # Testes unitários
│   └── integration/        # Testes de integração
├── scripts/
│   ├── build-multiarch.sh  # Build Docker multi-arch
│   └── run-local.sh        # Execução local
├── data/
│   ├── raw/                # Arquivos baixados (ZIPs)
│   ├── processed/          # Artefatos Parquet
│   └── cache/              # Cache DuckDB
├── Dockerfile              # Multi-arch (arm64 + x86_64)
├── docker-compose.yml      # Orquestração
├── pyproject.toml          # Dependências Python
└── README.md               # Este arquivo
```

## 🔧 Desenvolvimento

### Formato de Código

```bash
# Formatação
black src/ tests/

# Linting
ruff check src/ tests/

# Type checking
mypy src/
```

### Adicionando Nova UF ou CNAE

O pipeline já é parametrizável. Para processar outra UF:

```bash
python -m src.cnpj_etl.cli --month 2026-11 --uf RJ --cnae-divisao 62
```

Para processar Brasil inteiro (sem filtros):

```bash
python -m src.cnpj_etl.cli --month 2026-11
```

## 📈 Números de Referência

Baseado nos dados de 2026-11:

- **SP total**: 4.847.778 estabelecimentos ativos vendáveis
- **SP food service (CNAE 56)**: 186.928 estabelecimentos
- **Brasil MEI**: ~15 milhões (excluídos)
- **Tamanho dos ZIPs**: ~7,9 GB (37 arquivos)
- **Memória pico**: ~10 GB RAM
- **Tempo estimado SP+56**: ~45 minutos (2 OCPU)

## 🔄 Próximas Etapas (Sprint 2+)

Interface já preparada para:

1. **Geocodificação**: Enriquecimento com CNEFE (lat/lon precisos)
2. **Enriquecimentos**: 
   - Faturamento estimado
   - Score de crédito
   - Indicadores de mercado
3. **Publicação R2**: Upload para Cloudflare R2
4. **Versionamento**: Sistema de releases mensais
5. **API de consulta**: Endpoint REST para frontend

## 🐛 Troubleshooting

### Download trava com frequência
✅ **Solução**: O pipeline já implementa retomada automática. Execute novamente e ele continuará de onde parou.

### Falta memória (OOM)
✅ **Soluções**:
- Reduza `--max-memory-mb` (padrão: 10240)
- Reduza `--chunk-size` (padrão: 10000)
- Processe uma UF por vez

### Validação CNPJ falha
✅ **Verificar**: O formato alfanumérico é novo desde 31/07/2026. Dados anteriores usam formato numérico.

### Artefato > 256 MB
✅ **Solução**: O pipeline avisa quando isso ocorre. Considere particionar por CNAE mais granular (classe ou subclasse).

## 📄 Licença

Projeto proprietário - Info Tech BI Geo Market © 2026

---

**Desenvolvido com**:
- Python 3.11
- DuckDB (SQL OLAP)
- PyArrow/Parquet
- Docker multi-arch

Para dúvidas ou suporte, abra uma issue no repositório.
