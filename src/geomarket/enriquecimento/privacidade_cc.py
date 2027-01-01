"""Privacidade do conteúdo vindo do Common Crawl: só dados da empresa."""

from __future__ import annotations

import html as _h
import json
import re
from typing import Any
from urllib.parse import parse_qs, unquote, urljoin, urlsplit, urlunsplit

from . import cardapio, pagina, rede

_PESSOAL_CHAVES = cardapio._PESSOA | {
    "founder", "cofounder", "owner", "owners", "director", "authors", "givenname", "familyname", "additionalname",
    "honorificprefix", "honorificsuffix", "jobtitle", "contactpoint", "telephone", "faxnumber", "email", "emails",
    "telefone", "telefones", "fone", "fone1", "fone2", "celular", "phone", "cpf", "taxid", "vatid",
    "publisher", "actor", "attendee", "performer", "agent", "colleague", "knows", "parents", "children", "spouse",
    "proprietario", "proprietário", "responsavel", "sócio", "socio", "socios", "autor", "autor_nome",
}
_CANAIS = {"instagram", "whatsapp"}
_SOCIAIS = {"facebook", "link_bio", "twitter", "x", "linkedin", "youtube", "tiktok"}

_EMAIL = re.compile(r"[\w.+-]{1,64}\s*(?:@|\[at\]|\(at\)|\[arroba\]|\(arroba\))\s*[\w-]{1,63}(?:\s*(?:\.|\[dot\]|\(dot\))\s*[\w-]{1,63}){1,4}", re.I)
_FONES = [
    re.compile(r"(?<!\d)(?:0800|0300|0500|0900)[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)"),
    re.compile(r"\b(?:tel(?:efone)?s?|fone|cel(?:ular)?|whats?app|zap|contato|phone|fax)\b\.?\s*[:\-]?\s*\+?\d[\d\s().-]{6,}\d", re.I),
    re.compile(r"(?<![\d,.])(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]{0,2}9?\d{4}[\s.-]?\d{4}(?!\d|[.,]\d)"),
    re.compile(r"(?<![\d,.])9?\d{4}[-.]\d{4}(?!\d|[.,]\d)"),
    re.compile(r"(?<!\d)\+?\d{8,15}(?!\d)"),
    re.compile(r"(?<!\d)cpf\b[^\n\d]{0,12}[\d.\-\s]{8,}", re.I),
]
_MAI = "A-ZÁÀÂÃÉÊÍÓÔÕÚÜÇ"
_MIN = "a-záàâãéêíóôõúüç"
_NOME = rf"[{_MAI}][{_MIN}]+(?:\s+(?:(?:d[aeo]s?|e)\s+)?[{_MAI}][{_MIN}]+){{0,4}}"
_TODOS = rf"[{_MAI}]{{2,}}(?:\s+(?:(?:D[AEO]S?|E)\s+)?[{_MAI}]{{2,}}){{1,4}}"
_ROTULOS = (
    r"propriet[aá]ri[oa]s?|don[oa]s?|fundador(?:a|es|as)?|cofundador(?:a)?|fundad[oa]\s+pel[oa]|fundad[oa]\s+por|"
    r"criad[oa]\s+por|administrad[oa]\s+por|s[oó]ci[oa]s?(?:[- ](?:administrador|propriet[aá]ri[oa]|fundador)[a]?)?|"
    r"respons[aá]vel(?:\s+t[eé]cnic[oa])?|gerente|diretor(?:a)?|chef(?:e)?|autor(?:a)?|escrit[oa]\s+por|"
    r"publicad[oa]\s+por|fale\s+com|falar\s+com|procure\s+por|atendente|dr\.|dra\.|sr\.|sra\.|senhor|senhora|"
    r"meu\s+nome\s+[eé]|me\s+chamo|sou\s+[oa]|depoimento\s+de"
)
_PADROES_NOME = [
    re.compile(rf"(?i:\b(?:{_ROTULOS}))\s*[:\-–,]?\s*({_NOME})"),
    re.compile(rf"(?i:\b(?:{_ROTULOS}))\s*[:\-–]\s*({_TODOS})"),
]
_SO_ROTULO = re.compile(rf"(?i)^\s*(?:{_ROTULOS})\s*[:\-–]?\s*$")
_SO_NOME = re.compile(rf"^\s*(?:{_NOME}|{_TODOS})\s*$")
_LINK_PESSOAL = re.compile(r"\b(pessoal|particular|pessoas|propriet[aá]ri[oa]|don[oa]|fundador[a]?|gerente|dr\.?|dra\.?)\b", re.I)


