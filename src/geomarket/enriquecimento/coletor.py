"""Framework próprio de coleta contínua e educada ("nosso web scraping") para o Geo Market.

Princípios obrigatórios:
  - Fila por domínio com limite de taxa (padrão >= 2 s entre requisições ao mesmo host, respeitando Crawl-delay).
  - Respeito estrito a robots.txt e a data/ref/politica_fontes.json (Google Maps proibido; Instagram so_link).
  - User-Agent identificável com URL de contato.
  - Timeouts rígidos, zero tempestade de retries, parada imediata ao detectar captcha, WAF ou login wall.
  - Privacidade: pula natureza 2135 (EI) e MEI, remove CPFs, nunca coleta sócio PF.
  - Zero armazenamento de HTML bruto: guarda apenas campos estruturados extraídos e descarta a página.
"""

from __future__ import annotations

import collections
import dataclasses
import difflib
import json
import math
import re
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urljoin, urlparse

import pandas as pd
import requests

from geomarket.enriquecimento import osm_geo, rede

UA_COLETOR = (
    "InfoTechBI-GeoMarketBot/0.2 "
    "(+https://geomarket-api.infotech-business-ia.workers.dev; contato: infotech.business.ia@gmail.com)"
)
TIMEOUT_PADRAO = (5, 12)
MAX_BYTES_PAGINA = 2_000_000
INTERVALO_DOMINIO_PADRAO_S = 2.0
COOLDOWN_BLOQUEIO_S = 3600.0

_CPF_RE = re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b")
_CAPTCHA_RE = re.compile(
    r"(cf-browser-verification|challenge-platform|just a moment\.\.\.|g-recaptcha|h-captcha|hcaptcha|"
    r"captcha-delivery|px-captcha|access denied|attention required!\s*\|\s*cloudflare)",
    re.I,
)
_LOGIN_PATH_RE = re.compile(r"/(login|signin|sign-in|accounts/login|entrar|auth)(/|$|\?)", re.I)
_WA_RE = re.compile(r"https?://(?:wa\.me|api\.whatsapp\.com/send)[^\s\"'<>]{0,160}", re.I)
_INSTA_RE = re.compile(r"https?://(?:www\.)?instagram\.com/([a-zA-Z0-9._]{2,40})/?", re.I)
_DELIVERY_RE = re.compile(
    r"https?://(?:www\.)?(?:ifood\.com\.br|pedido\.anota\.ai|anota\.ai|goomer\.app|cardapioweb\.com|menudino\.com)[^\s\"'<>]{0,160}",
    re.I,
)
_CARDAPIO_HREF_RE = re.compile(
    r'href=["\']([^"\']*(?:cardapio|card%C3%A1pio|menu|catalogo)[^"\']*)["\']',
    re.I,
)
_JSONLD_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)<\/script>',
    re.I | re.S,
)
_HORARIO_RE = re.compile(
    r"(?:seg(?:unda)?|ter(?:[cç]a)?|qua(?:rta)?|qui(?:nta)?|sex(?:ta)?|s[aá]b(?:ado)?|dom(?:ingo)?)"
    r"[^<\n]{0,40}\b\d{1,2}[:h]\d{0,2}\s*(?:[aà]s|-|–)\s*\d{1,2}[:h]\d{0,2}",
    re.I,
)
_ANO_COPY_RE = re.compile(r"(?:©|&copy;|copyright)\s*(?:20\d{2}\s*[-–]\s*)?(202[4-9])", re.I)
_DOMINIOS_GENERICOS = frozenset({
    "gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "yahoo.com.br", "uol.com.br",
    "bol.com.br", "terra.com.br", "ig.com.br", "icloud.com", "live.com", "msn.com",
    "globo.com", "globomail.com", "r7.com", "zipmail.com.br", "protonmail.com", "proton.me", "aol.com",
})


@dataclasses.dataclass
class ItemFila:
    cnpj: str
    url: str
    dominio: str
    prioridade: int = 0
    meta: dict[str, Any] = dataclasses.field(default_factory=dict)


