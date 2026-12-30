"""
Filtros LGPD para dados de CNPJ

Implementa regras de proteção de dados pessoais:
1. MEI totalmente excluído da base vendável
2. Empresário individual sem dados pessoais (telefone, email, nome titular, número)
3. Remove CPF de nomes de sócios
4. Remove dados de sócios pessoa física
"""

import re
import logging
from datetime import datetime
from typing import Optional, Dict, Any

logger = logging.getLogger(__name__)


class LGPDFilter:
    """Filtro de proteção de dados pessoais conforme LGPD"""
    
    # Naturezas jurídicas de empresário individual (com e sem hífen)
    EMPRESARIO_INDIVIDUAL_NATUREZAS = {
        '213-5', '2135',  # Empresário Individual
        '230-5', '2305',  # Empresário Individual (antigo)
    }
    
    # Código de situação cadastral ativa
    SITUACAO_ATIVA = '02'
    
    # Padrão para detectar CPF em nomes (11 dígitos)
    CPF_PATTERN = re.compile(r'\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b')
    
    def __init__(self, data_referencia: Optional[str] = None):
        """
        Inicializa o filtro LGPD.
        
        Args:
            data_referencia: Data de referência para verificar MEI (formato YYYYMMDD).
                           Se None, usa a data atual.
        """
        self.mei_count = 0
        self.ei_filtered_count = 0
        self.pf_socio_count = 0
        
        # Data de referência para verificar se MEI está ativo
        if data_referencia:
            self.data_referencia = data_referencia
        else:
            # Usa data atual no formato YYYYMMDD
            self.data_referencia = datetime.now().strftime('%Y%m%d')
    
    def is_mei(
        self,
        simples_data: Optional[Dict[str, str]],
    ) -> bool:
        """
        Verifica se é MEI (Microempreendedor Individual) ATIVO na data de referência.
        
        MEI é identificado pela opção MEI ativa no Simples Nacional.
        
        Regra: É MEI quem tem:
        - opcao_mei='S' E
        - data_exclusao_mei é '00000000' (sem exclusão) OU posterior à data de referência
        
        Exemplo: Se data_exclusao_mei='20261231' e hoje é '20261119', ainda é MEI ativo.
        
        Args:
            simples_data: Dados do Simples Nacional
            
        Returns:
            True se é MEI ativo na data de referência
        """
        if not simples_data:
            return False
        
        # Verifica se tem opção MEI ativa (código 'S')
        # Pandas pode devolver float NaN — normaliza para str
        opcao_raw = simples_data.get('opcao_mei', '')
        if opcao_raw is None or (isinstance(opcao_raw, float) and opcao_raw != opcao_raw):
            return False
        opcao_mei = str(opcao_raw).upper().strip()
        if opcao_mei != 'S':
            return False
        
        exclusao_raw = simples_data.get('data_exclusao_mei', '')
        if exclusao_raw is None or (isinstance(exclusao_raw, float) and exclusao_raw != exclusao_raw):
            data_exclusao = ''
        else:
            data_exclusao = str(exclusao_raw).strip()
        
        # Se não tem data de exclusão ou é '00000000', é MEI ativo
        if not data_exclusao or data_exclusao == '00000000':
            self.mei_count += 1
            return True
        
        # Se tem data de exclusão, verifica se é futura (posterior à data de referência)
        # Data de exclusão futura = MEI ainda está ativo
        if data_exclusao > self.data_referencia:
            self.mei_count += 1
            return True
        
        # Data de exclusão já passou = não é mais MEI
        return False
    
    def is_simples_ativo(
        self,
        simples_data: Optional[Dict[str, str]],
    ) -> bool:
        """
        Verifica se a opção pelo Simples Nacional está ativa na data de referência.
        
        Mesma lógica temporal do MEI: exclusão vazia/00000000 ou data futura
        em relação a data_referencia mantém a opção ativa.
        """
        if not simples_data:
            return False
        opcao_raw = simples_data.get('opcao_simples', '')
        if opcao_raw is None or (isinstance(opcao_raw, float) and opcao_raw != opcao_raw):
            return False
        opcao = str(opcao_raw).upper().strip()
        if opcao != 'S':
            return False
        exclusao_raw = simples_data.get('data_exclusao_simples', '')
        if exclusao_raw is None or (isinstance(exclusao_raw, float) and exclusao_raw != exclusao_raw):
            data_exclusao = ''
        else:
            data_exclusao = str(exclusao_raw).strip()
        if not data_exclusao or data_exclusao == '00000000':
            return True
        return data_exclusao > self.data_referencia

    def is_empresario_individual(
        self,
        natureza_juridica: str,
    ) -> bool:
        """
        Verifica se é Empresário Individual (não MEI).
        
        Args:
            natureza_juridica: Código da natureza jurídica
            
        Returns:
            True se é Empresário Individual
        """
        return natureza_juridica in self.EMPRESARIO_INDIVIDUAL_NATUREZAS
    
    def should_exclude(
        self,
        empresa_data: Dict[str, str],
        simples_data: Optional[Dict[str, str]] = None,
    ) -> bool:
        """
        Determina se uma empresa deve ser totalmente excluída.
        
        Exclusão total:
        - MEI (independente de estar ativo ou não na base)
        
        Args:
            empresa_data: Dados da empresa
            simples_data: Dados do Simples Nacional
            
        Returns:
            True se deve ser excluído
        """
        # MEI nunca entra na base vendável
        return self.is_mei(simples_data)
    
    def sanitize_nome(self, nome: str) -> str:
        """
        Remove CPF de nomes.
        
        Args:
            nome: Nome a ser sanitizado
            
        Returns:
            Nome sem CPF
        """
        if not nome:
            return nome
        
        # Remove padrões de CPF
        sanitized = self.CPF_PATTERN.sub('***', nome)
        
        return sanitized.strip()
    
    def filter_estabelecimento(
        self,
        estabelecimento: Dict[str, Any],
        empresa_data: Dict[str, str],
        simples_data: Optional[Dict[str, str]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Filtra e sanitiza dados de estabelecimento.
        
        Args:
            estabelecimento: Dados do estabelecimento
            empresa_data: Dados da empresa matriz
            simples_data: Dados do Simples Nacional
            
        Returns:
            Dados filtrados ou None se deve ser excluído
        """
        # MEI: totalmente excluído
        if self.is_mei(simples_data):
            return None
        
        natureza = empresa_data.get('natureza_juridica', '')
        
        # Empresário Individual: remove dados pessoais
        if self.is_empresario_individual(natureza):
            self.ei_filtered_count += 1
            
            # Remove contatos
            estabelecimento['ddd_1'] = ''
            estabelecimento['telefone_1'] = ''
            estabelecimento['ddd_2'] = ''
            estabelecimento['telefone_2'] = ''
            estabelecimento['ddd_fax'] = ''
            estabelecimento['fax'] = ''
            estabelecimento['email'] = ''
            
            # Remove número do endereço
            estabelecimento['numero'] = ''
            
            # Remove nome fantasia se contiver dados pessoais
            nome_fantasia = estabelecimento.get('nome_fantasia', '')
            if nome_fantasia:
                estabelecimento['nome_fantasia'] = self.sanitize_nome(nome_fantasia)
        
        return estabelecimento
    
    def should_include_socio(
        self,
        socio: Dict[str, str],
    ) -> bool:
        """
        Determina se um sócio deve ser incluído.
        
        Regra: apenas sócios pessoa jurídica são incluídos.
        Identificador '2' = Pessoa Jurídica
        Identificador '1' = Pessoa Física (excluído)
        
        Args:
            socio: Dados do sócio
            
        Returns:
            True se deve ser incluído
        """
        identificador = socio.get('identificador_socio', '')
        
        # Apenas pessoa jurídica
        is_pj = identificador == '2'
        
        if not is_pj:
            self.pf_socio_count += 1
        
        return is_pj
    
    def sanitize_socio(
        self,
        socio: Dict[str, str],
    ) -> Dict[str, str]:
        """
        Sanitiza dados de sócio pessoa jurídica.
        
        Args:
            socio: Dados do sócio
            
        Returns:
            Dados sanitizados
        """
        # Remove CPF do nome se houver
        if 'nome_socio' in socio:
            socio['nome_socio'] = self.sanitize_nome(socio['nome_socio'])
        
        if 'nome_representante' in socio:
            socio['nome_representante'] = self.sanitize_nome(socio['nome_representante'])
        
        return socio
    
    def get_statistics(self) -> Dict[str, int]:
        """
        Retorna estatísticas de filtragem.
        
        Returns:
            Dict com contadores
        """
        return {
            'mei_excluidos': self.mei_count,
            'ei_sanitizados': self.ei_filtered_count,
            'socios_pf_excluidos': self.pf_socio_count,
        }
    
    def validate_no_personal_data(
        self,
        estabelecimento: Dict[str, Any],
        natureza_juridica: str,
    ) -> bool:
        """
        Valida que não há dados pessoais em empresário individual.
        
        Esta é uma checagem de segurança para bloquear publicação se
        algum dado pessoal escapou.
        
        Args:
            estabelecimento: Dados do estabelecimento
            natureza_juridica: Natureza jurídica da empresa
            
        Returns:
            True se validação passou
        """
        if not self.is_empresario_individual(natureza_juridica):
            return True
        
        # Verifica se campos sensíveis estão vazios
        sensitive_fields = [
            'telefone_1', 'telefone_2', 'email', 'numero'
        ]
        
        for field in sensitive_fields:
            if estabelecimento.get(field, '').strip():
                logger.error(
                    f"LGPD VIOLATION: Campo {field} não vazio para empresário individual "
                    f"CNPJ {estabelecimento.get('cnpj_basico')}"
                )
                return False
        
        return True
    
    def validate_no_mei(
        self,
        cnpj_basico: str,
        simples_data: Optional[Dict[str, str]],
    ) -> bool:
        """
        Valida que nenhum MEI está presente.
        
        Esta é uma checagem de segurança para bloquear publicação.
        
        Args:
            cnpj_basico: CNPJ básico
            simples_data: Dados do Simples
            
        Returns:
            True se validação passou (não é MEI)
        """
        if self.is_mei(simples_data):
            logger.error(
                f"LGPD VIOLATION: MEI encontrado na base vendável: {cnpj_basico}"
            )
            return False
        
        return True
