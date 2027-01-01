"""Cardápio, produtos e preços a partir do site da empresa, sem IA.

Ordem: JSON-LD → microdados e OpenGraph → até 3 páginas e 1 PDF do próprio site → preços no texto.
Para assim que houver itens suficientes. Instagram, Linktree, iFood e afins entram só como link.
"""

from __future__ import annotations

import re
import statistics
import unicodedata
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import unquote, urljoin, urlsplit

import pandas as pd

from geomarket.subtipo import sem_cpf

from . import pdf_texto, rede
from .pagina import Documento, espacos, ler

VERSAO = 2
BASTA, MIN_ITENS, MIN_PRECOS = 5, 3, 5
MAX_ITENS, MAX_ITENS_VENDA, MAX_PAGINAS, MAX_PDFS = 60, 15, 3, 1
_PESSOA = {"person", "author", "founder", "founders", "employee", "employees", "review", "reviews", "member", "alumni", "creator", "contributor"}
_NEGOCIO = {"restaurant", "foodestablishment", "bakery", "barorpub", "brewery", "cafeorcoffeeshop", "distillery", "fastfoodrestaurant", "icecreamshop", "winery", "localbusiness", "store", "organization", "healthandbeautybusiness", "beautysalon", "hairsalon", "lodgingbusiness", "hotel", "medicalbusiness", "dentist", "automotivebusiness", "sportsactivitylocation", "exercisegym", "petstore", "grocerystore", "homeandconstructionbusiness", "professionalservice"}  # fmt: skip
# Palavras de endereço de cardápio, da mais para a menos específica. "menu" sozinho nunca prova nada: só abre a página.
_CHAVES_LINK = (("cardapio", 0), ("carta", 1), ("menu", 1), ("produtos", 2), ("catalogo", 2), ("delivery", 3), ("pedido", 3), ("servicos", 4), ("precos", 2))
_PRECO = re.compile(r"R\$\s{0,3}(\d{1,3}(?:\.\d{3})+(?:,\d{2})?|\d{1,5}(?:[.,]\d{1,2})?)(?!\d)")
# Preço que não é de produto.
_NAO_ITEM = re.compile(r"frete|entrega|taxa|parcel|\d\s*x\s|sem juros|pedido m[ií]nimo|compras? acima|acima de|subtotal|total|carrinho|economize|desconto|cupom|cashback|a partir de", re.I)
_DIFERENCIAIS = {
    "delivery": r"\bdelivery\b|entregamos|entrega em domic", "retirada no local": r"retirada (?:no|em|na)\b|take ?away|para viagem",
    "opção sem glúten": r"sem gl[uú]ten|gluten free", "opção sem lactose": r"sem lactose|zero lactose", "opção vegana": r"\bvegan[oa]s?\b",
    "opção vegetariana": r"\bvegetarian[oa]s?\b", "música ao vivo": r"m[uú]sica ao vivo", "espaço kids": r"espa[cç]o kids|[aá]rea kids|brinquedoteca",
    "estacionamento": r"\bestacionamento\b", "aceita reservas": r"fa[cç]a sua reserva|reserve sua mesa|\breservas\b", "pet friendly": r"pet ?friendly",
    "atendimento 24 horas": r"24 ?h(?:oras|rs)?\b", "aceita encomendas": r"\bencomendas?\b", "rodízio": r"\brod[ií]zio\b",
}  # fmt: skip


def limpar_pii(texto: str) -> str:
    """Tira CPF, e-mail e telefone antes de gravar ou de mandar para a IA."""
    t = sem_cpf(texto)
    t = re.sub(r"[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}", " ", t)
    return re.sub(r"(?<![\d,.$])(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]{0,2}9?\d{4}[\s.-]?\d{4}(?!\d|,\d)", " ", t)


def chave_texto(t: str) -> str:
    """Para comparar nomes: sem acento, caixa nem pontuação."""
    t = unicodedata.normalize("NFD", t)
    return " ".join(re.sub(r"[^a-z0-9]+", " ", "".join(c for c in t if not unicodedata.combining(c)).lower()).split())