@dataclasses.dataclass
class ResultadoPagina:
    url: str
    ok: bool
    status: int | None
    motivo_parada: str | None  # robots | politica | captcha | login_wall | http_429 | http_403 | timeout | ssrf | erro
    html: str = ""
    last_modified: str | None = None


class FilaDominios:
    """Fila educada por domínio: no máximo 1 requisição a cada intervalo_s por domínio, em rodízio."""

    def __init__(self, intervalo_s: float = INTERVALO_DOMINIO_PADRAO_S, relogio: Callable[[], float] = time.monotonic):
        self.intervalo_s = max(0.5, float(intervalo_s))
        self._relogio = relogio
        self._filas: dict[str, collections.deque[ItemFila]] = {}
        self._ordem: collections.deque[str] = collections.deque()
        self._ultimo_acesso: dict[str, float] = {}
        self._intervalo_host: dict[str, float] = {}
        self._bloqueados_ate: dict[str, float] = {}

    def enfileirar(self, item: ItemFila) -> None:
        dom = item.dominio.lower().strip()
        if not dom:
            return
        if dom not in self._filas:
            self._filas[dom] = collections.deque()
            self._ordem.append(dom)
        self._filas[dom].append(item)

    def definir_intervalo(self, dominio: str, segundos: float) -> None:
        dom = dominio.lower().strip()
        self._intervalo_host[dom] = max(self.intervalo_s, min(float(segundos), 10.0))

    def bloquear_dominio(self, dominio: str, cooldown_s: float = COOLDOWN_BLOQUEIO_S) -> None:
        dom = dominio.lower().strip()
        self._bloqueados_ate[dom] = self._relogio() + cooldown_s

    def pendentes(self) -> int:
        return sum(len(q) for q in self._filas.values())

    def proximo(self, dormir: Callable[[float], None] = time.sleep) -> ItemFila | None:
        """Retorna o próximo item elegível respeitando o intervalo por domínio e pulando bloqueados."""
        while self._ordem:
            agora = self._relogio()
            menor_espera: float | None = None
            rodadas = len(self._ordem)
            for _ in range(rodadas):
                dom = self._ordem.popleft()
                fila = self._filas.get(dom)
                if not fila:
                    self._filas.pop(dom, None)
                    continue
                if self._bloqueados_ate.get(dom, 0.0) > agora:
                    # Descarta itens de domínio bloqueado para não travar a fila nem insistir em WAF/captcha
                    fila.clear()
                    self._filas.pop(dom, None)
                    continue
                espera = self._intervalo_host.get(dom, self.intervalo_s) - (agora - self._ultimo_acesso.get(dom, -1e9))
                if espera <= 0:
                    item = fila.popleft()
                    self._ultimo_acesso[dom] = self._relogio()
                    if fila:
                        self._ordem.append(dom)
                    else:
                        self._filas.pop(dom, None)
                    return item
                self._ordem.append(dom)
                if menor_espera is None or espera < menor_espera:
                    menor_espera = espera

            if not self._ordem:
                return None
            if menor_espera is not None and menor_espera > 0:
                dormir(min(menor_espera, 10.0))
        return None


class CacheRobots:
    """Busca e mantém em cache o robots.txt de cada host (usa rede.Robots, sem regex hostil)."""

    def __init__(self, sessao: requests.Session, timeout: tuple[int, int] = (4, 6)):
        self._sessao = sessao
        self._timeout = timeout
        self._cache: dict[str, rede.Robots | None] = {}
        self._falha: dict[str, str] = {}

    def falha(self, url: str) -> str | None:
        """Por que o robots.txt não pôde ser lido (fail-closed), ou None se foi lido."""
        u = urlparse(url)
        return self._falha.get(f"{u.scheme}://{u.netloc}")

    def pode(self, url: str) -> tuple[bool, float]:
        u = urlparse(url)
        origem = f"{u.scheme}://{u.netloc}"
        if origem not in self._cache:
            try:
                r = self._sessao.get(f"{origem}/robots.txt", timeout=self._timeout, allow_redirects=True)
                if r.status_code == 200:
                    self._cache[origem] = rede.Robots(r.text)
                elif r.status_code in (404, 410):
                    self._cache[origem] = rede.Robots("")
                else:
                    # 5xx ou 403 no robots.txt: falha fechada por segurança
                    self._cache[origem] = None
            except requests.RequestException as e:
                self._cache[origem] = None
                self._falha[origem] = (
                    "tls_erro" if isinstance(e, requests.exceptions.SSLError)
                    else "timeout" if isinstance(e, requests.Timeout)
                    else "conexao_erro"
                )
            else:
                if self._cache[origem] is None:
                    self._falha[origem] = f"http_{r.status_code}"
        rob = self._cache[origem]
        if rob is None:
            return False, 0.0
        return rob.pode(url), rob.pausa


