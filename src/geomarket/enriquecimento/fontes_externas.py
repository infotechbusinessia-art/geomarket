"""Common Crawl como plano B do enriquecimento (frentes B e C).

Só entra quando o site de um domínio JÁ CONHECIDO não abre ou abre com quase nenhum texto. Nunca descobre sites:
empresas sem domínio não passam por aqui.

Usa os arquivos públicos do índice (data.commoncrawl.org: cluster.idx + blocos cdx-NNNNN.gz por faixa de bytes), e não a
API do índice, que na avaliação levou ~138 s por empresa e deu erros. O HTML vem do WARC, também por faixa de bytes,
sem acessar o site da empresa. Grátis e sem chave.

Cortesia: uma requisição por vez, no mínimo 2 s entre elas, User-Agent identificado com contato.
Erro 429, 403 ou 503, timeout ou falha de conexão desligam o plano B pelo resto do job, sem repetir. Nada aqui derruba a UF.
Teto: 1.500 domínios por mês (cota_cc.py), repartido entre as UFs do job.
Log público: só os contadores cc_tentativas, cc_resgatados e cc_erros.
"""

from __future__ import annotations

import atexit
import bisect
import gzip
import json
import math
import os
import re
import tempfile
import time
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit

import requests

from . import cota_cc, pagina

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket-api.infotech-business-ia.workers.dev; contato: infotech.business.ia@gmail.com)"
CC_COLLINFO = "https://index.commoncrawl.org/collinfo.json"
CC_DATA = "https://data.commoncrawl.org/"
PAUSA_S = 2.0
JANELA_S = 2.25  # distância entre as janelas de UFs diferentes
TOLERANCIA_S = 0.25
COLECOES = 3  # a mais recente e as duas anteriores, como na avaliação
MAX_PAGINAS_CC = 3
MAX_HTML = 2_000_000
MAX_CLUSTER = 400_000_000
POUCO_TEXTO = 150  # caracteres de texto visível abaixo disso = "quase nenhum texto"
TEMPO_MAX_S = 1500  # tempo máximo do plano B num job

_INTERESSE = (
    ("cardapio", 0), ("cardápio", 0), ("menu", 1), ("carta", 1), ("produtos", 2), ("catalogo", 2),
    ("delivery", 3), ("pedido", 3), ("servicos", 4), ("contato", 5), ("sobre", 6),
)  # fmt: skip


class Parou(Exception):
    """O Common Crawl pediu para parar (429/403/503), houve falha de rede ou o tempo do plano B acabou."""


class ErroCC(Exception):
    """Falha numa consulta; a empresa é pulada."""


@dataclass
class Captura:
    html: str
    url: str
    data: str  # AAAA-MM-DD da captura
    colecao: str


@dataclass
class Contadores:
    cc_tentativas: int = 0
    cc_resgatados: int = 0
    cc_erros: int = 0

    def linha(self) -> str:
        return json.dumps({"cc_tentativas": self.cc_tentativas, "cc_resgatados": self.cc_resgatados, "cc_erros": self.cc_erros})