def ler_preco(v: Any) -> float | None:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        n = float(v)
    else:
        t = re.sub(r"[^\d.,]", "", str(v)[:40])
        if re.fullmatch(r"\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?", t):
            t = t.replace(".", "")
        elif re.fullmatch(r"\d{1,3}(?:,\d{3})+\.\d{1,2}", t):
            t = t.replace(",", "")
        try:
            n = float(t.replace(",", "."))
        except ValueError:
            return None
    return round(n, 2) if 0 < n < 100_000 else None


@dataclass
class Achados:
    itens: list[dict[str, Any]] = field(default_factory=list)
    fonte_itens: str = ""  # jsonld | microdados | opengraph | html | pdf
    url: str = ""
    tipo: str = ""  # html | pdf | imagem | plataforma
    cozinha: str = ""
    preco_texto: str = ""
    horario: str = ""
    links_menu: list[str] = field(default_factory=list)
    redes: dict[str, str] = field(default_factory=dict)
    plataforma: str = ""
    secoes: list[str] = field(default_factory=list)
    conferido: bool = False  # um link de cardápio foi aberto e tinha itens com preço
    sinais: dict[str, Any] = field(default_factory=dict)
    _vistos: set[str] = field(default_factory=set)

    def item(self, nome: Any, preco: Any, secao: str, fonte: str) -> None:
        n = espacos(limpar_pii(str(nome or "")))[:80]
        if not 3 <= len(n) or not re.search(r"[A-Za-zÀ-ÿ]{2}", n) or len(self.itens) >= MAX_ITENS:
            return
        c = chave_texto(n)
        if c in self._vistos:
            return
        self._vistos.add(c)
        x: dict[str, Any] = {"n": n}
        if (p := ler_preco(preco)) is not None:
            x["p"] = p
        if secao:
            x["s"] = secao
            if secao not in self.secoes:
                self.secoes.append(secao)
        self.itens.append(x)
        self.fonte_itens = self.fonte_itens or fonte


def _tipos(no: dict) -> set[str]:
    t = no.get("@type")
    return {str(x).rsplit("/", 1)[-1].rsplit(":", 1)[-1].lower() for x in (t if isinstance(t, list) else [t]) if x}


def _texto(v: Any) -> str:
    if isinstance(v, list):
        return ", ".join(filter(None, (_texto(x) for x in v[:6])))
    return espacos(limpar_pii(v)) if isinstance(v, str) else ""


def _oferta(no: dict) -> Any:
    """Preço de `offers` ou do próprio nó. Moeda diferente do real não conta."""
    for o in [no, *(x if isinstance(x := no.get("offers"), list) else [x])]:
        if not isinstance(o, dict):
            continue
        spec = o.get("priceSpecification")
        for alvo in (o, spec[0] if isinstance(spec, list) and spec else spec):
            if isinstance(alvo, dict) and str(alvo.get("priceCurrency") or "BRL").upper() in ("BRL", "R$"):
                for k in ("price", "lowPrice"):
                    if ler_preco(alvo.get(k)) is not None:
                        return alvo[k]
    return None


