"""Frente C: extração com IA (Gemini / Groq). Sem chave, fica desligada."""

from __future__ import annotations

import json
import os
import re
from typing import Any

import pandas as pd
import requests

from geomarket import cnpj as _limpo

from . import estado
from .esquema import normalizar
from .ia import IA, ORDEM, primeiro_objeto_json, provedores
from .ia import registrar as _log_ia
from .ia import texto_groq as _texto_mensagem_groq  # noqa: F401

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; ia@infotech)"
# Fallbacks só se list_models falhar (nomes mudam; preferir descoberta via API).
GEMINI_MODELOS = [
    os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]


def provedor() -> tuple[str, str] | None:
    p = provedores()
    return p[0] if p else None


_CACHE_MODELOS: dict[str, list[str]] = {}


def _versao(nome: str) -> float:
    m = re.search(r"(\d+(?:\.\d+)?)", nome)
    return float(m.group(1)) if m else 0.0


def modelos_gemini(chave: str = "") -> list[str]:
    """Descobre modelos Gemini disponíveis para a chave (nomes mudam/aposentam)."""
    if "gemini" in _CACHE_MODELOS:
        return _CACHE_MODELOS["gemini"]
    fixo = os.environ.get("GEMINI_MODEL", "").strip()
    achados: list[str] = []
    chave = chave or os.environ.get(ORDEM[0][1], "").strip()
    try:
        r = requests.get(
            "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
            headers={"x-goog-api-key": chave},
            timeout=(5, 15),
        )
        _log_ia("gemini", "list_models", r.status_code, "" if r.ok else r.text)
        if r.ok:
            for m in r.json().get("models", []):
                nome = str(m.get("name", "")).removeprefix("models/")
                metodos = m.get("supportedGenerationMethods") or []
                if "generateContent" not in metodos or "flash" not in nome:
                    continue
                if re.search(r"image|tts|audio|live|embedding|thinking|exp", nome):
                    continue
                achados.append(nome)
    except (requests.RequestException, ValueError) as e:
        _log_ia("gemini", "list_models", None, f"{type(e).__name__}: {e}")
    achados.sort(key=lambda n: ("preview" in n, "lite" in n, -_versao(n), "latest" not in n))
    out = list(dict.fromkeys(([fixo] if fixo else []) + achados[:4] + GEMINI_MODELOS))
    _CACHE_MODELOS["gemini"] = out
    return out


GROQ_PREFERIDOS = [
    "llama-3.3-70b-versatile",
    "openai/gpt-oss-20b",
    "openai/gpt-oss-120b",
    "llama-3.1-8b-instant",
]


def modelo_groq(chave: str = "") -> str:
    if "groq" in _CACHE_MODELOS:
        return _CACHE_MODELOS["groq"][0]
    fixo = os.environ.get("GROQ_MODEL", "").strip()
    ids: list[str] = []
    try:
        r = requests.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {chave or os.environ.get(ORDEM[1][1], '').strip()}"},
            timeout=(5, 15),
        )
        _log_ia("groq", "list_models", r.status_code, "" if r.ok else r.text)
        if r.ok:
            ids = [str(m.get("id", "")) for m in r.json().get("data", []) if m.get("active", True)]
    except (requests.RequestException, ValueError) as e:
        _log_ia("groq", "list_models", None, f"{type(e).__name__}: {e}")
    escolhido = fixo or next((m for m in GROQ_PREFERIDOS if m in ids), None) or next(
        (
            m
            for m in ids
            if re.search(r"llama|gpt-oss|qwen|gemma", m) and not re.search(r"guard|whisper|tts|prompt|compound", m)
        ),
        GROQ_PREFERIDOS[0],
    )
    _CACHE_MODELOS["groq"] = [escolhido]
    return escolhido


