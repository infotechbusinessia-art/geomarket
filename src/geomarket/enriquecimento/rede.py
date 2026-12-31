"""Abrir sites de terceiros com cuidado: robots.txt, política de fontes, limites e nada de rede interna."""

from __future__ import annotations

import ipaddress
import json
import re
import socket
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit

import requests

ROBO = "InfoTechBI-GeoMarketBot"
UA = f"{ROBO}/0.1 (+https://geomarket; sites@infotech)"
TIMEOUT = (5, 10)
TEMPO_PAGINA_S = 25  # site que pinga um byte por vez não segura o robô
MAX_HTML, MAX_PDF, MAX_REDIR = 2_000_000, 5_000_000, 5
PAUSA_MAX = 10.0
POLITICA = Path(__file__).resolve().parents[3] / "data" / "ref" / "politica_fontes.json"


class Recusa(Exception):
    """Motivo pelo qual a página não foi aberta."""


@dataclass
class Pagina:
    url: str
    tipo: str  # html | pdf
    corpo: bytes
    codificacao: str = ""

    @property
    def texto(self) -> str:
        m = re.search(rb"charset=[\"']?([\w-]{3,20})", self.corpo[:4000], re.I)
        for nome in (self.codificacao, m.group(1).decode("ascii") if m else "", "utf-8"):
            try:
                if nome:
                    return self.corpo.decode(nome)
            except (LookupError, UnicodeDecodeError):
                continue
        return self.corpo.decode("utf-8", "replace") if self.corpo.count(b"\xc3") else self.corpo.decode("latin-1")


@lru_cache(maxsize=1)
def _fontes() -> dict[str, dict]:
    return {d: f for f in json.loads(POLITICA.read_text(encoding="utf-8"))["fontes"] for d in f["dominios"]}


