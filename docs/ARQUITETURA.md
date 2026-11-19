# Arquitetura Técnica - Pipeline ETL CNPJ

## Visão Geral

Pipeline ETL Python que processa dados públicos do CNPJ da Receita Federal, aplicando regras LGPD e gerando artefatos Parquet otimizados para servir via CDN.

## Componentes

### 1. Downloader (`src/cnpj_etl/downloader/`)

**Responsabilidade**: Download resiliente de arquivos da Receita Federal

**Características**:
- Retomada automática via HTTP Range headers
- Checksum MD5 para verificação de integridade
- Progress tracking com tqdm
- Retry exponencial backoff
- Session persistente com timeout configurável

**Classes**:
- `ReceitaDownloader`: Gerenciador principal de downloads

**Configuração**:
- `chunk_size`: 8192 bytes (padrão)
- `max_retries`: 5 tentativas
- `retry_delay`: 5 segundos base

### 2. Parser (`src/cnpj_etl/parser/`)

**Responsabilidade**: Leitura streaming de CSVs dentro de ZIPs

**Características**:
- Zero-copy streaming (processa sem extrair)
- Suporte a encoding latin-1 (padrão Receita)
- Parsing incremental por chunks
- Dataclasses tipadas para cada tipo de registro

**Classes**:
- `ReceitaParser`: Parser principal
- `EmpresaRecord`: Dados de empresa (CNPJ básico)
- `EstabelecimentoRecord`: Dados de estabelecimento
- `SocioRecord`: Dados de sócios
- `SimplesRecord`: Dados do Simples Nacional

**Formato CSV**:
- Delimitador: `;` (ponto-e-vírgula)
- Encoding: `latin-1`
- Sem cabeçalho

### 3. Validators (`src/cnpj_etl/validators/`)

**Responsabilidade**: Validação de CNPJ alfanumérico (novo formato)

**Características**:
- Algoritmo de dígitos verificadores conforme Receita Federal
- Alfabeto de 32 caracteres (exclui I, O, S, Z)
- Validação modular (formato + dígitos)
- Geração de CNPJs válidos para testes

**Algoritmo de Validação**:
1. Limpa CNPJ (remove pontuação)
2. Verifica tamanho (14 caracteres)
3. Valida alfabeto base (12 primeiros caracteres)
4. Valida dígitos verificadores (2 últimos)

**Cálculo do Dígito Verificador**:
```
1. Converte caracteres para valores (0-31)
2. Multiplica por pesos [6,7,8,9,2,3,4,5,6,7,8,9] (1º dígito)
   ou [5,6,7,8,9,2,3,4,5,6,7,8,9] (2º dígito)
3. Soma produtos
4. Resto = soma % 11
5. Dígito = 11 - resto (se >= 10, então 0)
```

### 4. Transformers (`src/cnpj_etl/transformers/`)

**Responsabilidade**: Aplicação de regras LGPD e sanitização

**Regras Implementadas**:

#### 4.1. Exclusão Total - MEI
- **Critério**: `opcao_mei = 'S'` e sem data de exclusão
- **Ação**: Removido completamente da base vendável
- **Uso**: Apenas para agregações de mercado

#### 4.2. Sanitização - Empresário Individual
- **Critério**: Natureza jurídica `213-5` ou `230-5`
- **Dados removidos**:
  - Telefones (DDD + número)
  - E-mail
  - Número do endereço
  - CPF em nomes
- **Dados mantidos**:
  - Localização (bairro/setor censitário)
  - CNAE
  - Razão social (sem CPF)

#### 4.3. Exclusão - Sócios Pessoa Física
- **Critério**: `identificador_socio = '1'`
- **Ação**: Não incluído na base
- **Exceção**: Sócios PJ são incluídos

#### 4.4. Validações de Segurança
Duas checagens bloqueiam publicação:
- `validate_no_mei()`: Garante que nenhum MEI está na base
- `validate_no_personal_data()`: Garante que EI não tem dados pessoais

**Classes**:
- `LGPDFilter`: Filtro principal com todas as regras

### 5. Pipeline (`src/cnpj_etl/pipeline.py`)

**Responsabilidade**: Orquestração do fluxo ETL completo

**Fluxo de Execução**:
```
1. Download (opcional, pode usar cache)
   ↓
2. Inicializa DuckDB
   ↓
3. Carrega Simples (para identificar MEI)
   ↓
4. Carrega Empresas
   ↓
5. Processa Estabelecimentos com filtros LGPD
   ↓
6. Gera artefatos Parquet particionados
   ↓
7. Gera manifesto JSON
```

**DuckDB - Configurações**:
- `memory_limit`: 10 GB (padrão)
- `threads`: 2 (Oracle A1)
- `preserve_insertion_order`: false (performance)

**Particionamento de Saída**:
- Por UF: `cnpj_{UF}_{CNAE}.parquet`
- Limite de arquivo: 256 MB (cache Cloudflare)
- Compressão: Snappy
- Engine: PyArrow

## Requisitos de Sistema

### Ambiente Alvo: Oracle Cloud Always Free (A1)
- **CPU**: 2 OCPU (ARM64)
- **Memória**: 12 GB RAM
- **Disco**: ~15 GB (dados + cache)
- **Rede**: Banda larga (downloads frequentes travam)

