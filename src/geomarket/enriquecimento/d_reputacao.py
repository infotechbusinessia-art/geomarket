"""Frente D: reputação agregada (Groq compound / Gemini grounding / scrape).

Só agregados (nota + nº avaliações), sem PII. Scraping HTML no runner costuma
falhar (JS / 403). Ordem: groq/compound(-mini) → gemini google_search → nada.
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Any, Callable
from urllib.parse import quote

import pandas as pd
import requests

from .esquema import normalizar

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
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
COMPOUND_PREFERIDOS = ["groq/compound-mini", "groq/compound"]

_CACHE_COMPOUND: str | None | bool = False  # False=não consultou; None=indisponível; str=id
_MODELOS_SEM_COTA: set[str] = set()


def fontes_ligadas() -> dict[str, bool]:
    gem = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    groq = bool(os.environ.get("GROQ_API_KEY", "").strip())
    return {
        "groq_compound": groq and os.environ.get("D_GROQ_COMPOUND", "true").lower() != "false",
        "google_gemini": gem and os.environ.get("D_GEMINI_GROUNDING", "true").lower() != "false",
        "google_maps": os.environ.get("SCRAPE_GOOGLE_MAPS", "").lower() == "true",
        "reclame_aqui": os.environ.get("SCRAPE_RECLAME_AQUI", "").lower() == "true",
        "instagram": os.environ.get("SCRAPE_INSTAGRAM", "").lower() == "true"
        or bool(os.environ.get("INSTAGRAM_GRAPH_TOKEN")),
        "consumidor_gov": os.environ.get("SCRAPE_CONSUMIDOR_GOV", "true").lower() != "false",
    }


class GuardaFonte:
    def __init__(self) -> None:
        self.paradas: set[str] = set()
        self.usos: dict[str, int] = {}
        self.log: list[dict[str, Any]] = []

    def ok(self, fonte: str) -> bool:
        return fonte not in self.paradas

    def parar(self, fonte: str, motivo: str) -> None:
        self.paradas.add(fonte)
        print(f"fonte {fonte} parou: {motivo}", flush=True)

    def registrar(self, fonte: str, **k: Any) -> None:
        self.log.append({"fonte": fonte, **k})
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
    return t[:180].replace("\n", " ")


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


def _parse_nota_json(texto: str, fonte: str) -> dict | None:
    """Aceita só JSON com nota 1.0–5.0 e URL http(s)."""
    try:
        from .c_ia import primeiro_objeto_json
    except Exception:  # noqa: BLE001
        primeiro_objeto_json = None  # type: ignore[assignment]
    obj = None
    if primeiro_objeto_json:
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
    av = obj.get("avaliacoes")
    if av is not None:
        try:
            n = int(re.sub(r"\D", "", str(av)) or "0")
            if n > 0:
                out["avaliacoes"] = n
        except ValueError:
            pass
    return out


def modelo_compound(chave: str = "") -> str | None:
    """Detecta groq/compound-mini ou groq/compound via /openai/v1/models."""
    global _CACHE_COMPOUND
    if _CACHE_COMPOUND is not False:
        return _CACHE_COMPOUND if isinstance(_CACHE_COMPOUND, str) else None
    chave = (chave or os.environ.get("GROQ_API_KEY", "")).strip()
    if not chave:
        _CACHE_COMPOUND = None
        return None
    fixo = os.environ.get("D_COMPOUND_MODEL", "").strip()
    ids: list[str] = []
    try:
        r = requests.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {chave}"},
            timeout=20,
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
    except (requests.RequestException, ValueError) as e:
        print(
            json.dumps(
                {"ia": "groq", "modelo": "list_models_compound", "http_status": None, "erro": type(e).__name__},
                ensure_ascii=False,
            ),
            flush=True,
        )
        _CACHE_COMPOUND = None
        return None
    escolhido = None
    if fixo and fixo in ids:
        escolhido = fixo
    else:
        for pref in COMPOUND_PREFERIDOS:
            if pref in ids:
                escolhido = pref
                break
        if not escolhido:
            for i in ids:
                if "compound" in i.lower():
                    escolhido = i
                    break
    _CACHE_COMPOUND = escolhido
    return escolhido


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
        '{"nota": <1.0 a 5.0>, "avaliacoes": <inteiro ou null>, "url": "<URL http da fonte>"}. '
        "Sem nomes de pessoa, sem markdown."
    )
    http_status: int | None = None
    try:
        r = s.post(
            GROQ_URL,
            headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"},
            json={
                "model": modelo,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0,
            },
            timeout=90,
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
            timeout=90,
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
                from .c_ia import primeiro_objeto_json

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
    for modelo in modelos[:6]:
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
            r = s.get(url, timeout=20, allow_redirects=True)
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
            r = s.get(url, timeout=20, allow_redirects=True)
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
) -> dict | None:
    """Ordem: groq compound → gemini grounding."""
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


def autoteste(s: requests.Session | None = None) -> dict[str, Any]:
    """Atacadão · Rio Branco. Sem compound e sem scrape → desligada (não quebrada)."""
    ligadas = fontes_ligadas()
    guarda = GuardaFonte()
    sess = s or _sessao()
    compound = modelo_compound() if ligadas.get("groq_compound") else None
    out: dict[str, Any] = {
        "empresa": f"{AUTOTESTE['nome']} / {AUTOTESTE['cidade']}",
        "groq_compound": None,
        "google_gemini": None,
        "google_maps": None,
        "reclame_aqui": None,
        "compound_modelo": compound,
        "ok": False,
        "desligada": False,
        "log": [],
    }
    tem_fonte_busca = bool(compound) or ligadas.get("google_gemini") or ligadas["google_maps"] or ligadas["reclame_aqui"]
    if not tem_fonte_busca:
        out["desligada"] = True
        out["detalhe"] = "sem groq/compound(-mini) na conta e SCRAPE_*/grounding indisponíveis"
        print(json.dumps({"autoteste_d": {k: v for k, v in out.items() if k != "log"}}, ensure_ascii=False), flush=True)
        return out

    if compound and ligadas.get("groq_compound"):
        out["groq_compound"] = buscar_nota_groq_compound(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(min(PAUSA_GROUNDING, 2.0))
    if not out["groq_compound"] and ligadas.get("google_gemini"):
        out["google_gemini"] = buscar_nota_gemini_grounding(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(min(PAUSA_GROUNDING, 2.0))
    if ligadas["google_maps"]:
        out["google_maps"] = buscar_maps_agregado(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(1.0)
    if ligadas["reclame_aqui"]:
        out["reclame_aqui"] = buscar_reclame_aqui(AUTOTESTE["nome"], AUTOTESTE["ra_slug"], guarda, sess)
    out["log"] = guarda.log
    out["paradas"] = sorted(guarda.paradas)
    out["ok"] = bool(out["groq_compound"] or out["google_gemini"] or out["google_maps"] or out["reclame_aqui"])
    # Sem compound e só grounding/scrape falhou sem nunca ter compound → se não havia compound, desligada.
    if not out["ok"] and not compound and not ligadas["google_maps"] and not ligadas["reclame_aqui"]:
        # Tentou só grounding Gemini sem cota
        if "google_gemini" in guarda.paradas or not out["google_gemini"]:
            out["desligada"] = True
            out["detalhe"] = "groq/compound ausente; grounding Gemini sem cota free"
    print(json.dumps({"autoteste_d": {k: v for k, v in out.items() if k != "log"}}, ensure_ascii=False), flush=True)
    return out


def enriquecer(
    empresas: pd.DataFrame,
    *,
    limite: int = LIMITE_CONSULTAS_UF,
    pausa: float | None = None,
    busca_maps: Callable[..., dict | None] | None = None,
    pular_autoteste: bool = False,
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
    }
    compound = modelo_compound() if ligadas.get("groq_compound") else None
    stats["compound_modelo"] = compound
    ativas = (
        bool(compound)
        or ligadas.get("google_gemini")
        or ligadas["google_maps"]
        or ligadas["reclame_aqui"]
        or ligadas["instagram"]
    )
    if not ativas or (not compound and not ligadas.get("google_gemini") and not ligadas["google_maps"] and not ligadas["reclame_aqui"] and not ligadas["instagram"]):
        stats["estado"] = "desligada"
        stats["detalhe"] = "sem groq/compound(-mini) detectado e sem SCRAPE_*/GEMINI grounding"
        return normalizar(pd.DataFrame()), stats

    # Sem compound: se a única opção era grounding e vamos descobrir no autoteste…
    if not compound and not ligadas["google_maps"] and not ligadas["reclame_aqui"] and not ligadas.get("google_gemini"):
        stats["estado"] = "desligada"
        stats["detalhe"] = "groq/compound(-mini) não listado em /openai/v1/models"
        return normalizar(pd.DataFrame()), stats

    s = _sessao()
    if not pular_autoteste and (
        ligadas.get("groq_compound") or ligadas.get("google_gemini") or ligadas["google_maps"] or ligadas["reclame_aqui"]
    ):
        at = autoteste(s)
        stats["autoteste_ok"] = at["ok"]
        stats["autoteste"] = {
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
            # Compound existia mas não achou Atacadão → quebrada
            if compound:
                stats["estado"] = "quebrada"
                stats["bloqueios"] = at.get("paradas") or ["sem_nota_no_autoteste"]
                return normalizar(pd.DataFrame()), stats
            stats["estado"] = "desligada"
            stats["detalhe"] = "sem compound; autoteste sem nota (grounding/scrape)"
            return normalizar(pd.DataFrame()), stats

    guarda = GuardaFonte()
    busca = busca_maps or buscar_maps_agregado
    linhas = []
    consultas = 0
    for i, row in enumerate(empresas.itertuples(index=False)):
        if i >= limite or consultas >= LIMITE_CONSULTAS_UF:
            break
        cnpj = re.sub(r"\D", "", str(row.cnpj)).zfill(14)
        nome = getattr(row, "fantasia", None) or getattr(row, "razao", None) or ""
        cidade = getattr(row, "municipio_nome", None) or getattr(row, "cidade", None) or ""
        extra: dict = {}
        faixa = 0
        if nome and (ligadas.get("groq_compound") or ligadas.get("google_gemini")):
            fonte_key = "groq_compound" if compound and guarda.ok("groq_compound") else "google_gemini"
            stats["buscas"][fonte_key] = stats["buscas"].get(fonte_key, 0) + 1
            consultas += 1
            ag = _buscar_nota_ordem(str(nome), str(cidade), guarda, s, ligadas)
            if ag:
                extra["nota"] = ag["nota"]
                if ag.get("avaliacoes") is not None:
                    extra["avaliacoes"] = ag["avaliacoes"]
                if ag.get("url"):
                    extra["nota_url"] = ag["url"]
                extra["nota_fonte"] = ag.get("fonte") or fonte_key
                faixa = nota_faixa(ag["nota"])
                fk = ag.get("fonte") or fonte_key
                stats["achados_por_fonte"][fk] = stats["achados_por_fonte"].get(fk, 0) + 1
            time.sleep(pausa_g)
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
        if not extra:
            continue
        linhas.append(
            {
                "cnpj": cnpj,
                "site": None,
                "sancao": False,
                "divida": False,
                "nota_faixa": faixa,
                "redes": False,
                "cardapio": False,
                "extra": json.dumps(extra, ensure_ascii=False),
            }
        )
    stats["bloqueios"] = sorted(guarda.paradas)
    stats["consultas"] = consultas
    stats["log_resumo"] = [
        {k: e.get(k) for k in ("fonte", "status", "bloqueio", "achou")} for e in guarda.log[-30:]
    ]
    return normalizar(pd.DataFrame(linhas)), stats
