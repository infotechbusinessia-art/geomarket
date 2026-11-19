#!/bin/bash
# Script para verificar se o ambiente está configurado corretamente

set -e

echo "═══════════════════════════════════════════════════════════════"
echo "  Verificação de Instalação - Pipeline ETL CNPJ"
echo "═══════════════════════════════════════════════════════════════"
echo ""

# Cores para output
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Contador de checks
CHECKS_PASSED=0
CHECKS_FAILED=0

check_passed() {
    echo -e "${GREEN}✓${NC} $1"
    ((CHECKS_PASSED++))
}

check_failed() {
    echo -e "${RED}✗${NC} $1"
    ((CHECKS_FAILED++))
}

check_warning() {
    echo -e "${YELLOW}⚠${NC} $1"
}

echo "1. Verificando Python..."
if command -v python3 &> /dev/null; then
    PYTHON_VERSION=$(python3 --version | cut -d' ' -f2)
    PYTHON_MAJOR=$(echo $PYTHON_VERSION | cut -d'.' -f1)
    PYTHON_MINOR=$(echo $PYTHON_VERSION | cut -d'.' -f2)
    
    if [ "$PYTHON_MAJOR" -ge 3 ] && [ "$PYTHON_MINOR" -ge 11 ]; then
        check_passed "Python $PYTHON_VERSION instalado (>= 3.11 ✓)"
    else
        check_warning "Python $PYTHON_VERSION instalado (recomendado >= 3.11)"
    fi
else
    check_failed "Python 3 não encontrado"
fi
echo ""

echo "2. Verificando dependências Python..."
if python3 -c "import duckdb" 2>/dev/null; then
    check_passed "DuckDB instalado"
else
    check_failed "DuckDB não instalado (execute: pip install -e .)"
fi

if python3 -c "import pandas" 2>/dev/null; then
    check_passed "Pandas instalado"
else
    check_failed "Pandas não instalado"
fi

if python3 -c "import pyarrow" 2>/dev/null; then
    check_passed "PyArrow instalado"
else
    check_failed "PyArrow não instalado"
fi
echo ""

echo "3. Verificando módulo cnpj_etl..."
if python3 -c "from src.cnpj_etl.validators import validate_cnpj" 2>/dev/null; then
    check_passed "Módulo cnpj_etl importável"
else
    check_failed "Módulo cnpj_etl não encontrado (execute: pip install -e .)"
fi
echo ""

echo "4. Verificando estrutura de diretórios..."
for dir in data/raw data/processed data/cache; do
    if [ -d "$dir" ]; then
        check_passed "Diretório $dir existe"
    else
        check_failed "Diretório $dir não existe"
    fi
done
echo ""

echo "5. Verificando CLI..."
if python3 -m src.cnpj_etl.cli --help > /dev/null 2>&1; then
    check_passed "CLI funcional"
else
    check_failed "CLI não funciona"
fi
echo ""

echo "6. Verificando Docker (opcional)..."
if command -v docker &> /dev/null; then
    DOCKER_VERSION=$(docker --version | cut -d' ' -f3 | tr -d ',')
    check_passed "Docker $DOCKER_VERSION instalado"
    
    if command -v docker-compose &> /dev/null || docker compose version &> /dev/null; then
        check_passed "Docker Compose disponível"
    else
        check_warning "Docker Compose não encontrado (opcional)"
    fi
else
    check_warning "Docker não instalado (opcional, mas recomendado)"
fi
echo ""

echo "7. Executando validador CNPJ (teste rápido)..."
if python3 -c "
from src.cnpj_etl.validators import validate_cnpj, generate_cnpj_check_digits
cnpj = generate_cnpj_check_digits('000000000001')
assert validate_cnpj(cnpj), 'Validação falhou'
print('Teste de validação CNPJ: OK')
" 2>/dev/null; then
    check_passed "Validador CNPJ funcional"
else
    check_failed "Validador CNPJ com problemas"
fi
echo ""

echo "8. Verificando testes (opcional)..."
if command -v pytest &> /dev/null; then
    check_passed "pytest instalado"
    
    if pytest tests/unit/test_cnpj_validator.py -q > /dev/null 2>&1; then
        check_passed "Testes CNPJ passando"
    else
        check_warning "Alguns testes falharam (pode ser normal em ambiente de dev)"
    fi
else
    check_warning "pytest não instalado (opcional, para desenvolvimento)"
fi
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo "  Resultado da Verificação"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo -e "${GREEN}Checks passados: $CHECKS_PASSED${NC}"
echo -e "${RED}Checks falhados: $CHECKS_FAILED${NC}"
echo ""

if [ $CHECKS_FAILED -eq 0 ]; then
    echo -e "${GREEN}✓ Sistema pronto para uso!${NC}"
    echo ""
    echo "Próximos passos:"
    echo "  1. Configure o .env (cp .env.example .env)"
    echo "  2. Execute: python -m src.cnpj_etl.cli --help"
    echo "  3. Ou use Docker: docker-compose up"
    echo ""
    exit 0
else
    echo -e "${RED}✗ Alguns componentes faltam${NC}"
    echo ""
    echo "Para corrigir:"
    echo "  1. Instale as dependências: pip install -e ."
    echo "  2. Execute novamente: ./scripts/verificar-instalacao.sh"
    echo ""
    exit 1
fi
