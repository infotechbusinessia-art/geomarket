"""Frente D, leitura de páginas: o robô busca páginas públicas em volume baixo e a IA de texto (Gemini, depois Groq)
lê o texto e devolve nota, avaliações, data da última avaliação, aberto/fechado, site, Instagram e delivery em JSON.

Sem Google Search grounding (sem cota grátis). Só texto de página vai para a IA, sem dado pessoal, e nunca de
Empresário individual (2135). Common Crawl segue as regras do plano B (intervalo, sem repetição, sem WARC guardado).
"""

from __future__ import annotations

import html as _html
import json
import re
import time
from typing import Any
from urllib.parse import quote_plus, urlparse

from . import b_sites, privacidade_cc
from .rede import Recusa

MAX_TEXTO = 6000
PAUSA_BUSCA_S = 3.0
BUSCA_URL = "https://html.duckduckgo.com/html/?q="
_ULTIMA_BUSCA = [0.0]
_BUSCA_PARADA = [False]

_CPF = re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_FONE = re.compile(r"(?:\+?55[\s.-]*)?\(?\b\d{2}\)?[\s.-]*9?\d{4}[\s.-]?\d{4}\b")


def texto_limpo(bruto: str) -> str:
    """Texto visível da página, sem script, estilo, CPF, e-mail ou telefone."""
    t = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", bruto or "")
    t = re.sub(r"(?s)<[^>]+>", " ", t)
    t = _html.unescape(t)
    t = _CPF.sub(" ", t)
    t = _EMAIL.sub(" ", t)
    t = _FONE.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


def _dominio(url: str) -> str:
    try:
        d = (urlparse(url).hostname or "").lower()
    except ValueError:
        return ""
    return d[4:] if d.startswith("www.") else d


def paginas_da_empresa(row: Any, rede: Any, plano_b: Any, stats: dict[str, Any]) -> list[tuple[str, str]]:
    """(origem, texto) do site da empresa: o site atual, ou o arquivado no Common Crawl se o atual falhar."""
    if privacidade_cc.pessoa_natural(row):
        return []
    site = getattr(row, "site", None)
    site = site if isinstance(site, str) and site.startswith("http") else None
    dom = _dominio(site) if site else b_sites.dominio_do_email(getattr(row, "email", None))
    if not dom or getattr(row, "email_contador", False) is True and not site:
        return []
    paginas: list[tuple[str, str]] = []
    vivo = None
    try:
        p = rede.abrir(site or f"https://{dom}", dom, pode_mudar=True)
        vivo = p.texto if p is not None else None
    except Recusa:
        vivo = None
    except Exception:  # noqa: BLE001
        vivo = None
    if vivo:
        stats["paginas_site"] = stats.get("paginas_site", 0) + 1
        paginas.append((site or f"https://{dom}", vivo))
    if (not vivo or len(texto_limpo(vivo)) < 400) and plano_b is not None:
        try:
            cap = plano_b.buscar(dom)
        except Exception:  # noqa: BLE001
            cap = None
        if cap is not None:
            limpo, _ = privacidade_cc.preparar(cap.html, site or f"https://{dom}", row)
            stats["paginas_cc"] = stats.get("paginas_cc", 0) + 1
            paginas.append((f"commoncrawl:{dom}", limpo))
    return paginas


def busca_publica(nome: str, cidade: str, rede: Any, stats: dict[str, Any]) -> tuple[str, str] | None:
    """Página pública de resultados, em ritmo baixo. Para de vez na execução se houver captcha, bloqueio ou login."""
    if _BUSCA_PARADA[0] or not nome:
        return None
    falta = PAUSA_BUSCA_S - (time.monotonic() - _ULTIMA_BUSCA[0])
    if falta > 0:
        time.sleep(falta)
    _ULTIMA_BUSCA[0] = time.monotonic()
    url = BUSCA_URL + quote_plus(f'"{nome}" {cidade} avaliação')
    try:
        p = rede.abrir(url, "html.duckduckgo.com")
        corpo = p.texto if p is not None else ""
    except Exception:  # noqa: BLE001
        _BUSCA_PARADA[0] = True
        stats["busca_publica"] = "indisponível"
        return None
    baixo = corpo[:20000].lower()
    if not corpo or any(x in baixo for x in ("captcha", "anomaly", "challenge", "unusual traffic")):
        _BUSCA_PARADA[0] = True
        stats["busca_publica"] = "bloqueada"
        return None
    stats["paginas_busca"] = stats.get("paginas_busca", 0) + 1
    return ("busca", corpo)


def prompt_leitura(nome: str, cidade: str, paginas: list[tuple[str, str]]) -> str:
    partes = []
    usado = 0
    for origem, bruto in paginas:
        t = texto_limpo(bruto)[: max(0, MAX_TEXTO - usado)]
        if not t:
            continue
        partes.append(f"[Fonte: {origem}]\n{t}")
        usado += len(t)
        if usado >= MAX_TEXTO:
            break
    corpo = "\n\n".join(partes)
    return (
        f"Leia o texto abaixo, de páginas públicas sobre a empresa '{nome}' em '{cidade}', e extraia só o que o texto diz.\n"
        "Responda só um JSON com estas chaves: "
        '{"nota": <nota média de 1.0 a 5.0 ou null>, "avaliacoes": <número de avaliações ou null>, '
        '"ultima_avaliacao": <data AAAA-MM-DD da avaliação ou comentário mais recente, ou null>, '
        '"fechado_permanente": <true só se o texto disser permanentemente fechado, senão false>, '
        '"site": <URL do site da empresa ou null>, "instagram": <URL do Instagram da empresa ou null>, '
        '"delivery": [<URLs de delivery da empresa>]}. '
        "Não invente valores. Não copie texto de avaliações nem nomes de pessoas.\n\n" + corpo
    )


def ler_com_ia(ia: Any, nome: str, cidade: str, paginas: list[tuple[str, str]], stats: dict[str, Any]) -> dict[str, Any] | None:
    if ia is None or not paginas or not ia.disponivel():
        return None
    res = ia.pedir_json(prompt_leitura(nome, cidade, paginas), stats)
    if res.estado != "ok":
        return None
    d = dict(res.dados)
    d["_provedor"] = res.provedor
    return d


def links_validos(d: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    site = d.get("site")
    if isinstance(site, str) and site.startswith("http"):
        out["site_lido"] = site[:240]
    insta = d.get("instagram")
    if isinstance(insta, str) and "instagram.com/" in insta:
        out["instagram"] = insta[:240]
    dl = d.get("delivery")
    if isinstance(dl, list):
        bons = [u[:240] for u in dl if isinstance(u, str) and u.startswith("http")][:5]
        if bons:
            out["delivery"] = bons
    return out


def resumo_json(d: dict[str, Any]) -> str:
    return json.dumps({k: d.get(k) for k in ("nota", "avaliacoes")}, ensure_ascii=False)
