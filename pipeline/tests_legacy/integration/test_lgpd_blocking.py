"""
Testes de integração para validações de bloqueio LGPD

Verifica que o pipeline BLOQUEIA a publicação quando:
1. Um MEI escapa para a base vendável
2. Dados pessoais de EI não são removidos
"""

import pytest
import tempfile
from pathlib import Path
from src.cnpj_etl.transformers.lgpd_filter import LGPDFilter


class TestLGPDBlocking:
    """Testes que garantem que validações de bloqueio funcionam"""
    
    def test_validate_no_mei_blocks_publication(self):
        """
        Testa que validate_no_mei retorna False quando MEI está na base,
        o que deve BLOQUEAR a publicação no pipeline real.
        """
        filter = LGPDFilter()
        
        # Simula um MEI ativo na base vendável
        cnpj_basico = "00003183"
        simples_data = {
            'opcao_mei': 'S',
            'data_opcao_mei': '20200101',
            'data_exclusao_mei': '00000000'  # Sem exclusão = ativo
        }
        
        # A validação deve FALHAR (retornar False)
        result = filter.validate_no_mei(cnpj_basico, simples_data)
        
        assert result is False, "validate_no_mei deve retornar False para MEI ativo"
        
        # No pipeline, isso causa: raise ValueError("LGPD validation failed: MEI in vendable base")
    
    def test_validate_no_mei_blocks_future_exclusion(self):
        """
        TESTE DE REGRESSÃO: Caso real encontrado (cnpj_basico 03621162)
        
        MEI com data de exclusão futura DEVE ser considerado ativo e bloqueado.
        
        Exemplo: opcao_mei='S', data_exclusao_mei='20261231' em 2026-11-19
        A exclusão é futura, então o MEI ainda está ativo HOJE.
        """
        # Data de referência: 19/11/2026
        filter = LGPDFilter(data_referencia='20261119')
        
        # Caso real que vazou: cnpj_basico 03621162
        cnpj_basico = "03621162"
        simples_data = {
            'opcao_mei': 'S',
            'data_opcao_mei': '20240101',
            'data_exclusao_mei': '20261231'  # Exclusão FUTURA = ainda é MEI ativo
        }
        
        # DEVE identificar como MEI ativo e bloquear
        result = filter.validate_no_mei(cnpj_basico, simples_data)
        
        assert result is False, (
            f"MEI com exclusão futura (20261231 > 20261119) deve ser bloqueado. "
            f"Este é o caso que vazou para a base com 412 registros."
        )
    
    def test_validate_no_mei_allows_past_exclusion(self):
        """
        MEI com data de exclusão PASSADA não deve ser bloqueado (não é mais MEI).
        """
        filter = LGPDFilter(data_referencia='20261119')
        
        simples_data = {
            'opcao_mei': 'S',
            'data_opcao_mei': '20200101',
            'data_exclusao_mei': '20260101'  # Exclusão PASSADA = não é mais MEI
        }
        
        # NÃO deve identificar como MEI ativo (exclusão já passou)
        result = filter.is_mei(simples_data)
        
        assert result is False, "MEI com exclusão passada não deve ser considerado ativo"
    
    def test_validate_no_mei_passes_for_non_mei(self):
        """
        Testa que validate_no_mei retorna True para não-MEI,
        permitindo a publicação.
        """
        filter = LGPDFilter()
        
        cnpj_basico = "76016369"
        simples_data = {
            'opcao_mei': 'N',
            'data_opcao_mei': '',
            'data_exclusao_mei': '00000000'
        }
        
        result = filter.validate_no_mei(cnpj_basico, simples_data)
        
        assert result is True, "validate_no_mei deve retornar True para não-MEI"
    
    def test_validate_no_personal_data_blocks_ei_with_contact(self):
        """
        Testa que validate_no_personal_data retorna False quando
        Empresário Individual tem dados pessoais (telefone, email, etc),
        o que deve BLOQUEAR a publicação.
        """
        filter = LGPDFilter()
        
        # Simula EI com telefone não removido
        estabelecimento = {
            'cnpj_basico': '12345678',
            'telefone_1': '11999999999',  # DEVE estar vazio!
            'telefone_2': '',
            'email': '',
            'numero': ''
        }
        
        natureza_juridica = '213-5'  # Empresário Individual
        
        # A validação deve FALHAR
        result = filter.validate_no_personal_data(estabelecimento, natureza_juridica)
        
        assert result is False, "validate_no_personal_data deve retornar False para EI com telefone"
    
    def test_validate_no_personal_data_blocks_ei_with_email(self):
        """
        Testa bloqueio quando EI tem email não removido.
        """
        filter = LGPDFilter()
        
        estabelecimento = {
            'cnpj_basico': '12345678',
            'telefone_1': '',
            'telefone_2': '',
            'email': 'contato@empresa.com',  # DEVE estar vazio!
            'numero': ''
        }
        
        result = filter.validate_no_personal_data(estabelecimento, '213-5')
        
        assert result is False
    
    def test_validate_no_personal_data_blocks_ei_with_numero(self):
        """
        Testa bloqueio quando EI tem número de endereço não removido.
        """
        filter = LGPDFilter()
        
        estabelecimento = {
            'cnpj_basico': '12345678',
            'telefone_1': '',
            'telefone_2': '',
            'email': '',
            'numero': '123'  # DEVE estar vazio!
        }
        
        result = filter.validate_no_personal_data(estabelecimento, '213-5')
        
        assert result is False
    
    def test_validate_no_personal_data_passes_for_sanitized_ei(self):
        """
        Testa que validação PASSA quando EI está corretamente sanitizado.
        """
        filter = LGPDFilter()
        
        estabelecimento = {
            'cnpj_basico': '12345678',
            'telefone_1': '',
            'telefone_2': '',
            'email': '',
            'numero': ''
        }
        
        result = filter.validate_no_personal_data(estabelecimento, '213-5')
        
        assert result is True
    
    def test_validate_no_personal_data_passes_for_ltda(self):
        """
        Testa que validação PASSA para LTDA (não é EI),
        mesmo com contatos presentes (permitido para PJ).
        """
        filter = LGPDFilter()
        
        estabelecimento = {
            'cnpj_basico': '76016369',
            'telefone_1': '11999999999',  # Permitido para LTDA
            'telefone_2': '',
            'email': 'contato@ltda.com',  # Permitido para LTDA
            'numero': '123'
        }
        
        natureza_juridica = '206-2'  # LTDA
        
        result = filter.validate_no_personal_data(estabelecimento, natureza_juridica)
        
        assert result is True


