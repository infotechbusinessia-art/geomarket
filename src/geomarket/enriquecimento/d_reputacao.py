"""Frente D: reputação agregada (Tavily / Groq compound / Gemini grounding / scrape).

Só agregados (nota + nº avaliações), sem PII. Scraping HTML no runner costuma
falhar (JS / 403). Ordem: tavily → groq/compound → gemini google_search → nada.
"""

from __future__ import annotations

import json
import os
import re
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

import pandas as pd
import requests

from geomarket import cnpj as _limpo
from geomarket import subtipo

from . import cota_busca, d_leitura, estado, privacidade_cc
from .cardapio import chave_texto
from .esquema import normalizar
from .ia import numero, primeiro_objeto_json
from .rede import fonte

UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)
AUTOTESTE = {
    "nome": "Atacadão",
    "cidade": "Rio Branco AC",
    "ra_slug": "atacadao",
}
GEMINI_MODELO = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash"
PAUSA_GROUNDING = float(os.environ.get("D_PAUSA_GROUNDING", "4") or "4")
LIMITE_CONSULTAS_UF = 15
# Buscas demoram mais que extração. Ainda assim, uma fonte fora do ar não pode segurar o job.
TIMEOUT = (5, 30)
FALHAS_PARA_PARAR = 3
ORCAMENTO_S = numero("D_ORCAMENTO_S", 360)
MODELOS_GROUNDING = 2
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
TAVILY_URL = "https://api.tavily.com/search"
FONTES_DE_NOTA = {"tavily", "groq_compound", "google_gemini", "google_maps", "reclame_aqui"}
COMPOUND_PREFERIDOS = ["groq/compound-mini", "groq/compound"]
# Plano grátis Tavily ~1000/mês; para em 900. A variável só pode baixar esse teto.
TAVILY_BUDGET_MES = cota_busca.teto_mes()

_CACHE_COMPOUND: str | None | bool = False  # False=não consultou; None=indisponível; str=id
_MODELOS_SEM_COTA: set[str] = set()
_TAVILY_BASE_MES: int | None = None
_TAVILY_USADAS_SESSAO = 0
_TAVILY_ESGOTADA = False


def fontes_ligadas() -> dict[str, bool]:
    gem = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    groq = bool(os.environ.get("GROQ_API_KEY", "").strip())
    tavily = bool(os.environ.get("TAVILY_API_KEY", "").strip())
    return {
        "tavily": tavily and os.environ.get("D_TAVILY", "true").lower() != "false",
        "groq_compound": groq and os.environ.get("D_GROQ_COMPOUND", "true").lower() != "false",
        "google_gemini": gem and os.environ.get("D_GEMINI_GROUNDING", "true").lower() != "false",
        "google_maps": os.environ.get("SCRAPE_GOOGLE_MAPS", "").lower() == "true",
        "reclame_aqui": os.environ.get("SCRAPE_RECLAME_AQUI", "").lower() == "true",
        "instagram": os.environ.get("SCRAPE_INSTAGRAM", "").lower() == "true"
        or bool(os.environ.get("INSTAGRAM_GRAPH_TOKEN")),
        "consumidor_gov": os.environ.get("SCRAPE_CONSUMIDOR_GOV", "true").lower() != "false",
    }


def ufs_rodizio(n: int = 3, agora: datetime | None = None) -> list[str]:
    """3 UFs por execução no schedule (4 crons/dia × ano)."""
    from geomarket.fontes import UFS

    lista = list(UFS.keys())
    agora = agora or datetime.now(timezone.utc)
    doy = agora.timetuple().tm_yday  # 1..366
    # cron 02/08/14/20 UTC → slot 0..3
    slot = {2: 0, 8: 1, 14: 2, 20: 3}.get(agora.hour, agora.hour // 6 % 4)
    inicio = ((doy - 1) * 4 + slot) * n % len(lista)
    return [lista[(inicio + i) % len(lista)] for i in range(n)]


def _tavily_estado_path() -> Path:
    base = Path(os.environ.get("GEOMARKET_DADOS", "dados"))
    return base / "enriquecimento" / "tavily_mes.json"


def _tavily_base_mes() -> int:
    """Base do mês (arquivo ou env), congelada na 1ª leitura do processo."""
    global _TAVILY_BASE_MES
    if _TAVILY_BASE_MES is not None:
        return _TAVILY_BASE_MES
    env_n = os.environ.get("TAVILY_USADAS_MES", "").strip()
    n_env = int(env_n) if env_n.isdigit() else 0
    path = _tavily_estado_path()
    mes = datetime.now(timezone.utc).strftime("%Y-%m")
    n_arq = 0
    if path.is_file():
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
            if d.get("mes") == mes:
                n_arq = int(d.get("usadas") or 0)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            n_arq = 0
    _TAVILY_BASE_MES = max(n_env, n_arq)
    return _TAVILY_BASE_MES


def tavily_usadas_mes() -> int:
    """Contador mensal (arquivo local + env TAVILY_USADAS_MES + sessão)."""
    return _tavily_base_mes() + _TAVILY_USADAS_SESSAO


def tavily_sessao() -> dict[str, Any]:
    """O que este processo gastou, para o job que junta as UFs somar no contador do mês."""
    return {"tavily": _TAVILY_USADAS_SESSAO, "tavily_esgotada": _TAVILY_ESGOTADA}


def tavily_budget_ok() -> bool:
    """Teto do mês e, nos robôs, a parte desta UF (TAVILY_LIMITE_JOB), reservada antes de começar."""
    limite = os.environ.get("TAVILY_LIMITE_JOB", "").strip()
    if _TAVILY_ESGOTADA or (limite.isdigit() and _TAVILY_USADAS_SESSAO >= int(limite)):
        return False
    return tavily_usadas_mes() < TAVILY_BUDGET_MES


def _tavily_registrar_uso(qtd: int = 1) -> int:
    global _TAVILY_USADAS_SESSAO
    _TAVILY_USADAS_SESSAO += qtd
    path = _tavily_estado_path()
    mes = datetime.now(timezone.utc).strftime("%Y-%m")
    usadas = tavily_usadas_mes()
    try:
        antes = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        antes = antes if isinstance(antes, dict) and antes.get("mes") == mes else {}
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({**antes, "mes": mes, "usadas": usadas}, ensure_ascii=False), encoding="utf-8")
    except (OSError, ValueError):
        pass
    return usadas