def ler_estruturado(blocos: list[Any], a: Achados, base: str) -> None:
    """JSON-LD: Menu, MenuSection, MenuItem, Product, Offer, OfferCatalog e o próprio negócio, com `@graph` e `@id`."""
    ids: dict[str, dict] = {}
    pilha, vistos = list(blocos), 0
    while pilha and vistos < 20_000:
        x = pilha.pop()
        vistos += 1
        if isinstance(x, dict):
            if isinstance(x.get("@id"), str) and len(x) > 1:
                ids.setdefault(x["@id"], x)
            pilha.extend(v for v in x.values() if isinstance(v, (dict, list)))
        elif isinstance(x, list):
            pilha.extend(v for v in x if isinstance(v, (dict, list)))
    feitos: set[int] = set()
    fila: list[tuple[Any, str]] = [(b, "") for b in reversed(blocos)]
    vistos = 0
    while fila and vistos < 20_000:
        x, secao = fila.pop()
        vistos += 1
        if isinstance(x, list):
            fila.extend((v, secao) for v in reversed(x))
            continue
        if not isinstance(x, dict):
            continue
        if set(x) == {"@id"}:
            x = ids.get(str(x["@id"]), {})
        if id(x) in feitos:
            continue
        feitos.add(id(x))
        tipos = _tipos(x)
        if tipos & _PESSOA:
            continue
        if "menusection" in tipos or "offercatalog" in tipos:
            secao = _texto(x.get("name"))[:60] or secao
        if tipos & {"menuitem", "product"}:
            a.item(x.get("name"), _oferta(x), secao, "jsonld")
        elif tipos & {"offer"} and isinstance(x.get("itemOffered"), dict):
            alvo = x["itemOffered"]
            if not _tipos(alvo) & _PESSOA:
                a.item(alvo.get("name"), _oferta(x), secao, "jsonld")
                feitos.add(id(alvo))
        if tipos & _NEGOCIO or x.get("servesCuisine") or x.get("hasMenu"):
            a.cozinha = a.cozinha or _texto(x.get("servesCuisine"))[:80]
            a.preco_texto = a.preco_texto or _texto(x.get("priceRange"))[:40]
            a.horario = a.horario or _texto(x.get("openingHours"))[:200]
            for u in x.get("sameAs") if isinstance(x.get("sameAs"), list) else [x.get("sameAs")]:
                if isinstance(u, str):
                    _link_externo(u, a)
        for k in ("hasMenu", "menu"):
            for v in x[k] if isinstance(x.get(k), list) else [x.get(k)]:
                # Texto solto ("sim", "Ver menu") não é cardápio. Endereço ainda precisa ser conferido.
                u = v if isinstance(v, str) else v.get("url") if isinstance(v, dict) else None
                if isinstance(u, str) and re.match(r"(?:https?:/)?/\S+$", u.strip()):
                    a.links_menu.append(urljoin(base, u.strip()))
        fila.extend((v, secao) for k, v in reversed(list(x.items())) if k.lower() not in _PESSOA and isinstance(v, (dict, list)))


def _link_externo(url: str, a: Achados) -> bool:
    """Registra rede social, link da bio ou plataforma de cardápio. Nada disso é aberto."""
    reg = rede.fonte(url)
    if not reg or not url.startswith("http"):
        return False
    limpo = url.split("#")[0][:200]
    if reg["tipo"] == "cardapio" and reg["acesso"] != "proibido":
        a.plataforma = a.plataforma or limpo
    elif reg["tipo"] == "bio":
        a.redes.setdefault("link_bio", limpo)
    elif reg["tipo"] == "rede":
        # Botões de compartilhar e a página inicial da rede não são o perfil da empresa.
        caminho = urlsplit(limpo).path.strip("/")
        if caminho and not re.match(r"(?:sharer|share|dialog|plugins|tr|p|reel|explore|intent)(?:[/.]|$)", caminho):
            a.redes.setdefault(reg["nome"].lower(), limpo)
    return True


def _nota_do_link(url: str, texto: str) -> int | None:
    """Quão provável é o endereço levar a um cardápio (menor é melhor). None = não parece."""
    u = urlsplit(url)
    caminho, rotulo = chave_texto(unquote(u.path + " " + u.query)).split(), chave_texto(texto).split()
    notas = [n + (0 if p in caminho else 1) for p, n in _CHAVES_LINK if p in caminho or p in rotulo or p.rstrip("s") in caminho]
    return min(notas) if notas else None


