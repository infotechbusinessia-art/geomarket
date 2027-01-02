"""Índice Geo Market (0 a 100): reputação própria a partir de sinais públicos.

Não é nota do Google nem de nenhuma plataforma de avaliação. Rótulo obrigatório: "índice Geo Market".
Nunca é calculado para natureza jurídica 2135 (empresário individual): devolve None.

Fórmula (soma dos componentes, limitada a 0..100):
  base                                   30
  idade da empresa (início de atividade) +0 a 15  (1,5 ponto por ano, teto 10 anos)
  site próprio no ar                     +15
  site atualizado                        +10  (ano de copyright ou Last-Modified no ano atual ou anterior)
  horário publicado no site              +5
  link para rede social no próprio site  +5   (só o fato de existir o link; não coleta a rede)
  AggregateRating do JSON-LD do próprio site  +0 a 15  (nota/5 * 15, só com pelo menos 3 avaliações)
  OSM opening_hours preenchido           +5
  OSM marcado como fechado/desativado    -30
  CEIS ou CNEP                           -40  (só quando a lista foi lida; sem lista fica "não verificado")
Sinais vindos só de POI do OSM continuam internos (ODbL), como os demais campos OSM de POI.
"""

from __future__ import annotations

from datetime import date, datetime
from email.utils import parsedate_to_datetime
from typing import Any

ROTULO = "índice Geo Market"
BASE = 30


def _ano_lm(v: Any) -> int | None:
    if not v:
        return None
    try:
        return parsedate_to_datetime(str(v)).year
    except (TypeError, ValueError):
        try:
            return datetime.fromisoformat(str(v)[:19]).year
        except ValueError:
            return None


def _idade_anos(inicio: Any, hoje: date) -> float | None:
    s = str(inicio or "").strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%Y%m%d", "%d/%m/%Y"):
        try:
            d = datetime.strptime(s[:10], fmt).date()
            return max(0.0, (hoje - d).days / 365.25)
        except ValueError:
            continue
    return None


def calcular(sinais: dict[str, Any], *, hoje: date | None = None) -> dict[str, Any] | None:
    """sinais: pn/natureza, inicio, site_no_ar, ano_copyright, last_modified, horario, rede_social_link,
    nota_jsonld, avaliacoes_jsonld, osm_opening_hours, osm_fechado, sancao (True/False/None)."""
    if sinais.get("pn") in (True, 1, "1", "true", "sim") or str(sinais.get("natureza") or "").strip() == "2135":
        return None
    hoje = hoje or date.today()
    partes: dict[str, float] = {"base": BASE}
    idade = _idade_anos(sinais.get("inicio"), hoje)
    if idade is not None:
        partes["idade"] = round(min(idade, 10) * 1.5, 1)
    if sinais.get("site_no_ar"):
        partes["site_no_ar"] = 15
        anos = [a for a in (_int(sinais.get("ano_copyright")), _ano_lm(sinais.get("last_modified"))) if a]
        if anos and max(anos) >= hoje.year - 1:
            partes["site_atualizado"] = 10
    if sinais.get("horario"):
        partes["horario_site"] = 5
    if sinais.get("rede_social_link"):
        partes["rede_social"] = 5
    nota, n = _float(sinais.get("nota_jsonld")), _int(sinais.get("avaliacoes_jsonld")) or 0
    if nota is not None and 0 < nota <= 5 and n >= 3:
        partes["avaliacao_site"] = round(nota / 5 * 15, 1)
    if sinais.get("osm_opening_hours"):
        partes["osm_horario"] = 5
    if sinais.get("osm_fechado"):
        partes["osm_fechado"] = -30
    if sinais.get("sancao") is True:
        partes["sancao"] = -40
    total = max(0, min(100, round(sum(partes.values()))))
    return {
        "rotulo": ROTULO,
        "indice": total,
        "componentes": partes,
        "sancao_verificada": sinais.get("sancao") is not None,
    }


def _int(v: Any) -> int | None:
    try:
        return int(float(str(v).replace(",", ".")))
    except (TypeError, ValueError):
        return None


def _float(v: Any) -> float | None:
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None