### Compatibilidade
- **Python**: 3.11+
- **Arquiteturas**: 
  - `linux/arm64` (Oracle A1 - principal)
  - `linux/amd64` (PC desenvolvimento - fallback)

## Performance

### Memória
- **Streaming**: Um ZIP por vez (~200 MB)
- **DuckDB cache**: ~10 GB
- **Pico total**: ~11 GB RAM

### Tempo Estimado (Oracle A1)
- **SP completo**: ~2-3 horas
- **SP + CNAE 56**: ~45 minutos
- **Brasil inteiro**: ~12-18 horas

### Throughput
- **Download**: ~10 MB/s (dependente da Receita)
- **Parse**: ~100k registros/segundo
- **DuckDB**: ~50k registros/segundo (com filtros)

## Dados de Saída

### Estrutura de Diretórios
```
data/processed/{YYYY-MM}/
├── cnpj_SP_56.parquet          # Food service SP
├── cnpj_SP_47.parquet          # Comércio varejista SP
├── ...
└── manifest.json               # Metadados
```

### Schema Parquet
Todas as colunas são `string` (sem inferência de tipos):
- CNPJ e identificadores
- Dados cadastrais
- Endereço (sem número para EI)
- Contatos (vazios para EI)

### Manifest JSON
Contém:
- Versão do esquema
- Mês de referência
- Timestamp de geração
- Filtros aplicados
- Estatísticas LGPD
- Lista de artefatos (nome, tamanho, registros)

## Extensibilidade

### Próximas Etapas (Sprint 2+)

#### 1. Geocodificação
```python
# Interface placeholder já definida
class Geocoder:
    def enrich_with_cnefe(self, estabelecimento: dict) -> dict:
        """Adiciona lat/lon do CNEFE"""
        pass
```

#### 2. Enriquecimentos
```python
class Enricher:
    def add_revenue_estimate(self, cnpj: str) -> float:
        """Faturamento estimado"""
        pass
    
    def add_credit_score(self, cnpj: str) -> int:
        """Score de crédito"""
        pass
```

#### 3. Publicação R2
```python
class R2Publisher:
    def upload_artifacts(self, month: str) -> list[str]:
        """Upload para Cloudflare R2"""
        pass
    
    def create_release(self, version: str) -> str:
        """Cria release versionada"""
        pass
```

## Segurança

### Proteções Implementadas
- ✅ Validação LGPD automática
- ✅ Sanitização de CPF em nomes
- ✅ Exclusão de dados pessoais
- ✅ Duas validações de bloqueio de publicação

### Dados Nunca Expostos
- CPF de sócios pessoa física
- Telefone/email de empresário individual
- Número de endereço de empresário individual
- Qualquer dado de MEI (exceto agregações)

### Auditoria
- Estatísticas de filtragem no manifest
- Logs detalhados de exclusões
- Contadores por tipo de filtro

## Docker Multi-arch

### Build
```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t info-tech-bi/cnpj-etl:latest \
  .
```

### Volumes
- `/data/raw`: Arquivos baixados (persistente)
- `/data/processed`: Artefatos (persistente)
- `/data/cache`: DuckDB temporário (pode ser efêmero)

### Limites de Recursos
```yaml
limits:
  cpus: '2'
  memory: 12G
```

## Testes

### Cobertura
- **Validadores**: 100% (34 testes)
- **Filtros LGPD**: 100% (16 testes)
- **Total**: 50 testes unitários

### Estratégia
- **Unit**: Amostras pequenas, sem download
- **Integration**: Com dados sintéticos
- **E2E**: Manual, com amostra real

### Execução CI
```bash
pytest tests/unit/ -v --tb=short
```

## Configuração

### Variáveis de Ambiente
```bash
# Essenciais
TARGET_MONTH=2026-11
TARGET_UF=SP
TARGET_CNAE_DIVISAO=56

# Performance
MAX_MEMORY_MB=10240
CHUNK_SIZE=10000

# Logging
LOG_LEVEL=INFO
```

### Arquivos
- `.env`: Configuração local (não versionado)
- `.env.example`: Template de configuração
- `pyproject.toml`: Dependências e metadata

## Monitoramento

### Logs
- Arquivo: `cnpj_etl.log`
- Console: stdout (JSON para produção)
- Níveis: DEBUG, INFO, WARNING, ERROR

### Métricas
- Registros processados
- MEI excluídos
- EI sanitizados
- Tempo de execução
- Tamanho de artefatos

### Health Checks
```bash
# Verifica integridade
python -m src.cnpj_etl.cli --help

# Testa validadores
pytest tests/unit/ -v
```

## Manutenção

### Atualização de Dependências
```bash
pip install --upgrade -e ".[dev]"
```

### Limpeza de Cache
```bash
rm -rf data/cache/*.duckdb*
```

### Rebuild Completo
```bash
rm -rf data/processed/2026-11/*
./scripts/run-local.sh
```

## Referências

- [Dados Públicos CNPJ - Receita Federal](https://arquivos.receitafederal.gov.br/)
- [Layout dos Arquivos](https://www.gov.br/receitafederal/dados/cnpj-metadados.pdf)
- [LGPD - Lei 13.709/2018](http://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)
- [DuckDB Documentation](https://duckdb.org/docs/)
- [PyArrow Parquet](https://arrow.apache.org/docs/python/parquet.html)