def candidatos(d: Documento, a: Achados, base: str) -> tuple[list[str], list[str]]:
    """Páginas e PDFs do próprio site que podem ter o cardápio."""
    dono, paginas, pdfs = rede.dominio(base), {}, {}
    aqui = base.split("#")[0].rstrip("/")
    for href, texto in [*((u, "cardapio") for u in a.links_menu), *d.links]:
        if re.match(r"\s*(?:javascript|mailto|tel|data|whatsapp|#)", href, re.I):
            continue
        try:
            url = urljoin(base, href).split("#")[0]
            u = urlsplit(url)
        except ValueError:
            continue
        if u.scheme not in ("http", "https") or _link_externo(url, a) or rede.dominio(url) != dono or url.rstrip("/") == aqui:
            continue
        nota = _nota_do_link(url, texto)
        if u.path.lower().endswith(".pdf"):
            if nota is not None:
                pdfs.setdefault(url, nota)
        elif nota is not None and not re.search(r"\.(?:jpe?g|png|webp|gif|zip|docx?|xlsx?|mp4)$", u.path, re.I):
            paginas.setdefault(url, nota)
    ordenar = lambda m: sorted(m, key=lambda k: (m[k], len(k)))  # noqa: E731
    return ordenar(paginas), ordenar(pdfs)


def _titulo(linhas: list[str]) -> str:
    """Nome do prato acima do preço. Se a última linha é descrição (longa, com vírgula ou em minúscula), é a anterior."""
    ultima = linhas[-1]
    descricao = len(ultima) > 45 or "," in ultima or ultima[:1].islower()
    nome = linhas[-2] if descricao and len(linhas) > 1 else ultima
    return "" if len(nome) > 60 or _NAO_ITEM.search(nome) else nome


def itens_do_texto(linhas: list[str], a: Achados, fonte: str) -> None:
    """Nome e preço na mesma linha, ou o preço logo abaixo do nome."""
    recentes: list[str] = []
    for linha in linhas:
        achou = list(_PRECO.finditer(linha))
        if not achou and fonte == "pdf":  # cardápio impresso costuma omitir o R$: "Pizza calabresa ..... 49,90"
            m = re.search(r"(?<![\d.,/])(\d{1,3},\d{2})\s*$", linha)
            achou = [m] if m else []
        if not achou:
            if re.search(r"[A-Za-zÀ-ÿ]{3}", linha):
                recentes = [*recentes[-2:], linha]
            continue
        if _NAO_ITEM.search(linha):
            continue
        ini = 0
        for m in achou:
            nome = re.sub(r"^[\s\-–—:.|•*,)]+|[\s\-–—:.|•*,(_]+$", "", linha[ini : m.start()])
            ini = m.end()
            if len(nome) < 3 and len(achou) == 1 and recentes:
                nome = _titulo(recentes)
            if 3 <= len(nome) <= 80:
                a.item(nome, m.group(1), "", fonte)
        recentes = []


def _ler_documento(d: Documento, a: Achados, url: str) -> int:
    """Soma o que uma página tem. Devolve quantos itens novos vieram dela."""
    antes = len(a.itens)
    ler_estruturado(d.jsonld, a, url)
    for m in d.micro:
        if m.get("name") and str(m.get("pricecurrency") or "BRL").upper() == "BRL":
            a.item(m["name"], m.get("price"), "", "microdados")
    og = d.metas.get("product:price:amount") or d.metas.get("og:price:amount")
    if og and d.metas.get("og:title") and (d.metas.get("product:price:currency") or d.metas.get("og:price:currency") or "BRL").upper() == "BRL":
        a.item(d.metas["og:title"], og, "", "opengraph")
    if len(a.itens) - antes < BASTA:
        itens_do_texto(d.linhas, a, "html")
    return len(a.itens) - antes


