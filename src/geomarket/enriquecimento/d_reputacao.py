"""Frente D: reputação agregada (Google Maps / Reclame Aqui / Instagram / consumidor.gov).

Para em 429/captcha. Liga/desliga por variável de ambiente. Só agregados, sem PII.
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Callable

import pandas as pd
import requests

from .esquema import normalizar

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; reputacao@infotech)"


def fontes_ligadas() -> dict[str, bool]:
    return {
        "google_maps": os.environ.get("SCRAPE_GOOGLE_MAPS", "").lower() == "true",
        "reclame_aqui": os.environ.get("SCRAPE_RECLAME_AQUI", "").lower() == "true",
        "instagram": os.environ.get("SCRAPE_INSTAGRAM", "").lower() == "true" or bool(os.environ.get("INSTAGRAM_GRAPH_TOKEN")),
        "consumidor_gov": os.environ.get("SCRAPE_CONSUMIDOR_GOV", "true").lower() != "false",
    }


class GuardaFonte:
    """Espelho Python do SourceGuard do pacote reputacao."""

    def __init__(self) -> None:
        self.paradas: set[str] = set()
        self.usos: dict[str, int] = {}

    def ok(self, fonte: str) -> bool:
        return fonte not in self.paradas

    def parar(self, fonte: str, motivo: str) -> None:
        self.paradas.add(fonte)
        print(f"fonte {fonte} parou: {motivo}")

    def inspecionar(self, fonte: str, status: int, corpo: str) -> bool:
        low = corpo[:8000].lower()
        if status == 429 or any(x in low for x in ("captcha", "cf-challenge", "unusual traffic", "verify you are human")):
            self.parar(fonte, f"HTTP {status} / bloqueio")
            return False
        if status >= 400:
            return False
        self.usos[fonte] = self.usos.get(fonte, 0) + 1
        return True


def nota_faixa(nota: float | None) -> int:
    """0–7 a partir de nota 0–5 (como nos azulejos)."""
    if nota is None or nota <= 0:
        return 0
    return max(1, min(7, int(round(nota / 5 * 7))))


def buscar_maps_agregado(nome: str, cidade: str, guarda: GuardaFonte, s: requests.Session) -> dict | None:
    """Consulta pública leve; se bloquear, a fonte para."""
    if not guarda.ok("google_maps"):
        return None
    q = requests.utils.quote(f"{nome} {cidade}")
    url = f"https://www.google.com/maps/search/?api=1&query={q}"
    # Só HEAD/GET da página de busca — sem Selenium. Em bloqueio, para.
    try:
        r = s.get(url, timeout=15)
    except requests.RequestException as e:
        guarda.parar("google_maps", str(e))
        return None
    if not guarda.inspecionar("google_maps", r.status_code, r.text):
        return None
    m = re.search(r"([\d],[\d]|[\d]\.[\d])\s*?\((\d+)\)", r.text)
    if not m:
        return None
    nota = float(m.group(1).replace(",", "."))
    return {"nota": nota, "avaliacoes": int(m.group(2))}


def enriquecer(
    empresas: pd.DataFrame,
    *,
    limite: int = 20,
    pausa: float = 2.0,
    busca_maps: Callable[..., dict | None] | None = None,
) -> pd.DataFrame:
    """empresas: cnpj, razao/fantasia, municipio (nome)."""
    ligadas = fontes_ligadas()
    if not any(ligadas.values()):
        return normalizar(pd.DataFrame())
    guarda = GuardaFonte()
    s = requests.Session()
    s.headers["User-Agent"] = UA
    busca = busca_maps or buscar_maps_agregado
    linhas = []
    for i, row in enumerate(empresas.itertuples(index=False)):
        if i >= limite:
            break
        cnpj = re.sub(r"\D", "", str(row.cnpj)).zfill(14)
        nome = getattr(row, "fantasia", None) or getattr(row, "razao", None) or ""
        cidade = getattr(row, "municipio_nome", None) or getattr(row, "cidade", None) or ""
        extra: dict = {}
        faixa = 0
        if ligadas["google_maps"] and nome:
            ag = busca(str(nome), str(cidade), guarda, s)
            if ag:
                extra["nota"] = ag["nota"]
                extra["avaliacoes"] = ag["avaliacoes"]
                faixa = nota_faixa(ag["nota"])
            time.sleep(pausa)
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
    return normalizar(pd.DataFrame(linhas))
