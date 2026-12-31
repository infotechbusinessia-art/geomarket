"""Frente B: achar o site pelo domínio do e-mail e ler schema.org / sinais públicos."""

from __future__ import annotations

import json
import re
import time
from urllib.parse import urlparse

import pandas as pd
import requests

from geomarket import cnpj as _limpo

from . import estado
from .esquema import normalizar

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; sites@infotech)"
GRATUITOS = {
    "gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "yahoo.com", "yahoo.com.br",
    "uol.com.br", "bol.com.br", "ig.com.br", "terra.com.br", "icloud.com", "me.com", "proton.me", "protonmail.com",
}


def dominio_do_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    dom = email.rsplit("@", 1)[-1].lower().strip()
    if not dom or dom in GRATUITOS or dom.endswith(".gov.br"):
        return None
    return dom


def candidatos_site(dominio: str) -> list[str]:
    return [f"https://www.{dominio}", f"https://{dominio}", f"http://www.{dominio}", f"http://{dominio}"]


def site_no_ar(urls: list[str], sessao: requests.Session | None = None, timeout: float = 8) -> str | None:
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    for url in urls:
        try:
            r = s.head(url, timeout=timeout, allow_redirects=True)
            if r.status_code >= 400:
                r = s.get(url, timeout=timeout, allow_redirects=True, stream=True)
            if 200 <= r.status_code < 400:
                return str(r.url)
        except requests.RequestException:
            continue
    return None


def ler_schema(html: str) -> dict:
    """Extrai campos úteis de JSON-LD (horário, preço, redes, cardápio) sem PII de pessoa."""
    out: dict = {}
    for bloco in re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html, flags=re.I | re.S):
        try:
            dados = json.loads(bloco.strip())
        except json.JSONDecodeError:
            continue
        itens = dados if isinstance(dados, list) else [dados]
        for item in itens:
            if not isinstance(item, dict):
                continue
            if item.get("openingHours") or item.get("openingHoursSpecification"):
                out["horario"] = str(item.get("openingHours") or "spec")[:200]
            if item.get("priceRange"):
                out["preco"] = str(item["priceRange"])[:40]
            if item.get("servesCuisine"):
                c = item["servesCuisine"]
                out["cozinha"] = ", ".join(c) if isinstance(c, list) else str(c)
            if item.get("hasMenu") or item.get("menu"):
                out["cardapio"] = str(item.get("hasMenu") or item.get("menu"))[:300]
            same = item.get("sameAs")
            if isinstance(same, list):
                for u in same:
                    if "instagram.com" in u:
                        out["instagram"] = u
                    if "facebook.com" in u:
                        out["facebook"] = u
            if "WordPress" in html or "wp-content" in html:
                out["tecnologia"] = "WordPress"
    if "whatsapp" not in out:
        m = re.search(r"wa\.me/(\d+)|whatsapp\.com/send\?phone=(\d+)", html, re.I)
        if m:
            out["whatsapp"] = next(g for g in m.groups() if g)
    return out


def enriquecer_por_email(
    empresas: pd.DataFrame,
    *,
    limite: int = 50,
    pausa: float = 0.8,
    sessao: requests.Session | None = None,
    htmls: dict[str, str] | None = None,
    marcas: list[dict] | None = None,
) -> pd.DataFrame:
    """empresas: colunas cnpj, email (e opcionalmente site já conhecido).

    Se `htmls` for passado, guarda o HTML baixado (cnpj → texto) para a frente C reusar.
    `marcas` recebe a situação de cada empresa vista, inclusive das que não têm site.
    """
    anotar = (lambda *a, **k: marcas.append(estado.marca(*a, **k))) if marcas is not None else (lambda *a, **k: None)
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    linhas = []
    feitos = 0
    for row in empresas.itertuples(index=False):
        if feitos >= limite:
            break
        cnpj = _limpo.limpar(row.cnpj)
        if not cnpj:
            continue
        site = getattr(row, "site", None) or None
        if not site:
            dom = dominio_do_email(getattr(row, "email", None))
            if not dom:
                continue
            site = site_no_ar(candidatos_site(dom), s)
            if not site:
                anotar(cnpj, "B", "nao_achou", "domínio sem site no ar")
                continue
        extra: dict = {}
        redes = cardapio = False
        try:
            r = s.get(site, timeout=12)
            if r.ok and "text/html" in r.headers.get("content-type", ""):
                html = r.text[:500_000]
                if htmls is not None:
                    htmls[cnpj] = html
                extra = ler_schema(html)
                redes = bool(extra.get("instagram") or extra.get("facebook"))
                cardapio = bool(extra.get("cardapio"))
        except requests.RequestException:
            pass
        linhas.append(
            {
                "cnpj": cnpj,
                "site": site,
                "sancao": False,
                "divida": False,
                "nota_faixa": 0,
                "redes": redes,
                "cardapio": cardapio,
                "extra": json.dumps(extra, ensure_ascii=False) if extra else None,
            }
        )
        anotar(cnpj, "B", "achou", "", "site")
        feitos += 1
        time.sleep(pausa)
    return normalizar(pd.DataFrame(linhas))


def host_ok(url: str) -> bool:
    try:
        h = urlparse(url).hostname or ""
    except ValueError:
        return False
    return bool(h) and "." in h and h not in GRATUITOS