def explorar(html: str, url: str, r: rede.Rede | None = None) -> tuple[Achados, Documento, str]:
    """Lê a página inicial e, se preciso, as páginas de cardápio do mesmo site. Nunca lança.

    Devolve também o texto (sem dados pessoais) das páginas lidas, para o resumo por IA.
    """
    d = ler(html)
    a = Achados()
    a.sinais = extrair_sinais_digitais(html, d.links)
    n = _ler_documento(d, a, url)
    if n >= MIN_ITENS:
        a.url, a.tipo = url, "html"
    textos = [d.resumo, *d.linhas]
    paginas, pdfs = candidatos(d, a, url)
    dono = rede.dominio(url)
    if r is not None and n < BASTA:
        vistos, abertas = set(), 0
        while paginas and abertas < MAX_PAGINAS and len(a.itens) < BASTA:
            alvo = paginas.pop(0)
            if alvo in vistos:
                continue
            vistos.add(alvo)
            abertas += 1
            try:
                p = r.abrir(alvo, dono)
            except rede.Recusa:
                continue
            d2 = ler(p.texto)
            novos = _ler_documento(d2, a, p.url)
            a.conferido = a.conferido or any("p" in x for x in a.itens[len(a.itens) - novos :] if novos)
            textos += d2.linhas
            if novos and not a.url:
                a.url, a.tipo = p.url, "html"
            _, outros = candidatos(d2, a, p.url)
            pdfs += [x for x in outros if x not in pdfs]
        for alvo in pdfs[:MAX_PDFS] if len(a.itens) < BASTA else []:
            try:
                p = r.abrir(alvo, dono, pdf=True)
            except rede.Recusa:
                continue
            texto = pdf_texto.extrair(p.corpo) if p.tipo == "pdf" else None
            if texto is None:
                continue
            if len(texto.strip()) < 40:  # digitalizado: fica só o endereço
                if not a.url:
                    a.url, a.tipo = p.url, "imagem"
                continue
            linhas = [espacos(x) for x in texto.splitlines() if x.strip()]
            antes = len(a.itens)
            itens_do_texto(linhas, a, "pdf")
            textos += linhas
            if len(a.itens) > antes:
                a.url, a.tipo, a.conferido = p.url, "pdf", True
    if not a.url and a.plataforma:
        a.url, a.tipo = a.plataforma, "plataforma"
    return a, d, "\n".join(dict.fromkeys(limpar_pii("\n".join(textos)).split("\n")))[:6000]


def _reais(v: float) -> str:
    return "R$ " + f"{v:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".").removesuffix(",00")


def montar(a: Achados, texto: str, resumo: str = "", origem_resumo: str = "", cozinha: str = "") -> dict[str, Any]:
    """Campos de `extra`: a ficha completa e os textos curtos que a planilha já mostra."""
    precos = [x["p"] for x in a.itens if "p" in x]
    tem = len(a.itens) >= MIN_ITENS or a.conferido
    ficha: dict[str, Any] = {"v": VERSAO, "cardapio": {"tem": tem, "url": a.url or None, "tipo": a.tipo or None, "qtd": len(a.itens), "itens": a.itens}}
    if len(precos) >= MIN_PRECOS:
        ficha["preco"] = {"min": min(precos), "mediana": round(statistics.median(precos), 2), "max": max(precos)}
    if resumo:
        ficha["resumo"] = resumo
    if dif := [nome for nome, pat in _DIFERENCIAIS.items() if re.search(pat, texto, re.I)]:
        ficha["diferenciais"] = dif
    origem = {k: v for k, v in (("cardapio", a.fonte_itens), ("resumo", origem_resumo)) if v}
    if origem:
        ficha["origem"] = origem
    if a.sinais:
        ficha["sinais"] = a.sinais
    out: dict[str, Any] = {"ficha": ficha, "cozinha": a.cozinha or cozinha, "horario": a.horario, **a.redes}
    if tem:
        out["cardapio"] = f"{len(a.itens)} itens" if len(a.itens) >= MIN_ITENS else a.url
        out["produtos"] = "; ".join(x["n"] + (f" ({_reais(x['p'])})" if "p" in x else "") for x in a.itens[:8])[:500]
    elif a.url:
        out["cardapio"] = a.url
    # Só a faixa que o próprio site declara. A calculada do cardápio fica na ficha, que é de outro nível.
    if re.fullmatch(r"\${1,4}|R\$\s?[\d.,]+(?:\s*[-–a]\s*(?:R\$\s?)?[\d.,]+)?", a.preco_texto):
        out["preco"] = a.preco_texto
    return {k: v for k, v in out.items() if v}



