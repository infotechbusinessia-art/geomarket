"""Frente C: extração com IA (Gemini / Groq). Sem chave, fica desligada."""

from __future__ import annotations

import json
import os
import re
from typing import Any

import pandas as pd
import requests

from .esquema import normalizar

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; ia@infotech)"


def provedor() -> tuple[str, str] | None:
    """Retorna (nome, chave) do primeiro provedor configurado."""
    for nome, var in (("gemini", "GEMINI_API_KEY"), ("groq", "GROQ_API_KEY")):
        chave = os.environ.get(var, "").strip()
        if chave:
            return nome, chave
    return None


def extrair_do_html(html: str, *, sessao: requests.Session | None = None) -> dict[str, Any]:
    """Pede cozinha/cardápio/preço em JSON. Sem chave devolve heurística local (sem rede)."""
    texto = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    texto = re.sub(r"<[^>]+>", " ", texto)
    texto = re.sub(r"\s+", " ", texto).strip()[:3500]
    cfg = provedor()
    if not cfg:
        return _heuristica(texto)
    nome, chave = cfg
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    prompt = (
        "Do texto de um site de empresa no Brasil, extraia só agregados em JSON com chaves "
        "opcionais: cozinha, cardapio, preco, produtos, insumos, horario. Sem nomes de pessoa. "
        f"Texto: {texto}"
    )
    try:
        if nome == "gemini":
            r = s.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={chave}",
                json={"contents": [{"parts": [{"text": prompt}]}]},
                timeout=45,
            )
            r.raise_for_status()
            bruto = r.json()["candidates"][0]["content"]["parts"][0]["text"]
        else:
            r = s.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {chave}"},
                json={"model": "llama-3.1-8b-instant", "messages": [{"role": "user", "content": prompt}], "temperature": 0},
                timeout=45,
            )
            r.raise_for_status()
            bruto = r.json()["choices"][0]["message"]["content"]
        return _parse_json(bruto)
    except (requests.RequestException, KeyError, IndexError, TypeError):
        return _heuristica(texto)


def _heuristica(texto: str) -> dict[str, Any]:
    t = texto.lower()
    out: dict[str, Any] = {}
    for chave, pats in {
        "cozinha": [r"italiana", r"japonesa", r"brasileira", r"pizza", r"sushi", r"churrasco"],
        "preco": [r"\$\$\$?", r"a partir de r\$\s*[\d.,]+"],
    }.items():
        for p in pats:
            m = re.search(p, t)
            if m:
                out[chave] = m.group(0)
                break
    if re.search(r"cardápio|cardapio|menu", t):
        out["cardapio"] = "mencionado"
    return out


def _parse_json(bruto: str) -> dict[str, Any]:
    m = re.search(r"\{[\s\S]*\}", bruto)
    if not m:
        return {}
    try:
        d = json.loads(m.group(0))
    except json.JSONDecodeError:
        return {}
    return {k: v for k, v in d.items() if isinstance(v, (str, int, float)) and str(v).strip()}


def enriquecer_sites(df: pd.DataFrame, htmls: dict[str, str], limite: int = 20) -> pd.DataFrame:
    """df com cnpj; htmls mapeia cnpj → html baixado na frente B."""
    linhas = []
    for i, row in enumerate(df.itertuples(index=False)):
        if i >= limite:
            break
        cnpj = re.sub(r"\D", "", str(row.cnpj)).zfill(14)
        html = htmls.get(cnpj) or htmls.get(str(row.cnpj))
        if not html:
            continue
        extra = extrair_do_html(html)
        if not extra:
            continue
        linhas.append(
            {
                "cnpj": cnpj,
                "site": getattr(row, "site", None),
                "sancao": False,
                "divida": False,
                "nota_faixa": 0,
                "redes": False,
                "cardapio": bool(extra.get("cardapio")),
                "extra": json.dumps(extra, ensure_ascii=False),
            }
        )
    return normalizar(pd.DataFrame(linhas))