def host(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


def fonte(url: str) -> dict | None:
    """Registro da política para o domínio (ou um domínio acima dele)."""
    partes = host(url).split(".")
    return next((f for i in range(len(partes) - 1) if (f := _fontes().get(".".join(partes[i:])))), None)


def dominio(url: str) -> str:
    """loja.com.br em `https://www.pedidos.loja.com.br/x`. Basta para saber se dois endereços são do mesmo dono."""
    p = host(url).split(".")
    n = 3 if len(p) >= 3 and len(p[-1]) == 2 and p[-2] in ("com", "net", "org", "ind", "art", "eco", "emp", "adv", "med", "blog", "app", "co") else 2
    return ".".join(p[-n:])


class Robots:
    """robots.txt com `*` e `$`; vale a regra mais longa. Sem expressão regular, para não travar com arquivo hostil."""

    def __init__(self, texto: str):
        grupos: list[tuple[set[str], list[tuple[bool, str]], list[float]]] = []
        abertos = False
        for bruta in texto[:500_000].splitlines():
            campo, _, valor = bruta.split("#", 1)[0].partition(":")
            campo, valor = campo.strip().lower(), valor.strip()
            if campo == "user-agent":
                if not abertos:
                    grupos.append((set(), [], []))
                grupos[-1][0].add(valor.lower())
                abertos = True
                continue
            if not grupos:
                continue
            if campo in ("allow", "disallow"):
                abertos = False
                if valor:
                    grupos[-1][1].append((campo == "allow", valor))
            elif campo == "crawl-delay":
                abertos = False
                try:
                    grupos[-1][2].append(float(valor))
                except ValueError:
                    pass
        meus = [g for g in grupos if any(a != "*" and a and ROBO.lower().startswith(a) for a in g[0])] or [g for g in grupos if "*" in g[0]]
        self.regras = [r for g in meus for r in g[1]]
        self.pausa = max((d for g in meus for d in g[2]), default=0.0)

    @staticmethod
    def _casa(regra: str, caminho: str) -> bool:
        fim = regra.endswith("$")
        partes = regra.removesuffix("$").split("*")
        if not caminho.startswith(partes[0]):
            return False
        i = len(partes[0])
        for p in partes[1:]:
            j = caminho.find(p, i)
            if j < 0:
                return False
            i = j + len(p)
        return not fim or i == len(caminho) or (len(partes) > 1 and caminho.endswith(partes[-1]))

    def pode(self, url: str) -> bool:
        u = urlsplit(url)
        caminho = (u.path or "/") + (f"?{u.query}" if u.query else "")
        casam = [(len(r), livre) for livre, r in self.regras if self._casa(r, caminho)]
        return max(casam)[1] if casam else True


def endereco_publico(ip: str) -> bool:
    try:
        x = ipaddress.ip_address(ip.split("%")[0])
    except ValueError:
        return False
    x = getattr(x, "ipv4_mapped", None) or getattr(x, "sixtofour", None) or x
    return x.is_global and not x.is_multicast


def _resolver(nome: str, porta: int) -> list[str]:
    return [str(r[4][0]) for r in socket.getaddrinfo(nome, porta, type=socket.SOCK_STREAM)]


class Rede:
    """Uma por execução. Guarda o robots.txt de cada domínio e espaça as visitas a ele."""

    def __init__(self, sessao: Any = None, *, resolver: Callable[[str, int], list[str]] = _resolver, pausa: float = 1.0,
                 dormir: Callable[[float], None] = time.sleep, relogio: Callable[[], float] = time.monotonic):  # fmt: skip
        self.s = sessao or requests.Session()
        self.resolver, self.pausa, self.dormir, self.relogio = resolver, pausa, dormir, relogio
        self.robots: dict[str, Robots | None] = {}
        self.ultima: dict[str, float] = {}

    def abrir(self, url: str, dono: str = "", *, pode_mudar: bool = False, pdf: bool = False) -> Pagina:
        """Abre uma página do próprio site (`dono` = domínio da empresa) ou de fonte liberada. Lança `Recusa`.

        `pode_mudar`: na porta de entrada, o site pode levar a outro domínio (loja.com.br → loja.com).
        """
        dono = dono or dominio(url)
        for _ in range(MAX_REDIR + 1):
            self._permitido(url, dono, pode_mudar)
            base = self._origem(url)
            if base not in self.robots:
                self.robots[base] = self._ler_robots(base)
            regras = self.robots[base]
            if regras is None:
                raise Recusa("robots.txt fora do ar")
            if not regras.pode(url):
                raise Recusa("robots.txt não permite")
            self._esperar(base, regras.pausa)
            r = self._pedir(url)
            try:
                if destino := self._redirecionou(r, url):
                    url = destino
                    continue
                if not 200 <= r.status_code < 300:
                    raise Recusa(f"HTTP {r.status_code}")
                return self._ler(r, url, pdf)
            finally:
                getattr(r, "close", lambda: None)()
        raise Recusa("redirecionamentos demais")

    @staticmethod
    def _origem(url: str) -> str:
        u = urlsplit(url)
        return urlunsplit((u.scheme, u.netloc.lower(), "", "", ""))

    def _permitido(self, url: str, dono: str, pode_mudar: bool) -> None:
        try:
            u = urlsplit(url)
            porta = u.port or (443 if u.scheme == "https" else 80)
        except ValueError as e:
            raise Recusa("endereço inválido") from e
        if u.scheme not in ("http", "https") or not u.hostname or "@" in u.netloc or porta not in (80, 443):
            raise Recusa("endereço inválido")
        reg = fonte(url)
        if reg:
            if reg["acesso"] != "permitido":
                raise Recusa(f"política de fontes: {reg['nome']} é {reg['acesso']}")
        elif dominio(url) != dono and not pode_mudar:
            raise Recusa("política de fontes: domínio de terceiros sem registro")
        try:
            ips = self.resolver(u.hostname, porta)
        except (OSError, UnicodeError) as e:
            raise Recusa("domínio não existe") from e
        if not ips or not all(endereco_publico(i) for i in ips):
            raise Recusa("endereço de rede interna")

    def _pedir(self, url: str) -> Any:
        try:
            r = self.s.get(url, timeout=TIMEOUT, allow_redirects=False, stream=True, headers={"User-Agent": UA, "Accept-Language": "pt-BR,pt;q=0.9"})
        except (requests.RequestException, UnicodeError, ValueError) as e:
            raise Recusa(type(e).__name__) from e
        # O nome pode ter mudado de endereço entre a conferência e a conexão.
        sock = getattr(getattr(getattr(r, "raw", None), "connection", None), "sock", None)
        if sock is not None and not self._via_proxy(url):
            try:
                par = sock.getpeername()[0]
            except OSError:
                par = ""
            if par and not endereco_publico(par):
                r.close()
                raise Recusa("endereço de rede interna")
        return r

    @staticmethod
    def _via_proxy(url: str) -> bool:
        return bool(requests.utils.get_environ_proxies(url))

    @staticmethod
    def _redirecionou(r: Any, url: str) -> str | None:
        alvo = r.headers.get("location") or r.headers.get("Location")
        return urljoin(url, alvo) if r.status_code in (301, 302, 303, 307, 308) and alvo else None

    def _corpo(self, r: Any, teto: int, cortar: bool) -> bytes:
        partes, n, fim = [], 0, self.relogio() + TEMPO_PAGINA_S
        try:
            for pedaco in r.iter_content(65536):
                partes.append(pedaco)
                n += len(pedaco)
                if n > teto:
                    if cortar:
                        break
                    raise Recusa("arquivo grande demais")
                if self.relogio() > fim:
                    raise Recusa("página lenta demais")
        except requests.RequestException as e:
            raise Recusa(type(e).__name__) from e
        return b"".join(partes)[:teto]

    def _ler(self, r: Any, url: str, pdf: bool) -> Pagina:
        tipo = (r.headers.get("content-type") or r.headers.get("Content-Type") or "").lower()
        if "html" in tipo or not tipo:
            m = re.search(r"charset=[\"']?([\w-]+)", tipo)
            return Pagina(url, "html", self._corpo(r, MAX_HTML, True), m.group(1) if m else "")
        if pdf and ("pdf" in tipo or ("octet-stream" in tipo and urlsplit(url).path.lower().endswith(".pdf"))):
            corpo = self._corpo(r, MAX_PDF, False)
            if not corpo.lstrip()[:5].startswith(b"%PDF-"):
                raise Recusa("não é PDF")
            return Pagina(url, "pdf", corpo)
        raise Recusa(f"tipo não lido: {tipo[:40]}")

    def _ler_robots(self, base: str) -> Robots | None:
        """Sem o arquivo, tudo é permitido. Se o servidor falhar, nada é: não dá para saber o que ele pede."""
        url = base + "/robots.txt"
        for _ in range(MAX_REDIR + 1):
            r = self._pedir(url)
            try:
                if destino := self._redirecionou(r, url):
                    self._permitido(destino, dominio(destino), True)
                    url = destino
                    continue
                if r.status_code in (401, 403) or r.status_code >= 500:
                    return None
                if r.status_code >= 300:
                    return Robots("")
                corpo = self._corpo(r, 500_000, True)
                # Muitos sites respondem a página inicial para qualquer endereço.
                return Robots("" if corpo.lstrip()[:1] == b"<" else corpo.decode("utf-8", "replace"))
            finally:
                getattr(r, "close", lambda: None)()
        return None

    def _esperar(self, base: str, pedida: float) -> None:
        if pedida > PAUSA_MAX and base in self.ultima:
            raise Recusa("o site pede intervalo longo entre páginas")
        falta = self.ultima.get(base, -1e9) + max(self.pausa, pedida) - self.relogio()
        if falta > 0:
            self.dormir(falta)
        self.ultima[base] = self.relogio()
