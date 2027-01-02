"""Coletor piloto escalável: sites próprios das empresas, concorrente entre domínios.

Desenho para milhões de CNPJ:
  - concorrência ENTRE domínios (threads), N configurável; teto de código 200; padrão do piloto baixo;
  - >= 2 s entre requisições ao MESMO domínio (Crawl-delay respeitado até 10 s), no máximo 3 páginas por domínio,
    sem seguir links para fora do domínio, revisita do mesmo domínio só depois de 30 dias, robots.txt obrigatório;
  - shards por UF e por hash do CNPJ (até 20 jobs paralelos); no piloto 1 shard e ~50 domínios por execução;
  - elegíveis: PJ, não MEI, não 2135, com domínio próprio no e-mail (provedores gratuitos fora);
  - resultados completos só no estado cifrado da release privada; nada de dado não público em log público.

Guardamos só dados da empresa: site, cardápio, telefone e e-mail corporativos, horário, nota agregada do JSON-LD
e sinais de atividade. Não guardamos Instagram, nome de pessoa, CPF nem e-mail pessoal.
"""

from __future__ import annotations

import concurrent.futures as cf
import dataclasses
import socket
from pathlib import Path
import hashlib
import json
import math
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable
from urllib.parse import urljoin, urlparse

import pandas as pd
import requests

from geomarket.enriquecimento import coletor, rede

URL_CONTATO = "https://geomarket-api.infotech-business-ia.workers.dev/robo"
UA_PROJETO = (
    "InfoTechBI-GeoMarketBot/0.4 "
    f"(+{URL_CONTATO}; contato: infotech.business.ia@gmail.com)"
)
CONCORRENCIA_TETO = 200
# Único parâmetro de concorrência da etapa 1 (domínios distintos ao mesmo tempo). A etapa 2 (50) só muda aqui, após revisão.
CONCORRENCIA_ETAPA = 20
CONCORRENCIA_PILOTO = CONCORRENCIA_ETAPA
# Limite rígido: nunca mais de 1 shard, mesmo que peçam mais.
SHARDS_MAX = 1
DOMINIOS_POR_EXECUCAO = 240
PRAZO_COLETA_S = 480.0  # 8 min: sobra folga dentro do timeout de 12 min do job
ETAPA1_DIAS = 3
LIMITE_BLOQUEIO = 0.05
LIMITE_ERRO = 0.05
MAX_PAGINAS_DOMINIO = 3
REVISITA_DIAS = 30
INTERVALO_DOMINIO_S = 2.0
PILOTO_DIAS = 7  # mantido só para leitura do histórico
ARQ_OPTOUT = Path(__file__).resolve().parents[3] / "optout-dominios.txt"
ARQ_RECLAMACOES = Path(__file__).resolve().parents[3] / "coletor-reclamacoes.txt"

PROVEDORES_GRATUITOS = frozenset(coletor._DOMINIOS_GENERICOS | {
    "gmail.com.br", "hotmail.com.br", "outlook.com.br", "yahoo.com.br", "yahoo.es", "ymail.com", "live.com.br",
    "bol.com", "uol.com", "terra.com", "ig.com", "me.com", "mac.com", "msn.com.br", "outlook.es", "hotmail.es",
    "superig.com.br", "oi.com.br", "itelefonica.com.br", "pop.com.br", "ibest.com.br", "zipmail.com", "protonmail.ch",
    "gmx.com", "mail.com", "zohomail.com", "yandex.com", "tutamail.com", "tuta.io", "fastmail.com", "email.com",
    "click21.com.br", "designmail.com.br", "folha.com.br", "brturbo.com.br", "veloxmail.com.br", "itelefonica.com",
    "hotmail.co.uk", "live.co.uk", "rocketmail.com", "yandex.ru", "outlook.pt", "sapo.pt", "uol.com.br",
})