class ClientePolido:
    """Cliente HTTP educado com checagem de política, robots.txt, SSRF, captcha e sem retry storms."""

    def __init__(
        self,
        sessao: requests.Session | None = None,
        robots: CacheRobots | None = None,
        timeout: tuple[int, int] = TIMEOUT_PADRAO,
        checar_ssrf: bool = True,
    ):
        self.sessao = sessao or requests.Session()
        self.sessao.headers.update({
            "User-Agent": UA_COLETOR,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.5",
        })
        self.robots = robots or CacheRobots(self.sessao)
        self.timeout = timeout
        self.checar_ssrf = checar_ssrf

    def pode_buscar(self, url: str) -> tuple[bool, str | None, float | None]:
        """Verifica política de fontes (politica_fontes.json), esquema e robots.txt antes de abrir."""
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            return False, "url_invalida", None

        regra = rede.fonte(url)
        if regra is not None:
            acesso = regra.get("acesso", "proibido")
            if acesso != "permitido":
                return False, f"politica:{acesso}", None

        if self.checar_ssrf:
            try:
                ips = rede._resolver(u.hostname, u.port or (443 if u.scheme == "https" else 80))
                if not ips or not all(rede.endereco_publico(ip) for ip in ips):
                    return False, "ssrf", None
            except Exception:
                return False, "dns_erro", None

        try:
            permitido, atraso = self.robots.pode(url)
        except Exception:
            return False, "robots_erro", None

        if not permitido:
            return False, "robots", atraso
        return True, None, atraso

    def buscar(self, url: str) -> ResultadoPagina:
        ok, motivo, _ = self.pode_buscar(url)
        if not ok:
            return ResultadoPagina(url=url, ok=False, status=None, motivo_parada=motivo)

        try:
            resp = self.sessao.get(url, timeout=self.timeout, allow_redirects=True, stream=True)
        except requests.Timeout:
            return ResultadoPagina(url=url, ok=False, status=None, motivo_parada="timeout")
        except requests.exceptions.SSLError:
            return ResultadoPagina(url=url, ok=False, status=None, motivo_parada="tls_erro")
        except requests.RequestException:
            return ResultadoPagina(url=url, ok=False, status=None, motivo_parada="erro")

        final_url = resp.url or url
        # Detecta redirecionamento para login wall
        if _LOGIN_PATH_RE.search(urlparse(final_url).path or ""):
            resp.close()
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada="login_wall")

        # Checa política também no destino pós-redirect
        regra_final = rede.fonte(final_url)
        if regra_final is not None and regra_final.get("acesso") != "permitido":
            resp.close()
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada=f"politica:{regra_final.get('acesso')}")

        if resp.status_code in (401, 403, 429, 503):
            resp.close()
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada=f"http_{resp.status_code}")

        if resp.status_code >= 400:
            resp.close()
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada=f"http_{resp.status_code}")

        ctype = (resp.headers.get("Content-Type") or "").lower()
        if ctype and not any(t in ctype for t in ("text/html", "application/xhtml", "text/plain", "application/json")):
            resp.close()
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada="tipo_nao_html")

        chunks: list[bytes] = []
        total = 0
        try:
            for chunk in resp.iter_content(chunk_size=16_384):
                if not chunk:
                    continue
                chunks.append(chunk)
                total += len(chunk)
                if total >= MAX_BYTES_PAGINA:
                    break
        finally:
            resp.close()

        raw = b"".join(chunks)
        texto = raw.decode(resp.encoding or "utf-8", errors="replace")

        if _CAPTCHA_RE.search(texto[:25_000]):
            return ResultadoPagina(url=final_url, ok=False, status=resp.status_code, motivo_parada="captcha")

        return ResultadoPagina(
            url=final_url,
            ok=True,
            status=resp.status_code,
            motivo_parada=None,
            html=texto,
            last_modified=resp.headers.get("Last-Modified"),
        )


