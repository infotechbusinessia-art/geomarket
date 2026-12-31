"""Cota gratuita da Tavily: 1.000 buscas por mês. Aqui para em 900, com 28 por dia.

As UFs rodam em paralelo e não enxergam o gasto umas das outras. Por isso a cota é reservada antes, por um job só,
e acertada depois, por outro. UF que morre sem prestar contas fica com a reserva dada como gasta: o teto nunca é furado.
"""

from __future__ import annotations

import os
from datetime import datetime, timezone

TETO_MES = 900
TETO_DIA = 28
EXECUCOES_POR_DIA = 4


def teto_mes() -> int:
    """A variável só pode baixar o teto."""
    n = os.environ.get("TAVILY_BUDGET_MES", "").strip()
    return min(TETO_MES, int(n)) if n.isdigit() else TETO_MES


def abrir(bruto: dict | None, agora: datetime | None = None) -> dict:
    """Contador do mês e do dia. Mês novo zera tudo; dia novo zera o dia, e reserva que sobrou de ontem conta como gasta."""
    agora = agora or datetime.now(timezone.utc)
    mes, dia = agora.strftime("%Y-%m"), agora.strftime("%Y-%m-%d")
    b = bruto if isinstance(bruto, dict) and bruto.get("mes") == mes else {}
    mesmo_dia = b.get("dia") == dia
    reservas = {str(e): {str(u): int(n) for u, n in r.items()} for e, r in (b.get("reservas") or {}).items()}
    usadas = max(0, int(b.get("usadas") or 0))
    if not mesmo_dia:
        usadas, reservas = usadas + sum(n for r in reservas.values() for n in r.values()), {}
    return {
        "mes": mes, "dia": dia,
        "usadas": usadas,
        "usadas_dia": max(0, int(b.get("usadas_dia") or 0)) if mesmo_dia else 0,
        "reservas": reservas,
        "esgotada": bool(b.get("esgotada")),
        "autoteste_dia": b.get("autoteste_dia") or "",
    }  # fmt: skip


def reservadas(c: dict) -> int:
    return sum(n for r in c["reservas"].values() for n in r.values())


def reservar(c: dict, execucao: str, ufs: list[str], *, execucoes_por_dia: int = EXECUCOES_POR_DIA) -> dict[str, int]:
    """Divide entre as UFs o que esta execução pode gastar e já anota como reservado."""
    livre = 0 if c["esgotada"] else min(teto_mes() - c["usadas"] - reservadas(c), TETO_DIA - c["usadas_dia"] - reservadas(c))
    total = max(0, min(livre, TETO_DIA // execucoes_por_dia))
    partes = {uf: total // len(ufs) + (i < total % len(ufs)) for i, uf in enumerate(ufs)} if ufs else {}
    if total:
        c["reservas"][execucao] = {uf: n for uf, n in partes.items() if n}
    return partes


def acertar(c: dict, execucao: str, uf: str, usadas: int, *, esgotada: bool = False, autoteste: bool = False) -> None:
    """Troca a reserva da UF pelo gasto real. Repetir não conta duas vezes."""
    reserva = c["reservas"].get(execucao, {})
    if uf in reserva:
        del reserva[uf]
        c["usadas"] += max(0, int(usadas))
        c["usadas_dia"] += max(0, int(usadas))
        if not reserva:
            del c["reservas"][execucao]
    c["esgotada"] = c["esgotada"] or esgotada
    if autoteste:
        c["autoteste_dia"] = c["dia"]


def fechar(c: dict, execucao: str) -> int:
    """No fim da execução, a reserva de quem não prestou contas vira gasto."""
    perdidas = sum(c["reservas"].pop(execucao, {}).values())
    c["usadas"] += perdidas
    c["usadas_dia"] += perdidas
    return perdidas
