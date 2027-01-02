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
from urllib.parse import parse_qs, quote_plus, urlparse

from . import b_sites, privacidade_cc
from .rede import Recusa

MAX_TEXTO = 7000
RESERVA_LINKS = 1000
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
        stats["duckduckgo_tentativas"] = stats.get("duckduckgo_tentativas", 0) + 1
        p = rede.abrir(url, "html.duckduckgo.com")
        corpo = p.texto if p is not None else ""
    except Exception as e:  # noqa: BLE001
        _BUSCA_PARADA[0] = True
        motivo = str(e).lower() if isinstance(e, Recusa) else ""
        bloqueio = any(x in motivo for x in ("403", "429", "401", "202", "robots", "captcha"))
        stats["busca_publica"] = "bloqueada" if bloqueio else "indisponível"
        stats["duckduckgo_motivo"] = str(e)[:80] if isinstance(e, Recusa) else type(e).__name__
        if bloqueio:
            stats["duckduckgo_bloqueadas"] = stats.get("duckduckgo_bloqueadas", 0) + 1
        return None
    baixo = corpo[:20000].lower()
    if not corpo or any(x in baixo for x in ("captcha", "anomaly", "challenge", "unusual traffic")):
        _BUSCA_PARADA[0] = True
        stats["busca_publica"] = "bloqueada"
        stats["duckduckgo_motivo"] = "resposta vazia" if not corpo else "captcha ou bloqueio na página"
        stats["duckduckgo_bloqueadas"] = stats.get("duckduckgo_bloqueadas", 0) + 1
        return None
    stats["paginas_busca"] = stats.get("paginas_busca", 0) + 1
    stats["busca_publica"] = "ok"
    return ("busca", corpo)


_RELEVANTE = re.compile(
    r"avalia|nota\b|notas\b|estrel|rating|review|coment|opini|★|☆|⭐|"
    r"\b[1-5](?:[.,]\d)?\s*(?:/|de|out of)\s*5\b|permanentemente|permanently closed|fechad|closed|encerr|"
    r"instagram|ifood|rappi|delivery|card[aá]pio|datepublished",
    re.I,
)
_AVALIACAO = re.compile(r"avalia|nota\b|estrel|rating|review|★|☆|⭐|permanentemente|permanently closed|\b[1-5](?:[.,]\d)?\s*(?:/|de|out of)\s*5\b", re.I)


def _limpar_pessoal(t: str) -> str:
    t = _CPF.sub(" ", t)
    t = _EMAIL.sub(" ", t)
    t = _FONE.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


def _dados_estruturados(bruto: str) -> list[str]:
    """Só a nota agregada do JSON-LD. Nunca o texto da avaliação ou o nome de quem avaliou."""
    out: list[str] = []

    def andar(x: Any, fundo: int = 0) -> None:
        if fundo > 6 or len(out) >= 6:
            return
        if isinstance(x, list):
            for i in x[:30]:
                andar(i, fundo + 1)
        elif isinstance(x, dict):
            ag = x.get("aggregateRating")
            if isinstance(ag, dict):
                campos = {k: ag[k] for k in ("ratingValue", "ratingCount", "reviewCount", "bestRating") if isinstance(ag.get(k), (str, int, float))}
                if campos:
                    out.append("Nota agregada: " + json.dumps(campos, ensure_ascii=False))
            for k, v in x.items():
                if k not in ("author", "review", "reviews") and isinstance(v, (dict, list)):
                    andar(v, fundo + 1)

    for m in re.finditer(r"(?is)<script[^>]*application/ld\+json[^>]*>(.*?)<\/script>", bruto or ""):
        try:
            andar(json.loads(m.group(1)))
        except (ValueError, TypeError):
            continue
    return [_limpar_pessoal(x) for x in out]


def _links(bruto: str) -> list[str]:
    out: list[str] = []
    padrao = re.compile(r"instagram\.com|ifood\.com|rappi\.|aiqfome|anota\.ai|cardapioweb|goomer|menudino|delivery", re.I)
    for m in re.finditer(r"""(?i)href\s*=\s*["']([^"']+)["']""", bruto or ""):
        u = _html.unescape(m.group(1))
        try:
            q = urlparse(u)
            if "duckduckgo.com" in (q.hostname or "") or u.startswith("//duckduckgo"):
                u = parse_qs(q.query).get("uddg", [u])[0]
            if u.startswith(("http://", "https://")) and padrao.search(u):
                u = u.split("#")[0][:240]
                if u not in out and "@" not in (urlparse(u).netloc or ""):
                    out.append(u)
        except ValueError:
            continue
        if len(out) >= 8:
            break
    return out