def pessoa_natural(row: Any) -> bool:
    """True = não pode usar o Common Crawl. Sem a marca explícita de PJ (pn falso), bloqueia."""
    pn = getattr(row, "pn", None)
    for k in ("natureza", "natureza_juridica"):
        v = getattr(row, k, None)
        if v is not None and str(v).strip().lower() not in ("", "nan", "none", "<na>"):
            nat = re.sub(r"\.0$", "", str(v).strip()).replace("-", "")
            if nat in ("2135", "2305") or nat.startswith("4"):
                return True
    tipo = getattr(row, "tipo", None)
    if isinstance(tipo, str) and tipo.strip().lower() in ("pn", "mei"):
        return True
    if isinstance(pn, bool):
        return pn
    # numpy.bool_ e similares
    if type(pn).__name__ == "bool_" :
        return bool(pn)
    return True


def _tipos(x: dict) -> set[str]:
    return cardapio._tipos(x)


def _coletar(x: Any, nomes: set[str], pessoal: bool = False, prof: int = 0) -> None:
    if prof > 40:
        return
    if isinstance(x, list):
        for v in x:
            _coletar(v, nomes, pessoal, prof + 1)
        return
    if isinstance(x, str):
        if pessoal and 3 <= len(x.strip()) <= 100:
            nomes.add(pagina.espacos(x))
        return
    if not isinstance(x, dict):
        return
    pessoal = pessoal or bool(_tipos(x) & cardapio._PESSOA)
    for k, v in x.items():
        kl = str(k).lower()
        if kl in ("name", "alternatename", "givenname", "familyname", "additionalname") and pessoal:
            _coletar(v, nomes, True, prof + 1)
        elif kl in (cardapio._PESSOA | {"owner", "owners", "director", "authors", "cofounder"}):
            _coletar(v, nomes, True, prof + 1)
        elif isinstance(v, dict | list):
            _coletar(v, nomes, False, prof + 1)


def _de_texto(t: str, nomes: set[str]) -> None:
    for p in _PADROES_NOME:
        for m in p.finditer(t):
            nomes.add(pagina.espacos(m.group(1)))


def texto(t: str, nomes: set[str] | None = None) -> str:
    t = _h.unescape(t)
    t = _EMAIL.sub(" ", t)
    t = cardapio.limpar_pii(t)
    for n in sorted(nomes or (), key=len, reverse=True):
        if len(n) >= 3:
            t = re.sub(rf"(?<!\w){re.escape(n)}(?!\w)", " ", t, flags=re.I)
    t = _EMAIL.sub(" ", t)
    t = cardapio.limpar_pii(t)
    for p in _FONES:
        t = p.sub(" ", t)
    return pagina.espacos(t)


def _url_pessoal(u: str, nomes: set[str] | None = None) -> bool:
    d = unquote(u)
    if "@" in d or _EMAIL.search(d):
        return True
    baixo = d.lower()
    for n in nomes or ():
        if len(n) >= 3:
            partes = [p for p in re.split(r"\W+", n.lower()) if p]
            compacto = re.sub(r"[^a-z0-9áàâãéêíóôõúüç]", "", baixo)
            if n.lower() in baixo or (len(partes) > 1 and "".join(partes) in compacto):
                return True
    caminho = urlsplit(d).path if "://" in d else d
    return bool(re.search(r"(?<!\d)(?:\d{3}\.\d{3}\.\d{3}-\d{2}|\d{10,15}|\d{2}[- ]\d{4,5}[- ]\d{4})(?!\d)", caminho))


def whatsapp(u: str) -> str:
    """Número de um link de WhatsApp da página da empresa, ou vazio."""
    try:
        p = urlsplit(u)
    except ValueError:
        return ""
    h = (p.hostname or "").lower()
    n = ""
    if h == "wa.me":
        n = p.path.strip("/")
    elif h in ("api.whatsapp.com", "web.whatsapp.com", "whatsapp.com", "www.whatsapp.com") and p.path.strip("/") == "send":
        n = (parse_qs(p.query).get("phone") or [""])[0]
    n = n.lstrip("+")
    return n if re.fullmatch(r"\d{8,15}", n) else ""


