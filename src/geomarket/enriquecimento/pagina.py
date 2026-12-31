"""Leitura de HTML de terceiros: título, metas, JSON-LD, microdados, links e linhas de texto.

Um passe só, sempre para a frente: página malformada ou feita para travar custa no máximo o tamanho dela.
"""

from __future__ import annotations

import html as _html
import json
import re
from dataclasses import dataclass, field
from typing import Any

MAX_LINKS, MAX_LINHAS, MAX_TAG, MAX_JSONLD = 1500, 6000, 6000, 20
_ATRIBUTO = re.compile(r"(?<![\w:@.-])([a-zA-Z_:@][\w:@.-]{0,60})\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s\"'>]+)")
_ESCONDE = {"script", "style", "svg", "noscript", "template", "iframe", "textarea", "select"}
_QUEBRA = {"br", "p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th", "section", "article", "header", "footer", "nav", "main", "aside", "table", "figure", "figcaption", "dt", "dd", "button", "body", "hr", "label", "form"}  # fmt: skip
_SEM_TEXTO_UTIL = {"nav", "footer"}


@dataclass
class Documento:
    titulo: str = ""
    metas: dict[str, str] = field(default_factory=dict)
    jsonld: list[Any] = field(default_factory=list)
    links: list[tuple[str, str]] = field(default_factory=list)  # (endereço, texto)
    linhas: list[str] = field(default_factory=list)  # sem o texto de menus de navegação e rodapé
    navegacao: list[str] = field(default_factory=list)
    micro: list[dict[str, str]] = field(default_factory=list)  # {tipo, name, price…}

    @property
    def resumo(self) -> str:
        """O que a página diz de si: título e descrição."""
        return " | ".join(dict.fromkeys(x for x in (self.titulo, self.metas.get("og:title"), self.metas.get("description"), self.metas.get("og:description")) if x))[:600]


def espacos(t: str) -> str:
    return re.sub(r"\s+", " ", _html.unescape(t)).strip()


def _atributos(tag: str) -> dict[str, str]:
    return {k.lower(): _html.unescape(v.strip("\"'")) for k, v in _ATRIBUTO.findall(tag)}


def _fim_da_tag(h: str, i: int) -> int:
    """Posição do `>` que fecha a tag aberta em i, pulando os que estão entre aspas."""
    j = i
    for _ in range(8):
        j = h.find(">", j + 1, i + MAX_TAG)
        if j < 0:
            return -1
        t = h[i:j]
        if t.count('"') % 2 == 0 and (t.count("'") % 2 == 0 or '"' in t):
            return j
    return j


def ler_jsonld(texto: str) -> Any:
    t = texto.strip().removeprefix("<!--").removesuffix("-->").replace("<![CDATA[", "").replace("]]>", "").strip().rstrip(";")
    for tentativa in (t, re.sub(r",(\s*[}\]])", r"\1", t)):
        try:
            return json.loads(tentativa, strict=False)
        except (ValueError, RecursionError):
            continue
    return None


def ler(h: str) -> Documento:
    d = Documento()
    baixo = h.lower()
    if len(baixo) != len(h):  # letras que mudam de tamanho em minúsculas desalinhariam as posições
        h = baixo
    buf: list[str] = []
    ancora: list[Any] | None = None
    fora = 0  # dentro de nav/footer
    item: dict[str, str] | None = None
    espera: str | None = None  # itemprop cujo valor é o próximo texto

    def fechar_linha() -> None:
        t = espacos("".join(buf))
        buf.clear()
        if len(t) > 1 and len(d.linhas) + len(d.navegacao) < MAX_LINHAS:
            (d.navegacao if fora else d.linhas).append(t[:400])

    i = 0
    while i < len(h):
        a = h.find("<", i)
        texto = h[i : a if a >= 0 else len(h)]
        if texto:
            buf.append(texto)
            if ancora is not None:
                ancora[1].append(texto)
            if espera and item is not None and texto.strip():
                item.setdefault(espera, espacos(texto)[:200])
                espera = None
        if a < 0:
            break
        if h.startswith("<!--", a):
            f = h.find("-->", a + 4)
            if f < 0:
                break
            i = f + 3
            continue
        if a + 1 >= len(h) or not (h[a + 1].isalpha() or h[a + 1] in "/!?"):
            buf.append("<")
            i = a + 1
            continue
        f = _fim_da_tag(h, a)
        if f < 0:
            i = a + MAX_TAG if h.find(">", a) >= 0 else len(h)
            continue
        tag = h[a + 1 : f]
        i = f + 1
        fecha = tag.startswith("/")
        m = re.match(r"/?([a-zA-Z][a-zA-Z0-9]*)", tag)
        nome = m.group(1).lower() if m else ""
        if fecha:
            if nome == "a" and ancora is not None:
                if len(d.links) < MAX_LINKS:
                    d.links.append((ancora[0], espacos("".join(ancora[1]))[:120]))
                ancora = None
            if nome in _QUEBRA:
                fechar_linha()
            if nome in _SEM_TEXTO_UTIL:
                fora = max(0, fora - 1)
            continue
        at = _atributos(tag) if "=" in tag else {}
        if nome in _ESCONDE or nome == "title":
            b = baixo.find(f"</{nome}", i)
            if tag.endswith("/"):
                continue
            if b < 0:
                break
            if nome == "title" and not d.titulo:
                d.titulo = espacos(h[i:b])[:300]
            elif nome == "script" and "ld+json" in at.get("type", "").lower() and len(d.jsonld) < MAX_JSONLD:
                if (x := ler_jsonld(h[i:b])) is not None:
                    d.jsonld.append(x)
            z = h.find(">", b)
            i = z + 1 if z >= 0 else len(h)
            continue
        if nome == "meta":
            chave, valor = (at.get("property") or at.get("name") or "").lower(), espacos(at.get("content", ""))
            if chave and valor:
                d.metas.setdefault(chave, valor[:500])
        if nome in _QUEBRA:
            fechar_linha()
        if nome in _SEM_TEXTO_UTIL:
            fora += 1
        if nome == "a" and at.get("href"):
            ancora = [at["href"].strip(), []]
        if "itemscope" in tag or "itemtype" in at:
            t = at.get("itemtype", "").rstrip("/").rsplit("/", 1)[-1]
            if t in ("MenuItem", "Product"):
                item = {"tipo": t}
                if len(d.micro) < 500:
                    d.micro.append(item)
            elif t not in ("Offer", "AggregateOffer"):
                item = None
        if item is not None and (p := at.get("itemprop", "").lower()) in ("name", "price", "pricecurrency"):
            if at.get("content"):
                item.setdefault(p, espacos(at["content"])[:200])
            else:
                espera = p
    fechar_linha()
    return d