def _trechos(t: str) -> list[tuple[int, int, int]]:
    """Janelas do texto em volta de notas e avaliações: (prioridade, início, fim), sem sobreposição."""
    janelas: list[list[int]] = []
    for m in _RELEVANTE.finditer(t):
        ini, fim = max(0, m.start() - 160), min(len(t), m.end() + 220)
        pri = 0 if _AVALIACAO.search(m.group(0)) else 1
        if janelas and ini <= janelas[-1][1] and fim - janelas[-1][0] <= 900:
            janelas[-1][1] = max(janelas[-1][1], fim)
            janelas[-1][2] = min(janelas[-1][2], pri)
        else:
            if janelas and ini < janelas[-1][1]:
                ini = janelas[-1][1]
            janelas.append([ini, fim, pri])
    return [(p, i, f) for i, f, p in janelas]


def prompt_leitura(nome: str, cidade: str, paginas: list[tuple[str, str]]) -> str:
    """Até MAX_TEXTO caracteres, dando prioridade aos trechos de nota e avaliação de todas as páginas."""
    textos = [texto_limpo(bruto) for _, bruto in paginas]
    prefixos = [f"[Fonte: {origem}]\n" for origem, _ in paginas]
    links: list[str] = []
    for _, bruto in paginas:
        for u in _links(bruto):
            if u not in links:
                links.append(u)
    linha_links = ""
    for u in links:
        prox = (linha_links + " " if linha_links else "[Links da página] ") + u
        if len(prox) > RESERVA_LINKS:
            break
        linha_links = prox
    limite = MAX_TEXTO - sum(len(x) + 2 for x in prefixos) - (len(linha_links) + 2 if linha_links else 0)
    limite = max(0, limite)

    escolhidos: dict[int, list[tuple[int, str]]] = {i: [] for i in range(len(paginas))}
    candidatos: list[tuple[int, int, int, str]] = []
    for i, (_, bruto) in enumerate(paginas):
        for e in _dados_estruturados(bruto):
            candidatos.append((-1, i, -1, e))
        t = textos[i]
        for pri, ini, fim in _trechos(t):
            candidatos.append((pri, i, ini, t[ini:fim]))
        if t:
            candidatos.append((2, i, 0, t[:500]))
    candidatos.sort(key=lambda c: (c[0], c[2], c[1]))
    usado = 0
    for pri, i, ini, trecho in candidatos:
        # O começo da página só entra no que sobrou e sem repetir trechos já escolhidos.
        if pri == 2 and any(j < 500 for j, _ in escolhidos[i] if j >= 0):
            continue
        resta = limite - usado
        if resta <= 20:
            break
        trecho = trecho[: resta - 5]
        escolhidos[i].append((ini, trecho))
        usado += len(trecho) + 5
    partes = []
    for i in range(len(paginas)):
        if escolhidos[i]:
            partes.append(prefixos[i] + " … ".join(t for _, t in sorted(escolhidos[i], key=lambda x: x[0])))
    if linha_links:
        partes.append(linha_links)
    corpo = "\n\n".join(partes)[:MAX_TEXTO]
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


def resumo_leitura(stats: dict[str, Any]) -> dict[str, Any]:
    """Só contadores e situação das fontes; nenhum nome, texto de página ou dado pessoal."""
    n = lambda k: int(stats.get(k) or 0)  # noqa: E731
    ddg = stats.get("busca_publica") or "nao_tentada"
    if ddg == "bloqueada" and n("paginas_busca"):
        ddg = "bloqueada_apos_ok"
    elif ddg == "indisponível" and n("paginas_busca"):
        ddg = "indisponivel_apos_ok"
    return {
        "paginas_buscadas": n("paginas_site") + n("paginas_cc") + n("paginas_busca"),
        "paginas_site": n("paginas_site"),
        "paginas_cc": n("paginas_cc"),
        "paginas_busca": n("paginas_busca"),
        "duckduckgo": ddg,
        "duckduckgo_tentativas": n("duckduckgo_tentativas"),
        "duckduckgo_ok": n("paginas_busca"),
        "duckduckgo_bloqueadas": n("duckduckgo_bloqueadas"),
        "duckduckgo_motivo": str(stats.get("duckduckgo_motivo") or "")[:80],
        "gemini_chamadas": n("gemini_chamadas"),
        "gemini_timeouts": n("gemini_timeouts"),
        "gemini_429": n("gemini_429"),
        "gemini_modelo": str(stats.get("gemini_modelo") or ""),
        "groq_chamadas": n("groq_chamadas"),
        "groq_timeouts": n("groq_timeouts"),
        "groq_429": n("groq_429"),
        "leituras_ia": n("leituras_ia"),
        "notas_leitura_gemini": n("notas_leitura_gemini"),
        "notas_leitura_groq": n("notas_leitura_groq"),
    }
