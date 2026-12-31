"""Frente D: reputação agregada (Gemini grounding / Maps / Reclame Aqui).

Só agregados (nota + nº avaliações), sem PII. Scraping HTML no runner costuma
falhar (JS / 403); a fonte principal gratuita é Gemini + google_search.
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
# Empresa conhecida em Rio Branco (AC) — só agregados (nota), sem dado pessoal.
AUTOTESTE = {
    "nome": "Atacadão",
    "cidade": "Rio Branco AC",
    "ra_slug": "atacadao",
}
GEMINI_MODELO = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash"
PAUSA_GROUNDING = float(os.environ.get("D_PAUSA_GROUNDING", "4") or "4")
LIMITE_CONSULTAS_UF = 15


def fontes_ligadas() -> dict[str, bool]:
    gem = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    return {
        # Fonte principal gratuita: grounding Google Search via Gemini.
        "google_gemini": gem and os.environ.get("D_GEMINI_GROUNDING", "true").lower() != "false",
        "google_maps": os.environ.get("SCRAPE_GOOGLE_MAPS", "").lower() == "true",
        "reclame_aqui": os.environ.get("SCRAPE_RECLAME_AQUI", "").lower() == "true",
        "instagram": os.environ.get("SCRAPE_INSTAGRAM", "").lower() == "true"
        or bool(os.environ.get("INSTAGRAM_GRAPH_TOKEN")),
        "consumidor_gov": os.environ.get("SCRAPE_CONSUMIDOR_GOV", "true").lower() != "false",
    }


class GuardaFonte:
    """Espelho Python do SourceGuard do pacote reputacao."""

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
        """Devolve motivo de bloqueio/falha, ou None se o corpo pode ser parseado."""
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
    """0–7 a partir de nota 0–5 (como nos azulejos)."""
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
    return t[:180].replace("\n", " ")


def extrair_nota_maps(html: str) -> dict | None:
    """Só nota + quantidade. Vários formatos que o Maps/busca já embutiram no HTML."""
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


def _parse_nota_grounding(texto: str) -> dict | None:
    """Aceita só JSON com nota 1.0–5.0 (agregado)."""
    m = re.search(r"\{[\s\S]*\}", texto or "")
    if not m:
        return None
    try:
        d = json.loads(m.group(0))
    except json.JSONDecodeError:
        return None
    if not isinstance(d, dict):
        return None
    try:
        nota = float(str(d.get("nota", "")).replace(",", "."))
    except (TypeError, ValueError):
        return None
    if not (1.0 <= nota <= 5.0):
        return None
    out: dict[str, Any] = {"nota": nota, "fonte": "google_gemini"}
    av = d.get("avaliacoes")
    if av is not None:
        try:
            out["avaliacoes"] = int(re.sub(r"\D", "", str(av)) or "0") or None
        except ValueError:
            pass
    url = d.get("url") or d.get("fonte_url") or d.get("fonte")
    if isinstance(url, str) and url.startswith("http"):
        out["url"] = url[:240]
    return out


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
    """Gemini free tier + ferramenta google_search. Só nota agregada + URL citada."""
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
            timeout=60,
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
        # groundingChunks / citations se existirem
        gm = data.get("candidates", [{}])[0].get("groundingMetadata") or {}
        chunks = gm.get("groundingChunks") or gm.get("groundingSupports") or []
        ag = _parse_nota_grounding(texto)
        if ag and not ag.get("url") and chunks:
            for ch in chunks:
                u = (ch.get("web") or {}).get("uri") or ch.get("uri")
                if isinstance(u, str) and u.startswith("http"):
                    ag["url"] = u[:240]
                    break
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
    """Tenta modelos Gemini disponíveis; 429/403/404 num modelo passa para o próximo."""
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


_MODELOS_SEM_COTA: set[str] = set()

def buscar_maps_agregado(nome: str, cidade: str, guarda: GuardaFonte, s: requests.Session) -> dict | None:
    """Consulta pública leve; se bloquear, a fonte para. Loga cada tentativa."""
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
    """Uma tentativa; em 403 marca bloqueado e não insiste."""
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
    # No máx. 1 URL — 403 no runner é esperado; sem burlar.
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


def autoteste(s: requests.Session | None = None) -> dict[str, Any]:
    """Empresa conhecida (Atacadão · Rio Branco). Se nenhuma fonte achar nota, D está quebrada."""
    ligadas = fontes_ligadas()
    guarda = GuardaFonte()
    sess = s or _sessao()
    out: dict[str, Any] = {
        "empresa": f"{AUTOTESTE['nome']} / {AUTOTESTE['cidade']}",
        "google_gemini": None,
        "google_maps": None,
        "reclame_aqui": None,
        "ok": False,
        "log": [],
    }
    if ligadas["google_gemini"]:
        out["google_gemini"] = buscar_nota_gemini_grounding(
            AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess
        )
        time.sleep(min(PAUSA_GROUNDING, 2.0))
    if ligadas["google_maps"]:
        out["google_maps"] = buscar_maps_agregado(AUTOTESTE["nome"], AUTOTESTE["cidade"], guarda, sess)
        time.sleep(1.0)
    if ligadas["reclame_aqui"]:
        out["reclame_aqui"] = buscar_reclame_aqui(AUTOTESTE["nome"], AUTOTESTE["ra_slug"], guarda, sess)
    out["log"] = guarda.log
    out["paradas"] = sorted(guarda.paradas)
    out["ok"] = bool(out["google_gemini"] or out["google_maps"] or out["reclame_aqui"])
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
    """empresas: cnpj, razao/fantasia, municipio_nome. Devolve (df, estatísticas)."""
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
    ativas = ligadas["google_gemini"] or ligadas["google_maps"] or ligadas["reclame_aqui"] or ligadas["instagram"]
    if not ativas:
        stats["estado"] = "desligada"
        return normalizar(pd.DataFrame()), stats

    s = _sessao()
    if not pular_autoteste and (ligadas["google_gemini"] or ligadas["google_maps"] or ligadas["reclame_aqui"]):
        at = autoteste(s)
        stats["autoteste_ok"] = at["ok"]
        stats["autoteste"] = {
            "google_gemini": bool(at.get("google_gemini")),
            "google_maps": bool(at["google_maps"]),
            "reclame_aqui": bool(at["reclame_aqui"]),
            "paradas": at.get("paradas") or [],
        }
        if not at["ok"]:
            stats["estado"] = "quebrada"
            stats["bloqueios"] = at.get("paradas") or ["sem_nota_no_autoteste"]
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
        if ligadas["google_gemini"] and nome and guarda.ok("google_gemini"):
            stats["buscas"]["google_gemini"] = stats["buscas"].get("google_gemini", 0) + 1
            consultas += 1
            ag = buscar_nota_gemini_grounding(str(nome), str(cidade), guarda, s)
            if ag:
                extra["nota"] = ag["nota"]
                if ag.get("avaliacoes") is not None:
                    extra["avaliacoes"] = ag["avaliacoes"]
                if ag.get("url"):
                    extra["nota_url"] = ag["url"]
                extra["nota_fonte"] = "google_gemini"
                faixa = nota_faixa(ag["nota"])
                stats["achados_por_fonte"]["google_gemini"] = stats["achados_por_fonte"].get("google_gemini", 0) + 1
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
