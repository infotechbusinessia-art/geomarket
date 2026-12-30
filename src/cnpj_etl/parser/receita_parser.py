"""
Parser para arquivos da Receita Federal

Processa arquivos CSV dentro de ZIPs em modo streaming para economia de memória.
Layout dos arquivos baseado na documentação oficial da Receita Federal.
"""

import csv
import logging
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Optional, Dict, Any
from io import TextIOWrapper

logger = logging.getLogger(__name__)


@dataclass
class EmpresaRecord:
    """Registro de empresa (arquivo Empresas)"""
    cnpj_basico: str
    razao_social: str
    natureza_juridica: str
    qualificacao_responsavel: str
    capital_social: str
    porte_empresa: str
    ente_federativo: str


@dataclass
class EstabelecimentoRecord:
    """Registro de estabelecimento (arquivo Estabelecimentos)"""
    cnpj_basico: str
    cnpj_ordem: str
    cnpj_dv: str
    matriz_filial: str
    nome_fantasia: str
    situacao_cadastral: str
    data_situacao_cadastral: str
    motivo_situacao_cadastral: str
    nome_cidade_exterior: str
    pais: str
    data_inicio_atividade: str
    cnae_fiscal_principal: str
    cnae_fiscal_secundaria: str
    tipo_logradouro: str
    logradouro: str
    numero: str
    complemento: str
    bairro: str
    cep: str
    uf: str
    municipio: str
    ddd_1: str
    telefone_1: str
    ddd_2: str
    telefone_2: str
    ddd_fax: str
    fax: str
    email: str
    situacao_especial: str
    data_situacao_especial: str


@dataclass
class SocioRecord:
    """Registro de sócio (arquivo Socios)"""
    cnpj_basico: str
    identificador_socio: str
    nome_socio: str
    cpf_cnpj_socio: str
    qualificacao_socio: str
    data_entrada_sociedade: str
    pais: str
    representante_legal: str
    nome_representante: str
    qualificacao_representante: str
    faixa_etaria: str


@dataclass
class SimplesRecord:
    """Registro do Simples Nacional (arquivo Simples)"""
    cnpj_basico: str
    opcao_simples: str
    data_opcao_simples: str
    data_exclusao_simples: str
    opcao_mei: str
    data_opcao_mei: str
    data_exclusao_mei: str