def _fonte_da_url(url: str) -> str:
    u = (url or "").lower()
    if "google.com/maps" in u or "goo.gl/maps" in u or "maps.app.goo.gl" in u or "google." in u and "maps" in u:
        return "google_maps"
    if "reclameaqui.com.br" in u:
        return "reclame_aqui"
    if "tripadvisor." in u:
        return "tripadvisor"
    if "ifood.com.br" in u:
        return "ifood"
    if "facebook.com" in u:
        return "facebook"
    if "yelp." in u:
        return "yelp"
    return "tavily"


def extrair_nota_tavily(texto: str, nome: str, url: str = "") -> dict | None:
    """Regex pt-BR: '4,5 estrelas', '4.5 (123)', '4,6 de 5', '★ 4,7', 'nota 4,5', '123 avaliações'."""
    if not texto:
        return None
    nome_l = re.sub(r"\s+", " ", (nome or "").lower()).strip()
    blob = f"{texto}\n{url}"
    blob_l = blob.lower()
    # Exige menção do nome (ou token principal) na URL/snippet.
    if nome_l:
        tokens = [t for t in re.split(r"[^a-z0-9à-ü]+", nome_l) if len(t) >= 4]
        if tokens and not any(t in blob_l for t in tokens[:3]):
            return None
        if not tokens and nome_l not in blob_l:
            return None
    for pat in (
        r"nota\s*(?:de\s*|m[eé]dia\s*(?:de\s*)?)?([1-5](?:[.,]\d)?)",
        r"avalia[cç][aã]o\s*(?:de\s*|m[eé]dia\s*)?([1-5](?:[.,]\d)?)",
        r"[★⭐]\s*([1-5](?:[.,]\d)?)",
        r"([1-5](?:[.,]\d)?)\s*estrelas?",
        r"([1-5](?:[.,]\d)?)\s*(?:/|de)\s*5(?:[.,]0)?\b",
        r"\b([1-5](?:[.,]\d)?)\s*\(\s*([\d.\s]{1,12})\s*(?:avalia[cç][oõ]es|reviews?|opini[oõ]es)?\s*\)",
        r"rating[:\s]+([1-5](?:[.,]\d)?)",
    ):
        m = re.search(pat, texto, re.I)
        if not m:
            continue
        try:
            nota = float(m.group(1).replace(",", "."))
        except ValueError:
            continue
        if 1.0 <= nota <= 5.0:
            avaliacoes = None
            if m.lastindex and m.lastindex >= 2 and m.group(2):
                dig = re.sub(r"\D", "", m.group(2))
                if dig:
                    avaliacoes = int(dig)
            if avaliacoes is None:
                m2 = (
                    re.search(r"([\d.]+)\s*(?:avalia[cç][oõ]es|reviews?|opini[oõ]es|coment[aá]rios)", texto, re.I)
                    or re.search(r"\((\s*[\d.\s]+)\s*\)", texto)
                )
                if m2:
                    dig = re.sub(r"\D", "", m2.group(1))
                    if dig:
                        avaliacoes = int(dig)
            out: dict[str, Any] = {"nota": round(nota, 1), "fonte": _fonte_da_url(url)}
            if avaliacoes:
                out["avaliacoes"] = avaliacoes
            if url.startswith("http"):
                out["url"] = url[:240]
            return out
    return None

class GuardaFonte:
    def __init__(self) -> None:
        self.paradas: set[str] = set()
        self.usos: dict[str, int] = {}
        self.log: list[dict[str, Any]] = []
        self.falhas: dict[str, int] = {}

    def ok(self, fonte: str) -> bool:
        return fonte not in self.paradas

    def parar(self, fonte: str, motivo: str) -> None:
        self.paradas.add(fonte)
        print(f"fonte {fonte} parou: {motivo}", flush=True)

    def registrar(self, fonte: str, **k: Any) -> None:
        self.log.append({"fonte": fonte, **k})
        # Tempo esgotado, queda de conexão ou 5xx. Três seguidas e a fonte para até o fim.
        status = k.get("status")
        ruim = bool(k.get("bloqueio")) and (status is None or status >= 500)
        self.falhas[fonte] = self.falhas.get(fonte, 0) + 1 if ruim else 0
        if self.falhas[fonte] >= FALHAS_PARA_PARAR:
            self.parar(fonte, f"{FALHAS_PARA_PARAR} falhas seguidas")
        print(json.dumps({"scrape": {"fonte": fonte, **k}}, ensure_ascii=False), flush=True)

    def inspecionar(self, fonte: str, status: int, corpo: str, url: str = "") -> str | None:
        low = corpo[:12000].lower()
        final = url.lower()
        if "consent.google" in final or "consent.google" in low[:2000]:
            self.parar(fonte, f"consentimento Google (HTTP {status})")
            return "consentimento"
        if status == 403 and fonte == "reclame_aqui":
            self.parar(fonte, "bloqueado HTTP 403")
            return "bloqueado"
        if status == 429 or any(
            x in low
            for x in (
                "captcha",
                "cf-challenge",
                "unusual traffic",
                "verify you are human",
                "datadome",
                "attention required",
            )
        ):
            self.parar(fonte, f"HTTP {status} / captcha-bloqueio")
            return "captcha"
        if status >= 400:
            if status == 403:
                self.parar(fonte, f"bloqueado HTTP {status}")
                return "bloqueado"
            return f"http_{status}"
        self.usos[fonte] = self.usos.get(fonte, 0) + 1
        return None


def nota_faixa(nota: float | None) -> int:
    if nota is None or nota <= 0:
        return 0
    return max(1, min(7, int(round(nota / 5 * 7))))


