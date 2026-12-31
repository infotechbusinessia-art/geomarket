"""Enriquecimento da base vendável: frentes A–D em paralelo e merge (E) em atual.parquet.

O arquivo final tem uma linha por CNPJ e é lido por `pacotes.py` na carga mensal.
Sem chaves (Gemini, Groq, Instagram) as frentes C/D que dependem delas ficam desligadas.
"""

from .esquema import COLUNAS, vazio
from .orquestra import Frente, mesclar, rodar

__all__ = ["COLUNAS", "Frente", "mesclar", "rodar", "vazio"]