def _achatar_extra(d: dict[str, Any]) -> dict[str, Any]:
    """Mantém só agregados escalares (e listas simples → string)."""
    # Desembrulha wrappers comuns
    for wrap in ("data", "result", "resultado", "extra", "output", "response"):
        if set(d.keys()) <= {wrap} and isinstance(d.get(wrap), dict):
            d = d[wrap]
            break
    out: dict[str, Any] = {}
    for k, v in d.items():
        if v is None or v == "" or v == []:
            continue
        if isinstance(v, bool):
            out[k] = v
        elif isinstance(v, (int, float)) and not isinstance(v, bool):
            out[k] = v
        elif isinstance(v, str) and v.strip():
            out[k] = v.strip()[:500]
        elif isinstance(v, list) and v:
            if all(isinstance(x, (str, int, float, bool)) for x in v[:12]):
                out[k] = ", ".join(str(x) for x in v[:12])
            else:
                out[k] = json.dumps(v[:8], ensure_ascii=False)[:400]
        elif isinstance(v, dict) and v:
            # um nível: junta chave=valor
            parts = []
            for sk, sv in list(v.items())[:8]:
                if isinstance(sv, (str, int, float, bool)):
                    parts.append(f"{sk}={sv}")
            if parts:
                out[k] = "; ".join(parts)[:400]
    return out


def _parse_json(bruto: Any) -> dict[str, Any]:
    """Parse robusto: markdown, texto ao redor, reasoning, listas/bools."""
    if isinstance(bruto, dict):
        return _achatar_extra(bruto)
    if bruto is None:
        return {}
    if not isinstance(bruto, str):
        bruto = str(bruto)
    obj = primeiro_objeto_json(bruto)
    if isinstance(obj, dict):
        return _achatar_extra(obj)
    if isinstance(obj, list) and obj and isinstance(obj[0], dict):
        return _achatar_extra(obj[0])
    return {}


def html_para_texto(html: str, limite: int = 6000) -> str:
    """Texto visível + title/meta description, sem CSS/JS/SVG (o modelo recebia só CSS)."""
    import html as _h

    h = html or ""
    metas: list[str] = []
    m = re.search(r"<title[^>]*>([\s\S]*?)</title>", h, flags=re.I)
    if m:
        metas.append(m.group(1))
    for mm in re.finditer(r"<meta[^>]+>", h, flags=re.I):
        tag = mm.group(0)
        if re.search(r"(name|property)=[\"'](description|og:description|og:title|keywords)[\"']", tag, flags=re.I):
            c = re.search(r"content=[\"']([^\"']*)[\"']", tag, flags=re.I)
            if c:
                metas.append(c.group(1))
    corpo = re.sub(r"<!--[\s\S]*?-->", " ", h)
    corpo = re.sub(r"<head[\s\S]*?</head>", " ", corpo, flags=re.I)
    corpo = re.sub(r"<(script|style|noscript|svg|template|iframe)[\s\S]*?</\1\s*>", " ", corpo, flags=re.I)
    corpo = re.sub(r"<(br|p|div|li|h[1-6]|tr|section|article)[^>]*>", "\n", corpo, flags=re.I)
    corpo = re.sub(r"<[^>]+>", " ", corpo)
    texto = _h.unescape(" | ".join(metas) + "\n" + corpo)
    texto = re.sub(r"[{};]\s*[\w-]+\s*:\s*[^;{}]{0,80};", " ", texto)  # restos de CSS inline
    linhas = [re.sub(r"\s+", " ", l).strip() for l in texto.split("\n")]
    linhas = [l for l in linhas if len(l) > 2]
    return "\n".join(dict.fromkeys(linhas))[:limite]


def nova_ia(sessao: Any = None, partes: int = 1, **k: Any) -> IA:
    """IA com os modelos descobertos em cada provedor. `partes`: UFs que dividem o orçamento neste processo."""
    return IA(
        {
            "gemini": lambda chave: modelos_gemini(chave),
            "groq": lambda chave: list(dict.fromkeys([modelo_groq(chave), *GROQ_PREFERIDOS])),
        },
        sessao=sessao,
        partes=partes,
        **k,
    )