def remover_dados_pessoais(texto: str) -> str:
    """Remove CPFs antes de qualquer envio a IA ou armazenamento."""
    return _CPF_RE.sub("[CPF_REMOVIDO]", texto)


def extrair_sinais_html(html: str, url: str, last_modified: str | None = None) -> dict[str, Any]:
    """Extrai apenas campos estruturados do HTML e descarta o documento bruto."""
    sinais: dict[str, Any] = {
        "site": url,
        "whatsapp": None,
        "instagram": None,
        "delivery_links": [],
        "cardapio_url": None,
        "horario": None,
        "nota": None,
        "avaliacoes": None,
        "ultima_avaliacao": None,
        "fechado_permanente": False,
        "sinal_atividade": "site_no_ar",
        "ano_copyright": None,
        "last_modified": last_modified,
    }

    if not html:
        return sinais

    # 1) JSON-LD (schema.org) — fonte mais limpa e confiável
    for bloco in _JSONLD_RE.findall(html):
        try:
            dados = json.loads(bloco.strip())
        except Exception:
            continue
        itens = dados if isinstance(dados, list) else [dados]
        for obj in itens:
            if not isinstance(obj, dict):
                continue
            if "@graph" in obj and isinstance(obj["@graph"], list):
                itens.extend(x for x in obj["@graph"] if isinstance(x, dict))
                continue
            agg = obj.get("aggregateRating")
            if isinstance(agg, dict):
                try:
                    rv = float(str(agg.get("ratingValue", "")).replace(",", "."))
                    if 1.0 <= rv <= 5.0:
                        sinais["nota"] = round(rv, 2)
                except ValueError:
                    pass
                for k_cnt in ("reviewCount", "ratingCount"):
                    if agg.get(k_cnt) is not None:
                        try:
                            sinais["avaliacoes"] = int(str(agg[k_cnt]).replace(".", "").replace(",", ""))
                            break
                        except ValueError:
                            pass
            if not sinais["horario"]:
                oh = obj.get("openingHours") or obj.get("openingHoursSpecification")
                if isinstance(oh, str) and oh.strip():
                    sinais["horario"] = remover_dados_pessoais(oh.strip()[:160])
                elif isinstance(oh, list) and oh and isinstance(oh[0], str):
                    sinais["horario"] = remover_dados_pessoais("; ".join(str(x) for x in oh[:4])[:160])
            if not sinais["cardapio_url"]:
                hm = obj.get("hasMenu") or obj.get("menu")
                if isinstance(hm, str) and hm.startswith("http"):
                    sinais["cardapio_url"] = hm[:300]

    # 2) WhatsApp, Instagram, Delivery, Cardápio
    m_wa = _WA_RE.search(html)
    if m_wa:
        sinais["whatsapp"] = m_wa.group(0)[:200]

    m_ig = _INSTA_RE.search(html)
    if m_ig and m_ig.group(1).lower() not in ("p", "reel", "explore", "accounts", "stories", "share"):
        sinais["instagram"] = f"https://instagram.com/{m_ig.group(1)}"

    deliveries = sorted(set(_DELIVERY_RE.findall(html)))
    if deliveries:
        sinais["delivery_links"] = deliveries[:5]

    if not sinais["cardapio_url"]:
        m_card = _CARDAPIO_HREF_RE.search(html)
        if m_card:
            href = m_card.group(1).strip()
            if not href.startswith(("#", "javascript:", "mailto:", "tel:")):
                sinais["cardapio_url"] = urljoin(url, href)[:300]

    if not sinais["horario"]:
        m_hor = _HORARIO_RE.search(html)
        if m_hor:
            sinais["horario"] = remover_dados_pessoais(re.sub(r"\s+", " ", m_hor.group(0)).strip()[:160])

    m_ano = _ANO_COPY_RE.search(html)
    if m_ano:
        sinais["ano_copyright"] = int(m_ano.group(1))
        if sinais["ano_copyright"] >= 2025:
            sinais["sinal_atividade"] = f"site_ativo_{sinais['ano_copyright']}"

    return sinais


