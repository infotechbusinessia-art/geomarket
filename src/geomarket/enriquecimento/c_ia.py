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

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; ia@infotech)"
# Fallbacks só se list_models falhar (nomes mudam; preferir descoberta via API).
GEMINI_MODELOS = [
    os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]
GROQ_MODELO = "llama-3.1-8b-instant"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GEMINI_TIMEOUT = float(os.environ.get("C_GEMINI_TIMEOUT", "90") or "90")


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


def _redagir(texto: str, chave: str = "") -> str:
    if not texto:
        return ""
    t = texto
    if chave:
        t = t.replace(chave, "[REDACTED]")
    t = re.sub(r"key=[0-9A-Za-z_\-]{8,}", "key=[REDACTED]", t)
    t = re.sub(r"AIza[0-9A-Za-z_\-]{20,}", "[REDACTED]", t)
    t = re.sub(r"Bearer\s+[0-9A-Za-z_\-\.]+", "Bearer [REDACTED]", t, flags=re.I)
    # Evita vazar e-mail/telefone acidental no trecho de log.
    t = re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "[email]", t)
    t = re.sub(r"\b(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?\d{4,5}[-\s]?\d{4}\b", "[tel]", t)
    return t[:180].replace("\n", " ")


def _log_ia(ia: str, modelo: str, http_status: int | None, erro: str = "") -> None:
    """Uma linha por chamada — sem chave."""
    print(
        json.dumps(
            {"ia": ia, "modelo": modelo, "http_status": http_status, "erro": _redagir(erro)[:120]},
            ensure_ascii=False,
        ),
        flush=True,
    )


def _log_nao_parseada(ia: str, modelo: str, bruto: str) -> None:
    trecho = _redagir((bruto or "").replace("\n", " "))[:150]
    print(
        json.dumps({"ia": ia, "modelo": modelo, "parse": "falhou", "trecho": trecho}, ensure_ascii=False),
        flush=True,
    )


def _chave_gemini() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip()


