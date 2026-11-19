"""
Validador de CNPJ alfanumérico (formato novo desde 31/07/2026)

O novo formato CNPJ é alfanumérico com 14 caracteres:
- 12 caracteres base (dígitos 0-9 e letras A-Z)
- 2 dígitos verificadores (0-9)

Alfabeto válido para os 12 primeiros caracteres: 0-9 e A-Z (36 caracteres)
Valor para cálculo: ASCII - 48 (0=0, 1=1, ..., 9=9, A=17, B=18, ..., Z=42)
"""

import re
from typing import Optional

# Alfabeto válido para CNPJ alfanumérico (36 caracteres: 0-9 e A-Z)
# Conforme Instrução Normativa RFB 2.229/2024
CNPJ_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

# Mapeia caracteres para valores (ASCII - 48)
ALPHABET_MAP = {char: ord(char) - 48 for char in CNPJ_ALPHABET}


def clean_cnpj(cnpj: str) -> str:
    """
    Remove caracteres não alfanuméricos do CNPJ.
    
    Args:
        cnpj: String do CNPJ (pode conter pontuação)
        
    Returns:
        CNPJ limpo (apenas alfanuméricos)
    """
    return re.sub(r'[^A-Z0-9]', '', cnpj.upper())


def validate_cnpj_format(cnpj: str) -> bool:
    """
    Valida o formato básico do CNPJ alfanumérico.
    
    Args:
        cnpj: String do CNPJ já limpa
        
    Returns:
        True se o formato é válido
    """
    if len(cnpj) != 14:
        return False
    
    # Primeiros 12 caracteres devem estar no alfabeto válido
    for char in cnpj[:12]:
        if char not in ALPHABET_MAP:
            return False
    
    # Últimos 2 caracteres devem ser dígitos
    if not cnpj[12:].isdigit():
        return False
    
    return True


def calculate_check_digit(cnpj_base: str, position: int) -> int:
    """
    Calcula um dígito verificador do CNPJ alfanumérico.
    
    Algoritmo conforme documentação oficial da Receita Federal:
    1. Converte cada caractere para seu valor (ASCII - 48)
       0-9: mantém valores 0-9
       A-Z: valores 17-42 (A=17, B=18, ..., Z=42)
    2. Multiplica por pesos de 2 a 9, da direita para esquerda
    3. Soma os produtos
    4. Calcula resto da divisão por 11
    5. Se resto = 0 ou 1, DV = 0; senão DV = 11 - resto
    
    Exemplo oficial: 12ABC34501DE -> DV = 35
    
    Args:
        cnpj_base: Primeiros 12 caracteres do CNPJ (ou 13 para o segundo dígito)
        position: 1 para primeiro dígito, 2 para segundo dígito
        
    Returns:
        Dígito verificador calculado
    """
    # Pesos de 2 a 9, da direita para esquerda, recomeçando após 8 posições
    # Primeiro DV (12 posições): [5,4,3,2,9,8,7,6,5,4,3,2]
    # Segundo DV (13 posições): [6,5,4,3,2,9,8,7,6,5,4,3,2]
    if position == 1:
        weights = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    else:  # position == 2
        weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    
    # Converte caracteres para valores e multiplica por pesos
    sum_products = 0
    for char, weight in zip(cnpj_base, weights):
        value = ALPHABET_MAP[char]
        sum_products += value * weight
    
    # Calcula o dígito verificador
    remainder = sum_products % 11
    
    # Se resto = 0 ou 1, DV = 0; senão DV = 11 - resto
    if remainder == 0 or remainder == 1:
        check_digit = 0
    else:
        check_digit = 11 - remainder
    
    return check_digit


def validate_cnpj_check_digits(cnpj: str) -> bool:
    """
    Valida os dígitos verificadores do CNPJ.
    
    Args:
        cnpj: CNPJ completo de 14 caracteres
        
    Returns:
        True se os dígitos verificadores estão corretos
    """
    if len(cnpj) != 14:
        return False
    
    base = cnpj[:12]
    check_digits = cnpj[12:]
    
    # Calcula primeiro dígito verificador
    first_digit = calculate_check_digit(base, 1)
    if str(first_digit) != check_digits[0]:
        return False
    
    # Calcula segundo dígito verificador
    base_with_first = base + str(first_digit)
    second_digit = calculate_check_digit(base_with_first, 2)
    if str(second_digit) != check_digits[1]:
        return False
    
    return True


def validate_cnpj(cnpj: str, strict: bool = True) -> bool:
    """
    Valida um CNPJ alfanumérico completo.
    
    Args:
        cnpj: String do CNPJ (pode conter formatação)
        strict: Se True, valida também os dígitos verificadores
        
    Returns:
        True se o CNPJ é válido
    """
    # Limpa o CNPJ
    clean = clean_cnpj(cnpj)
    
    # Valida formato básico
    if not validate_cnpj_format(clean):
        return False
    
    # Valida dígitos verificadores se strict
    if strict and not validate_cnpj_check_digits(clean):
        return False
    
    return True


def format_cnpj(cnpj: str) -> Optional[str]:
    """
    Formata um CNPJ no padrão XX.XXX.XXX/XXXX-XX.
    
    Args:
        cnpj: CNPJ limpo de 14 caracteres
        
    Returns:
        CNPJ formatado ou None se inválido
    """
    clean = clean_cnpj(cnpj)
    
    if not validate_cnpj_format(clean):
        return None
    
    # Formato: XX.XXX.XXX/XXXX-XX
    return f"{clean[:2]}.{clean[2:5]}.{clean[5:8]}/{clean[8:12]}-{clean[12:]}"


def generate_cnpj_check_digits(cnpj_base: str) -> Optional[str]:
    """
    Gera os dígitos verificadores para uma base de CNPJ.
    
    Args:
        cnpj_base: Primeiros 12 caracteres do CNPJ
        
    Returns:
        CNPJ completo com dígitos verificadores ou None se base inválida
    """
    clean = clean_cnpj(cnpj_base)
    
    if len(clean) != 12:
        return None
    
    for char in clean:
        if char not in ALPHABET_MAP:
            return None
    
    first_digit = calculate_check_digit(clean, 1)
    second_digit = calculate_check_digit(clean + str(first_digit), 2)
    
    return clean + str(first_digit) + str(second_digit)
