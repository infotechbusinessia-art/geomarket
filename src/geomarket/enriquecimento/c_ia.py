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


def extrair_do_html(
    html: str,
    *,
    sessao: requests.Session | None = None,
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Pede cozinha/cardápio/preço em JSON. Sem chave devolve heurística local (sem rede)."""
    texto = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    texto = re.sub(r"<[^>]+>", " ", texto)
    texto = re.sub(r"\s+", " ", texto).strip()[:3500]
    cfg = provedor()
    if not cfg:
        if stats is not None:
            stats["heuristica"] = stats.get("heuristica", 0) + 1
        return _heuristica(texto)
    nome, chave = cfg
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    prompt = (
        "Do texto de um site de empresa no Brasil, extraia só agregados em JSON com chaves "
        "opcionais: cozinha, cardapio, preco, produtos, insumos, horario. Sem nomes de pessoa. "
        f"Texto: {texto}"
    )
    if stats is not None:
        stats["provedor"] = nome
        stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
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
        if stats is not None:
            stats["respostas_ok"] = stats.get("respostas_ok", 0) + 1
        return _parse_json(bruto)
    except (requests.RequestException, KeyError, IndexError, TypeError) as e:
        if stats is not None:
            stats["erros_ia"] = stats.get("erros_ia", 0) + 1
            stats["ultimo_erro_ia"] = type(e).__name__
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


def enriquecer_sites(
    df: pd.DataFrame,
    htmls: dict[str, str],
    limite: int = 20,
    *,
    sessao: requests.Session | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """df com cnpj (+ site opcional); htmls mapeia cnpj → html. Sem HTML, tenta baixar `site`.

    Devolve (dataframe, estatísticas sem segredos): chamadas_ia, provedor, sem_html, etc.
    """
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    stats: dict[str, Any] = {
        "provedor": (provedor() or (None, None))[0],
        "chamadas_ia": 0,
        "respostas_ok": 0,
        "erros_ia": 0,
        "heuristica": 0,
        "sem_html": 0,
        "html_baixado": 0,
        "com_extra": 0,
        "vistos": 0,
    }
    linhas = []
    for i, row in enumerate(df.itertuples(index=False)):
        if i >= limite:
            break
        stats["vistos"] += 1
        cnpj = re.sub(r"\D", "", str(row.cnpj)).zfill(14)
        html = htmls.get(cnpj) or htmls.get(str(row.cnpj))
        if not html:
            site = getattr(row, "site", None) or None
            if site:
                try:
                    r = s.get(str(site), timeout=12)
                    if r.ok and "html" in r.headers.get("content-type", "").lower():
                        html = r.text[:500_000]
                        htmls[cnpj] = html
                        stats["html_baixado"] += 1
                except requests.RequestException:
                    stats["erros_ia"] = stats.get("erros_http_html", 0)  # keep shape
                    stats["erros_http_html"] = stats.get("erros_http_html", 0) + 1
        if not html:
            stats["sem_html"] += 1
            continue
        extra = extrair_do_html(html, sessao=s, stats=stats)
        if not extra:
            continue
        stats["com_extra"] += 1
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
    return normalizar(pd.DataFrame(linhas)), stats
