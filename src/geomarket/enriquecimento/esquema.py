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


def _como_dict_extra(v: Any) -> dict:
    """Aceita None/NaN/float/dict/str vindos do pandas no merge."""
    if v is None:
        return {}
    if isinstance(v, float):
        # NaN (e qualquer float residual) → vazio; nunca json.loads(float).
        return {}
    if isinstance(v, dict):
        return {k: x for k, x in v.items() if x not in (None, "")}
    if isinstance(v, (bytes, bytearray)):
        try:
            v = v.decode("utf-8", errors="replace")
        except Exception:
            return {}
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return {}
        try:
            d = json.loads(s)
        except json.JSONDecodeError:
            return {}
        return d if isinstance(d, dict) else {}
    if isinstance(v, (int, bool)):
        return {}
    # pandas NA / outros escalares
    try:
        if pd.isna(v):
            return {}
    except (TypeError, ValueError):
        pass
    return {}


def _juntar_extra(a: Any, b: Any) -> str | None:
    da, db = _como_dict_extra(a), _como_dict_extra(b)
    da.update({k: v for k, v in db.items() if v not in (None, "")})
    return json.dumps(da, ensure_ascii=False) if da else None