def _chave_groq() -> str:
    return os.environ.get("GROQ_API_KEY", "").strip()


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
    chave = chave or _chave_gemini()
    try:
        r = requests.get(
            "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
            headers={"x-goog-api-key": chave},
            timeout=20,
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
            headers={"Authorization": f"Bearer {chave or _chave_groq()}"},
            timeout=20,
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


def primeiro_objeto_json(texto: str) -> Any | None:
    """Extrai o primeiro valor JSON balanceado (objeto/array), ignorando markdown/texto ao redor."""
    if not texto:
        return None
    s = texto.strip()
    # Remove cercas ```json ... ```
    s = re.sub(r"^```(?:json|JSON)?\s*", "", s)
    s = re.sub(r"\s*```$", "", s)
    s = s.strip()
    # Atalho: JSON puro
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        pass
    # Procura primeiro { ou [
    for i, ch in enumerate(s):
        if ch not in "{[":
            continue
        abre, fecha = ("{", "}") if ch == "{" else ("[", "]")
        nivel = 0
        em_str = False
        esc = False
        for j in range(i, len(s)):
            c = s[j]
            if em_str:
                if esc:
                    esc = False
                elif c == "\\":
                    esc = True
                elif c == '"':
                    em_str = False
                continue
            if c == '"':
                em_str = True
                continue
            if c == abre:
                nivel += 1
            elif c == fecha:
                nivel -= 1
                if nivel == 0:
                    trecho = s[i : j + 1]
                    try:
                        return json.loads(trecho)
                    except json.JSONDecodeError:
                        break
        # tentou a partir deste {/[ — segue procurando
    return None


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


def _texto_mensagem_groq(msg: dict[str, Any]) -> str:
    """Groq/gpt-oss: content, reasoning, ou partes."""
    if not isinstance(msg, dict):
        return str(msg or "")
    partes: list[str] = []
    content = msg.get("content")
    if isinstance(content, str) and content.strip():
        partes.append(content)
    elif isinstance(content, list):
        for p in content:
            if isinstance(p, dict) and p.get("text"):
                partes.append(str(p["text"]))
            elif isinstance(p, str):
                partes.append(p)
    for chave in ("reasoning", "reasoning_content", "refusal"):
        v = msg.get(chave)
        if isinstance(v, str) and v.strip() and ("{" in v):
            partes.append(v)
    return "\n".join(partes)


def _chamar_gemini(s: requests.Session, chave: str, prompt: str, stats: dict[str, Any] | None) -> str:
    """Tenta modelos Gemini; JSON via responseMimeType; timeout 90s; sem tools."""
    ultimo = "sem tentativa"
    modelos = modelos_gemini(chave)
    for modelo in modelos:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{modelo}:generateContent"
        http_status: int | None = None
        try:
            r = s.post(
                url,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": chave,
                },
                json={
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {
                        "temperature": 0,
                        "responseMimeType": "application/json",
                    },
                },
                timeout=GEMINI_TIMEOUT,
            )
            http_status = r.status_code
            corpo = r.text
            if stats is not None:
                stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
                stats["gemini_http"] = r.status_code
                stats["gemini_modelo"] = modelo
            if r.status_code >= 400:
                # Alguns modelos rejeitam responseMimeType — tenta sem ele uma vez.
                if r.status_code in (400, 404) and "mime" in corpo.lower():
                    r = s.post(
                        url,
                        headers={"Content-Type": "application/json", "x-goog-api-key": chave},
                        json={
                            "contents": [{"parts": [{"text": prompt + "\nResponda só JSON."}]}],
                            "generationConfig": {"temperature": 0},
                        },
                        timeout=GEMINI_TIMEOUT,
                    )
                    http_status = r.status_code
                    corpo = r.text
                    if stats is not None:
                        stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
                        stats["gemini_http"] = r.status_code
                if r.status_code >= 400:
                    msg = _redagir(corpo, chave)
                    ultimo = f"HTTP {r.status_code} modelo={modelo}: {msg}"
                    _log_ia("gemini", modelo, http_status, msg)
                    if stats is not None:
                        stats["ultimo_erro_ia"] = ultimo
                        stats["erros_ia"] = stats.get("erros_ia", 0) + 1
                    continue
            data = r.json()
            partes = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            bruto = " ".join(str(p.get("text", "")) for p in partes if isinstance(p, dict))
            if not bruto.strip():
                ultimo = "resposta vazia"
                _log_ia("gemini", modelo, http_status, ultimo)
                continue
            _log_ia("gemini", modelo, http_status, "")
            if stats is not None:
                stats["provedor_usado"] = f"gemini:{modelo}"
            return bruto
        except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as e:
            ultimo = _redagir(f"{type(e).__name__}: {e}", chave)
            _log_ia("gemini", modelo, http_status, ultimo)
            if stats is not None:
                stats["ultimo_erro_ia"] = ultimo
                stats["erros_ia"] = stats.get("erros_ia", 0) + 1
                if http_status is None:
                    stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
            continue
    raise RuntimeError(ultimo)


def _chamar_groq(s: requests.Session, chave: str, prompt: str, stats: dict[str, Any] | None) -> str:
    modelo = modelo_groq(chave)
    http_status: int | None = None
    corpo_base = {
        "model": modelo,
        "messages": [
            {
                "role": "system",
                "content": "Responda apenas um objeto JSON válido, sem markdown.",
            },
            {"role": "user", "content": prompt},
        ],
        "temperature": 0,
    }

    def _post(com_json_object: bool) -> requests.Response:
        payload = dict(corpo_base)
        if com_json_object:
            payload["response_format"] = {"type": "json_object"}
        return s.post(
            GROQ_URL,
            headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
            json=payload,
            timeout=60,
        )

    try:
        r = _post(True)
        http_status = r.status_code
        # Alguns modelos (gpt-oss) podem rejeitar response_format — tenta sem.
        if r.status_code >= 400 and "response_format" in r.text.lower():
            r = _post(False)
            http_status = r.status_code
        if stats is not None:
            stats["chamadas_ia"] = stats.get("chamadas_ia", 0) + 1
            stats["groq_http"] = r.status_code
        if r.status_code >= 400:
            msg = _redagir(r.text, chave)
            _log_ia("groq", modelo, http_status, msg)
            if stats is not None:
                stats["ultimo_erro_ia"] = f"groq HTTP {r.status_code}: {msg}"
                stats["erros_ia"] = stats.get("erros_ia", 0) + 1
            r.raise_for_status()
        msg = r.json()["choices"][0]["message"]
        bruto = _texto_mensagem_groq(msg if isinstance(msg, dict) else {"content": msg})
        _log_ia("groq", modelo, http_status, "")
        if stats is not None:
            stats["provedor_usado"] = f"groq:{modelo}"
        return bruto
    except Exception as e:
        msg = _redagir(f"{type(e).__name__}: {e}", chave)
        _log_ia("groq", modelo, http_status, msg)
        if stats is not None:
            stats["ultimo_erro_ia"] = msg
            stats["erros_ia"] = stats.get("erros_ia", 0) + 1
        raise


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