def url(u: Any, base: str = "", nomes: set[str] | None = None) -> str:
    """Remove parâmetros e fragmentos; descarta canais pessoais."""
    if not isinstance(u, str) or not u.strip():
        return ""
    u = u.strip()
    if re.match(r"(?:javascript|mailto|tel|data|sms|whatsapp):", u, re.I):
        return ""
    try:
        abs_ = urljoin(base, u) if base else u
        p = urlsplit(abs_)
    except ValueError:
        return ""
    if p.scheme not in ("http", "https") or not p.hostname or p.username or p.password:
        return ""
    h = p.hostname.lower().removeprefix("www.")
    if n := whatsapp(abs_):
        return f"https://wa.me/{n}"
    caminho = p.path
    limpo = urlunsplit((p.scheme, p.netloc, caminho, "", ""))
    if h in ("facebook.com", "fb.com", "m.facebook.com", "wa.me", "whatsapp.com", "api.whatsapp.com", "web.whatsapp.com",
             "linktr.ee", "beacons.ai", "bio.site"):  # fmt: skip
        return ""
    if h in ("instagram.com", "instagr.am"):
        partes = [x for x in caminho.split("/") if x]
        if len(partes) != 1 or partes[0].lower() in ("p", "reel", "reels", "explore", "stories", "accounts"):
            return ""
    if _url_pessoal(limpo, nomes):
        return ""
    return limpo


def _estruturado(x: Any, base: str, nomes: set[str], prof: int = 0) -> Any:
    if prof > 40:
        return None
    if isinstance(x, list):
        return [y for v in x if (y := _estruturado(v, base, nomes, prof + 1)) is not None]
    if isinstance(x, dict):
        if _tipos(x) & cardapio._PESSOA:
            return None
        out = {}
        for k, v in x.items():
            kl = str(k).lower()
            if kl in _PESSOAL_CHAVES:
                continue
            y = _estruturado(v, base, nomes, prof + 1)
            if y is not None:
                out[k] = y
        return out
    if isinstance(x, str):
        if re.match(r"^(?:https?://|mailto:|tel:)", x.strip(), re.I):
            return url(x, base, nomes) or None
        return texto(x, nomes)
    if isinstance(x, int | float) and not isinstance(x, bool):
        # CPF ou telefone gravado como número.
        if isinstance(x, int) and len(str(abs(x))) >= 10:
            return None
    return x


def _empresa_combina(link: str, base: str, empresa: Any) -> bool:
    """Instagram só quando o perfil parece o da própria empresa."""
    h = urlsplit(link).hostname or ""
    if not h.endswith("instagram.com") and h != "instagr.am":
        return True
    perfil = re.sub(r"[^a-z0-9]", "", cardapio.chave_texto(unquote(urlsplit(link).path)))
    if not perfil:
        return False
    candidatos = []
    dom = rede.dominio(base) if base else ""
    if dom:
        candidatos.append(dom.split(".")[0])
    for k in ("fantasia", "razao"):
        v = getattr(empresa, k, None)
        if isinstance(v, str) and v.strip():
            candidatos.append(v)
    normal = lambda s: re.sub(r"[^a-z0-9]", "", cardapio.chave_texto(s))  # noqa: E731
    genericos = {"ltda", "restaurante", "comercio", "servicos", "empresa", "oficial", "loja", "brasil", "eireli", "alimentos"}
    for c in candidatos:
        n = normal(c)
        if len(n) >= 3 and (n in perfil or (len(perfil) >= 4 and perfil in n)):
            return True
        for palavra in cardapio.chave_texto(c).split():
            if len(palavra) >= 4 and palavra not in genericos and palavra in perfil:
                return True
    return False