# Parte local aceita como e-mail corporativo. Qualquer outra (ex.: nome.sobrenome) é tratada como pessoal e descartada.
_LOCAIS_CORPORATIVOS = frozenset({
    "contato", "contact", "contacto", "comercial", "vendas", "sales", "atendimento", "sac", "financeiro", "adm",
    "administrativo", "administracao", "admin", "info", "faleconosco", "fale", "loja", "recepcao", "reservas",
    "pedidos", "suporte", "support", "orcamento", "orcamentos", "compras", "marketing", "rh", "diretoria",
    "secretaria", "ouvidoria", "cobranca", "fiscal", "contabilidade", "nfe", "hello", "ola", "office", "geral",
    "delivery", "eventos", "ecommerce", "televendas", "relacionamento", "cadastro", "qualidade", "juridico",
})
_EMAIL_RE = re.compile(r"mailto:([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})", re.I)
_EMAIL_TXT_RE = re.compile(r"\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b")
_TEL_RE = re.compile(r"tel:([+\d][\d\s().-]{7,20})", re.I)
_LINK_INTERNO_RE = re.compile(r"""href\s*=\s*["']([^"'#]+)["']""", re.I)
_PAGINA_UTIL_RE = re.compile(r"contato|contact|fale|cardapio|card%C3%A1pio|menu|sobre|about|quem-somos|institucional|localiza", re.I)
_NAO_CARDAPIO_RE = re.compile(r"\.(css|js|png|jpe?g|gif|svg|webp|ico|woff2?)(\?|$)", re.I)
_LOGIN_PATH_RE = re.compile(r"(login|signin|sign-in|entrar|auth)", re.I)
_CPF_RE = re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b")


def dominio_proprio(email: Any, email_tipo: Any = None) -> str | None:
    """Domínio próprio do e-mail da empresa, ou None se for provedor gratuito/inválido."""
    if email_tipo is not None and not (isinstance(email_tipo, float) and math.isnan(email_tipo)):
        if str(email_tipo).strip().lower() == "gratuito":
            return None
    dom = coletor.dominio_de_email(email)
    if not dom:
        return None
    dom = dom.strip(". ").lower()
    if dom in PROVEDORES_GRATUITOS or any(dom.endswith("." + p) for p in ("gmail.com", "hotmail.com", "outlook.com")):
        return None
    if not re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", dom):
        return None
    regra = rede.fonte("https://" + dom + "/")
    if regra is not None and regra.get("acesso", "proibido") != "permitido":
        return None  # redes sociais, buscadores, Google Maps etc. nunca são "site próprio"
    return dom


def _mei(df: pd.DataFrame) -> pd.Series:
    m = pd.Series(False, index=df.index)
    if "mei" in df.columns:
        m |= df["mei"].fillna(False).astype(bool)
    if "porte" in df.columns:
        m |= df["porte"].fillna("").astype(str).str.upper().eq("MEI")
    return m


def elegiveis(df: pd.DataFrame) -> pd.DataFrame:
    """PJ, não MEI, não 2135, com domínio próprio no e-mail. Devolve cnpj, dominio, score."""
    base = df[(~df["pn"].fillna(False).astype(bool)) & (~_mei(df))].copy()
    tipo = base["email_tipo"] if "email_tipo" in base.columns else pd.Series(None, index=base.index)
    base["dominio"] = [dominio_proprio(e, t) for e, t in zip(base.get("email", pd.Series(None, index=base.index)), tipo)]
    base = base[base["dominio"].notna()]
    cols = ["cnpj", "dominio"] + (["score"] if "score" in base.columns else [])
    out = base[cols].copy()
    out["cnpj"] = out["cnpj"].astype(str)
    if "score" not in out.columns:
        out["score"] = 0
    return out.reset_index(drop=True)


def shard_do_cnpj(cnpj: str, shards: int) -> int:
    return int(hashlib.sha1(str(cnpj).encode()).hexdigest()[:8], 16) % max(1, shards)


def selecionar_dominios(
    eleg: pd.DataFrame,
    visitados: dict[str, float],
    *,
    limite: int,
    shard: int = 0,
    shards: int = 1,
    agora: float | None = None,
) -> pd.DataFrame:
    """Um representante por domínio, do shard pedido, sem revisita em menos de 30 dias, maior score primeiro."""
    agora = time.time() if agora is None else agora
    if eleg.empty:
        return eleg
    e = eleg.copy()
    e["shard"] = [shard_do_cnpj(c, shards) for c in e["cnpj"]]
    e = e[e["shard"] == shard]
    corte = agora - REVISITA_DIAS * 86400
    e = e[[float(visitados.get(d, 0) or 0) < corte for d in e["dominio"]]]
    e = e.sort_values(["score", "cnpj"], ascending=[False, True]).drop_duplicates("dominio")
    return e.head(max(0, int(limite))).reset_index(drop=True)