def _sessao() -> requests.Session:
    s = requests.Session()
    s.headers.update(
        {
            "User-Agent": UA,
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
    )
    s.cookies.set("CONSENT", "YES+cb.20240101-01-p0.pt+FX+111", domain=".google.com")
    s.cookies.set("SOCS", "CAESHAgCEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiA_LWmBg", domain=".google.com")
    return s


def _redagir(texto: str, chave: str = "") -> str:
    t = texto or ""
    if chave:
        t = t.replace(chave, "[REDACTED]")
    t = re.sub(r"AIza[0-9A-Za-z_\-]{20,}", "[REDACTED]", t)
    t = re.sub(r"key=[0-9A-Za-z_\-]{8,}", "key=[REDACTED]", t)
    t = re.sub(r"Bearer\s+[0-9A-Za-z_\-\.]+", "Bearer [REDACTED]", t, flags=re.I)
    t = re.sub(r"tvly-[0-9A-Za-z_\-]{8,}", "[REDACTED]", t)
    return t[:180].replace("\n", " ")


def buscar_nota_tavily(
    nome: str,
    cidade: str,
    guarda: GuardaFonte,
    s: requests.Session,
    *,
    chave: str | None = None,
    links: dict[str, str] | None = None,
) -> dict | None:
    """Tavily Search (grátis). Uma busca serve à nota e ao cardápio: `links` recebe os endereços achados, sem abrir nenhum."""
    if not guarda.ok("tavily"):
        return None
    chave = (chave or os.environ.get("TAVILY_API_KEY", "")).strip()
    if not chave:
        return None
    if not tavily_budget_ok():
        guarda.parar("tavily", f"budget mensal esgotado (>{TAVILY_BUDGET_MES})")
        return None
    q = f"{nome} {cidade} {'cardápio ' if links is not None else ''}avaliações Google nota".strip()
    http_status: int | None = None
    try:
        r = s.post(
            TAVILY_URL,
            headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
            json={
                "query": q,
                "search_depth": "basic",
                "include_answer": True,
                "max_results": 5,
            },
            timeout=TIMEOUT,
        )
        http_status = r.status_code
        usadas = _tavily_registrar_uso(1)
        if r.status_code >= 400:
            erro = _redagir(r.text, chave)
            guarda.registrar(
                "tavily",
                status=http_status,
                bloqueio=f"http_{http_status}",
                achou=False,
                erro=erro[:120],
                tavily_usadas_mes=usadas,
            )
            # 432/433 = limite do plano grátis do Tavily esgotado: para antes das 900 se a cota acabar.
            if r.status_code in (432, 433):
                globals()["_TAVILY_ESGOTADA"] = True
            if r.status_code in (401, 403, 429, 432, 433):
                guarda.parar("tavily", f"HTTP {r.status_code}")
            return None
        data = r.json()
        answer = str(data.get("answer") or "")
        results = data.get("results") or []
        if links is not None:
            links.update(links_da_busca(results, nome))
        candidatos: list[tuple[str, str]] = [(answer, "")]
        for item in results:
            if not isinstance(item, dict):
                continue
            candidatos.append(
                (str(item.get("content") or item.get("snippet") or ""), str(item.get("url") or ""))
            )
            candidatos.append((str(item.get("title") or ""), str(item.get("url") or "")))
        ag = None
        for texto, url in candidatos:
            ag = extrair_nota_tavily(texto, nome, url)
            if ag:
                if not ag.get("url") and url.startswith("http"):
                    ag["url"] = url[:240]
                break
        if ag and not ag.get("url"):
            for item in results:
                u = (item or {}).get("url") if isinstance(item, dict) else None
                if isinstance(u, str) and u.startswith("http") and extrair_nota_tavily(
                    f"{answer}\n{u}", nome, u
                ):
                    ag["url"] = u[:240]
                    break
        if ag and not ag.get("url"):
            ag = None  # contrato: precisa de URL da fonte
        guarda.registrar(
            "tavily",
            status=http_status,
            bloqueio=None,
            achou=bool(ag),
            nota=ag.get("nota") if ag else None,
            tavily_usadas_mes=usadas,
        )
        return ag
    except (requests.RequestException, ValueError, TypeError, KeyError) as e:
        guarda.registrar(
            "tavily",
            status=http_status,
            bloqueio=type(e).__name__,
            achou=False,
            erro=_redagir(str(e), chave)[:120],
        )
        return None


def links_da_busca(resultados: list, nome: str) -> dict[str, str]:
    """Cardápio em plataforma, link da bio ou Instagram que citam a empresa. Só o endereço; a página não é aberta."""
    alvo = [p.lower() for p in subtipo.padrao().normalizar(nome) if len(p) >= 4][:3]  # sem LTDA, "comércio" e CPF
    out: dict[str, str] = {}
    for r in resultados:
        url = str(r.get("url") or "") if isinstance(r, dict) else ""
        reg = fonte(url)
        if not reg or not alvo or not all(p in chave_texto(f"{url} {r.get('title') or ''}").replace(" ", "") for p in alvo):
            continue
        campo = {"cardapio": "cardapio_link", "bio": "link_bio"}.get(reg["tipo"]) or ("instagram" if reg["nome"] == "Instagram" else "")
        if campo and reg["acesso"] != "proibido" and not re.search(r"/(?:p|reel|explore|stories)/", url):
            out.setdefault(campo, url[:200])
    return out


def extrair_nota_maps(html: str) -> dict | None:
    for pat_nota, pat_n in (
        (r'"rating"\s*:\s*([1-5](?:\.\d+)?)', r'"user_ratings_total"\s*:\s*(\d+)'),
        (r'\\"rating\\"\s*:\s*([1-5](?:\.\d+)?)', r'\\"user_ratings_total\\"\s*:\s*(\d+)'),
        (r"aria-label=\"\s*([\d.,]+)\s*estrelas?\s+(?:de\s+)?([\d.]+)\s*avalia", None),
        (r"([\d],[\d]|[\d]\.[\d])\s*\((\d[\d.]*)\)", None),
    ):
        if pat_n is None:
            m = re.search(pat_nota, html, re.I)
            if not m:
                continue
            g = m.groups()
            nota = float(str(g[0]).replace(",", "."))
            qtd = int(re.sub(r"\D", "", g[1])) if len(g) > 1 else None
            if 1 <= nota <= 5:
                return {"nota": nota, "avaliacoes": qtd}
        else:
            mn = re.search(pat_nota, html)
            mq = re.search(pat_n, html)
            if mn:
                nota = float(mn.group(1))
                qtd = int(mq.group(1)) if mq else None
                if 1 <= nota <= 5:
                    return {"nota": nota, "avaliacoes": qtd}
    return None


def extrair_nota_ra(html: str) -> dict | None:
    score = re.search(r'"finalScore"\s*:\s*([\d.]+)', html) or re.search(
        r'class="score"[^>]*>\s*([\d.,]+)\s*/\s*10', html, re.I
    )
    if not score:
        return None
    nota10 = float(score.group(1).replace(",", "."))
    nota5 = round(nota10 / 2, 2)
    rec = re.search(r'"totalComplains"\s*:\s*(\d+)', html) or re.search(r"([\d.]+)\s*reclama", html, re.I)
    return {
        "nota": nota5,
        "nota_ra": nota10,
        "avaliacoes": int(re.sub(r"\D", "", rec.group(1))) if rec else None,
    }


def _data_iso(v: Any) -> str | None:
    """Data AAAA-MM-DD válida, não futura. Só a data: nada de texto de avaliação nem nome de quem avaliou."""
    if not isinstance(v, str):
        return None
    m = re.fullmatch(r"\s*(\d{4})-(\d{2})-(\d{2})\s*", v)
    if not m:
        return None
    try:
        d = date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None
    return d.isoformat() if d <= date.today() else None


def _situacao(obj: dict) -> dict[str, Any]:
    """Data da avaliação mais recente e fechamento definitivo, quando a fonte diz."""
    out: dict[str, Any] = {}
    for k in ("ultima_avaliacao", "nota_data", "data_ultima_avaliacao"):
        if d := _data_iso(obj.get(k)):
            out["nota_data"] = d
            break
    f = obj.get("fechado_permanente", obj.get("permanentemente_fechado"))
    if f is True or (isinstance(f, str) and f.strip().lower() in ("true", "sim", "permanentemente fechado")):
        out["fechado_permanente"] = True
    return out


def _parse_nota_json(texto: str, fonte: str) -> dict | None:
    """Aceita só JSON com nota 1.0–5.0 e URL http(s)."""
    obj = primeiro_objeto_json(texto or "")
    if obj is None:
        m = re.search(r"\{[\s\S]*\}", texto or "")
        if m:
            try:
                obj = json.loads(m.group(0))
            except json.JSONDecodeError:
                return None
    if not isinstance(obj, dict):
        return None
    try:
        nota = float(str(obj.get("nota", "")).replace(",", "."))
    except (TypeError, ValueError):
        return None
    if not (1.0 <= nota <= 5.0):
        return None
    url = obj.get("url") or obj.get("fonte_url") or obj.get("fonte")
    if not (isinstance(url, str) and url.startswith("http")):
        return None
    out: dict[str, Any] = {"nota": nota, "fonte": fonte, "url": url[:240]}
    out.update(_situacao(obj))
    av = obj.get("avaliacoes")
    if av is not None:
        try:
            n = int(re.sub(r"\D", "", str(av)) or "0")
            if n > 0:
                out["avaliacoes"] = n
        except ValueError:
            pass
    return out


# groq/compound e groq/compound-mini foram desligados pela Groq em 21/09/2026. O substituto com busca na web é
# openai/gpt-oss-20b (ou 120b) com a ferramenta embutida browser_search. A escolha sai da lista atual de modelos.
BUSCA_GPT_OSS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]
COMPOUND_PREFERIDOS = ["groq/compound-mini", "groq/compound", *BUSCA_GPT_OSS]