class Cliente:
    """GET sequencial e educado. Pode receber outra sessao nos testes."""

    def __init__(self, sessao: Any = None, *, pausa: float = PAUSA_S, dormir: Callable[[float], None] = time.sleep,
                 relogio: Callable[[], float] = time.monotonic, slot: tuple[int, int] | None = None,
                 parede: Callable[[], float] = time.time):
        self.s = sessao or requests.Session()
        self.pausa = max(PAUSA_S, pausa)
        self.dormir = dormir
        self.relogio = relogio
        self.ultimo: float | None = None
        self.requisicoes = 0
        self.parado = False
        self.slot = slot if slot and slot[1] > 1 else None
        self.parede = parede

    def _esperar(self) -> None:
        if self.ultimo is not None:
            espera = self.pausa - (self.relogio() - self.ultimo)
            if espera > 0:
                self.dormir(espera)
        if self.slot:
            # Cada UF com Common Crawl tem sua própria janela: entre jobs paralelos também ficam 2 s.
            i, n = self.slot
            ciclo = JANELA_S * n
            agora = self.parede()
            inicio = math.floor(agora / ciclo) * ciclo + i * JANELA_S
            if not inicio <= agora <= inicio + TOLERANCIA_S:
                alvo = inicio if agora < inicio else inicio + ciclo
                self.dormir(alvo - agora)

    def _fazer(self, url: str, headers: dict[str, str], timeout: tuple[int, int], *, stream: bool = False) -> Any:
        for _ in range(4):
            if self.parado:
                raise Parou("Common Crawl desligado neste job")
            if not _url_permitida(url):
                raise ErroCC("endereço fora dos arquivos públicos do Common Crawl")
            self._esperar()
            self.requisicoes += 1
            extra = {"stream": True} if stream else {}
            r = self.s.get(url, headers=headers, timeout=timeout, allow_redirects=False, **extra)
            status = _status(r)
            if status in (429, 403, 503):
                if hasattr(r, "close"):
                    r.close()
                self.parado = True
                raise Parou(f"HTTP {status}")
            if status not in (301, 302, 303, 307, 308):
                return r
            cab = getattr(r, "headers", {}) or {}
            local = cab.get("Location") or cab.get("location")
            if hasattr(r, "close"):
                r.close()
            self.ultimo = self.relogio()
            if not local:
                raise ErroCC("redirecionamento sem destino")
            url = urljoin(url, str(local))
        raise ErroCC("redirecionamentos demais")

    def get(self, url: str, *, headers: dict[str, str] | None = None, timeout: tuple[int, int] = (10, 60),
            destino: Path | None = None) -> Any:
        """Sem destino, devolve a resposta. Com destino, grava o índice público em disco e devolve o status."""
        h = {"User-Agent": UA, **(headers or {})}
        try:
            if destino is None:
                return self._fazer(url, h, timeout)
            with self._fazer(url, h, timeout, stream=True) as r:
                if r.status_code == 200:
                    n = 0
                    with open(destino, "wb") as f:
                        for pedaco in r.iter_content(1 << 20):
                            n += len(pedaco)
                            if n > MAX_CLUSTER:
                                raise ErroCC("índice grande demais")
                            f.write(pedaco)
                return r.status_code
        except (requests.RequestException, TimeoutError, ConnectionError) as e:
            self.parado = True
            raise Parou(type(e).__name__) from None
        finally:
            self.ultimo = self.relogio()


def _url_permitida(url: str) -> bool:
    """Só arquivos públicos; a API de busca CDX nunca é usada. collinfo.json apenas lista as coleções."""
    if url == CC_COLLINFO:
        return True
    try:
        p = urlsplit(url)
    except ValueError:
        return False
    return p.scheme == "https" and p.netloc.lower() in ("data.commoncrawl.org", "commoncrawl.s3.amazonaws.com")


def slot_do_job() -> tuple[int, int] | None:
    v = os.environ.get("CC_SLOT_JOB", "").strip()
    partes = v.split("/")
    if len(partes) == 2 and all(x.isdigit() for x in partes):
        i, n = int(partes[0]), int(partes[1])
        if 0 <= i < n:
            return i, n
    return None


def _status(r: Any) -> int:
    return int(getattr(r, "status_code", 0))


def _conferir(status: int) -> None:
    if status in (429, 403, 503):
        raise Parou(f"HTTP {status}")


# ---------------------------------------------------------------- índice público


def surt(dominio: str) -> str:
    partes = dominio.lower().strip(".").removeprefix("www.").split(".")
    return ",".join(reversed(partes))