def email_corporativo(local: str, dominio_email: str, dominio_site: str) -> str | None:
    local = local.lower().strip(".")
    dominio_email = dominio_email.lower().strip(".")
    if dominio_email != dominio_site and not dominio_email.endswith("." + dominio_site):
        return None
    raiz = re.split(r"[._+-]", local)[0]
    if local in _LOCAIS_CORPORATIVOS or raiz in _LOCAIS_CORPORATIVOS:
        return f"{local}@{dominio_email}"
    return None


def telefone_normalizado(bruto: str) -> str | None:
    d = re.sub(r"\D", "", bruto or "")
    if d.startswith("55") and len(d) in (12, 13):
        d = d[2:]
    if len(d) not in (10, 11) or d[0] == "0" or len(set(d)) <= 2:
        return None
    return d


def extrair_contatos(html: str, dominio_site: str) -> dict[str, Any]:
    emails: list[str] = []
    for loc, dom in _EMAIL_RE.findall(html) + _EMAIL_TXT_RE.findall(html):
        e = email_corporativo(loc, dom, dominio_site)
        if e and e not in emails:
            emails.append(e)
    tels: list[str] = []
    for t in _TEL_RE.findall(html):
        n = telefone_normalizado(t)
        if n and n not in tels:
            tels.append(n)
    return {"emails_corporativos": emails[:3], "telefones_corporativos": tels[:3]}


def links_internos(html: str, url_base: str, dominio_site: str) -> list[str]:
    saida: list[str] = []
    for href in _LINK_INTERNO_RE.findall(html or ""):
        href = href.strip()
        if href.startswith(("mailto:", "tel:", "javascript:", "whatsapp:")):
            continue
        u = urljoin(url_base, href)
        p = urlparse(u)
        if p.scheme not in ("http", "https") or not p.hostname:
            continue
        if rede.dominio(u) != dominio_site or not _PAGINA_UTIL_RE.search(p.path or ""):
            continue
        u = u.split("#")[0]
        if u.rstrip("/") != url_base.rstrip("/") and u not in saida:
            saida.append(u)
    # contato primeiro, depois cardápio
    saida.sort(key=lambda u: 0 if re.search(r"contato|contact|fale", u, re.I) else 1)
    return saida[: MAX_PAGINAS_DOMINIO - 1]


def _mesmo_dominio(url: str, dominio_site: str) -> bool:
    try:
        return rede.dominio(url) == dominio_site
    except Exception:  # noqa: BLE001
        return False


@dataclasses.dataclass
class ResultadoDominio:
    dominio: str
    cnpj: str
    situacao: str  # ok | robots | politica | captcha | login | erro | fora_do_dominio
    motivo: str | None
    paginas: int
    segundos: float
    dados: dict[str, Any] | None


class _Relogio:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ultimo: dict[str, float] = {}

    def esperar(self, dominio: str, intervalo: float) -> None:
        while True:
            with self._lock:
                agora = time.monotonic()
                falta = intervalo - (agora - self._ultimo.get(dominio, -1e9))
                if falta <= 0:
                    self._ultimo[dominio] = agora
                    return
            time.sleep(min(falta, 10.0))



def ler_lista_dominios(caminho: Path) -> set[str]:
    """Um domínio por linha; '#' comenta. Aceita URL ou domínio, com ou sem www."""
    saida: set[str] = set()
    try:
        texto = caminho.read_text(encoding="utf-8")
    except OSError:
        return saida
    for linha in texto.splitlines():
        d = linha.split("#", 1)[0].strip().lower()
        if not d:
            continue
        if "://" in d:
            d = urlparse(d).hostname or ""
        d = d.strip(". /")
        if d.startswith("www."):
            d = d[4:]
        if d:
            saida.add(d)
    return saida


def _tem_endereco(host: str) -> bool | None:
    """True se o nome resolve, False se não existe/não tem endereço, None se a falha parece temporária."""
    try:
        return bool(socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM))
    except socket.gaierror as e:
        if e.errno in (socket.EAI_NONAME, getattr(socket, "EAI_NODATA", -5)):
            return False
        return None
    except OSError:
        return None


def escolher_hospedeiro(dominio: str) -> tuple[str | None, str | None]:
    """Muitos domínios só têm site em www. Se o domínio puro não resolve, tenta www. uma única vez (sem retry)."""
    a = _tem_endereco(dominio)
    if a:
        return dominio, None
    b = _tem_endereco("www." + dominio)
    if b:
        return "www." + dominio, None
    if a is False and b is False:
        return None, "dns_inexistente"
    return None, "dns_temporario"


