"""Frente B: achar o site pelo domínio do e-mail e ler schema.org / sinais públicos."""

from __future__ import annotations

import json
import re
import time
from typing import Any

import pandas as pd

from geomarket import cnpj as _limpo

from . import cardapio, estado, fontes_externas, pagina, privacidade_cc
from .esquema import normalizar
from .ia import numero
from .rede import Pagina, Recusa, Rede, dominio

ORCAMENTO_S = numero("B_ORCAMENTO_S", 1800)
GRATUITOS = {
    "gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "yahoo.com", "yahoo.com.br",
    "uol.com.br", "bol.com.br", "ig.com.br", "terra.com.br", "icloud.com", "me.com", "proton.me", "protonmail.com",
}


def dominio_do_email(email: str | None) -> str | None:
    if not isinstance(email, str) or "@" not in email:  # vazio vem como NaN (float) do parquet
        return None
    dom = email.rsplit("@", 1)[-1].lower().strip()
    if not dom or dom in GRATUITOS or dom.endswith(".gov.br"):
        return None
    return dom


def candidatos_site(dominio: str) -> list[str]:
    return [f"https://www.{dominio}", f"https://{dominio}", f"http://www.{dominio}", f"http://{dominio}"]


def ler_schema(html: str, url: str = "https://site.invalid/") -> dict:
    """Campos curtos da página: horário, preço, cozinha, redes e links. Nada de pessoa."""
    d, a = pagina.ler(html), cardapio.Achados()
    cardapio.ler_estruturado(d.jsonld, a, url)
    for href, _ in d.links:
        cardapio._link_externo(href, a)
    out = {"horario": a.horario, "preco": a.preco_texto, "cozinha": a.cozinha, **a.redes}
    if a.links_menu or a.plataforma:
        out["cardapio"] = (a.links_menu or [a.plataforma])[0]
    if "wp-content" in html:
        out["tecnologia"] = "WordPress"
    if m := re.search(r"wa\.me/(\d{8,15})|whatsapp\.com/send/?\?phone=(\d{8,15})", html, re.I):
        out["whatsapp"] = m.group(1) or m.group(2)
    return {k: v for k, v in out.items() if v}


def achar_site(dom: str, r: Rede) -> tuple[Pagina | None, str]:
    """Página inicial do domínio do e-mail, ou o motivo de não ter aberto."""
    motivo = ""
    for url in candidatos_site(dom):
        try:
            return r.abrir(url, dom, pode_mudar=True), ""
        except Recusa as e:
            # O motivo mais informativo fica: "não existe" só vale se nenhum endereço respondeu.
            motivo = str(e) if not motivo or motivo == "domínio não existe" else motivo
            if "robots" in motivo or "política" in motivo:
                break
    return None, motivo


def enriquecer_por_email(
    empresas: pd.DataFrame,
    *,
    limite: int = 50,
    rede: Rede | None = None,
    htmls: dict[str, str] | None = None,
    marcas: list[dict] | None = None,
    plano_b: Any = None,
) -> pd.DataFrame:
    """empresas: colunas cnpj, email (e opcionalmente site já conhecido).

    Se `htmls` for passado, guarda o HTML baixado (cnpj → texto) para a frente C reusar.
    `marcas` recebe a situação de cada empresa vista, inclusive das que não têm site.
    `plano_b` (Common Crawl): entra só quando o site do domínio conhecido não abre ou abre quase sem texto.
    """
    r = rede or Rede()
    marcas = marcas if marcas is not None else []
    fim = time.monotonic() + ORCAMENTO_S
    linhas = []
    for row in empresas.head(limite).itertuples(index=False):
        if time.monotonic() > fim:
            break  # quem ficou de fora não ganha marca e volta na próxima execução
        cnpj = _limpo.limpar(row.cnpj)
        site = getattr(row, "site", None)
        site = site if isinstance(site, str) and site else None
        dom = dominio(site) if site else dominio_do_email(getattr(row, "email", None))
        if not cnpj or not dom:
            continue
        p, motivo = None, ""
        if site:
            try:
                p = r.abrir(site, dom, pode_mudar=True)
            except Recusa as e:
                motivo = str(e)
        else:
            p, motivo = achar_site(dom, r)
        falhou = p is None and "robots" not in motivo
        vivo = p.texto if p is not None else None
        fino = p is not None and fontes_externas.pouco_texto(vivo)
        cap = None
        if plano_b is not None and (falhou or fino) and not privacidade_cc.pessoa_natural(row):
            try:
                cap = plano_b.buscar(dom)
            except Exception:  # noqa: BLE001  (o plano B nunca derruba a frente)
                cap = None
            if cap is not None and fino and fontes_externas.tamanho_texto(cap.html) <= fontes_externas.tamanho_texto(vivo):
                cap = None  # o arquivado não diz mais que o site atual
        if falhou and cap is None:
            some = motivo == "domínio não existe" or "política" in motivo or "interna" in motivo or motivo in ("HTTP 404", "HTTP 410")
            marcas.append(estado.marca(cnpj, "B", "nao_achou" if some else "erro", motivo))
            continue
        extra: dict = {}
        if cap is not None:
            site = (site or f"https://{dom}") if p is None else p.url.split("#")[0].split("?")[0]
            limpo, nomes = privacidade_cc.preparar(cap.html, site, row)
            if htmls is not None:
                htmls[cnpj] = limpo
            fontes_externas.anotar_origem(cnpj, cap)
            extra = {k: v for k, v in ler_schema(limpo, site).items() if k not in ("cardapio", "preco", "cozinha")}
            extra = privacidade_cc.resultado(extra, nomes, base=site)
            extra.update(fonte_pagina="common_crawl", captura_em=cap.data)
        elif p is None:  # o site existe, mas pede para robôs não entrarem: fica só o endereço
            site = site or f"https://{dom}"
        else:
            site, html = p.url.split("#")[0].split("?")[0], p.texto
            if htmls is not None:
                htmls[cnpj] = html
            # Cozinha, preço e cardápio saem da frente C, que confere antes de gravar.
            extra = {k: v for k, v in ler_schema(html, site).items() if k not in ("cardapio", "preco", "cozinha")}
        linhas.append(
            {
                "cnpj": cnpj,
                "site": site,
                "sancao": False,
                "divida": False,
                "nota_faixa": 0,
                "redes": bool(extra.get("instagram") or extra.get("facebook")),
                "cardapio": False,
                "extra": json.dumps(extra, ensure_ascii=False) if extra else None,
            }
        )
        marcas.append(estado.marca(cnpj, "B", "achou", motivo if cap is None else f"plano B: {motivo or 'pouco texto'}", "common_crawl" if cap is not None else "site"))
    return normalizar(pd.DataFrame(linhas))