_DELIVERY_DOMINIOS = {
    "ifood": ("ifood.com.br",),
    "rappi": ("rappi.com.br",),
    "anota_ai": ("anota.ai", "pedido.anota.ai"),
    "goomer": ("goomer.app",),
    "cardapio_web": ("cardapioweb.com",),
    "99food": ("99food.com",),
    "aiqfome": ("aiqfome.com",),
    "delivery_much": ("deliverymuch.com.br",),
}
_TECH_ASSINATURAS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("wordpress", re.compile(r"wp-content/|wp-includes/|wordpress", re.I)),
    ("woocommerce", re.compile(r"woocommerce", re.I)),
    ("shopify", re.compile(r"cdn\.shopify\.com|shopify\.com/s/", re.I)),
    ("nuvemshop", re.compile(r"nuvemshop|tiendanube|d26lpennugtm8s\.cloudfront\.net", re.I)),
    ("vtex", re.compile(r"vteximg\.com\.br|vtexassets\.com", re.I)),
    ("wix", re.compile(r"static\.wixstatic\.com|wix\.com", re.I)),
    ("google_analytics", re.compile(r"googletagmanager\.com|gtag\(|google-analytics\.com", re.I)),
    ("meta_pixel", re.compile(r"connect\.facebook\.net/.*/fbevents\.js|fbq\(", re.I)),
    ("rd_station", re.compile(r"d335luupugsy2\.cloudfront\.net|rdstation", re.I)),
)


def extrair_sinais_digitais(html: str, links: list[tuple[str, str]] | None = None) -> dict[str, Any]:
    """Extrai sinais digitais passivos do HTML da própria empresa (0 requisições extras, sem PII).

    Detecta presença de link de WhatsApp, plataformas de delivery (só link) e stack tecnológico.
    """
    trecho = (html or "")[:120_000]
    hrefs = [h.lower() for h, _ in (links or []) if h]
    whatsapp = any(
        ("wa.me/" in h or "api.whatsapp.com" in h or "whatsapp.com/send" in h) for h in hrefs
    ) or bool(re.search(r"https?://(?:wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)/", trecho, re.I))
    delivery: list[str] = []
    blob_links = " ".join(hrefs) + " " + trecho[:40_000].lower()
    for nome, doms in _DELIVERY_DOMINIOS.items():
        if any(d in blob_links for d in doms):
            delivery.append(nome)
    tech = [nome for nome, pat in _TECH_ASSINATURAS if pat.search(trecho)]
    out: dict[str, Any] = {}
    if whatsapp:
        out["whatsapp"] = True
    if delivery:
        out["delivery"] = delivery[:5]
    if tech:
        out["tech"] = tech[:6]
    return out

def para_venda(extra: dict[str, Any]) -> dict[str, Any]:
    """Ficha do registro vendido: menos itens, para não aumentar os blocos cifrados."""
    f = extra.get("ficha")
    if not isinstance(f, dict) or not isinstance(f.get("cardapio"), dict):
        return extra
    return {**extra, "ficha": {**f, "cardapio": {**f["cardapio"], "itens": (f["cardapio"].get("itens") or [])[:MAX_ITENS_VENDA]}}}


def faixas_de_preco(extras: pd.Series) -> pd.Series:
    """`$`, `$$` ou `$$$` conforme a mediana da empresa contra a do mesmo subtipo (ao menos 5 empresas)."""
    grupos: dict[int, list[float]] = {}
    dono: dict[Any, tuple[int, float]] = {}
    for i, x in extras.items():
        if not isinstance(x, dict):
            continue
        preco, sub = (x.get("ficha") or {}).get("preco"), (x.get("subtipo") or {}).get("id")
        if preco and sub:
            grupos.setdefault(sub, []).append(preco["mediana"])
            dono[i] = (sub, preco["mediana"])
    ref = {s: statistics.median(v) for s, v in grupos.items() if len(v) >= 5}
    out = extras.copy()
    for i, (sub, m) in dono.items():
        f = {**out[i]["ficha"], "preco": {k: v for k, v in out[i]["ficha"]["preco"].items() if k != "faixa"}}
        if sub in ref:
            razao = m / ref[sub]
            f["preco"]["faixa"] = "$" if razao < 0.75 else "$$" if razao <= 1.35 else "$$$"
        out[i] = {**out[i], "ficha": f}
    return out
