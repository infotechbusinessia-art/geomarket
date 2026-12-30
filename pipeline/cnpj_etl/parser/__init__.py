"""Módulo de parse de dados da Receita Federal"""

from .receita_parser import (
    ReceitaParser,
    EmpresaRecord,
    EstabelecimentoRecord,
    SocioRecord,
    SimplesRecord,
)

__all__ = [
    "ReceitaParser",
    "EmpresaRecord",
    "EstabelecimentoRecord",
    "SocioRecord",
    "SimplesRecord",
]