def coletar_dominio(cnpj: str, dominio: str, cliente: coletor.ClientePolido, relogio: _Relogio) -> ResultadoDominio:
    t0 = time.monotonic()
    host, falha = escolher_hospedeiro(dominio)
    if host is None:
        # Domínio que não existe não é erro do coletor: fica como 'sem_dns', fora da taxa de erro.
        sit = "sem_dns" if falha == "dns_inexistente" else "erro"
        return ResultadoDominio(dominio, cnpj, sit, falha, 0, time.monotonic() - t0, None)
    https_falhou = False
    res: ResultadoDominio | None = None
    for esquema, h in (("https", host), ("http", host)):
        if esquema == "http" and not https_falhou:
            break
        res = _coletar_em(cnpj, dominio, f"{esquema}://{h}/", cliente, relogio, t0)
        if esquema == "https" and res.situacao in ("robots_indisponivel", "erro") and (res.motivo or "") in (
            "tls_erro", "timeout", "conexao_erro", "erro", "robots_tls_erro", "robots_timeout", "robots_conexao_erro",
        ):
            https_falhou = True
            continue
        break
    assert res is not None
    return res


def _robots_por_http(cliente: coletor.ClientePolido, url: str, dominio: str) -> tuple[bool, float | None] | None:
    """robots.txt por https falhou por TLS/conexão: tenta o mesmo robots.txt por http, uma vez. Continua fail-closed."""
    u = urlparse(url)
    try:
        r = cliente.sessao.get(f"http://{u.netloc}/robots.txt", timeout=(5, 10), allow_redirects=True)
    except requests.RequestException:
        return None
    if not _mesmo_dominio(r.url, dominio):
        return None
    if r.status_code in (404, 410):
        return True, None
    if r.status_code != 200:
        return None
    rob = rede.Robots(r.text)
    caminho_https = "https://" + u.netloc + (u.path or "/")
    return rob.pode(caminho_https), rob.pausa