def modelo_compound(chave: str = "") -> str | None:
    """Modelo Groq com busca na web disponível agora: compound, se ainda listado, senão gpt-oss com browser_search."""
    global _CACHE_COMPOUND
    if _CACHE_COMPOUND is not False:
        return _CACHE_COMPOUND if isinstance(_CACHE_COMPOUND, str) else None
    chave = (chave or os.environ.get("GROQ_API_KEY", "")).strip()
    if not chave:
        _CACHE_COMPOUND = None
        return None
    fixo = os.environ.get("D_COMPOUND_MODEL", "").strip()
    ids: list[str] = []
    listou = False
    try:
        r = requests.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {chave}"},
            timeout=(5, 15),
        )
        print(
            json.dumps(
                {"ia": "groq", "modelo": "list_models_compound", "http_status": r.status_code},
                ensure_ascii=False,
            ),
            flush=True,
        )
        if r.ok:
            ids = [str(m.get("id", "")) for m in r.json().get("data", [])]
            listou = True
    except (requests.RequestException, ValueError) as e:
        print(
            json.dumps(
                {"ia": "groq", "modelo": "list_models_compound", "http_status": None, "erro": type(e).__name__},
                ensure_ascii=False,
            ),
            flush=True,
        )
    escolhido = None
    if listou:
        if fixo and fixo in ids:
            escolhido = fixo
        else:
            for pref in COMPOUND_PREFERIDOS:
                if pref in ids:
                    escolhido = pref
                    break
            if not escolhido:
                escolhido = next((i for i in ids if "compound" in i.lower()), None)
        # Só os ids, sem nada da conta: ajuda a conferir a escolha no log público.
        print(json.dumps({"ia": "groq", "modelos_busca": [i for i in ids if "compound" in i or "gpt-oss" in i],
                          "escolhido": escolhido}, ensure_ascii=False), flush=True)
    else:
        # Lista indisponível: tenta o modelo de busca atual; se ele falhar, a fonte para nesta execução.
        escolhido = fixo or BUSCA_GPT_OSS[0]
    _CACHE_COMPOUND = escolhido
    return escolhido


def _corpo_groq_busca(modelo: str, prompt: str) -> dict[str, Any]:
    corpo: dict[str, Any] = {"model": modelo, "messages": [{"role": "user", "content": prompt}], "temperature": 0}
    if modelo in BUSCA_GPT_OSS or "gpt-oss" in modelo:
        corpo.update({"tools": [{"type": "browser_search"}], "tool_choice": "required", "reasoning_effort": "low"})
    return corpo


def buscar_nota_groq_compound(
    nome: str,
    cidade: str,
    guarda: GuardaFonte,
    s: requests.Session,
    *,
    chave: str | None = None,
) -> dict | None:
    """Groq compound com busca web embutida. Só nota agregada + URL."""
    if not guarda.ok("groq_compound"):
        return None
    chave = (chave or os.environ.get("GROQ_API_KEY", "")).strip()
    modelo = modelo_compound(chave)
    if not modelo:
        return None
    prompt = (
        "Busque na web a nota agregada no Google (Maps/avaliações) da empresa brasileira "
        f"'{nome}' em '{cidade}'. "
        "Responda APENAS um JSON: "
        '{"nota": <1.0 a 5.0 ou null>, "avaliacoes": <inteiro ou null>, "url": "<URL http da fonte>", '
        '"ultima_avaliacao": "<data AAAA-MM-DD da avaliação ou comentário mais recente, ou null>", '
        '"fechado_permanente": <true só se a fonte disser "permanentemente fechado", senão false>}. '
        "Não inclua texto de avaliações nem nomes de pessoas. "
        "Sem nomes de pessoa, sem markdown."
    )
    http_status: int | None = None
    try:
        r = s.post(
            GROQ_URL,
            headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
            json=_corpo_groq_busca(modelo, prompt),
            timeout=TIMEOUT,
        )
        # Modelo sumiu da Groq entre a lista e a chamada: passa uma vez para o próximo da preferência.
        if r.status_code in (400, 404) and modelo in COMPOUND_PREFERIDOS:
            seguintes = [m for m in COMPOUND_PREFERIDOS[COMPOUND_PREFERIDOS.index(modelo) + 1:] if m in BUSCA_GPT_OSS]
            if seguintes:
                global _CACHE_COMPOUND
                modelo = seguintes[0]
                _CACHE_COMPOUND = modelo
                r = s.post(
                    GROQ_URL,
                    headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
                    json=_corpo_groq_busca(modelo, prompt),
                    timeout=TIMEOUT,
                )
        http_status = r.status_code
        if r.status_code >= 400:
            erro = _redagir(r.text, chave)
            guarda.registrar(
                "groq_compound",
                status=http_status,
                modelo=modelo,
                bloqueio=f"http_{http_status}",
                achou=False,
                erro=erro[:120],
            )
            if r.status_code in (429, 403, 404):
                guarda.parar("groq_compound", f"HTTP {r.status_code}")
            return None
        msg = r.json()["choices"][0]["message"]
        if isinstance(msg, dict):
            texto = msg.get("content") or ""
            if not texto and isinstance(msg.get("reasoning"), str):
                texto = msg["reasoning"]
        else:
            texto = str(msg)
        ag = _parse_nota_json(str(texto), "groq_compound")
        guarda.registrar(
            "groq_compound",
            status=http_status,
            modelo=modelo,
            bloqueio=None,
            achou=bool(ag),
            nota=ag.get("nota") if ag else None,
        )
        if not ag:
            trecho = _redagir(str(texto).replace("\n", " "), chave)[:150]
            print(
                json.dumps(
                    {"ia": "groq", "modelo": modelo, "parse": "falhou", "trecho": trecho},
                    ensure_ascii=False,
                ),
                flush=True,
            )
        return ag
    except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as e:
        guarda.registrar(
            "groq_compound",
            status=http_status,
            modelo=modelo,
            bloqueio=type(e).__name__,
            achou=False,
            erro=_redagir(str(e), chave)[:120],
        )
        return None


