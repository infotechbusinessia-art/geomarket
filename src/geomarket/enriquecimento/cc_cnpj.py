"""Descoberta de sites via Common Crawl (WET), sem buscador.

Lê um arquivo WET (texto extraído) em streaming, procura CNPJ formatado com dígitos verificadores válidos em páginas
de domínios .br e monta o mapa CNPJ -> domínio. Guarda só CNPJ, domínio, URL e data. Não guarda WARC nem texto bruto.
Regras: >= 2 s entre requisições, sem retry. Validação contra a base: CNPJ existe, é PJ não MEI e não 2135.
"""

from __future__ import annotations

import gzip
import re
from collections.abc import Iterable, Iterator
from typing import Any
from urllib.parse import urlparse

CNPJ_FMT = re.compile(r"(?<!\d)(\d{2})\.(\d{3})\.(\d{3})/(\d{4})-(\d{2})(?!\d)")


def cnpj_valido(c: str) -> bool:
    if len(c) != 14 or not c.isdigit() or len(set(c)) == 1:
        return False

    def dv(base: str, pesos: list[int]) -> str:
        s = sum(int(a) * b for a, b in zip(base, pesos))
        r = s % 11
        return "0" if r < 2 else str(11 - r)

    d1 = dv(c[:12], [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
    d2 = dv(c[:12] + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
    return c[12:] == d1 + d2


def registros_wet(fluxo: Iterable[bytes]) -> Iterator[tuple[dict[str, str], str]]:
    cab: dict[str, str] = {}
    corpo: list[bytes] = []
    tamanho = 0
    lendo = False
    for linha in fluxo:
        if not lendo:
            if linha.startswith(b"WARC/"):
                cab, corpo, tamanho = {}, [], 0
                lendo = True
            continue
        if linha in (b"\r\n", b"\n") and "Content-Length" in cab and not cab.get("_corpo"):
            cab["_corpo"] = "1"
            tamanho = int(cab["Content-Length"])
            if tamanho == 0:
                yield {k: v for k, v in cab.items() if k != "_corpo"}, ""
                lendo = False
            continue
        if cab.get("_corpo"):
            corpo.append(linha)
            tamanho -= len(linha)
            if tamanho <= 0:
                texto = b"".join(corpo).decode("utf-8", errors="replace")
                yield {k: v for k, v in cab.items() if k != "_corpo"}, texto
                lendo = False
            continue
        if b":" in linha:
            k, v = linha.decode("utf-8", errors="replace").split(":", 1)
            cab[k.strip()] = v.strip()


def dominio_br(url: str) -> str | None:
    host = (urlparse(url).hostname or "").lower()
    if not host.endswith(".br"):
        return None
    partes = host.split(".")
    # sufixos .br de 2 níveis que rede.dominio não conhece (gov.br, jus.br ...): fica o nome do órgão
    if len(partes) >= 3 and partes[-2] in {"gov", "jus", "leg", "mp", "edu", "mil", "def", "tc", "blog", "wiki", "inf", "srv", "etc", "psi", "eng", "esp", "flog", "nom", "rec", "slg", "tmp", "trd", "tur", "tv", "adm", "adv", "arq", "ato", "bio", "bmd", "cim", "cng", "cnt", "ecn", "fot", "fst", "ggf", "jor", "lel", "mat", "mus", "not", "ntr", "odo", "ppg", "pro", "psc", "qsl", "vet", "zlg", "eti", "agr", "art", "coop", "far", "imb", "ind", "radio", "taxi"}:
        return ".".join(partes[-3:])
    from geomarket.enriquecimento import rede

    return rede.dominio(url)


def extrair_wet(caminho: str, max_por_pagina: int = 20) -> tuple[list[dict[str, Any]], dict[str, int]]:
    achados: dict[tuple[str, str], dict[str, Any]] = {}
    stats = {"paginas": 0, "paginas_br": 0, "paginas_br_com_cnpj": 0, "cnpjs_invalidos": 0}
    with gzip.open(caminho, "rb") as f:
        for cab, texto in registros_wet(f):
            if cab.get("WARC-Type") != "conversion":
                continue
            stats["paginas"] += 1
            url = cab.get("WARC-Target-URI", "")
            dom = dominio_br(url)
            if not dom:
                continue
            stats["paginas_br"] += 1
            vistos = 0
            for m in CNPJ_FMT.finditer(texto):
                c = "".join(m.groups())
                if not cnpj_valido(c):
                    stats["cnpjs_invalidos"] += 1
                    continue
                vistos += 1
                chave = (c, dom)
                if chave not in achados:
                    achados[chave] = {"cnpj": c, "dominio": dom, "url": url[:300], "data": cab.get("WARC-Date", "")[:10]}
                if vistos >= max_por_pagina:
                    break
            if vistos:
                stats["paginas_br_com_cnpj"] += 1
    return list(achados.values()), stats
