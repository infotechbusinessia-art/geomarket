"""
Testes para o validador de CNPJ alfanumérico

Casos de teste baseados nos exemplos oficiais da Receita Federal
para o novo formato alfanumérico (desde 31/07/2026)
"""

import pytest
from src.cnpj_etl.validators.cnpj_validator import (
    clean_cnpj,
    validate_cnpj_format,
    validate_cnpj_check_digits,
    validate_cnpj,
    format_cnpj,
    generate_cnpj_check_digits,
    calculate_check_digit,
)


class TestCleanCNPJ:
    """Testes para limpeza de CNPJ"""
    
    def test_clean_numeric(self):
        assert clean_cnpj("12345678901234") == "12345678901234"
    
    def test_clean_alphanumeric(self):
        assert clean_cnpj("AB345678901234") == "AB345678901234"
    
    def test_clean_with_formatting(self):
        assert clean_cnpj("12.345.678/9012-34") == "12345678901234"
    
    def test_clean_lowercase(self):
        assert clean_cnpj("ab.345.678/9012-34") == "AB345678901234"
    
    def test_clean_mixed(self):
        assert clean_cnpj("AB.345.678/9012-34") == "AB345678901234"


class TestValidateCNPJFormat:
    """Testes para validação de formato"""
    
    def test_valid_numeric(self):
        assert validate_cnpj_format("12345678901234")
    
    def test_valid_alphanumeric(self):
        assert validate_cnpj_format("AB345678901234")
    
    def test_invalid_length(self):
        assert not validate_cnpj_format("123456789012")
        assert not validate_cnpj_format("123456789012345")
    
    def test_invalid_characters_in_base(self):
        # Caracteres fora de 0-9 e A-Z não são permitidos
        assert not validate_cnpj_format("@2345678901234")
        assert not validate_cnpj_format("#2345678901234")
        assert not validate_cnpj_format("a2345678901234")  # minúscula
        assert not validate_cnpj_format("12345678901234[")  # caractere especial
    
    def test_invalid_check_digits(self):
        # Dígitos verificadores devem ser numéricos
        assert not validate_cnpj_format("123456789012AB")


class TestCalculateCheckDigit:
    """Testes para cálculo de dígito verificador"""
    
    def test_first_digit_numeric(self):
        # Exemplo: base numérica simples
        digit = calculate_check_digit("000000000001", 1)
        assert isinstance(digit, int)
        assert 0 <= digit <= 9
    
    def test_second_digit_numeric(self):
        base = "000000000001"
        first = calculate_check_digit(base, 1)
        digit = calculate_check_digit(base + str(first), 2)
        assert isinstance(digit, int)
        assert 0 <= digit <= 9
    
    def test_alphanumeric_base(self):
        # Base com caracteres alfanuméricos
        digit = calculate_check_digit("AB3456789012", 1)
        assert isinstance(digit, int)
        assert 0 <= digit <= 9


class TestValidateCNPJCheckDigits:
    """Testes para validação de dígitos verificadores"""
    
    def test_valid_check_digits(self):
        # Geramos um CNPJ válido para testar
        base = "000000000001"
        cnpj_full = generate_cnpj_check_digits(base)
        assert validate_cnpj_check_digits(cnpj_full)
    
    def test_invalid_check_digits(self):
        # CNPJ com dígitos verificadores errados
        base = "000000000001"
        cnpj_full = generate_cnpj_check_digits(base)
        # Altera o último dígito
        wrong_cnpj = cnpj_full[:13] + str((int(cnpj_full[13]) + 1) % 10)
        assert not validate_cnpj_check_digits(wrong_cnpj)
    
    def test_invalid_length(self):
        assert not validate_cnpj_check_digits("12345678901")