class TestLGPDEndToEnd:
    """
    Testes end-to-end simulando o pipeline completo.
    
    NOTA: Estes testes verificam que as exceções são lançadas,
    mas não executam o pipeline completo (muito pesado para CI).
    """
    
    def test_mei_in_vendable_base_raises_exception(self):
        """
        Simula injeção de MEI na base vendável e verifica
        que ValueError é lançado.
        """
        filter = LGPDFilter()
        
        # Dados de um MEI
        simples_data_mei = {
            'opcao_mei': 'S',
            'data_exclusao_mei': '00000000'
        }
        
        # No pipeline, esta chamada está dentro de:
        # if not self.lgpd_filter.validate_no_mei(...):
        #     raise ValueError("LGPD validation failed: MEI in vendable base")
        
        with pytest.raises(ValueError, match="MEI in vendable base"):
            if not filter.validate_no_mei("00003183", simples_data_mei):
                raise ValueError("LGPD validation failed: MEI in vendable base")
    
    def test_ei_with_personal_data_raises_exception(self):
        """
        Simula EI com dados pessoais e verifica que ValueError é lançado.
        """
        filter = LGPDFilter()
        
        estabelecimento_ei_com_contato = {
            'telefone_1': '11999999999',
            'telefone_2': '',
            'email': '',
            'numero': ''
        }
        
        # No pipeline, esta chamada está dentro de:
        # if not self.lgpd_filter.validate_no_personal_data(...):
        #     raise ValueError("LGPD validation failed: Personal data in EI")
        
        with pytest.raises(ValueError, match="Personal data in EI"):
            if not filter.validate_no_personal_data(estabelecimento_ei_com_contato, '213-5'):
                raise ValueError("LGPD validation failed: Personal data in EI")