def extrair_do_html(
    html: str,
    *,
    sessao: Any = None,
    stats: dict[str, Any] | None = None,
    ia: IA | None = None,
) -> dict[str, Any]:
    """Pede cozinha/cardápio/preço em JSON. Sem resposta de nenhum provedor, usa a heurística."""
    st = stats if stats is not None else {}
    st["ia_estado"], st["ia_motivo"] = "", ""
    texto = html_para_texto(html)
    if len(texto) < 40:
        st["sem_texto"] = st.get("sem_texto", 0) + 1
        return {}
    r = (ia or nova_ia(sessao)).pedir_json(
        "Do texto de um site de empresa no Brasil, extraia só agregados em JSON com chaves "
        "opcionais: cozinha, cardapio, preco, produtos, insumos, horario. Sem nomes de pessoa. "
        "Responda apenas o objeto JSON. "
        f"Texto: {texto}",
        st,
    )
    st["ia_estado"], st["ia_motivo"] = r.estado, r.motivo
    if r.estado != "ok":
        st["heuristica"] = st.get("heuristica", 0) + 1
        return _heuristica(texto)
    dados = {k: v for k, v in _achatar_extra(r.dados).items() if v not in (None, "", "null")}
    if not dados:
        st["sem_info"] = st.get("sem_info", 0) + 1
    return dados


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


def enriquecer_sites(
    df: pd.DataFrame,
    htmls: dict[str, str],
    limite: int = 20,
    *,
    sessao: requests.Session | None = None,
    marcas: list[dict] | None = None,
    ia: IA | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """df com cnpj (+ site opcional); htmls (de B) mapeia cnpj → html. Sem HTML, baixa `site`."""
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    ia = ia or nova_ia(s)
    stats: dict[str, Any] = {
        "provedor": (provedor() or (None, None))[0],
        "chamadas_ia": 0,
        "respostas_ok": 0,
        "erros_ia": 0,
        "heuristica": 0,
        "sem_html": 0,
        "html_baixado": 0,
        "html_reusado": 0,
        "com_extra": 0,
        "vistos": 0,
    }
    rows = list(df.itertuples(index=False))

    def _cnpj(row: Any) -> str:
        return _limpo.limpar(row.cnpj)

    rows.sort(
        key=lambda r: (
            0 if _cnpj(r) in htmls else 1,
            0 if getattr(r, "site", None) else 1,
        )
    )
    linhas = []
    for i, row in enumerate(rows):
        if i >= limite:
            break
        stats["vistos"] += 1
        cnpj = _cnpj(row)
        html = htmls.get(cnpj) or htmls.get(str(getattr(row, "cnpj", "")))
        if html:
            stats["html_reusado"] += 1
        if not html:
            site = getattr(row, "site", None) or None
            if site and str(site).startswith("http"):
                try:
                    r = s.get(str(site), timeout=12)
                    ctype = r.headers.get("content-type", "").lower()
                    if r.ok and (
                        "html" in ctype
                        or str(site).endswith((".html", "/"))
                        or "<html" in r.text[:200].lower()
                    ):
                        html = r.text[:500_000]
                        htmls[cnpj] = html
                        stats["html_baixado"] += 1
                except requests.RequestException:
                    stats["erros_http_html"] = stats.get("erros_http_html", 0) + 1
        if not html:
            stats["sem_html"] += 1
            if marcas is not None:
                marcas.append(estado.marca(cnpj, "C", "nao_achou", "sem página para ler"))
            continue
        extra = extrair_do_html(html, sessao=s, stats=stats, ia=ia)
        if marcas is not None:
            # Pulada: ninguém respondeu porque nem foi chamado, então volta já. Falhou: volta em 3 dias.
            sem_ia = {"pulada": "pendente", "falhou": "erro"}.get(stats["ia_estado"])
            marcas.append(estado.marca(cnpj, "C", sem_ia or ("achou" if extra else "nao_achou"), f"ia_pendente: {stats['ia_motivo']}"[:180] if sem_ia else "",
                                       "" if sem_ia else str(stats.get("provedor_usado") or "")))  # fmt: skip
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
