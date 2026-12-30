"""
Interface de linha de comando para o pipeline ETL CNPJ
"""

import argparse
import logging
import sys
from pathlib import Path

from dotenv import load_dotenv
import os

from .pipeline import CNPJPipeline


def setup_logging(log_level: str = "INFO"):
    """Configura logging"""
    logging.basicConfig(
        level=getattr(logging, log_level.upper()),
        format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
        handlers=[
            logging.StreamHandler(sys.stdout),
            logging.FileHandler('cnpj_etl.log'),
        ]
    )


def main():
    """Ponto de entrada principal"""
    parser = argparse.ArgumentParser(
        description='Pipeline ETL para dados CNPJ da Receita Federal'
    )
    
    parser.add_argument(
        '--base-url',
        default=os.getenv('RECEITA_BASE_URL', 'https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9'),
        help='URL base dos arquivos da Receita Federal'
    )
    
    parser.add_argument(
        '--month',
        default=os.getenv('TARGET_MONTH', '2026-11'),
        help='Mês para processar (formato YYYY-MM)'
    )
    
    parser.add_argument(
        '--uf',
        default=os.getenv('TARGET_UF'),
        help='UF para filtrar (ex: SP). Padrão: todas'
    )
    
    parser.add_argument(
        '--cnae-divisao',
        default=os.getenv('TARGET_CNAE_DIVISAO'),
        help='Divisão CNAE para filtrar (ex: 56). Padrão: todas'
    )
    
    parser.add_argument(
        '--raw-dir',
        type=Path,
        default=Path(os.getenv('RAW_DIR', './data/raw')),
        help='Diretório para arquivos baixados'
    )
    
    parser.add_argument(
        '--processed-dir',
        type=Path,
        default=Path(os.getenv('PROCESSED_DIR', './data/processed')),
        help='Diretório para artefatos processados'
    )
    
    parser.add_argument(
        '--cache-dir',
        type=Path,
        default=Path(os.getenv('CACHE_DIR', './data/cache')),
        help='Diretório para cache intermediário'
    )
    
    parser.add_argument(
        '--chunk-size',
        type=int,
        default=int(os.getenv('CHUNK_SIZE', '10000')),
        help='Tamanho dos chunks de processamento'
    )
    
    parser.add_argument(
        '--max-memory-mb',
        type=int,
        default=int(os.getenv('MAX_MEMORY_MB', '10240')),
        help='Limite de memória para DuckDB (MB)'
    )
    
    parser.add_argument(
        '--skip-download',
        action='store_true',
        help='Pula etapa de download (usa arquivos existentes)'
    )
    
    parser.add_argument(
        '--log-level',
        default=os.getenv('LOG_LEVEL', 'INFO'),
        choices=['DEBUG', 'INFO', 'WARNING', 'ERROR'],
        help='Nível de logging'
    )
    
    args = parser.parse_args()
    
    # Carrega .env se existir
    load_dotenv()
    
    # Setup logging
    setup_logging(args.log_level)
    
    logger = logging.getLogger(__name__)
    logger.info("=== Info Tech BI - Pipeline ETL CNPJ ===")
    
    # Cria e executa pipeline
    pipeline = CNPJPipeline(
        base_url=args.base_url,
        raw_dir=args.raw_dir,
        processed_dir=args.processed_dir,
        cache_dir=args.cache_dir,
        target_month=args.month,
        target_uf=args.uf,
        target_cnae_divisao=args.cnae_divisao,
        chunk_size=args.chunk_size,
        max_memory_mb=args.max_memory_mb,
    )
    
    try:
        pipeline.run(skip_download=args.skip_download)
        logger.info("Pipeline executado com sucesso!")
        return 0
    except Exception as e:
        logger.error(f"Erro na execução do pipeline: {e}", exc_info=True)
        return 1
    finally:
        pipeline.close()


if __name__ == '__main__':
    sys.exit(main())