class ReceitaParser:
    """Parser para arquivos CSV da Receita Federal"""
    
    # Encoding dos arquivos da Receita
    ENCODING = 'latin-1'
    
    # Delimitador dos CSVs
    DELIMITER = ';'
    
    def __init__(self, chunk_size: int = 10000):
        """
        Inicializa o parser.
        
        Args:
            chunk_size: Número de registros por chunk para processamento
        """
        self.chunk_size = chunk_size
    
    def _parse_empresa(self, row: list) -> Optional[EmpresaRecord]:
        """Parse de linha do arquivo Empresas"""
        try:
            if len(row) < 7:
                return None
            
            return EmpresaRecord(
                cnpj_basico=row[0].strip(),
                razao_social=row[1].strip(),
                natureza_juridica=row[2].strip(),
                qualificacao_responsavel=row[3].strip(),
                capital_social=row[4].strip(),
                porte_empresa=row[5].strip(),
                ente_federativo=row[6].strip() if len(row) > 6 else '',
            )
        except Exception as e:
            logger.warning(f"Erro ao parsear empresa: {e}")
            return None
    
    def _parse_estabelecimento(self, row: list) -> Optional[EstabelecimentoRecord]:
        """Parse de linha do arquivo Estabelecimentos"""
        try:
            if len(row) < 30:
                return None
            
            return EstabelecimentoRecord(
                cnpj_basico=row[0].strip(),
                cnpj_ordem=row[1].strip(),
                cnpj_dv=row[2].strip(),
                matriz_filial=row[3].strip(),
                nome_fantasia=row[4].strip(),
                situacao_cadastral=row[5].strip(),
                data_situacao_cadastral=row[6].strip(),
                motivo_situacao_cadastral=row[7].strip(),
                nome_cidade_exterior=row[8].strip(),
                pais=row[9].strip(),
                data_inicio_atividade=row[10].strip(),
                cnae_fiscal_principal=row[11].strip(),
                cnae_fiscal_secundaria=row[12].strip(),
                tipo_logradouro=row[13].strip(),
                logradouro=row[14].strip(),
                numero=row[15].strip(),
                complemento=row[16].strip(),
                bairro=row[17].strip(),
                cep=row[18].strip(),
                uf=row[19].strip(),
                municipio=row[20].strip(),
                ddd_1=row[21].strip(),
                telefone_1=row[22].strip(),
                ddd_2=row[23].strip(),
                telefone_2=row[24].strip(),
                ddd_fax=row[25].strip(),
                fax=row[26].strip(),
                email=row[27].strip(),
                situacao_especial=row[28].strip() if len(row) > 28 else '',
                data_situacao_especial=row[29].strip() if len(row) > 29 else '',
            )
        except Exception as e:
            logger.warning(f"Erro ao parsear estabelecimento: {e}")
            return None
    
    def _parse_socio(self, row: list) -> Optional[SocioRecord]:
        """Parse de linha do arquivo Socios"""
        try:
            if len(row) < 11:
                return None
            
            return SocioRecord(
                cnpj_basico=row[0].strip(),
                identificador_socio=row[1].strip(),
                nome_socio=row[2].strip(),
                cpf_cnpj_socio=row[3].strip(),
                qualificacao_socio=row[4].strip(),
                data_entrada_sociedade=row[5].strip(),
                pais=row[6].strip() if len(row) > 6 else '',
                representante_legal=row[7].strip() if len(row) > 7 else '',
                nome_representante=row[8].strip() if len(row) > 8 else '',
                qualificacao_representante=row[9].strip() if len(row) > 9 else '',
                faixa_etaria=row[10].strip() if len(row) > 10 else '',
            )
        except Exception as e:
            logger.warning(f"Erro ao parsear sócio: {e}")
            return None
    
    def _parse_simples(self, row: list) -> Optional[SimplesRecord]:
        """Parse de linha do arquivo Simples"""
        try:
            if len(row) < 7:
                return None
            
            return SimplesRecord(
                cnpj_basico=row[0].strip(),
                opcao_simples=row[1].strip(),
                data_opcao_simples=row[2].strip(),
                data_exclusao_simples=row[3].strip(),
                opcao_mei=row[4].strip(),
                data_opcao_mei=row[5].strip(),
                data_exclusao_mei=row[6].strip(),
            )
        except Exception as e:
            logger.warning(f"Erro ao parsear simples: {e}")
            return None
    
    def parse_zip_file(
        self,
        zip_path: Path,
        file_type: str,
    ) -> Iterator[Any]:
        """
        Parse de arquivo ZIP em modo streaming.
        
        Args:
            zip_path: Caminho do arquivo ZIP
            file_type: Tipo do arquivo ('empresas', 'estabelecimentos', 'socios', 'simples')
            
        Yields:
            Records parseados do tipo apropriado
        """
        logger.info(f"Processando {zip_path.name} (tipo: {file_type})")
        
        # Mapeia tipo para função de parse
        parse_func = {
            'empresas': self._parse_empresa,
            'estabelecimentos': self._parse_estabelecimento,
            'socios': self._parse_socio,
            'simples': self._parse_simples,
        }.get(file_type.lower())
        
        if not parse_func:
            raise ValueError(f"Tipo de arquivo desconhecido: {file_type}")
        
        count = 0
        with zipfile.ZipFile(zip_path, 'r') as zf:
            # RFB usa nomes sem extensão .csv (EMPRECSV, ESTABELE, SIMPLES.CSV.D######)
            members = [
                f for f in zf.namelist()
                if not f.endswith('/') and not f.startswith('__MACOSX')
            ]
            csv_files = [
                f for f in members
                if f.lower().endswith('.csv') or '.csv.' in f.lower()
                or f.upper().endswith('EMPRECSV')
                or f.upper().endswith('ESTABELE')
                or f.upper().endswith('SOCIOCSV')
                or 'SIMPLES' in f.upper()
            ]
            if not csv_files:
                csv_files = members
            
            if not csv_files:
                logger.warning(f"Nenhum arquivo CSV encontrado em {zip_path.name}")
                return
            
            csv_filename = csv_files[0]
            logger.info(f"Lendo {csv_filename} de {zip_path.name}")
            
            with zf.open(csv_filename) as csv_file:
                # Wrapping para text mode
                text_file = TextIOWrapper(csv_file, encoding=self.ENCODING)
                reader = csv.reader(text_file, delimiter=self.DELIMITER)
                
                for row in reader:
                    if not row or not row[0]:  # Skip linhas vazias
                        continue
                    
                    record = parse_func(row)
                    if record:
                        yield record
                        count += 1
                        
                        if count % self.chunk_size == 0:
                            logger.debug(f"Processados {count} registros de {csv_filename}")
        
        logger.info(f"Concluído {zip_path.name}: {count} registros processados")
    
    def get_file_type(self, filename: str) -> Optional[str]:
        """
        Identifica o tipo de arquivo baseado no nome.
        
        Args:
            filename: Nome do arquivo
            
        Returns:
            Tipo do arquivo ou None se desconhecido
        """
        filename_lower = filename.lower()
        
        if 'empresa' in filename_lower and 'estabelecimento' not in filename_lower:
            return 'empresas'
        elif 'estabelecimento' in filename_lower:
            return 'estabelecimentos'
        elif 'socio' in filename_lower:
            return 'socios'
        elif 'simples' in filename_lower:
            return 'simples'
        
        return None
    
    def parse_directory(
        self,
        directory: Path,
        file_pattern: str = "*.zip",
    ) -> Dict[str, Iterator[Any]]:
        """
        Parse todos os ZIPs em um diretório.
        
        Args:
            directory: Diretório contendo os ZIPs
            file_pattern: Padrão de arquivo para processar
            
        Returns:
            Dict mapeando tipo -> iterator de records
        """
        results = {}
        
        for zip_path in sorted(directory.glob(file_pattern)):
            file_type = self.get_file_type(zip_path.name)
            if file_type:
                results[f"{file_type}_{zip_path.stem}"] = self.parse_zip_file(
                    zip_path, file_type
                )
        
        return results