class Indice:
    """Um índice CDXJ lido dos arquivos públicos: cluster.idx em memória, blocos por faixa de bytes."""

    def __init__(self, cli: Cliente, colecao: str, pasta: Path):
        self.cli, self.colecao = cli, colecao
        self.base = f"{CC_DATA}cc-index/collections/{colecao}/indexes/"
        alvo = pasta / f"{colecao}.cluster.idx"
        self.keys: list[bytes] = []
        self.blocos: list[tuple[str, int, int]] = []
        try:
            status = cli.get(self.base + "cluster.idx", timeout=(10, 180), destino=alvo)
            _conferir(int(status))
            if status != 200:
                raise ErroCC(f"cluster HTTP {status}")
            with open(alvo, "rb") as f:
                self._ler_cluster(f)
        finally:
            alvo.unlink(missing_ok=True)
        self.cache: dict[int, list[bytes]] = {}

    def _ler_cluster(self, f: Any) -> None:
        for linha in f:
            chave, _, resto = linha.partition(b"\t")
            p = resto.decode("latin-1").split("\t")
            if len(p) < 3:
                continue
            self.keys.append(chave.split(b" ", 1)[0])
            self.blocos.append((p[0], int(p[1]), int(p[2])))

    def _bloco(self, i: int) -> list[bytes]:
        if i not in self.cache:
            fn, off, ln = self.blocos[i]
            r = self.cli.get(self.base + fn, headers={"Range": f"bytes={off}-{off + ln - 1}"}, timeout=(10, 90))
            _conferir(_status(r))
            if _status(r) not in (200, 206):
                raise ErroCC(f"bloco HTTP {_status(r)}")
            if len(self.cache) > 64:
                self.cache.clear()
            try:
                self.cache[i] = gzip.decompress(r.content).splitlines()
            except (OSError, EOFError, zlib.error):
                raise ErroCC("bloco ilegível") from None
        return self.cache[i]

    def consultar(self, dominio: str, limite: int = 200) -> list[dict]:
        s = surt(dominio).encode()
        # SURT: br,com,exemplo)/caminho ; subdomínios: br,com,exemplo,www)/...
        out: list[dict] = []
        for lo, hi in ((s + b")", s + b"*"), (s + b",", s + b"-")):
            i = max(0, bisect.bisect_right(self.keys, lo) - 1)
            while i < len(self.keys):
                if self.keys[i] >= hi:
                    break
                if i + 1 < len(self.keys) and self.keys[i + 1] <= lo:
                    i += 1
                    continue
                terminou = False
                for linha in self._bloco(i):
                    chave, _, resto = linha.partition(b" ")
                    if chave < lo:
                        continue
                    if chave >= hi:
                        terminou = True
                        break
                    ts, _, js = resto.partition(b" ")
                    try:
                        o = json.loads(js)
                    except json.JSONDecodeError:
                        continue
                    o.setdefault("timestamp", ts.decode("ascii", "replace"))
                    out.append(o)
                    if len(out) >= limite:
                        return out
                if terminou:
                    break
                i += 1
        return out


def colecoes_recentes(cli: Cliente, n: int = COLECOES) -> list[str]:
    r = cli.get(CC_COLLINFO, timeout=(10, 60))
    _conferir(_status(r))
    if _status(r) != 200:
        raise ErroCC(f"collinfo HTTP {_status(r)}")
    try:
        ids = [str(x["id"]) for x in r.json() if re.fullmatch(r"CC-MAIN-\d{4}-\d{2}", str(x.get("id", "")))]
    except (ValueError, TypeError, AttributeError):
        raise ErroCC("collinfo ilegível") from None
    return ids[:n]


def _caminho(url: str) -> str:
    return (urlsplit(url).path or "/").lower()


def escolher_paginas(capturas: list[dict], maximo: int = MAX_PAGINAS_CC) -> list[dict]:
    """Página inicial primeiro, depois cardápio/menu/produtos/contato. Só HTML com status 200; uma por caminho."""
    bons = [c for c in capturas if str(c.get("status")) == "200" and "html" in str(c.get("mime-detected") or c.get("mime") or "")
            and c.get("filename") and str(c.get("offset", "")).isdigit() and str(c.get("length", "")).isdigit()]  # fmt: skip
    por_caminho: dict[str, dict] = {}
    for c in sorted(bons, key=lambda c: str(c.get("timestamp", "")), reverse=True):
        por_caminho.setdefault(_caminho(str(c.get("url", ""))).rstrip("/") or "/", c)

    def nota(item: tuple[str, dict]) -> tuple[int, int]:
        caminho = item[0]
        if caminho == "/":
            return (0, 0)
        for chave, peso in _INTERESSE:
            if chave in caminho:
                return (1, peso)
        return (2, len(caminho))

    ordenados = sorted(por_caminho.items(), key=nota)
    escolhidos = [c for caminho, c in ordenados if nota((caminho, c))[0] < 2][:maximo]
    if not escolhidos and ordenados:
        escolhidos = [ordenados[0][1]]
    return escolhidos


# ---------------------------------------------------------------- WARC


def _descompactar(bruto: bytes) -> bytes:
    """gzip tolerante: aceita membro truncado ou seguido de outro membro."""
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    try:
        saida = d.decompress(bruto)
        return saida + d.flush()
    except zlib.error:
        d = zlib.decompressobj(16 + zlib.MAX_WBITS)
        saida = b""
        for i in range(len(bruto)):
            try:
                saida += d.decompress(bruto[i : i + 1])
            except zlib.error:
                break
        return saida


def _gunzip(bruto: bytes) -> bytes:
    try:
        return gzip.decompress(bruto)
    except (EOFError, OSError):
        return _descompactar(bruto)