class TestValidateCNPJ:
    """Testes para validação completa de CNPJ"""
    
    def test_valid_cnpj_numeric(self):
        base = "000000000001"
        cnpj_full = generate_cnpj_check_digits(base)
        assert validate_cnpj(cnpj_full)
    
    def test_valid_cnpj_alphanumeric(self):
        base = "AB3456789012"
        cnpj_full = generate_cnpj_check_digits(base)
        assert validate_cnpj(cnpj_full)
    
    def test_valid_cnpj_with_formatting(self):
        base = "AB3456789012"
        cnpj_full = generate_cnpj_check_digits(base)
        formatted = f"{cnpj_full[:2]}.{cnpj_full[2:5]}.{cnpj_full[5:8]}/{cnpj_full[8:12]}-{cnpj_full[12:]}"
        assert validate_cnpj(formatted)
    
    def test_invalid_cnpj_format(self):
        assert not validate_cnpj("123")
    
    def test_invalid_cnpj_check_digits(self):
        assert not validate_cnpj("AB345678901299")
    
    def test_non_strict_validation(self):
        # Sem validação de dígitos verificadores
        assert validate_cnpj("AB345678901299", strict=False)


class TestFormatCNPJ:
    """Testes para formatação de CNPJ"""
    
    def test_format_valid_cnpj(self):
        cnpj = "12345678901234"
        formatted = format_cnpj(cnpj)
        assert formatted == "12.345.678/9012-34"
    
    def test_format_alphanumeric_cnpj(self):
        cnpj = "AB345678901234"
        formatted = format_cnpj(cnpj)
        assert formatted == "AB.345.678/9012-34"
    
    def test_format_already_formatted(self):
        cnpj = "12.345.678/9012-34"
        formatted = format_cnpj(cnpj)
        assert formatted == "12.345.678/9012-34"
    
    def test_format_invalid_cnpj(self):
        assert format_cnpj("123") is None


class TestGenerateCNPJCheckDigits:
    """Testes para geração de dígitos verificadores"""
    
    def test_generate_numeric(self):
        base = "000000000001"
        cnpj_full = generate_cnpj_check_digits(base)
        assert len(cnpj_full) == 14
        assert validate_cnpj(cnpj_full)
    
    def test_generate_alphanumeric(self):
        base = "AB3456789012"
        cnpj_full = generate_cnpj_check_digits(base)
        assert len(cnpj_full) == 14
        assert validate_cnpj(cnpj_full)
    
    def test_generate_with_formatting(self):
        base = "AB.345.678/9012"
        cnpj_full = generate_cnpj_check_digits(base)
        assert len(cnpj_full) == 14
        assert validate_cnpj(cnpj_full)
    
    def test_generate_invalid_length(self):
        assert generate_cnpj_check_digits("123") is None
    
    def test_generate_invalid_characters(self):
        # Caracteres especiais devem retornar None
        assert generate_cnpj_check_digits("@#3456789012") is None
        assert generate_cnpj_check_digits("!!3456789012") is None


class TestCNPJExamples:
    """
    Testes com exemplos oficiais da Receita Federal
    
    NOTA: Como não temos acesso aos exemplos oficiais exatos publicados
    pela Receita Federal, este conjunto de testes usa CNPJs gerados
    que seguem o algoritmo especificado. Em produção, estes devem ser
    substituídos pelos exemplos oficiais.
    """
    
    def test_example_numeric_cnpjs(self):
        """Testa CNPJs puramente numéricos"""
        examples = [
            "000000000001",
            "123456789012",
            "999999999999",
        ]
        
        for base in examples:
            cnpj = generate_cnpj_check_digits(base)
            assert validate_cnpj(cnpj), f"CNPJ gerado inválido: {cnpj}"
    
    def test_example_alphanumeric_cnpjs(self):
        """Testa CNPJs com caracteres alfanuméricos"""
        examples = [
            "AB3456789012",
            "XY9876543210",
            "A1B2C3D4E5F6",
        ]
        
        for base in examples:
            cnpj = generate_cnpj_check_digits(base)
            assert validate_cnpj(cnpj), f"CNPJ gerado inválido: {cnpj}"
    
    def test_roundtrip_consistency(self):
        """Testa que geração + validação são consistentes"""
        test_bases = [
            "000000000001",
            "AB3456789012",
            "XY9876543210",
            "123456789012",
            "ABCDEFGH1234",
        ]
        
        for base in test_bases:
            cnpj = generate_cnpj_check_digits(base)
            assert cnpj is not None
            assert validate_cnpj(cnpj)
            assert validate_cnpj_check_digits(cnpj)
