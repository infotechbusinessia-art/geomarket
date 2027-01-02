"""Descoberta CNPJ -> domínio pelo índice CDX do Common Crawl, baixando só registros de domínios .br por byte-range.

Em vez de baixar arquivos WET inteiros:
  1. cluster.idx diz em que bloco de qual cdx-NNNNN.gz começa cada prefixo SURT; ficam só os blocos de .br;
  2. cada bloco (~300 KB) é baixado por byte-range e lista as capturas .br (url, arquivo WARC, offset, tamanho);
  3. de cada domínio fica 1 página (a mais rasa, de preferência a inicial ou contato); o registro WARC é baixado por
     byte-range (~50 KB), lido em memória e descartado.
Guarda só CNPJ, domínio, URL e data. Não guarda WARC nem texto. >= 2 s entre downloads, sem retry, para no primeiro 503/429.
Só entram vínculos confirmados pelo nome da empresa (no domínio) ou pelo e-mail próprio. CPF é descartado.
"""

from __future__ import annotations

import gzip
import json
import re
import time
import unicodedata
from typing import Any, Callable
from urllib.parse import urlparse

import requests

from geomarket.enriquecimento import cc_cnpj

BASE = "https://data.commoncrawl.org"
INTERVALO_S = 2.0
CPF_FMT = re.compile(r"(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)")
GOV_EDU = (".gov.br", ".jus.br", ".leg.br", ".mp.br", ".edu.br", ".mil.br", ".gov", ".edu")
PARAR = {429, 503}


class ParadaLimite(Exception):
    """503/429 do Common Crawl: para a execução, sem retry."""


class ClienteEducado:
    def __init__(self, sessao: Any = None, intervalo_s: float = INTERVALO_S, dormir: Callable[[float], None] = time.sleep):
        self.s = sessao or requests.Session()
        self.s.headers["User-Agent"] = "InfoTechBI-GeoMarketBot/0.4 (+https://geomarket-api.infotech-business-ia.workers.dev/robo)"
        self.intervalo = max(INTERVALO_S, intervalo_s)
        self.dormir = dormir
        self.ultimo = 0.0
        self.baixados = 0
        self.bytes = 0

    def get(self, url: str, faixa: tuple[int, int] | None = None) -> bytes:
        falta = self.intervalo - (time.monotonic() - self.ultimo)
        if self.ultimo and falta > 0:
            self.dormir(falta)
        h = {"Range": f"bytes={faixa[0]}-{faixa[1]}"} if faixa else {}
        try:
            r = self.s.get(url, headers=h, timeout=(10, 60))
        finally:
            self.ultimo = time.monotonic()
        self.baixados += 1
        if r.status_code in PARAR:
            raise ParadaLimite(f"http_{r.status_code}")
        if r.status_code >= 400:
            raise RuntimeError(f"http_{r.status_code}")
        self.bytes += len(r.content)
        return r.content


def blocos_br(cluster_idx: str) -> list[tuple[str, int, int]]:
    """Blocos do índice CDX cujo intervalo contém URLs .br. Cada linha: 'surt timestamp\\tarquivo\\toffset\\ttamanho\\tbloco'."""
    linhas = []
    for l in cluster_idx.splitlines():
        partes = l.split("\t")
        if len(partes) < 4:
            continue
        linhas.append((partes[0].split(" ", 1)[0], partes[1], int(partes[2]), int(partes[3])))
    saida = []
    vistos = set()
    for i, (surt, arq, off, tam) in enumerate(linhas):
        prox = linhas[i + 1][0] if i + 1 < len(linhas) else "\uffff"
        # o bloco cobre de surt até o próximo início; entra se cruza o intervalo ["br,", "br.")
        if prox > "br," and surt < "br.":
            if (arq, off) not in vistos:
                vistos.add((arq, off))
                saida.append((arq, off, tam))
    return saida


def ler_bloco_cdx(bruto: bytes) -> list[dict[str, Any]]:
    texto = gzip.decompress(bruto).decode("utf-8", errors="replace")
    saida = []
    for l in texto.splitlines():
        if not l.startswith("br,"):
            continue
        try:
            j = json.loads(l.split(" ", 2)[2])
        except (IndexError, ValueError):
            continue
        if j.get("status") != "200" or "html" not in str(j.get("mime", "")):
            continue
        saida.append(j)
    return saida


def _profundidade(url: str) -> tuple[int, int]:
    p = urlparse(url)
    cam = (p.path or "/").strip("/")
    contato = 0 if re.search(r"contato|contact|fale|sobre|quem-somos|institucional", cam, re.I) else 1
    return (0 if not cam else contato + 1, len(url))


def escolher_paginas(capturas: list[dict[str, Any]], ja_vistos: set[str], maximo: int) -> list[dict[str, Any]]:
    por_dom: dict[str, dict[str, Any]] = {}
    for j in capturas:
        dom = cc_cnpj.dominio_br(j.get("url", ""))
        if not dom or dom in ja_vistos:
            continue
        atual = por_dom.get(dom)
        if atual is None or _profundidade(j["url"]) < _profundidade(atual["url"]):
            por_dom[dom] = {**j, "dominio": dom}
    return sorted(por_dom.values(), key=lambda j: j["dominio"])[:maximo]


def texto_do_warc(bruto: bytes) -> str:
    dados = gzip.decompress(bruto)
    partes = dados.split(b"\r\n\r\n", 2)
    corpo = partes[2] if len(partes) == 3 else dados
    html = corpo.decode("utf-8", errors="replace")
    html = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html)
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))


def cnpjs_da_pagina(texto: str, maximo: int = 20) -> list[str]:
    limpo = CPF_FMT.sub(" ", texto)  # qualquer número com formato de CPF sai antes
    saida: list[str] = []
    for m in cc_cnpj.CNPJ_FMT.finditer(limpo):
        c = "".join(m.groups())
        if cc_cnpj.cnpj_valido(c) and c not in saida:
            saida.append(c)
        if len(saida) >= maximo:
            break
    return saida


def _norm(t: str) -> str:
    t = unicodedata.normalize("NFKD", t or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", t)


_GENERICAS = {"comercio", "comercial", "servicos", "servico", "industria", "ltda", "eireli", "empresa", "brasil", "distribuidora",
              "associacao", "instituto", "companhia", "grupo", "loja", "casa", "mercado", "cia"}


def confirmar(dominio: str, razao: str | None, fantasia: str | None, email: str | None, email_tipo: str | None) -> str | None:
    """'email' se o domínio é o do e-mail próprio; 'nome' se um termo do nome (>=4 letras, não genérico) aparece no domínio."""
    from geomarket.enriquecimento import coletor_piloto as cp

    proprio = cp.dominio_proprio(email, email_tipo)
    if proprio and (proprio == dominio or proprio.endswith("." + dominio) or dominio.endswith("." + proprio)):
        return "email"
    rotulo = _norm(dominio.split(".")[0])
    for nome in (fantasia, razao):
        for termo in re.split(r"[^\w]+", unicodedata.normalize("NFKD", nome or "").encode("ascii", "ignore").decode().lower()):
            t = _norm(termo)
            if len(t) >= 4 and t not in _GENERICAS and t in rotulo:
                return "nome"
    return None


def eh_gov_edu(dominio: str) -> bool:
    return dominio.endswith(GOV_EDU)
