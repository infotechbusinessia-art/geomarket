"""
Pipeline ETL principal para processamento de dados CNPJ

Integra download, parsing, filtragem LGPD e geração de artefatos Parquet
usando DuckDB para processamento eficiente.
"""

import logging
import time
from dataclasses import asdict
from pathlib import Path
from typing import Optional, Dict, Any, List

import duckdb
import pandas as pd

from .downloader import ReceitaDownloader
from .parser import ReceitaParser, EstabelecimentoRecord, EmpresaRecord, SimplesRecord
from .transformers import LGPDFilter
from .validators import validate_cnpj

logger = logging.getLogger(__name__)


class CNPJPipeline:
    """Pipeline ETL para dados CNPJ da Receita Federal"""
    
    def __init__(
        self,
        base_url: str,
        raw_dir: Path,
        processed_dir: Path,
        cache_dir: Path,
        target_month: str,
        target_uf: Optional[str] = None,
        target_cnae_divisao: Optional[str] = None,
        chunk_size: int = 10000,
        max_memory_mb: int = 10240,
    ):
        """
        Inicializa o pipeline.
        
        Args:
            base_url: URL base da Receita Federal
            raw_dir: Diretório para arquivos baixados
            processed_dir: Diretório para artefatos processados
            cache_dir: Diretório para cache intermediário
            target_month: Mês para processar (YYYY-MM)
            target_uf: UF para filtrar (None = todas)
            target_cnae_divisao: Divisão CNAE para filtrar (None = todas)
            chunk_size: Tamanho dos chunks de processamento
            max_memory_mb: Limite de memória para DuckDB
        """
        self.base_url = base_url
        self.raw_dir = Path(raw_dir)
        self.processed_dir = Path(processed_dir)
        self.cache_dir = Path(cache_dir)
        self.target_month = target_month
        self.target_uf = target_uf
        self.target_cnae_divisao = target_cnae_divisao
        self.chunk_size = chunk_size
        self.max_memory_mb = max_memory_mb
        
        # Cria diretórios
        self.raw_dir.mkdir(parents=True, exist_ok=True)
        self.processed_dir.mkdir(parents=True, exist_ok=True)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        
        # Componentes
        self.downloader = ReceitaDownloader(base_url, raw_dir)
        self.parser = ReceitaParser(chunk_size=chunk_size)
        
        # Data de referência para filtro MEI: extrai do target_month (YYYY-MM)
        # Usa o último dia do mês como referência
        if target_month:
            ano_mes = target_month.split('-')[:2]
            if len(ano_mes) == 2:
                # Usa o último dia do mês (aproximado como dia 28 para simplificar)
                data_ref = f"{ano_mes[0]}{ano_mes[1]}28"
            else:
                data_ref = None
        else:
            data_ref = None
        
        self.lgpd_filter = LGPDFilter(data_referencia=data_ref)
        
        # DuckDB connection
        self.db = None
        
        # Estatísticas
        self.stats = {
            'empresas_processadas': 0,
            'estabelecimentos_processados': 0,
            'estabelecimentos_vendaveis': 0,
            'mei_excluidos': 0,
            'validacao_errors': 0,
        }
    
    def _init_database(self):
        """Inicializa banco DuckDB com configurações otimizadas"""
        db_path = self.cache_dir / f"cnpj_{self.target_month.replace('-', '_')}.duckdb"
        
        logger.info(f"Inicializando DuckDB em {db_path}")
        
        self.db = duckdb.connect(str(db_path))
        
        # Configurações de performance
        self.db.execute(f"SET memory_limit='{self.max_memory_mb}MB'")
        self.db.execute("SET threads TO 2")
        self.db.execute("SET preserve_insertion_order = false")
        
        # Cria tabelas temporárias
        self._create_tables()
    
    def _create_tables(self):
        """Cria tabelas temporárias no DuckDB"""
        
        # Tabela de empresas
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS empresas (
                cnpj_basico VARCHAR PRIMARY KEY,
                razao_social VARCHAR,
                natureza_juridica VARCHAR,
                qualificacao_responsavel VARCHAR,
                capital_social VARCHAR,
                porte_empresa VARCHAR,
                ente_federativo VARCHAR
            )
        """)
        
        # Tabela de estabelecimentos (30 colunas conforme layout Receita Federal)
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS estabelecimentos (
                cnpj_completo VARCHAR PRIMARY KEY,
                cnpj_basico VARCHAR,
                cnpj_ordem VARCHAR,
                cnpj_dv VARCHAR,
                matriz_filial VARCHAR,
                nome_fantasia VARCHAR,
                situacao_cadastral VARCHAR,
                data_situacao_cadastral VARCHAR,
                motivo_situacao_cadastral VARCHAR,
                nome_cidade_exterior VARCHAR,
                pais VARCHAR,
                data_inicio_atividade VARCHAR,
                cnae_fiscal_principal VARCHAR,
                cnae_fiscal_secundaria VARCHAR,
                tipo_logradouro VARCHAR,
                logradouro VARCHAR,
                numero VARCHAR,
                complemento VARCHAR,
                bairro VARCHAR,
                cep VARCHAR,
                uf VARCHAR,
                municipio VARCHAR,
                ddd_1 VARCHAR,
                telefone_1 VARCHAR,
                ddd_2 VARCHAR,
                telefone_2 VARCHAR,
                ddd_fax VARCHAR,
                fax VARCHAR,
                email VARCHAR,
                situacao_especial VARCHAR,
                data_situacao_especial VARCHAR
            )
        """)
        
        # Tabela do Simples
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS simples (
                cnpj_basico VARCHAR PRIMARY KEY,
                opcao_simples VARCHAR,
                data_opcao_simples VARCHAR,
                data_exclusao_simples VARCHAR,
                opcao_mei VARCHAR,
                data_opcao_mei VARCHAR,
                data_exclusao_mei VARCHAR
            )
        """)
    
    def download_data(self, force: bool = False) -> bool:
        """
        Faz download dos dados da Receita Federal.
        
        Args:
            force: Se True, re-baixa mesmo se arquivos existirem
            
        Returns:
            True se sucesso
        """
        logger.info(f"Iniciando download de dados para {self.target_month}")
        
        # Arquivos necessários para o pipeline
        required_files = [
            'Estabelecimentos',  # Dados principais
            'Empresas',          # Dados da empresa
            'Simples',           # Para identificar MEI
        ]
        
        success, failures = self.downloader.download_month(
            self.target_month,
            file_filter=required_files,
        )
        
        logger.info(f"Download concluído: {success} sucessos, {failures} falhas")
        
        return failures == 0
    
    def _load_simples(self):
        """Carrega dados do Simples Nacional"""
        logger.info("Carregando dados do Simples Nacional")
        
        simples_dir = self.raw_dir / self.target_month
        simples_files = list(simples_dir.glob("Simples*.zip"))
        
        if not simples_files:
            logger.warning("Arquivo Simples não encontrado")
            return
        
        for zip_path in simples_files:
            records = []
            for record in self.parser.parse_zip_file(zip_path, 'simples'):
                records.append(asdict(record))
                
                if len(records) >= self.chunk_size:
                    df = pd.DataFrame(records)
                    self.db.execute("INSERT INTO simples SELECT * FROM df")
                    records = []
            
            # Insere registros restantes
            if records:
                df = pd.DataFrame(records)
                self.db.execute("INSERT INTO simples SELECT * FROM df")
        
        count = self.db.execute("SELECT COUNT(*) FROM simples").fetchone()[0]
        logger.info(f"Carregados {count} registros do Simples")
    
    def _load_empresas(self):
        """Carrega dados de empresas"""
        logger.info("Carregando dados de empresas")
        
        empresas_dir = self.raw_dir / self.target_month
        empresas_files = list(empresas_dir.glob("Empresas*.zip"))
        
        for zip_path in empresas_files:
            records = []
            for record in self.parser.parse_zip_file(zip_path, 'empresas'):
                records.append(asdict(record))
                self.stats['empresas_processadas'] += 1
                
                if len(records) >= self.chunk_size:
                    df = pd.DataFrame(records)
                    self.db.execute("INSERT INTO empresas SELECT * FROM df")
                    records = []
            
            if records:
                df = pd.DataFrame(records)
                self.db.execute("INSERT INTO empresas SELECT * FROM df")
        
        count = self.db.execute("SELECT COUNT(*) FROM empresas").fetchone()[0]
        logger.info(f"Carregadas {count} empresas")
    
    def _load_and_filter_estabelecimentos(self):
        """Carrega e filtra estabelecimentos com regras LGPD"""
        logger.info("Carregando e filtrando estabelecimentos")
        
        estab_dir = self.raw_dir / self.target_month
        estab_files = list(estab_dir.glob("Estabelecimentos*.zip"))
        
        for zip_path in estab_files:
            records = []
            
            for record in self.parser.parse_zip_file(zip_path, 'estabelecimentos'):
                self.stats['estabelecimentos_processados'] += 1
                
                # Monta CNPJ completo
                cnpj_completo = record.cnpj_basico + record.cnpj_ordem + record.cnpj_dv
                
                # Valida CNPJ
                if not validate_cnpj(cnpj_completo):
                    self.stats['validacao_errors'] += 1
                    continue
                
                # Filtra por UF se especificado
                if self.target_uf and record.uf != self.target_uf:
                    continue
                
                # Filtra por CNAE se especificado
                if self.target_cnae_divisao:
                    cnae = record.cnae_fiscal_principal
                    divisao = cnae[:2] if cnae else ''
                    if divisao != self.target_cnae_divisao:
                        continue
                
                # Apenas estabelecimentos ativos
                if record.situacao_cadastral != '02':  # 02 = Ativo
                    continue
                
                # Busca dados da empresa e simples
                empresa_result = self.db.execute(
                    "SELECT * FROM empresas WHERE cnpj_basico = ?",
                    [record.cnpj_basico]
                ).fetchone()
                
                simples_result = self.db.execute(
                    "SELECT * FROM simples WHERE cnpj_basico = ?",
                    [record.cnpj_basico]
                ).fetchone()
                
                if not empresa_result:
                    continue
                
                empresa_data = {
                    'natureza_juridica': empresa_result[2] if len(empresa_result) > 2 else '',
                }
                
                simples_data = None
                if simples_result:
                    simples_data = {
                        'opcao_mei': simples_result[4] if len(simples_result) > 4 else '',
                        'data_exclusao_mei': simples_result[6] if len(simples_result) > 6 else '',
                    }
                
                # Aplica filtros LGPD
                if self.lgpd_filter.should_exclude(empresa_data, simples_data):
                    self.stats['mei_excluidos'] += 1
                    continue
                
                # Converte para dict e aplica sanitização
                estab_dict = asdict(record)
                estab_dict['cnpj_completo'] = cnpj_completo
                
                estab_filtered = self.lgpd_filter.filter_estabelecimento(
                    estab_dict,
                    empresa_data,
                    simples_data
                )
                
                if not estab_filtered:
                    continue
                
                # Validações de segurança
                if not self.lgpd_filter.validate_no_mei(record.cnpj_basico, simples_data):
                    raise ValueError("LGPD validation failed: MEI in vendable base")
                
                if not self.lgpd_filter.validate_no_personal_data(
                    estab_filtered,
                    empresa_data['natureza_juridica']
                ):
                    raise ValueError("LGPD validation failed: Personal data in EI")
                
                records.append(estab_filtered)
                self.stats['estabelecimentos_vendaveis'] += 1
                
                if len(records) >= self.chunk_size:
                    df = pd.DataFrame(records)
                    # Garante ordem correta das colunas
                    cols = ['cnpj_completo', 'cnpj_basico', 'cnpj_ordem', 'cnpj_dv', 'matriz_filial',
                            'nome_fantasia', 'situacao_cadastral', 'data_situacao_cadastral',
                            'motivo_situacao_cadastral', 'nome_cidade_exterior', 'pais',
                            'data_inicio_atividade', 'cnae_fiscal_principal', 'cnae_fiscal_secundaria',
                            'tipo_logradouro', 'logradouro', 'numero', 'complemento', 'bairro',
                            'cep', 'uf', 'municipio', 'ddd_1', 'telefone_1', 'ddd_2', 'telefone_2',
                            'ddd_fax', 'fax', 'email', 'situacao_especial', 'data_situacao_especial']
                    df = df[cols]
                    self.db.execute("INSERT INTO estabelecimentos SELECT * FROM df")
                    records = []
            
            if records:
                df = pd.DataFrame(records)
                cols = ['cnpj_completo', 'cnpj_basico', 'cnpj_ordem', 'cnpj_dv', 'matriz_filial',
                        'nome_fantasia', 'situacao_cadastral', 'data_situacao_cadastral',
                        'motivo_situacao_cadastral', 'nome_cidade_exterior', 'pais',
                        'data_inicio_atividade', 'cnae_fiscal_principal', 'cnae_fiscal_secundaria',
                        'tipo_logradouro', 'logradouro', 'numero', 'complemento', 'bairro',
                        'cep', 'uf', 'municipio', 'ddd_1', 'telefone_1', 'ddd_2', 'telefone_2',
                        'ddd_fax', 'fax', 'email', 'situacao_especial', 'data_situacao_especial']
                df = df[cols]
                self.db.execute("INSERT INTO estabelecimentos SELECT * FROM df")
        
        count = self.db.execute("SELECT COUNT(*) FROM estabelecimentos").fetchone()[0]
        logger.info(f"Estabelecimentos vendáveis: {count}")
    
    def generate_parquet_artifacts(self):
        """Gera artefatos Parquet particionados"""
        logger.info("Gerando artefatos Parquet")
        
        output_dir = self.processed_dir / self.target_month
        output_dir.mkdir(parents=True, exist_ok=True)
        
        # Exporta estabelecimentos para Parquet particionado por UF e divisão CNAE
        query = """
            SELECT 
                cnpj_completo,
                cnpj_basico,
                matriz_filial,
                nome_fantasia,
                situacao_cadastral,
                data_inicio_atividade,
                cnae_fiscal_principal,
                cnae_fiscal_secundaria,
                logradouro,
                numero,
                complemento,
                bairro,
                cep,
                uf,
                municipio,
                ddd_1,
                telefone_1,
                ddd_2,
                telefone_2,
                email,
                SUBSTR(cnae_fiscal_principal, 1, 2) as cnae_divisao
            FROM estabelecimentos
            ORDER BY uf, cnae_divisao, cnpj_completo
        """
        
        df = self.db.execute(query).fetch_df()
        
        # Particiona por UF e CNAE divisão
        for (uf, cnae_div), group in df.groupby(['uf', 'cnae_divisao']):
            filename = f"cnpj_{uf}_{cnae_div}.parquet"
            filepath = output_dir / filename
            
            # Remove coluna de particionamento antes de salvar
            group_clean = group.drop(columns=['cnae_divisao'])
            
            group_clean.to_parquet(
                filepath,
                engine='pyarrow',
                compression='snappy',
                index=False,
            )
            
            file_size_mb = filepath.stat().st_size / (1024 * 1024)
            logger.info(
                f"Gerado {filename}: {len(group)} registros, {file_size_mb:.2f} MB"
            )
            
            # Verifica limite de 256 MB
            if file_size_mb > 256:
                logger.warning(
                    f"ATENÇÃO: {filename} excede 256 MB (limite Cloudflare cache)"
                )
        
        # Gera manifesto
        self._generate_manifest(output_dir)
        
        logger.info(f"Artefatos Parquet salvos em {output_dir}")
    
    def _generate_manifest(self, output_dir: Path):
        """Gera manifesto JSON com metadados dos artefatos"""
        import json
        from datetime import datetime
        
        manifest = {
            'version': '1.0',
            'month': self.target_month,
            'generated_at': datetime.utcnow().isoformat(),
            'filters': {
                'uf': self.target_uf,
                'cnae_divisao': self.target_cnae_divisao,
            },
            'statistics': self.stats,
            'lgpd_filters': self.lgpd_filter.get_statistics(),
            'artifacts': [],
        }
        
        for parquet_file in sorted(output_dir.glob("*.parquet")):
            df = pd.read_parquet(parquet_file)
            
            manifest['artifacts'].append({
                'filename': parquet_file.name,
                'size_bytes': parquet_file.stat().st_size,
                'record_count': len(df),
                'uf': df['uf'].iloc[0] if len(df) > 0 else None,
            })
        
        manifest_path = output_dir / 'manifest.json'
        with open(manifest_path, 'w', encoding='utf-8') as f:
            json.dump(manifest, f, indent=2, ensure_ascii=False)
        
        logger.info(f"Manifesto gerado: {manifest_path}")
    
    def run(self, skip_download: bool = False):
        """
        Executa o pipeline completo.
        
        Args:
            skip_download: Se True, pula etapa de download
        """
        start_time = time.time()
        
        logger.info("=== Iniciando Pipeline ETL CNPJ ===")
        logger.info(f"Mês: {self.target_month}")
        logger.info(f"UF: {self.target_uf or 'Todas'}")
        logger.info(f"CNAE Divisão: {self.target_cnae_divisao or 'Todas'}")
        
        try:
            # Etapa 1: Download
            if not skip_download:
                if not self.download_data():
                    raise Exception("Falha no download de dados")
            else:
                logger.info("Pulando download (skip_download=True)")
            
            # Etapa 2: Inicializa banco
            self._init_database()
            
            # Etapa 3: Carrega dados auxiliares
            self._load_simples()
            self._load_empresas()
            
            # Etapa 4: Processa estabelecimentos com filtros LGPD
            self._load_and_filter_estabelecimentos()
            
            # Etapa 5: Gera artefatos Parquet
            self.generate_parquet_artifacts()
            
            elapsed = time.time() - start_time
            logger.info("=== Pipeline Concluído ===")
            logger.info(f"Tempo total: {elapsed:.2f}s")
            logger.info(f"Estatísticas: {self.stats}")
            
        except Exception as e:
            logger.error(f"Erro no pipeline: {e}", exc_info=True)
            raise
        
        finally:
            if self.db:
                self.db.close()
    
    def close(self):
        """Fecha recursos"""
        if self.db:
            self.db.close()