def dominio_de_email(email: Any) -> str | None:
    if not email or (isinstance(email, float) and math.isnan(email)):
        return None
    s = str(email).strip().lower()
    if "@" not in s:
        return None
    dom = s.split("@", 1)[1].strip()
    if not dom or "." not in dom or dom in _DOMINIOS_GENERICOS:
        return None
    return dom


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _similaridade_nome(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ta = set(a.split())
    tb = set(b.split())
    if not ta or not tb:
        return 0.0
    # Se todos os tokens de um estão contidos no outro (ex: "CAFE CENTRAL" vs "CAFE CENTRAL LTDA")
    inter = ta & tb
    if len(inter) >= 2 and (inter == ta or inter == tb):
        return 0.92
    jaccard = len(inter) / len(ta | tb)
    seq = difflib.SequenceMatcher(None, a, b).ratio()
    return max(jaccard, seq * 0.6 + jaccard * 0.4)


def cruzar_osm_pois(
    empresas: pd.DataFrame,
    pois_parquet: Path,
    dist_max_m: float = 350.0,
    sim_min: float = 0.78,
) -> pd.DataFrame:
    """Cruza offline os POIs do OSM com CNPJs (pulando 2135 e MEI) por nome + proximidade geográfica.

    Extrai website, phone, opening_hours, cuisine, instagram, delivery, takeaway e sinal de atividade/fechamento.
    """
    if not Path(pois_parquet).exists() or empresas.empty:
        return pd.DataFrame()

    pois = pd.read_parquet(pois_parquet)
    if pois.empty:
        return pd.DataFrame()

    base = osm_geo._filtrar_mei(empresas)
    eh_2135 = osm_geo._eh_2135_series(base)
    base = base[~eh_2135].copy()
    if base.empty:
        return pd.DataFrame()

    # Indexa POIs em grade de ~0.01 grau (~1.1 km) para cruzamento rápido O(N)
    grade: dict[tuple[int, int], list[dict[str, Any]]] = collections.defaultdict(list)
    for row in pois.itertuples(index=False):
        if not row.nome_norm or len(row.nome_norm) < 3:
            continue
        gx = int(math.floor(float(row.lat) * 100))
        gy = int(math.floor(float(row.lon) * 100))
        grade[(gx, gy)].append(row._asdict())

    achados: list[dict[str, Any]] = []
    for emp in base.itertuples(index=False):
        lat = getattr(emp, "lat", None)
        lon = getattr(emp, "lon", None)
        if lat is None or lon is None or (isinstance(lat, float) and math.isnan(lat)):
            continue
        lat_f, lon_f = float(lat), float(lon)
        nomes_emp = [
            osm_geo.normalizar_texto(getattr(emp, "fantasia", "")),
            osm_geo.normalizar_texto(getattr(emp, "razao", "")),
        ]
        nomes_emp = [n for n in nomes_emp if len(n) >= 3]
        if not nomes_emp:
            continue

        gx = int(math.floor(lat_f * 100))
        gy = int(math.floor(lon_f * 100))
        melhor: tuple[float, float, dict[str, Any]] | None = None

        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for poi in grade.get((gx + dx, gy + dy), ()):
                    dist = _haversine_m(lat_f, lon_f, float(poi["lat"]), float(poi["lon"]))
                    if dist > dist_max_m:
                        continue
                    sim = max(_similaridade_nome(n, poi["nome_norm"]) for n in nomes_emp)
                    if sim >= sim_min:
                        if melhor is None or (sim > melhor[0] or (sim == melhor[0] and dist < melhor[1])):
                            melhor = (sim, dist, poi)

        if melhor is not None:
            sim, dist, poi = melhor
            achados.append({
                "cnpj": str(getattr(emp, "cnpj")),
                "osm_id": poi["osm_id"],
                "categoria_osm": poi["categoria"],
                "nome_osm": poi["nome"],
                "similaridade": round(sim, 3),
                "distancia_m": round(dist, 1),
                "website": poi["website"] or None,
                "phone": poi["phone"] or None,
                "opening_hours": poi["opening_hours"] or None,
                "cuisine": poi["cuisine"] or None,
                "instagram": poi["instagram"] or None,
                "delivery": poi["delivery"] or None,
                "takeaway": poi["takeaway"] or None,
                "fechado_permanente": bool(poi["fechado_osm"]),
                "sinal_atividade": "fechado_osm" if poi["fechado_osm"] else "osm_poi",
                "fonte": "osm_poi",
            })

    return pd.DataFrame(achados)


def coletar_lote_sites(
    empresas: pd.DataFrame,
    cliente: ClientePolido,
    limite: int = 30,
    intervalo_dominio_s: float = INTERVALO_DOMINIO_PADRAO_S,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Coleta educada de um lote de sites de empresas (pula 2135 e MEI, respeita fila por domínio e robots)."""
    base = osm_geo._filtrar_mei(empresas)
    eh_2135 = osm_geo._eh_2135_series(base)
    base = base[~eh_2135].copy()

    fila = FilaDominios(intervalo_s=intervalo_dominio_s)
    vistos: set[str] = set()
    enfileirados = 0

    for row in base.itertuples(index=False):
        if enfileirados >= limite:
            break
        cnpj = str(getattr(row, "cnpj", ""))
        url_cand = getattr(row, "site", None)
        if url_cand and isinstance(url_cand, str) and url_cand.startswith("http"):
            dom = rede.dominio(url_cand)
            url = url_cand
        else:
            dom = dominio_de_email(getattr(row, "email", None)) or ""
            url = f"https://{dom}" if dom else ""
        if not dom or not url or dom in vistos:
            continue
        vistos.add(dom)
        fila.enfileirar(ItemFila(cnpj=cnpj, url=url, dominio=dom))
        enfileirados += 1

    stats = {
        "enfileirados": enfileirados,
        "visitados": 0,
        "ok": 0,
        "bloqueados_robots": 0,
        "bloqueados_politica": 0,
        "bloqueados_captcha": 0,
        "bloqueados_login": 0,
        "erros": 0,
        "com_whatsapp": 0,
        "com_instagram": 0,
        "com_cardapio": 0,
        "com_horario": 0,
        "com_nota": 0,
        "com_delivery": 0,
    }
    resultados: list[dict[str, Any]] = []

    while True:
        item = fila.proximo()
        if item is None:
            break
        stats["visitados"] += 1
        res = cliente.buscar(item.url)
        if not res.ok:
            motivo = res.motivo_parada or "erro"
            if motivo == "robots":
                stats["bloqueados_robots"] += 1
            elif motivo.startswith("politica"):
                stats["bloqueados_politica"] += 1
            elif motivo in ("captcha", "http_403", "http_429", "http_503"):
                stats["bloqueados_captcha"] += 1
                fila.bloquear_dominio(item.dominio)
            elif motivo == "login_wall":
                stats["bloqueados_login"] += 1
                fila.bloquear_dominio(item.dominio)
            else:
                stats["erros"] += 1
            continue

        stats["ok"] += 1
        sinais = extrair_sinais_html(res.html, res.url, last_modified=res.last_modified)
        sinais["cnpj"] = item.cnpj
        sinais["fonte"] = "site_proprio"
        sinais["coletado_em"] = int(time.time())
        if sinais["whatsapp"]:
            stats["com_whatsapp"] += 1
        if sinais["instagram"]:
            stats["com_instagram"] += 1
        if sinais["cardapio_url"]:
            stats["com_cardapio"] += 1
        if sinais["horario"]:
            stats["com_horario"] += 1
        if sinais["nota"] is not None:
            stats["com_nota"] += 1
        if sinais["delivery_links"]:
            stats["com_delivery"] += 1
        resultados.append(sinais)

    return resultados, stats
