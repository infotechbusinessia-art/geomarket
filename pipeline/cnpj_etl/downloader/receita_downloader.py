"""
Downloader para arquivos da Receita Federal com suporte a retomada

Implementa download resiliente com:
- Retomada automática de downloads interrompidos
- Verificação de integridade
- Progress tracking
- Detecção automática de meses novos
"""

import hashlib
import logging
import time
from pathlib import Path
from typing import Optional, List, Tuple
from urllib.parse import urljoin

import requests
from tqdm import tqdm

logger = logging.getLogger(__name__)


class ReceitaDownloader:
    """Gerenciador de downloads da Receita Federal"""
    
    def __init__(
        self,
        base_url: str,
        output_dir: Path,
        chunk_size: int = 8192,
        max_retries: int = 5,
        retry_delay: int = 5,
    ):
        """
        Inicializa o downloader.
        
        Args:
            base_url: URL base dos arquivos da Receita
            output_dir: Diretório para salvar os arquivos
            chunk_size: Tamanho do chunk para download (bytes)
            max_retries: Número máximo de tentativas
            retry_delay: Delay entre tentativas (segundos)
        """
        self.base_url = base_url
        self.output_dir = Path(output_dir)
        self.chunk_size = chunk_size
        self.max_retries = max_retries
        self.retry_delay = retry_delay
        
        self.output_dir.mkdir(parents=True, exist_ok=True)
        
        # Session com retry e timeout configurados
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': 'Mozilla/5.0 (InfoTechBI/1.0) CNPJ-ETL'
        })
    
    def _get_file_size(self, url: str) -> Optional[int]:
        """
        Obtém o tamanho do arquivo remoto.
        
        Args:
            url: URL do arquivo
            
        Returns:
            Tamanho em bytes ou None se não disponível
        """
        try:
            response = self.session.head(url, timeout=30, allow_redirects=True)
            response.raise_for_status()
            return int(response.headers.get('Content-Length', 0))
        except Exception as e:
            logger.warning(f"Não foi possível obter tamanho do arquivo {url}: {e}")
            return None
    
    def _calculate_checksum(self, file_path: Path) -> str:
        """
        Calcula o checksum MD5 de um arquivo.
        
        Args:
            file_path: Caminho do arquivo
            
        Returns:
            Hash MD5 em hexadecimal
        """
        md5_hash = hashlib.md5()
        with open(file_path, "rb") as f:
            for chunk in iter(lambda: f.read(self.chunk_size * 1024), b""):
                md5_hash.update(chunk)
        return md5_hash.hexdigest()
    
    def download_file(
        self,
        filename: str,
        month_path: str,
        resume: bool = True,
        verify_checksum: bool = False,
        expected_checksum: Optional[str] = None,
    ) -> Tuple[bool, Path]:
        """
        Faz download de um arquivo com suporte a retomada.
        
        Args:
            filename: Nome do arquivo
            month_path: Caminho do mês (ex: '2026-11')
            resume: Se True, retoma downloads parciais
            verify_checksum: Se True, verifica integridade após download
            expected_checksum: Checksum esperado (MD5)
            
        Returns:
            Tupla (sucesso, caminho_arquivo)
        """
        url = urljoin(self.base_url + f'/{month_path}/', filename)
        output_path = self.output_dir / month_path / filename
        output_path.parent.mkdir(parents=True, exist_ok=True)
        
        # Verifica se arquivo já existe e está completo
        if output_path.exists():
            remote_size = self._get_file_size(url)
            local_size = output_path.stat().st_size
            
            if remote_size and local_size == remote_size:
                logger.info(f"Arquivo já existe e está completo: {filename}")
                
                if verify_checksum and expected_checksum:
                    actual_checksum = self._calculate_checksum(output_path)
                    if actual_checksum != expected_checksum:
                        logger.warning(f"Checksum incorreto para {filename}, re-baixando")
                        output_path.unlink()
                    else:
                        return True, output_path
                else:
                    return True, output_path
        
        # Download com retomada
        for attempt in range(self.max_retries):
            try:
                # Determina posição inicial (para retomada)
                initial_pos = 0
                mode = 'wb'
                
                if resume and output_path.exists():
                    initial_pos = output_path.stat().st_size
                    mode = 'ab'
                    logger.info(f"Retomando download de {filename} a partir de {initial_pos} bytes")
                
                # Headers para retomada
                headers = {}
                if initial_pos > 0:
                    headers['Range'] = f'bytes={initial_pos}-'
                
                # Inicia download
                response = self.session.get(url, headers=headers, stream=True, timeout=60)
                
                # Verifica se servidor suporta Range
                if initial_pos > 0 and response.status_code not in [206, 200]:
                    logger.warning(f"Servidor não suporta retomada, reiniciando download")
                    initial_pos = 0
                    mode = 'wb'
                    response = self.session.get(url, stream=True, timeout=60)
                
                response.raise_for_status()
                
                # Obtém tamanho total
                total_size = initial_pos
                if 'Content-Length' in response.headers:
                    total_size += int(response.headers['Content-Length'])
                
                # Download com progress bar
                with open(output_path, mode) as f, tqdm(
                    total=total_size,
                    initial=initial_pos,
                    unit='B',
                    unit_scale=True,
                    unit_divisor=1024,
                    desc=filename,
                ) as pbar:
                    for chunk in response.iter_content(chunk_size=self.chunk_size):
                        if chunk:
                            f.write(chunk)
                            pbar.update(len(chunk))
                
                # Verifica checksum se solicitado
                if verify_checksum and expected_checksum:
                    logger.info(f"Verificando integridade de {filename}")
                    actual_checksum = self._calculate_checksum(output_path)
                    if actual_checksum != expected_checksum:
                        logger.error(f"Checksum incorreto para {filename}")
                        output_path.unlink()
                        return False, output_path
                
                logger.info(f"Download concluído: {filename}")
                return True, output_path
                
            except requests.exceptions.RequestException as e:
                logger.warning(
                    f"Tentativa {attempt + 1}/{self.max_retries} falhou para {filename}: {e}"
                )
                if attempt < self.max_retries - 1:
                    time.sleep(self.retry_delay * (attempt + 1))
                else:
                    logger.error(f"Falha ao baixar {filename} após {self.max_retries} tentativas")
                    return False, output_path
            
            except Exception as e:
                logger.error(f"Erro inesperado ao baixar {filename}: {e}")
                return False, output_path
        
        return False, output_path
    
    def list_month_files(self, month_path: str) -> List[str]:
        """
        Lista arquivos disponíveis para um mês.
        
        NOTA: A Receita Federal não fornece uma API para listar arquivos.
        Esta implementação pressupõe conhecimento da estrutura de nomes
        dos arquivos (ex: Empresas0.zip, Empresas1.zip, etc.)
        
        Para produção, seria necessário scraping da página ou uma lista
        pré-definida de arquivos esperados.
        
        Args:
            month_path: Caminho do mês (ex: '2026-11')
            
        Returns:
            Lista de nomes de arquivos
        """
        # Lista básica de arquivos conhecidos da Receita Federal
        # Baseado na estrutura histórica dos dados públicos
        file_patterns = [
            # Estabelecimentos (maior parte dos dados)
            *[f"Estabelecimentos{i}.zip" for i in range(10)],
            # Empresas
            *[f"Empresas{i}.zip" for i in range(10)],
            # Sócios
            *[f"Socios{i}.zip" for i in range(10)],
            # Tabelas auxiliares
            "Cnaes.zip",
            "Motivos.zip",
            "Municipios.zip",
            "Naturezas.zip",
            "Paises.zip",
            "Qualificacoes.zip",
            "Simples.zip",
        ]
        
        # Verifica quais arquivos existem
        available_files = []
        for filename in file_patterns:
            url = urljoin(self.base_url + f'/{month_path}/', filename)
            try:
                response = self.session.head(url, timeout=10, allow_redirects=True)
                if response.status_code == 200:
                    available_files.append(filename)
            except Exception:
                continue
        
        logger.info(f"Encontrados {len(available_files)} arquivos para {month_path}")
        return available_files
    
    def download_month(
        self,
        month_path: str,
        file_filter: Optional[List[str]] = None,
    ) -> Tuple[int, int]:
        """
        Baixa todos os arquivos de um mês.
        
        Args:
            month_path: Caminho do mês (ex: '2026-11')
            file_filter: Lista de padrões de arquivo para baixar (None = todos)
            
        Returns:
            Tupla (sucessos, falhas)
        """
        files = self.list_month_files(month_path)
        
        if file_filter:
            files = [f for f in files if any(pattern in f for pattern in file_filter)]
        
        logger.info(f"Iniciando download de {len(files)} arquivos de {month_path}")
        
        success_count = 0
        failure_count = 0
        
        for filename in files:
            success, _ = self.download_file(filename, month_path)
            if success:
                success_count += 1
            else:
                failure_count += 1
        
        logger.info(
            f"Download de {month_path} concluído: "
            f"{success_count} sucessos, {failure_count} falhas"
        )
        
        return success_count, failure_count