def _coletar_em(
    cnpj: str, dominio: str, inicial: str, cliente: coletor.ClientePolido, relogio: _Relogio, t0: float
) -> ResultadoDominio:
    paginas = 0
    dados: dict[str, Any] = {
        "cnpj": cnpj, "dominio": dominio, "site": None, "cardapio_url": None,
        "telefones_corporativos": [], "emails_corporativos": [], "horario": None,
        "nota_jsonld": None, "avaliacoes_jsonld": None, "ano_copyright": None, "last_modified": None,
        "sinal_atividade": None, "fonte": "site_proprio", "coletado_em": int(time.time()),
    }
    fila = [inicial]
    vistas: set[str] = set()
    primeira_falha: tuple[str, str | None] | None = None
    while fila and paginas < MAX_PAGINAS_DOMINIO:
        url = fila.pop(0)
        if url in vistas:
            continue
        vistas.add(url)
        ok, motivo, atraso = cliente.pode_buscar(url)
        if not ok and motivo == "robots" and url.startswith("https://"):
            falha_rob = cliente.robots.falha(url) if hasattr(cliente.robots, "falha") else None
            if falha_rob in ("tls_erro", "timeout", "conexao_erro"):
                alt = _robots_por_http(cliente, url, dominio)
                if alt is not None:
                    ok, atraso = alt[0], alt[1]
                    motivo = None if ok else "robots"
                else:
                    motivo = "robots_" + falha_rob
            elif falha_rob:
                motivo = "robots_" + falha_rob
        if not ok:
            if paginas == 0:
                m = motivo or ""
                if m.startswith("robots_"):
                    # robots.txt ilegível: continua sem coletar (fail-closed), mas separado de "robots proíbe".
                    sit = "robots_indisponivel"
                elif m.startswith("robots"):
                    sit = "robots"
                elif m.startswith("politica"):
                    sit = "politica"
                elif m in ("dns_erro",):
                    sit = "erro"
                else:
                    sit = "erro"
                return ResultadoDominio(dominio, cnpj, sit, motivo, paginas, time.monotonic() - t0, None)
            continue
        intervalo = max(INTERVALO_DOMINIO_S, min(float(atraso or 0), 10.0))
        relogio.esperar(dominio, intervalo)
        res = cliente.buscar(url)
        paginas += 1
        if not _mesmo_dominio(res.url, dominio):
            if paginas == 1:
                return ResultadoDominio(dominio, cnpj, "fora_do_dominio", "redirecionou para outro domínio", paginas, time.monotonic() - t0, None)
            continue
        if res.ok and _LOGIN_PATH_RE.search(urlparse(res.url).path or ""):
            res.html = ""
            if dados["site"] is None:
                return ResultadoDominio(dominio, cnpj, "login", "login_wall", paginas, time.monotonic() - t0, None)
            continue
        if not res.ok:
            m = res.motivo_parada or "erro"
            if paginas == 1 and url.startswith("https://") and m in ("erro", "timeout", "tls_erro", "http_404", "http_400"):
                fila.insert(0, "http://" + (urlparse(url).netloc or dominio) + "/")
                primeira_falha = (m, m)
                continue
            if dados["site"] is None:
                sit = ("captcha" if m in ("captcha", "http_403", "http_429", "http_503", "http_401") else "login" if m == "login_wall"
                       else "robots_indisponivel" if m.startswith("robots_") else "robots" if m == "robots" else "erro")
                return ResultadoDominio(dominio, cnpj, sit, m, paginas, time.monotonic() - t0, None)
            continue
        s = coletor.extrair_sinais_html(res.html, res.url, last_modified=res.last_modified)
        if dados["site"] is None:
            dados["site"] = res.url
            dados["sinal_atividade"] = s.get("sinal_atividade")
            dados["last_modified"] = res.last_modified
        for k_de, k_para in (("horario", "horario"), ("ano_copyright", "ano_copyright"), ("nota", "nota_jsonld"), ("avaliacoes", "avaliacoes_jsonld")):
            if dados[k_para] is None and s.get(k_de) is not None:
                dados[k_para] = s.get(k_de)
        cand = s.get("cardapio_url")
        if dados["cardapio_url"] is None and cand and _mesmo_dominio(cand, dominio) and not _NAO_CARDAPIO_RE.search(urlparse(cand).path or ""):
            dados["cardapio_url"] = s["cardapio_url"]
        c = extrair_contatos(res.html, dominio)
        for k in ("telefones_corporativos", "emails_corporativos"):
            for v in c[k]:
                if v not in dados[k]:
                    dados[k].append(v)
        if paginas == 1 or len(fila) < MAX_PAGINAS_DOMINIO:
            for u in links_internos(res.html, res.url, dominio):
                if u not in vistas and u not in fila:
                    fila.append(u)
        res.html = ""  # descarta o HTML bruto
    if dados["site"] is None:
        m = primeira_falha[0] if primeira_falha else "erro"
        return ResultadoDominio(dominio, cnpj, "erro", m, paginas, time.monotonic() - t0, None)
    for k in ("horario",):
        if isinstance(dados[k], str) and _CPF_RE.search(dados[k]):
            dados[k] = None
    return ResultadoDominio(dominio, cnpj, "ok", None, paginas, time.monotonic() - t0, dados)