def extrair_do_html(
    html: str,
    *,
    sessao: requests.Session | None = None,
    stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Pede cozinha/cardápio/preço em JSON. Gemini → se falhar, Groq → heurística."""
    texto = html_para_texto(html)
    if len(texto) < 40:
        if stats is not None:
            stats["sem_texto"] = stats.get("sem_texto", 0) + 1
        return {}
    gem = _chave_gemini()
    groq = _chave_groq()
    if not gem and not groq:
        if stats is not None:
            stats["heuristica"] = stats.get("heuristica", 0) + 1
        return _heuristica(texto)
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    prompt = (
        "Do texto de um site de empresa no Brasil, extraia só agregados em JSON com chaves "
        "opcionais: cozinha, cardapio, preco, produtos, insumos, horario. Sem nomes de pessoa. "
        "Responda apenas o objeto JSON. "
        f"Texto: {texto}"
    )
    if stats is not None:
        stats["provedor"] = "gemini" if gem else "groq"
    erros: list[str] = []

    if gem:
        try:
            bruto = _chamar_gemini(s, gem, prompt, stats)
            parsed = _parse_json(bruto)
            if parsed or isinstance(primeiro_objeto_json(str(bruto)), dict):
                if stats is not None:
                    stats["respostas_ok"] = stats.get("respostas_ok", 0) + 1
                    if not any(v not in (None, "", "null") for v in parsed.values()):
                        stats["sem_info"] = stats.get("sem_info", 0) + 1
                return {k: v for k, v in parsed.items() if v not in (None, "", "null")}
            modelo = (stats or {}).get("gemini_modelo") or "gemini"
            _log_nao_parseada("gemini", str(modelo), bruto)
            erros.append("gemini: JSON não parseado")
        except Exception as e:
            erros.append(_redagir(f"gemini: {e}", gem))

    if groq:
        try:
            bruto = _chamar_groq(s, groq, prompt, stats)
            parsed = _parse_json(bruto)
            if parsed or str(bruto).lstrip().startswith("{}"):
                if stats is not None:
                    stats["respostas_ok"] = stats.get("respostas_ok", 0) + 1
                    if not any(v not in (None, "", "null") for v in parsed.values()):
                        stats["sem_info"] = stats.get("sem_info", 0) + 1
                return {k: v for k, v in parsed.items() if v not in (None, "", "null")}
            modelo = (stats or {}).get("provedor_usado", "groq").split(":")[-1]
            _log_nao_parseada("groq", modelo, bruto)
            erros.append("groq: JSON não parseado")
        except Exception as e:
            erros.append(_redagir(f"groq: {e}", groq))
    elif gem and erros:
        _log_ia("groq", GROQ_MODELO, None, "GROQ_API_KEY ausente — fallback não rodou")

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


def enriquecer_sites(
    df: pd.DataFrame,
    htmls: dict[str, str],
    limite: int = 20,
    *,
    sessao: requests.Session | None = None,
    marcas: list[dict] | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """df com cnpj (+ site opcional); htmls (de B) mapeia cnpj → html. Sem HTML, baixa `site`."""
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
        falhas = stats["heuristica"]
        extra = extrair_do_html(html, sessao=s, stats=stats)
        if marcas is not None:
            sem_ia = stats["heuristica"] > falhas
            marcas.append(estado.marca(cnpj, "C", "pendente" if sem_ia else "achou" if extra else "nao_achou",
                                       "IA indisponível" if sem_ia else "", "" if sem_ia else str(stats.get("provedor_usado") or "")))  # fmt: skip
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