class _CotaModelo(Exception):
    pass


def _grounding_modelo(
    nome: str,
    cidade: str,
    guarda: GuardaFonte,
    s: requests.Session,
    *,
    chave: str | None = None,
    modelo: str = GEMINI_MODELO,
) -> dict | None:
    if not guarda.ok("google_gemini"):
        return None
    chave = (chave or os.environ.get("GEMINI_API_KEY", "")).strip()
    if not chave:
        return None
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{modelo}:generateContent"
    prompt = (
        "Pesquise a nota agregada no Google (Maps/avaliações) da empresa brasileira "
        f"'{nome}' em '{cidade}'. "
        "Responda APENAS um JSON com as chaves: nota (número de 1.0 a 5.0), "
        "avaliacoes (inteiro ou null), url (URL da fonte citada). "
        "ultima_avaliacao (data AAAA-MM-DD da avaliação ou comentário mais recente, ou null), "
        "fechado_permanente (true só se a fonte disser 'permanentemente fechado'). "
        "Sem nomes de pessoa, sem comentários, sem markdown."
    )
    http_status: int | None = None
    try:
        r = s.post(
            url,
            headers={"Content-Type": "application/json", "x-goog-api-key": chave},
            json={
                "contents": [{"parts": [{"text": prompt}]}],
                "tools": [{"google_search": {}}],
                "generationConfig": {"temperature": 0},
            },
            timeout=TIMEOUT,
        )
        http_status = r.status_code
        corpo = r.text
        if r.status_code >= 400:
            erro = _redagir(corpo, chave)
            guarda.registrar(
                "google_gemini",
                status=http_status,
                modelo=modelo,
                bloqueio=f"http_{http_status}",
                achou=False,
                erro=erro[:120],
            )
            if r.status_code in (429, 403, 404):
                raise _CotaModelo(str(r.status_code))
            return None
        data = r.json()
        partes = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        texto = " ".join(p.get("text", "") for p in partes if isinstance(p, dict))
        gm = data.get("candidates", [{}])[0].get("groundingMetadata") or {}
        chunks = gm.get("groundingChunks") or gm.get("groundingSupports") or []
        ag = _parse_nota_json(texto, "google_gemini")
        if ag is None:
            # grounding às vezes traz URL mas o texto falhou no parse estrito
            try:
                obj = primeiro_objeto_json(texto)
                if isinstance(obj, dict):
                    # tenta completar URL pelos chunks
                    if not obj.get("url") and chunks:
                        for ch in chunks:
                            u = (ch.get("web") or {}).get("uri") or ch.get("uri")
                            if isinstance(u, str) and u.startswith("http"):
                                obj["url"] = u
                                break
                    ag = _parse_nota_json(json.dumps(obj), "google_gemini")
            except Exception:  # noqa: BLE001
                pass
        if ag and not ag.get("url") and chunks:
            for ch in chunks:
                u = (ch.get("web") or {}).get("uri") or ch.get("uri")
                if isinstance(u, str) and u.startswith("http"):
                    ag["url"] = u[:240]
                    break
            if not ag.get("url"):
                ag = None
        guarda.registrar(
            "google_gemini",
            status=http_status,
            modelo=modelo,
            bloqueio=None,
            achou=bool(ag),
            nota=ag.get("nota") if ag else None,
        )
        return ag
    except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as e:
        guarda.registrar(
            "google_gemini",
            status=http_status,
            modelo=modelo,
            bloqueio=type(e).__name__,
            achou=False,
            erro=_redagir(str(e), chave)[:120],
        )
        return None


def buscar_nota_gemini_grounding(
    nome: str,
    cidade: str,
    guarda: GuardaFonte,
    s: requests.Session,
    *,
    chave: str | None = None,
) -> dict | None:
    """Tenta modelos Gemini; 429/403/404 passa para o próximo. Free tier costuma sem cota de grounding."""
    if not guarda.ok("google_gemini"):
        return None
    chave = (chave or os.environ.get("GEMINI_API_KEY", "")).strip()
    if not chave:
        return None
    try:
        from .c_ia import modelos_gemini

        modelos = [m for m in modelos_gemini(chave) if m not in _MODELOS_SEM_COTA]
    except Exception:  # noqa: BLE001
        modelos = [GEMINI_MODELO]
    ultimo = ""
    for modelo in modelos[:MODELOS_GROUNDING]:
        try:
            return _grounding_modelo(nome, cidade, guarda, s, chave=chave, modelo=modelo)
        except _CotaModelo as e:
            _MODELOS_SEM_COTA.add(modelo)
            ultimo = str(e)
            continue
    guarda.parar("google_gemini", f"HTTP {ultimo or 'sem modelo'} em todos os modelos")
    return None


