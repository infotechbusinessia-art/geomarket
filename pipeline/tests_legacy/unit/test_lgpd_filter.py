"""
Testes para filtro LGPD
"""

import pytest
from src.cnpj_etl.transformers.lgpd_filter import LGPDFilter


class TestLGPDFilter:
    """Testes para o filtro LGPD"""
    
    @pytest.fixture
    def filter(self):
        return LGPDFilter()
    
    def test_is_mei_active(self, filter):
        """Testa identificação de MEI ativo"""
        simples_data = {
            'opcao_mei': 'S',
            'data_opcao_mei': '20260101',
            'data_exclusao_mei': '',
        }
        assert filter.is_mei(simples_data) is True
    
    def test_is_mei_inactive(self, filter):
        """Testa identificação de MEI inativo"""
        simples_data = {
            'opcao_mei': 'S',
            'data_opcao_mei': '20260101',
            'data_exclusao_mei': '20260630',
        }
        assert filter.is_mei(simples_data) is False
    
    def test_is_not_mei(self, filter):
        """Testa quando não é MEI"""
        simples_data = {
            'opcao_mei': 'N',
            'data_opcao_mei': '',
            'data_exclusao_mei': '',
        }
        assert filter.is_mei(simples_data) is False
    
    def test_is_empresario_individual(self, filter):
        """Testa identificação de empresário individual"""
        assert filter.is_empresario_individual('213-5') is True
        assert filter.is_empresario_individual('230-5') is True
        assert filter.is_empresario_individual('206-2') is False
    
    def test_should_exclude_mei(self, filter):
        """Testa exclusão de MEI"""
        empresa_data = {'natureza_juridica': '213-5'}
        simples_data = {
            'opcao_mei': 'S',
            'data_exclusao_mei': '',
        }
        assert filter.should_exclude(empresa_data, simples_data) is True
    
    def test_should_not_exclude_ei(self, filter):
        """Testa que EI não é excluído (apenas sanitizado)"""
        empresa_data = {'natureza_juridica': '213-5'}
        simples_data = {
            'opcao_mei': 'N',
            'data_exclusao_mei': '',
        }
        assert filter.should_exclude(empresa_data, simples_data) is False
    
    def test_sanitize_nome_with_cpf(self, filter):
        """Testa remoção de CPF de nomes"""
        nome = "JOAO DA SILVA 123.456.789-01"
        sanitized = filter.sanitize_nome(nome)
        assert '123.456.789-01' not in sanitized
        assert '***' in sanitized
    
    def test_sanitize_nome_without_cpf(self, filter):
        """Testa que nome sem CPF permanece intacto"""
        nome = "EMPRESA XYZ LTDA"
        sanitized = filter.sanitize_nome(nome)
        assert sanitized == nome
    
    def test_filter_estabelecimento_mei(self, filter):
        """Testa que MEI retorna None (exclusão total)"""
        estabelecimento = {
            'cnpj_completo': 'AB34567890120000',
            'email': 'test@example.com',
        }
        empresa_data = {'natureza_juridica': '213-5'}
        simples_data = {'opcao_mei': 'S', 'data_exclusao_mei': ''}
        
        result = filter.filter_estabelecimento(
            estabelecimento,
            empresa_data,
            simples_data
        )
        assert result is None
    
    def test_filter_estabelecimento_ei(self, filter):
        """Testa sanitização de empresário individual"""
        estabelecimento = {
            'cnpj_completo': 'AB34567890120000',
            'email': 'test@example.com',
            'telefone_1': '11999999999',
            'ddd_1': '11',
            'numero': '123',
        }
        empresa_data = {'natureza_juridica': '213-5'}
        simples_data = {'opcao_mei': 'N', 'data_exclusao_mei': ''}
        
        result = filter.filter_estabelecimento(
            estabelecimento,
            empresa_data,
            simples_data
        )
        
        assert result is not None
        assert result['email'] == ''
        assert result['telefone_1'] == ''
        assert result['numero'] == ''
    
    def test_filter_estabelecimento_normal(self, filter):
        """Testa que empresa normal não é alterada"""
        estabelecimento = {
            'cnpj_completo': 'AB34567890120000',
            'email': 'test@example.com',
            'telefone_1': '11999999999',
            'numero': '123',
        }
        empresa_data = {'natureza_juridica': '206-2'}  # LTDA
        simples_data = None
        
        result = filter.filter_estabelecimento(
            estabelecimento,
            empresa_data,
            simples_data
        )
        
        assert result is not None
        assert result['email'] == 'test@example.com'
        assert result['telefone_1'] == '11999999999'
        assert result['numero'] == '123'
    
    def test_should_include_socio_pj(self, filter):
        """Testa que sócio PJ é incluído"""
        socio = {'identificador_socio': '2'}  # Pessoa Jurídica
        assert filter.should_include_socio(socio) is True
    
    def test_should_not_include_socio_pf(self, filter):
        """Testa que sócio PF é excluído"""
        socio = {'identificador_socio': '1'}  # Pessoa Física
        assert filter.should_include_socio(socio) is False
    
    def test_validate_no_personal_data_ei(self, filter):
        """Testa validação de dados pessoais em EI"""
        estabelecimento_ok = {
            'telefone_1': '',
            'telefone_2': '',
            'email': '',
            'numero': '',
        }
        assert filter.validate_no_personal_data(estabelecimento_ok, '213-5') is True
        
        estabelecimento_fail = {
            'telefone_1': '11999999999',
            'telefone_2': '',
            'email': '',
            'numero': '',
        }
        assert filter.validate_no_personal_data(estabelecimento_fail, '213-5') is False
    
    def test_validate_no_mei(self, filter):
        """Testa validação de ausência de MEI"""
        simples_mei = {'opcao_mei': 'S', 'data_exclusao_mei': ''}
        assert filter.validate_no_mei('AB3456789012', simples_mei) is False
        
        simples_nao_mei = {'opcao_mei': 'N', 'data_exclusao_mei': ''}
        assert filter.validate_no_mei('AB3456789012', simples_nao_mei) is True
    
    def test_get_statistics(self, filter):
        """Testa retorno de estatísticas"""
        # Executa algumas operações
        filter.is_mei({'opcao_mei': 'S', 'data_exclusao_mei': ''})
        filter.is_mei({'opcao_mei': 'S', 'data_exclusao_mei': ''})
        filter.should_include_socio({'identificador_socio': '1'})
        
        stats = filter.get_statistics()
        assert stats['mei_excluidos'] == 2
        assert stats['socios_pf_excluidos'] == 1