def coletar_concorrente(
    alvos: pd.DataFrame,
    *,
    concorrencia: int = CONCORRENCIA_PILOTO,
    cliente_factory: Callable[[], coletor.ClientePolido] | None = None,
    prazo_s: float = 480.0,
) -> tuple[list[ResultadoDominio], dict[str, Any]]:
    """Coleta domínios em paralelo (um domínio por tarefa). Devolve resultados e métricas agregadas."""
    n = max(1, min(int(concorrencia), CONCORRENCIA_TETO))
    relogio = _Relogio()
    local = threading.local()

    def cliente() -> coletor.ClientePolido:
        if not hasattr(local, "c"):
            c = cliente_factory() if cliente_factory else coletor.ClientePolido()
            c.sessao.headers["User-Agent"] = UA_PROJETO
            local.c = c
        return local.c

    t0 = time.monotonic()
    resultados: list[ResultadoDominio] = []
    itens = [(str(r.cnpj), str(r.dominio)) for r in alvos.itertuples(index=False)]
    nao_iniciados = 0

    def tarefa(item: tuple[str, str]) -> ResultadoDominio | None:
        if time.monotonic() - t0 > prazo_s:
            return None
        try:
            return coletar_dominio(item[0], item[1], cliente(), relogio)
        except Exception as e:  # noqa: BLE001
            return ResultadoDominio(item[1], item[0], "erro", type(e).__name__, 0, 0.0, None)

    with cf.ThreadPoolExecutor(max_workers=n) as ex:
        for r in ex.map(tarefa, itens):
            if r is None:
                nao_iniciados += 1
            else:
                resultados.append(r)
    dur = time.monotonic() - t0
    situacoes = ("ok", "robots", "robots_indisponivel", "politica", "captcha", "login", "erro", "fora_do_dominio", "sem_dns", "optout")
    cont = {k: sum(1 for r in resultados if r.situacao == k) for k in situacoes}
    feitos = len(resultados)
    bloqueios = cont["captcha"] + cont["login"]
    motivos: dict[str, int] = {}
    for r in resultados:
        if r.situacao != "ok":
            chave = f"{r.situacao}:{r.motivo or '-'}"
            motivos[chave] = motivos.get(chave, 0) + 1
    metricas = {
        "concorrencia": n,
        "dominios": feitos,
        "nao_iniciados_por_prazo": nao_iniciados,
        **cont,
        "taxa_bloqueio_captcha": round(bloqueios / feitos, 4) if feitos else 0.0,
        "taxa_erro": round(cont["erro"] / feitos, 4) if feitos else 0.0,
        "tempo_total_s": round(dur, 1),
        "tempo_medio_dominio_s": round(sum(r.segundos for r in resultados) / feitos, 2) if feitos else 0.0,
        "dominios_por_minuto": round(feitos / dur * 60, 1) if dur > 0 else 0.0,
        "paginas": sum(r.paginas for r in resultados),
        "com_cardapio": sum(1 for r in resultados if r.dados and r.dados.get("cardapio_url")),
        "com_telefone_corporativo": sum(1 for r in resultados if r.dados and r.dados.get("telefones_corporativos")),
        "com_email_corporativo": sum(1 for r in resultados if r.dados and r.dados.get("emails_corporativos")),
        "com_nota_jsonld": sum(1 for r in resultados if r.dados and r.dados.get("nota_jsonld") is not None),
    }
    metricas["motivos"] = dict(sorted(motivos.items()))
    return resultados, metricas


def avaliar_etapa1(
    execucoes: list[dict[str, Any]],
    *,
    inicio: float,
    agora: float | None = None,
    reclamacoes: int = 0,
) -> dict[str, Any]:
    """Critério da etapa 1: bloqueio <= 5%, erro <= 5% e nenhuma reclamação, somando as execuções dos 3 dias.

    Ao fim dos 3 dias só sinaliza se a etapa 2 (concorrência 50, ainda 1 shard) está liberada PARA REVISÃO.
    Nunca muda a concorrência sozinho.
    """
    agora = time.time() if agora is None else agora
    fim = inicio + ETAPA1_DIAS * 86400
    ex = [e for e in execucoes if inicio <= float(e.get("em") or 0) <= fim and int(e.get("dominios") or 0) > 0]
    dom = sum(int(e.get("dominios") or 0) for e in ex)
    bloq = sum(int(e.get("captcha") or 0) + int(e.get("login") or 0) for e in ex)
    erros = sum(int(e.get("erro") or 0) for e in ex)
    tb = bloq / dom if dom else 0.0
    te = erros / dom if dom else 0.0
    terminou = agora >= fim
    criterios = dom > 0 and tb <= LIMITE_BLOQUEIO and te <= LIMITE_ERRO and reclamacoes == 0
    return {
        "etapa": 1,
        "inicio": int(inicio),
        "fim": int(fim),
        "terminou": terminou,
        "execucoes": len(ex),
        "dominios": dom,
        "taxa_bloqueio": round(tb, 4),
        "taxa_erro": round(te, 4),
        "reclamacoes": int(reclamacoes),
        "criterios_ok": criterios,
        "etapa2_liberada_para_revisao": bool(terminou and criterios),
        "concorrencia_atual": CONCORRENCIA_ETAPA,
        "tempo_medio_dominio_s": round(sum(float(e.get("tempo_medio_dominio_s") or 0) * int(e.get("dominios") or 0) for e in ex) / dom, 2) if dom else 0.0,
    }


def metricas_publicas(m: dict[str, Any]) -> str:
    """Só agregados: nenhum domínio, CNPJ ou contato."""
    return json.dumps(m, ensure_ascii=False, sort_keys=True)