def _dechunk(b: bytes) -> bytes:
    out, i = [], 0
    while i < len(b):
        j = b.find(b"\r\n", i)
        if j < 0:
            break
        try:
            n = int(b[i:j].split(b";")[0], 16)
        except ValueError:
            break
        if n == 0:
            break
        out.append(b[j + 2 : j + 2 + n])
        i = j + 2 + n + 2
    return b"".join(out)


def extrair_html_warc(bruto: bytes) -> tuple[str, dict[str, str]]:
    """Registro WARC 'response' (gzip) → corpo HTTP decodificado e cabeçalhos HTTP em minúsculas."""
    partes = _gunzip(bruto).split(b"\r\n\r\n", 2)
    if len(partes) < 3:
        return "", {}
    cab = {}
    for linha in partes[1].decode("latin-1").split("\r\n")[1:]:
        if ":" in linha:
            k, v = linha.split(":", 1)
            cab[k.strip().lower()] = v.strip()
    corpo = partes[2]
    if "chunked" in cab.get("transfer-encoding", "").lower():
        corpo = _dechunk(corpo)
    if "gzip" in cab.get("content-encoding", "").lower():
        corpo = _gunzip(corpo)
    elif "deflate" in cab.get("content-encoding", "").lower():
        try:
            corpo = zlib.decompress(corpo)
        except zlib.error:
            corpo = zlib.decompress(corpo, -zlib.MAX_WBITS)
    corpo = corpo[:MAX_HTML]
    m = re.search(rb"charset=[\"'\"]?([\w-]{3,20})", corpo[:4000], re.I)
    cod = (m.group(1).decode("ascii") if m else "") or cab.get("content-type", "").lower().split("charset=")[-1].strip()
    for nome in (cod, "utf-8"):
        try:
            if nome:
                return corpo.decode(nome), cab
        except (LookupError, UnicodeDecodeError):
            continue
    return corpo.decode("latin-1"), cab


def baixar_captura(cli: Cliente, captura: dict) -> str:
    off, tam = int(captura["offset"]), int(captura["length"])
    if tam <= 0 or tam > 20_000_000:
        return ""
    r = cli.get(CC_DATA + str(captura["filename"]), headers={"Range": f"bytes={off}-{off + tam - 1}"}, timeout=(10, 90))
    _conferir(_status(r))
    if _status(r) not in (200, 206):
        raise ErroCC(f"warc HTTP {_status(r)}")
    html, cab = extrair_html_warc(r.content)
    if "html" not in cab.get("content-type", "text/html").lower():
        return ""
    return html


# ---------------------------------------------------------------- texto e junção


def tamanho_texto(html: str | None) -> int:
    if not html:
        return 0
    try:
        d = pagina.ler(html)
    except Exception:  # noqa: BLE001
        return 0
    return len(" ".join([d.resumo, *d.linhas, *d.navegacao]))


def pouco_texto(html: str | None) -> bool:
    return tamanho_texto(html) < POUCO_TEXTO


def juntar_paginas(paginas: list[tuple[str, str]]) -> str:
    """Junta as páginas arquivadas num HTML só, para os extratores lerem tudo como se fosse uma página."""
    if len(paginas) == 1:
        return paginas[0][1]
    corpo = []
    for url, html in paginas:
        m = re.search(r"<body[^>]*>(.*)</body>", html, re.I | re.S)
        corpo.append(f"<!-- {url} -->" + (m.group(1) if m else html))
    cabeca = re.search(r"<head[^>]*>(.*?)</head>", paginas[0][1], re.I | re.S)
    return f"<html><head>{cabeca.group(1) if cabeca else ''}</head><body>{''.join(corpo)}</body></html>"


def data_captura(ts: str) -> str:
    ts = str(ts or "")
    return f"{ts[0:4]}-{ts[4:6]}-{ts[6:8]}" if len(ts) >= 8 and ts[:8].isdigit() else ""


# ---------------------------------------------------------------- plano B


def ligado() -> bool:
    return os.environ.get("CC_PLANO_B", "1").strip().lower() not in ("0", "false", "off", "nao", "não")


def orcamento_do_job() -> int:
    """Parte desta UF reservada antes (CC_LIMITE_JOB). Sem reserva (rodada local), no máximo uma fatia de execução."""
    v = os.environ.get("CC_LIMITE_JOB", "").strip()
    return max(0, int(v)) if v.isdigit() else cota_cc.POR_EXECUCAO


