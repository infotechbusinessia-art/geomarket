"""
Configuração pytest e fixtures compartilhadas
"""

import pytest
from pathlib import Path
import tempfile
import shutil


@pytest.fixture
def temp_dir():
    """Cria diretório temporário para testes"""
    tmpdir = tempfile.mkdtemp()
    yield Path(tmpdir)
    shutil.rmtree(tmpdir)


@pytest.fixture
def sample_cnpj_bases():
    """CNPJs base para testes"""
    return [
        "000000000001",  # Numérico simples
        "AB3456789012",  # Alfanumérico
        "XY9876543210",  # Alfanumérico
        "123456789012",  # Numérico
    ]


@pytest.fixture
def sample_empresa_mei():
    """Dados de empresa MEI"""
    return {
        'cnpj_basico': 'AB3456789012',
        'razao_social': 'EMPRESA MEI TESTE',
        'natureza_juridica': '213-5',
    }


@pytest.fixture
def sample_empresa_ltda():
    """Dados de empresa LTDA"""
    return {
        'cnpj_basico': 'CD7890123456',
        'razao_social': 'EMPRESA LTDA TESTE',
        'natureza_juridica': '206-2',
    }


@pytest.fixture
def sample_simples_mei():
    """Dados Simples para MEI ativo"""
    return {
        'cnpj_basico': 'AB3456789012',
        'opcao_simples': 'S',
        'data_opcao_simples': '20260101',
        'data_exclusao_simples': '',
        'opcao_mei': 'S',
        'data_opcao_mei': '20260101',
        'data_exclusao_mei': '',
    }


@pytest.fixture
def sample_simples_nao_mei():
    """Dados Simples para não-MEI"""
    return {
        'cnpj_basico': 'CD7890123456',
        'opcao_simples': 'S',
        'data_opcao_simples': '20260101',
        'data_exclusao_simples': '',
        'opcao_mei': 'N',
        'data_opcao_mei': '',
        'data_exclusao_mei': '',
    }