def preparar(html: str, base: str, empresa: Any = None) -> tuple[str, set[str]]:
    """Reconstrói a página só com o que os extratores precisam, já sem dados pessoais."""
    d = pagina.ler(html)
    nomes: set[str] = set()
    for j in d.jsonld:
        _coletar(j, nomes)
    for k in ("author", "article:author", "twitter:creator", "dc.creator"):
        if v := d.metas.get(k):
            if not v.startswith("http"):
                nomes.add(v)
    linhas = [*d.linhas, *d.navegacao]
    for t in [d.resumo, *linhas, *[m for m in d.metas.values()], *[lk[1] for lk in d.links]]:
        _de_texto(t, nomes)
    for seq in (d.linhas, d.navegacao):
        for i, t in enumerate(seq[:-1]):
            if _SO_ROTULO.match(t) and _SO_NOME.match(seq[i + 1]):
                nomes.add(pagina.espacos(seq[i + 1]))

    # Também tira o primeiro nome ou sobrenome quando aparece sozinho.
    partes = {parte for n in nomes for parte in n.split() if len(parte) >= 3 and parte.lower() not in {"das", "dos", "del", "ltda"}}
    nomes |= partes

    e = lambda s: _h.escape(s, quote=True)  # noqa: E731
    limpa = lambda s: texto(s, nomes)  # noqa: E731

    cab = [f"<title>{e(limpa(d.titulo))}</title>"] if d.titulo else []
    metas_ok = {"description", "og:title", "og:description", "product:price:amount", "og:price:amount",
                "product:price:currency", "og:price:currency"}  # fmt: skip
    for k, v in d.metas.items():
        if k in metas_ok:
            cab.append(f'<meta property="{e(k)}" content="{e(limpa(v))}">')
    links: list[tuple[str, str]] = []
    for href, rotulo in d.links:
        u = url(href, base, nomes)
        if not u:
            continue
        if _LINK_PESSOAL.search(rotulo) and ("wa.me/" in u or "instagram.com/" in u or "instagr.am/" in u):
            continue
        if not _empresa_combina(u, base, empresa):
            continue
        links.append((u, limpa(rotulo)))

    estrut = _estruturado(d.jsonld, base, nomes) or []

    def filtrar_canais(x: Any) -> Any:
        if isinstance(x, list):
            return [y for v in x if (y := filtrar_canais(v)) is not None]
        if isinstance(x, dict):
            return {k: filtrar_canais(v) for k, v in x.items()}
        if isinstance(x, str) and x.startswith(("http://", "https://")) and not _empresa_combina(x, base, empresa):
            return None
        return x

    for j in filtrar_canais(estrut) or []:
        js = json.dumps(j, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e")
        cab.append("<script type=\"application/ld+json\">" + js + "</" + "script>")

    corpo = [f"<p>{e(t2)}</p>" for t in d.linhas if (t2 := limpa(t))]
    corpo.append("<nav>" + "".join(f"<p>{e(t2)}</p>" for t in d.navegacao if (t2 := limpa(t))) + "</nav>")
    for m in d.micro:
        props = "".join(f'<span itemprop="{e(k)}" content="{e(limpa(v))}"></span>' for k, v in m.items() if k in ("name", "price", "pricecurrency"))
        corpo.append(f'<div itemscope itemtype="https://schema.org/{e(m.get("tipo", "Product"))}">{props}</div>')
    corpo += [f'<a href="{e(u)}">{e(t)}</a>' for u, t in links]

    # Preserva só os sinais de tecnologia e delivery, sem trazer scripts ou HTML original.
    sinais = cardapio.extrair_sinais_digitais(html, [])
    marcas = []
    assinaturas = {
        "wordpress": "wp-content/", "woocommerce": "woocommerce", "shopify": "shopify", "nuvemshop": "nuvemshop",
        "vtex": "vtex", "wix": "wix", "google_analytics": "googletagmanager.", "meta_pixel": "fbq(", "rd_station": "rdstation",
    }  # fmt: skip
    for t in sinais.get("tech", []):
        if t in assinaturas:
            marcas.append(assinaturas[t])
    if "wp-content" in html and "wp-content/" not in marcas:
        marcas.append("wp-content/")
    for t in sinais.get("delivery", []):
        marcas.append(cardapio._DELIVERY_DOMINIOS[t][0])
    if marcas:
        cab.append(f'<meta name="x-sinais" content="" data-s="{e(" ".join(marcas))}">')
    return f"<html><head>{''.join(cab)}</head><body>{''.join(corpo)}</body></html>", nomes


_REMOVER_FINAL = _PESSOAL_CHAVES | _SOCIAIS | {"html", "warc", "raw", "conteudo_html"}


def resultado(x: Any, nomes: set[str] | None = None, chave: str = "", base: str = "") -> Any:
    """Última limpeza do que será gravado a partir de uma página do Common Crawl."""
    if isinstance(x, dict):
        out = {}
        for k, v in x.items():
            kl = str(k).lower()
            if kl in _REMOVER_FINAL:
                continue
            if kl == "whatsapp" and not isinstance(v, bool):
                if isinstance(v, str) and re.fullmatch(r"\d{8,15}", v):
                    out[k] = v
                continue
            if kl == "captura_em":
                out[k] = v
                continue
            y = resultado(v, nomes, kl, base)
            if y is None and kl in ("instagram",):
                continue
            out[k] = y
        return out
    if isinstance(x, list):
        return [y for v in x if (y := resultado(v, nomes, chave, base)) is not None]
    if isinstance(x, str):
        if re.match(r"^https?://", x.strip(), re.I):
            return url(x, base, nomes) or None
        return texto(x, nomes)
    return x
