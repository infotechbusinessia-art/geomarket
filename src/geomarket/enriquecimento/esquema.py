"""Formato de `enriquecimento/atual.parquet`, consumido por pacotes.py."""

from __future__ import annotations

import json
from typing import Any

import pandas as pd

COLUNAS = ["cnpj", "site", "sancao", "divida", "nota_faixa", "redes", "cardapio", "extra"]


def vazio() -> pd.DataFrame:
    return pd.DataFrame({c: pd.Series(dtype="object" if c in ("cnpj", "site", "extra") else "bool" if c in ("sancao", "divida", "redes", "cardapio") else "int8") for c in COLUNAS})


def normalizar(df: pd.DataFrame) -> pd.DataFrame:
    """Uma linha por CNPJ; tipos estáveis para o DuckDB do pacote."""
    if df.empty:
        return vazio()
    out = df.copy()
    out["cnpj"] = out["cnpj"].astype(str).str.replace(r"\D", "", regex=True).str.zfill(14)
    out = out[out["cnpj"].str.fullmatch(r"\d{14}")].drop_duplicates("cnpj", keep="last")
    for c in ("sancao", "divida", "redes", "cardapio"):
        out[c] = out[c].fillna(False).astype(bool)
    out["nota_faixa"] = pd.to_numeric(out.get("nota_faixa", 0), errors="coerce").fillna(0).clip(0, 7).astype("int8")
    out["site"] = out["site"].where(out["site"].notna(), None)
    out["extra"] = out["extra"].map(_extra_json)
    return out[COLUNAS].reset_index(drop=True)


def _extra_json(v: Any) -> str | None:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    if isinstance(v, str):
        if not v.strip():
            return None
        try:
            json.loads(v)
            return v
        except json.JSONDecodeError:
            return json.dumps({"alerta": v[:200]}, ensure_ascii=False)
    if isinstance(v, dict):
        limpo = {k: x for k, x in v.items() if x not in (None, "", [])}
        return json.dumps(limpo, ensure_ascii=False) if limpo else None
    return None


def mesclar_linhas(base: pd.DataFrame, novo: pd.DataFrame) -> pd.DataFrame:
    """Atualiza campos do `novo` sobre a `base`. Extra é unido por chave."""
    a, b = normalizar(base), normalizar(novo)
    if a.empty:
        return b
    if b.empty:
        return a
    idx = a.set_index("cnpj")
    for _, row in b.iterrows():
        c = row["cnpj"]
        if c not in idx.index:
            idx.loc[c] = row.drop(labels=["cnpj"])
            continue
        for col in ("site", "sancao", "divida", "nota_faixa", "redes", "cardapio"):
            val = row[col]
            if col == "site" and val:
                idx.at[c, col] = val
            elif col == "nota_faixa" and int(val) > int(idx.at[c, col] or 0):
                idx.at[c, col] = val
            elif col != "site" and col != "nota_faixa" and bool(val):
                idx.at[c, col] = True
        idx.at[c, "extra"] = _juntar_extra(idx.at[c, "extra"], row["extra"])
    return normalizar(idx.reset_index())


def _juntar_extra(a: str | None, b: str | None) -> str | None:
    da = json.loads(a) if a else {}
    db = json.loads(b) if b else {}
    da.update({k: v for k, v in db.items() if v not in (None, "")})
    return json.dumps(da, ensure_ascii=False) if da else None