def buscar_maps_agregado(nome: str, cidade: str, guarda: GuardaFonte, s: requests.Session) -> dict | None:
    if not guarda.ok("google_maps"):
        return None
    q = f"{nome} {cidade}".strip()
    urls = [
        f"https://www.google.com/maps/search/{quote(q)}",
        f"https://www.google.com/search?tbm=map&hl=pt-BR&q={quote(q)}",
        f"https://www.google.com/search?hl=pt-BR&gl=br&q={quote(q + ' avaliações')}",
    ]
    for url in urls:
        try:
            r = s.get(url, timeout=(5, 15), allow_redirects=True)
        except requests.RequestException as e:
            guarda.registrar("google_maps", status=None, url=url[:120], erro=type(e).__name__, achou=False)
            guarda.parar("google_maps", str(e))
            return None
        bloqueio = guarda.inspecionar("google_maps", r.status_code, r.text, str(r.url))
        ag = None if bloqueio else extrair_nota_maps(r.text)
        guarda.registrar(
            "google_maps",
            status=r.status_code,
            url=str(r.url)[:160],
            bloqueio=bloqueio,
            achou=bool(ag),
            bytes=len(r.content),
        )
        if bloqueio in ("captcha", "consentimento", "bloqueado"):
            return None
        if ag:
            return ag
    return None


def buscar_reclame_aqui(nome: str, slug: str | None, guarda: GuardaFonte, s: requests.Session) -> dict | None:
    if not guarda.ok("reclame_aqui"):
        return None
    urls: list[str] = []
    if slug:
        urls.append(f"https://www.reclameaqui.com.br/empresa/{slug}/")
    else:
        slug_guess = re.sub(r"[^a-z0-9]+", "-", nome.lower()).strip("-")
        if slug_guess:
            urls.append(f"https://www.reclameaqui.com.br/empresa/{slug_guess}/")
        urls.append(f"https://www.reclameaqui.com.br/busca/?q={quote(nome)}")
    for url in urls[:1]:
        try:
            r = s.get(url, timeout=(5, 15), allow_redirects=True)
        except requests.RequestException as e:
            guarda.registrar("reclame_aqui", status=None, url=url[:120], erro=type(e).__name__, achou=False)
            return None
        bloqueio = guarda.inspecionar("reclame_aqui", r.status_code, r.text, str(r.url))
        ag = None if bloqueio else extrair_nota_ra(r.text)
        guarda.registrar(
            "reclame_aqui",
            status=r.status_code,
            url=str(r.url)[:160],
            bloqueio=bloqueio,
            achou=bool(ag),
            bytes=len(r.content),
        )
        if bloqueio in ("captcha", "consentimento", "bloqueado"):
            return None
        if ag:
            return ag
    return None


def _buscar_nota_ordem(
    nome: str,
    cidade: str,
    guarda: GuardaFonte,
    s: requests.Session,
    ligadas: dict[str, bool],
    links: dict[str, str] | None = None,
) -> dict | None:
    """Ordem: tavily → groq compound → gemini grounding."""
    if ligadas.get("tavily") and guarda.ok("tavily"):
        ag = buscar_nota_tavily(nome, cidade, guarda, s, links=links)
        if ag:
            return ag
    if ligadas.get("groq_compound") and guarda.ok("groq_compound"):
        if modelo_compound():
            ag = buscar_nota_groq_compound(nome, cidade, guarda, s)
            if ag:
                return ag
    if ligadas.get("google_gemini") and guarda.ok("google_gemini"):
        ag = buscar_nota_gemini_grounding(nome, cidade, guarda, s)
        if ag:
            return ag
    return None


def _falha_cota(guarda: GuardaFonte, fonte: str = "tavily") -> bool:
    """401/403/429 ou budget — cota, não 'quebrada'."""
    if fonte in guarda.paradas:
        return True
    for e in guarda.log:
        if e.get("fonte") != fonte:
            continue
        b = str(e.get("bloqueio") or "")
        if b in ("http_401", "http_403", "http_429", "http_432", "http_433") or "budget" in str(e.get("erro") or "").lower():
            return True
    return False