@dataclass
class PlanoB:
    orcamento: int
    cli: Cliente = field(default_factory=Cliente)
    pasta: Path | None = None
    relogio: Callable[[], float] = time.monotonic
    cont: Contadores = field(default_factory=Contadores)
    parado: bool = False
    _indices: dict[str, Indice | None] = field(default_factory=dict)
    _colecoes: list[str] | None = None
    _tmp: Any = None
    _fim: float = 0.0
    _vistos: dict[str, Captura | None] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._fim = self.relogio() + TEMPO_MAX_S

    @property
    def restante(self) -> int:
        return max(0, self.orcamento - self.cont.cc_tentativas)

    def disponivel(self) -> bool:
        return not self.parado and not self.cli.parado and self.restante > 0

    def _pasta(self) -> Path:
        if self.pasta is None:
            self._tmp = tempfile.TemporaryDirectory(prefix="cc-")
            self.pasta = Path(self._tmp.name)
        return self.pasta

    def _checar_tempo(self) -> None:
        if self.relogio() > self._fim:
            raise Parou("tempo do plano B esgotado")

    def _indice(self, colecao: str) -> Indice | None:
        if colecao not in self._indices:
            self._checar_tempo()
            try:
                self._indices[colecao] = Indice(self.cli, colecao, self._pasta())
            except ErroCC:
                self.cont.cc_erros += 1
                self._indices[colecao] = None
        return self._indices[colecao]

    def buscar(self, dominio: str | None) -> Captura | None:
        """Páginas arquivadas de um domínio conhecido. None se não há, se acabou a cota ou se deu erro."""
        dominio = (dominio or "").lower().strip()
        if not dominio or "." not in dominio:
            return None
        if dominio in self._vistos:
            return self._vistos[dominio]
        if not self.disponivel():
            return None
        self.cont.cc_tentativas += 1
        achado: Captura | None = None
        try:
            self._checar_tempo()
            if self._colecoes is None:
                self._colecoes = colecoes_recentes(self.cli)
            for col in self._colecoes:
                ix = self._indice(col)
                if ix is None:
                    continue
                self._checar_tempo()
                escolhidas = escolher_paginas(ix.consultar(dominio))
                paginas: list[tuple[str, str]] = []
                datas: list[str] = []
                for cap in escolhidas:
                    self._checar_tempo()
                    html = baixar_captura(self.cli, cap)
                    if html and tamanho_texto(html) > 0:
                        paginas.append((str(cap.get("url") or f"https://{dominio}/"), html))
                        datas.append(data_captura(cap.get("timestamp", "")))
                if paginas:
                    principal = next((u for u, _ in paginas if _caminho(u).rstrip("/") == ""), paginas[0][0])
                    achado = Captura(juntar_paginas(paginas), principal, max(d for d in datas if d) if any(datas) else "", col)
                    break
        except Parou:
            self.parado = True
            self.cont.cc_erros += 1
        except ErroCC:
            self.cont.cc_erros += 1
        except Exception:  # noqa: BLE001  (o plano B nunca derruba a UF)
            self.cont.cc_erros += 1
        if getattr(self.cli, "parado", False):
            self.parado = True
        if achado is not None and not pouco_texto(achado.html):
            self.cont.cc_resgatados += 1
        else:
            achado = None
        self._vistos[dominio] = achado
        return achado

    def fechar(self) -> None:
        if self._tmp is not None:
            self._tmp.cleanup()
            self._tmp = None


_SESSAO: PlanoB | None = None
_ORIGENS: dict[str, dict[str, str]] = {}


def sessao() -> PlanoB | None:
    """Plano B do processo. Desligado por CC_PLANO_B=0 ou orçamento zero."""
    global _SESSAO
    if _SESSAO is None:
        if not ligado():
            return None
        orc = orcamento_do_job()
        if orc <= 0:
            return None
        _SESSAO = PlanoB(orc, cli=Cliente(slot=slot_do_job()))
        atexit.register(_SESSAO.fechar)
    return _SESSAO


def reiniciar() -> None:
    global _SESSAO
    if _SESSAO is not None:
        _SESSAO.fechar()
    _SESSAO = None
    _ORIGENS.clear()


def anotar_origem(cnpj: str, cap: Captura) -> None:
    _ORIGENS[cnpj] = {"fonte_pagina": "common_crawl", "captura_em": cap.data}


def origem(cnpj: str) -> dict[str, str] | None:
    return _ORIGENS.get(cnpj)


def contadores() -> dict[str, int]:
    c = _SESSAO.cont if _SESSAO is not None else Contadores()
    return {"cc_tentativas": c.cc_tentativas, "cc_resgatados": c.cc_resgatados, "cc_erros": c.cc_erros}


def linha_contadores() -> str:
    return json.dumps(contadores())
