"""CNPJ numérico ou alfanumérico (Receita, desde julho de 2026): 12 posições de 0-9 e A-Z e 2 dígitos verificadores."""

from __future__ import annotations

import re

import pandas as pd

_FORMATO = re.compile(r"[0-9A-Z]{12}[0-9]{2}")


def limpar(valor: object) -> str:
    """14 posições sem pontuação, ou "" se não tiver cara de CNPJ. Zeros perdidos em planilha só voltam no formato numérico."""
    t = re.sub(r"[^0-9A-Z]", "", str(valor if valor is not None else "").upper())
    if t.isdigit():
        t = t.zfill(14)
    return t if _FORMATO.fullmatch(t) else ""


def coluna(valores: pd.Series) -> pd.Series:
    """O mesmo que `limpar`, para uma coluna inteira."""
    t = valores.astype(str).str.upper().str.replace(r"[^0-9A-Z]", "", regex=True)
    t = t.where(~t.str.fullmatch(r"\d+"), t.str.zfill(14))
    return t.where(t.str.fullmatch(_FORMATO.pattern), "")