def autoteste(s: requests.Session | None = None) -> dict[str, Any]:
    """Atacadão · Rio Branco. Sem fontes ou só cota → desligada (não quebrada)."""
    ligadas = fontes_ligadas()
    guarda = GuardaFonte()
    sess = s or _sessao()
    compound = modelo_compound() if ligadas.get("groq_compound") else None
    out: dict[str, Any] = {
        "empresa": f"{AUTOTESTE['nome']} / {AUTOTESTE['cidade']}",
        "tavily": None,
        "groq_compound": None,
        "google_gemini": None,
        "google_maps": None,
        "reclame_aqui": None,
        "compound_modelo": compound,
        "tavily_usadas_mes": tavily_usadas_mes() if ligadas.get("tavily") else None,
        "ok": False,
        "desligada": False,
        "log": [],
    }
    tem_fonte_busca = (
        ligadas.get("tavily")
        or bool(compound)
        or ligadas.get("google_gemini")
        or ligadas["google_maps"]
        or ligadas["reclame_aqui"]
    )
    if not tem_fonte_busca:
        out["desligada"] = True
        out["detalhe"] = "sem tavily/groq/compound e SCRAPE_*/grounding indisponíveis"
        print(json.dumps({"autoteste_d": {k: v for k, v in out.items() if k != "log"}}, ensure_ascii=False), flush=True)
        return out

    if ligadas.get("tavily"):
        if not tavily_budget_ok():
            guarda.parar("tavily", f"budget mensal esgotado (>{TAVILY_BUDGET_MES})")
            out["desligada"] = True
            out["detalhe"] = f"tavily_usadas_mes={tavily_usadas_mes()} budget esgotado"
            out["paradas"] = sorted(guarda.paradas)
            print(json.dumps({"autoteste_d": {k: v for k, v in out.items() if k != "log"}}, ensure_ascii=False), flush=True)
            return out
        out["tavily"] = buscar_nota_tavily(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        out["tavily_usadas_mes"] = tavily_usadas_mes()
        time.sleep(min(PAUSA_GROUNDING, 1.0))
    if not out["tavily"] and compound and ligadas.get("groq_compound"):
        out["groq_compound"] = buscar_nota_groq_compound(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(min(PAUSA_GROUNDING, 2.0))
    if not out["tavily"] and not out["groq_compound"] and ligadas.get("google_gemini"):
        out["google_gemini"] = buscar_nota_gemini_grounding(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(min(PAUSA_GROUNDING, 2.0))
    if ligadas["google_maps"]:
        out["google_maps"] = buscar_maps_agregado(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(1.0)
    if ligadas["reclame_aqui"]:
        out["reclame_aqui"] = buscar_reclame_aqui(AUTOTESTE["nome"], AUTOTESTE["ra_slug"], guarda, sess)
    out["log"] = guarda.log
    out["paradas"] = sorted(guarda.paradas)
    out["ok"] = bool(
        out["tavily"] or out["groq_compound"] or out["google_gemini"] or out["google_maps"] or out["reclame_aqui"]
    )
    if not out["ok"]:
        so_cota = (
            ligadas.get("tavily")
            and _falha_cota(guarda, "tavily")
            and not compound
            and not ligadas["google_maps"]
            and not ligadas["reclame_aqui"]
            and (not ligadas.get("google_gemini") or "google_gemini" in guarda.paradas or not out["google_gemini"])
        )
        if so_cota or (
            not compound
            and not ligadas["google_maps"]
            and not ligadas["reclame_aqui"]
            and not out["tavily"]
            and ("google_gemini" in guarda.paradas or not out["google_gemini"])
        ):
            out["desligada"] = True
            if _falha_cota(guarda, "tavily"):
                out["detalhe"] = f"tavily sem cota; tavily_usadas_mes={tavily_usadas_mes()}"
            else:
                out["detalhe"] = "fontes de nota sem cota free / indisponíveis"
    print(json.dumps({"autoteste_d": {k: v for k, v in out.items() if k != "log"}}, ensure_ascii=False), flush=True)
    return out


def privacidade_cc_pn(row: Any) -> bool:
    return privacidade_cc.pessoa_natural(row)


def enriquecer(
    empresas: pd.DataFrame,
    *,
    limite: int = LIMITE_CONSULTAS_UF,
    pausa: float | None = None,
    busca_maps: Callable[..., dict | None] | None = None,
    pular_autoteste: bool = False,
    marcas: list[dict] | None = None,
    rede: Any = None,
    plano_b: Any = None,
    ia: Any = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    ligadas = fontes_ligadas()
    limite = min(int(limite), LIMITE_CONSULTAS_UF)
    pausa_g = PAUSA_GROUNDING if pausa is None else float(pausa)
    stats: dict[str, Any] = {
        "buscas": {},
        "achados_por_fonte": {},
        "bloqueios": [],
        "autoteste_ok": None,
        "estado": "ok",
        "limite": limite,
        "tavily_usadas_mes": tavily_usadas_mes() if ligadas.get("tavily") else None,
    }
    compound = modelo_compound() if ligadas.get("groq_compound") else None
    stats["compound_modelo"] = compound
    ativas = (
        ligadas.get("tavily")
        or bool(compound)
        or ligadas.get("google_gemini")
        or ligadas["google_maps"]
        or ligadas["reclame_aqui"]
        or ligadas["instagram"]
    )
    if not ativas:
        stats["estado"] = "desligada"
        stats["detalhe"] = "sem tavily/groq/compound e sem SCRAPE_*/GEMINI grounding"
        return normalizar(pd.DataFrame()), stats

    # Só compound esperado mas não listado, e sem tavily/gemini/scrape
    if (
        not ligadas.get("tavily")
        and not compound
        and not ligadas["google_maps"]
        and not ligadas["reclame_aqui"]
        and not ligadas.get("google_gemini")
    ):
        stats["estado"] = "desligada"
        stats["detalhe"] = "groq/compound(-mini) não listado e sem tavily"
        return normalizar(pd.DataFrame()), stats

    s = _sessao()
    if not pular_autoteste and (
        ligadas.get("tavily")
        or ligadas.get("groq_compound")
        or ligadas.get("google_gemini")
        or ligadas["google_maps"]
        or ligadas["reclame_aqui"]
    ):
        at = autoteste(s)
        stats["autoteste_ok"] = at["ok"]
        stats["autoteste_429"] = sorted({str(e.get("fonte")) for e in (at.get("log") or []) if e.get("status") == 429})
        stats["tavily_usadas_mes"] = at.get("tavily_usadas_mes")
        stats["autoteste"] = {
            "tavily": bool(at.get("tavily")),
            "groq_compound": bool(at.get("groq_compound")),
            "google_gemini": bool(at.get("google_gemini")),
            "google_maps": bool(at["google_maps"]),
            "reclame_aqui": bool(at["reclame_aqui"]),
            "compound_modelo": at.get("compound_modelo"),
            "paradas": at.get("paradas") or [],
        }
        if at.get("desligada") and not at["ok"]:
            stats["estado"] = "desligada"
            stats["detalhe"] = at.get("detalhe") or "fontes de nota indisponíveis"
            stats["bloqueios"] = at.get("paradas") or []
            return normalizar(pd.DataFrame()), stats
        if not at["ok"]:
            # Cota (tavily parado) sem compound → desligada; compound sem nota → quebrada
            paradas = set(at.get("paradas") or [])
            if "tavily" in paradas and not compound:
                stats["estado"] = "desligada"
                stats["detalhe"] = at.get("detalhe") or f"tavily_usadas_mes={tavily_usadas_mes()} sem cota"
                stats["bloqueios"] = sorted(paradas)
                return normalizar(pd.DataFrame()), stats
            if compound:
                stats["estado"] = "quebrada"
                stats["bloqueios"] = sorted(paradas) or ["sem_nota_no_autoteste"]
                return normalizar(pd.DataFrame()), stats
            stats["estado"] = "desligada"
            stats["detalhe"] = "sem compound; autoteste sem nota (tavily/grounding/scrape)"
            return normalizar(pd.DataFrame()), stats

    guarda = GuardaFonte()
    fim = time.monotonic() + ORCAMENTO_S
    busca = busca_maps or buscar_maps_agregado
    linhas = []
    consultas = 0
    for i, row in enumerate(empresas.itertuples(index=False)):
        if i >= limite or consultas >= LIMITE_CONSULTAS_UF:
            break
        if time.monotonic() >= fim:
            stats["tempo_esgotado"] = True  # quem ficou de fora não ganha marca e volta na próxima
            break
        cnpj = _limpo.limpar(row.cnpj)
        nome = getattr(row, "fantasia", None) or getattr(row, "razao", None) or ""
        cidade = getattr(row, "municipio_nome", None) or getattr(row, "cidade", None) or ""
        extra: dict = {}
        achados_link: dict[str, str] = {}
        faixa = 0
        tem_busca = ligadas.get("tavily") or ligadas.get("groq_compound") or ligadas.get("google_gemini")
        if nome and tem_busca:
            if ligadas.get("tavily") and guarda.ok("tavily"):
                fonte_key = "tavily"
            elif compound and guarda.ok("groq_compound"):
                fonte_key = "groq_compound"
            else:
                fonte_key = "google_gemini"
            stats["buscas"][fonte_key] = stats["buscas"].get(fonte_key, 0) + 1
            consultas += 1
            links: dict[str, str] | None = {} if str(getattr(row, "cnae", "") or "")[:3] == "561" else None
            ag = _buscar_nota_ordem(str(nome), str(cidade), guarda, s, ligadas, links)
            if ag:
                extra["nota"] = ag["nota"]
                if ag.get("avaliacoes") is not None:
                    extra["avaliacoes"] = ag["avaliacoes"]
                if ag.get("url"):
                    extra["nota_url"] = ag["url"]
                extra["nota_fonte"] = ag.get("fonte") or fonte_key
                for k in ("nota_data", "fechado_permanente"):
                    if ag.get(k) is not None:
                        extra[k] = ag[k]
                faixa = nota_faixa(ag["nota"])
                fk = ag.get("fonte") or fonte_key
                stats["achados_por_fonte"][fk] = stats["achados_por_fonte"].get(fk, 0) + 1
            if links:
                achados_link = links
            time.sleep(pausa_g)
        # Leitura de páginas: o robô busca páginas públicas e a IA de texto (Gemini, depois Groq) extrai o JSON.
        if ia is not None and rede is not None and nome and not privacidade_cc_pn(row) and (not extra or "nota_data" not in extra):
            paginas = d_leitura.paginas_da_empresa(row, rede, plano_b, stats)
            if not paginas or not extra:
                if b := d_leitura.busca_publica(str(nome), str(cidade), rede, stats):
                    paginas.append(b)
            lido = d_leitura.ler_com_ia(ia, str(nome), str(cidade), paginas, stats)
            if lido:
                stats["leituras_ia"] = stats.get("leituras_ia", 0) + 1
                for k, v in d_leitura.links_validos(lido).items():
                    extra.setdefault(k, v)
                sit = _situacao({"ultima_avaliacao": lido.get("ultima_avaliacao"), "fechado_permanente": lido.get("fechado_permanente")})
                for k, v in sit.items():
                    extra.setdefault(k, v)
                if "nota" not in extra:
                    ag2 = _parse_nota_json(json.dumps({"nota": lido.get("nota"), "avaliacoes": lido.get("avaliacoes"),
                                                      "url": lido.get("site") or "https://leitura.local/"}), "leitura_ia")
                    if ag2:
                        extra["nota"] = ag2["nota"]
                        if ag2.get("avaliacoes") is not None:
                            extra["avaliacoes"] = ag2["avaliacoes"]
                        fonte_lida = str(lido.get("_provedor") or "ia")
                        extra["nota_fonte"] = f"leitura:{fonte_lida}"
                        if isinstance(lido.get("url"), str) and lido["url"].startswith("http"):
                            extra["nota_url"] = lido["url"][:240]
                        faixa = nota_faixa(ag2["nota"])
                        stats["achados_por_fonte"]["leitura_ia"] = stats["achados_por_fonte"].get("leitura_ia", 0) + 1
                        k_nota = f"notas_leitura_{fonte_lida}"
                        stats[k_nota] = stats.get(k_nota, 0) + 1
        if not extra and ligadas["google_maps"] and nome and guarda.ok("google_maps"):
            stats["buscas"]["google_maps"] = stats["buscas"].get("google_maps", 0) + 1
            consultas += 1
            ag = busca(str(nome), str(cidade), guarda, s)
            if ag:
                extra["nota"] = ag["nota"]
                if ag.get("avaliacoes") is not None:
                    extra["avaliacoes"] = ag["avaliacoes"]
                faixa = nota_faixa(ag["nota"])
                stats["achados_por_fonte"]["google_maps"] = stats["achados_por_fonte"].get("google_maps", 0) + 1
            time.sleep(2.0)
        if not extra and ligadas["reclame_aqui"] and nome and guarda.ok("reclame_aqui"):
            stats["buscas"]["reclame_aqui"] = stats["buscas"].get("reclame_aqui", 0) + 1
            consultas += 1
            ag = buscar_reclame_aqui(str(nome), None, guarda, s)
            if ag:
                extra["nota"] = ag["nota"]
                if ag.get("nota_ra") is not None:
                    extra["nota_ra"] = ag["nota_ra"]
                faixa = max(faixa, nota_faixa(ag["nota"]))
                stats["achados_por_fonte"]["reclame_aqui"] = stats["achados_por_fonte"].get("reclame_aqui", 0) + 1
            time.sleep(2.0)
        if marcas is not None and nome:
            # Fonte parada por cota ou bloqueio não respondeu: a empresa volta na próxima execução.
            parou = bool(guarda.paradas) and not extra
            marcas.append(estado.marca(cnpj, "D", "achou" if extra else "pendente" if parou else "nao_achou",
                                       "fonte parada: " + ", ".join(sorted(guarda.paradas)) if parou else "", str(extra.get("nota_fonte") or "")))  # fmt: skip
        extra.update(achados_link)
        if not extra:
            continue
        linhas.append(
            {
                "cnpj": cnpj,
                "site": None,
                "sancao": False,
                "divida": False,
                "nota_faixa": faixa,
                "redes": "instagram" in extra,
                "cardapio": False,
                "extra": json.dumps(extra, ensure_ascii=False),
            }
        )
    stats["bloqueios"] = sorted(guarda.paradas)
    stats["consultas"] = consultas
    respondeu = any(e.get("status") == 200 and e.get("fonte") in FONTES_DE_NOTA for e in guarda.log)
    stats["fonte_respondeu"] = respondeu
    cota = sorted(
        {str(e.get("fonte")) for e in guarda.log if e.get("status") == 429 or str(e.get("bloqueio") or "") == "http_429"}
        | {f"leitura_{p}" for p in ("gemini", "groq") if stats.get(f"{p}_429")}
        | set(stats.get("autoteste_429") or [])
        | ({"duckduckgo"} if stats.get("duckduckgo_motivo") == "HTTP 429" else set())
    )
    stats["fontes_429"] = cota
    tem_resultado = bool(linhas) or any(stats.get("achados_por_fonte", {}).values())
    if cota and tem_resultado:
        stats["estado"] = "parcial"
        stats["detalhe"] = "parcial: cota HTTP 429 em " + ",".join(cota)
    # Nenhuma fonte de nota respondeu (cota, bloqueio ou modelo fora do ar): não é "ok".
    if consultas and not linhas and not respondeu:
        stats["estado"] = "erro"
        stats["detalhe"] = ("sem fonte de nota disponível: bloqueios=" + ",".join(sorted(guarda.paradas)))[:180]
    stats["tavily_usadas_mes"] = tavily_usadas_mes() if ligadas.get("tavily") else stats.get("tavily_usadas_mes")
    stats["log_resumo"] = [
        {k: e.get(k) for k in ("fonte", "status", "bloqueio", "achou")} for e in guarda.log[-30:]
    ]
    return normalizar(pd.DataFrame(linhas)), stats
