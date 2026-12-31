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
# AI Studio (plano grátis): 2.0-flash perdeu cota free; 2.5-flash ainda tem.
GEMINI_MODELOS = [
    os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]


def provedores() -> list[tuple[str, str]]:
    """Lista provedores configurados, na ordem de preferência (Gemini → Groq)."""
    out: list[tuple[str, str]] = []
    for nome, var in (("gemini", "GEMINI_API_KEY"), ("groq", "GROQ_API_KEY")):
        chave = os.environ.get(var, "").strip()
        if chave:
            out.append((nome, chave))
    return out


def provedor() -> tuple[str, str] | None:
    p = provedores()
    return p[0] if p else None


def _redagir(texto: str, chave: str) -> str:
    if not texto:
        return ""
    t = texto
    if chave:
        t = t.replace(chave, "[REDACTED]")
    t = re.sub(r"key=[0-9A-Za-z_\-]{8,}", "key=[REDACTED]", t)
    t = re.sub(r"AIza[0-9A-Za-z_\-]{20,}", "[REDACTED]", t)
    return t[:300]


def _chamar_gemini(s: requests.Session, chave: str, prompt: str, stats: dict[str, Any] | None) -> str:
    ultimo = "sem tentativa"
    for modelo in GEMINI_MODELOS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{modelo}:generateContent"
        try:
            r = s.post(
                url,
                params={"key": chave},
                headers={"Content-Type": "application/json", "X-goog-api-key": chave},
                json={"contents": [{"parts": [{"text": prompt}]}]},
                timeout=45,
            )
            corpo = r.text
            if stats is not None:
                stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
                stats["gemini_http"] = r.status_code
                stats["gemini_modelo"] = modelo
            if r.status_code >= 400:
                msg = _redagir(corpo, chave)
                ultimo = f"HTTP {r.status_code} modelo={modelo}: {msg}"
                if stats is not None:
                    stats["ultimo_erro_ia"] = ultimo
                    stats["erros_ia"] = stats.get("erros_ia", 0) + 1
                # 404 modelo / 429 cota → tenta o próximo modelo
                if r.status_code in (404, 429) or "not found" in corpo.lower():
                    continue
                raise requests.HTTPError(ultimo, response=r)
            bruto = r.json()["candidates"][0]["content"]["parts"][0]["text"]
            if stats is not None:
                stats["provedor_usado"] = f"gemini:{modelo}"
            return bruto
        except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as e:
            ultimo = _redagir(f"{type(e).__name__}: {e}", chave)
            if stats is not None:
                stats["ultimo_erro_ia"] = ultimo
                stats["erros_ia"] = stats.get("erros_ia", 0) + 1
            continue
    raise RuntimeError(ultimo)


def _chamar_groq(s: requests.Session, chave: str, prompt: str, stats: dict[str, Any] | None) -> str:
    r = s.post(
        "https://api.groq.com/openai/v1/chat/completions",
        headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
        json={"model": "llama-3.1-8b-instant", "messages": [{"role": "user", "content": prompt}], "temperature": 0},
        timeout=45,
    )
    if stats is not None:
        stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
        stats["groq_http"] = r.status_code
    if r.status_code >= 400:
        msg = _redagir(r.text, chave)
        if stats is not None:
            stats["ultimo_erro_ia"] = f"groq HTTP {r.status_code}: {msg}"
            stats["erros_ia"] = stats.get("erros_ia", 0) + 1
        r.raise_for_status()
    if stats is not None:
        stats["provedor_usado"] = "groq:llama-3.1-8b-instant"
    return r.json()["choices"][0]["message"]["content"]


def extrair_do_html(
    html: str,
    *,
    sessao: requests.Session | None = None,
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Pede cozinha/cardápio/preço em JSON. Gemini → se falhar, Groq → heurística."""
    texto = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    texto = re.sub(r"<[^>]+>", " ", texto)
    texto = re.sub(r"\s+", " ", texto).strip()[:3500]
    lista = provedores()
    if not lista:
        if stats is not None:
            stats["heuristica"] = stats.get("heuristica", 0) + 1
        return _heuristica(texto)
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    prompt = (
        "Do texto de um site de empresa no Brasil, extraia só agregados em JSON com chaves "
        "opcionais: cozinha, cardapio, preco, produtos, insumos, horario. Sem nomes de pessoa. "
        f"Texto: {texto}"
    )
    if stats is not None:
        stats["provedor"] = lista[0][0]
    erros: list[str] = []
    for nome, chave in lista:
        try:
            if nome == "gemini":
                bruto = _chamar_gemini(s, chave, prompt, stats)
            else:
                bruto = _chamar_groq(s, chave, prompt, stats)
            if stats is not None:
                stats["respostas_ok"] = stats.get("respostas_ok", 0) + 1
            parsed = _parse_json(bruto)
            if parsed:
                return parsed
            # resposta OK mas sem JSON útil — tenta próximo provedor
            erros.append(f"{nome}: JSON vazio")
        except Exception as e:
            erros.append(_redagir(f"{nome}: {e}", chave))
            continue
    if stats is not None and erros:
        stats["ultimo_erro_ia"] = " | ".join(erros)[:400]
        stats["heuristica"] = stats.get("heuristica", 0) + 1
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
    """df com cnpj (+ site opcional); htmls mapeia cnpj → html. Sem HTML, tenta baixar `site`."""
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
