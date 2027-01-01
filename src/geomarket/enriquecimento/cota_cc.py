"""Teto mensal do Common Crawl (plano B): 1.500 domínios por mês.

Mesmo desenho do contador da Tavily (cota_busca.py, tavily_mes.json): o job `escolher` reserva antes a parte de cada UF,
cada UF presta contas em uso.json e o job `juntar` troca a reserva pelo gasto real. UF que morre sem prestar contas fica
com a reserva dada como gasta: o teto nunca é furado. Só números, guardado cifrado (cc_mes.json.aes) na release privada.
"""

from __future__ import annotations

import os
from datetime import UTC, datetime

TETO_MES = 1500
EXECUCOES_POR_DIA = 4
DIAS_MES = 31
POR_EXECUCAO = TETO_MES // (DIAS_MES * EXECUCOES_POR_DIA)  # 12 domínios por execução, somando todas as UFs dela


def teto_mes() -> int:
    """A variável só pode baixar o teto."""
    n = os.environ.get("CC_BUDGET_MES", "").strip()
    return min(TETO_MES, int(n)) if n.isdigit() else TETO_MES


def abrir(bruto: dict | None, agora: datetime | None = None) -> dict:
    agora = agora or datetime.now(UTC)
    mes = agora.strftime("%Y-%m")
    b = bruto if isinstance(bruto, dict) and bruto.get("mes") == mes else {}
    reservas = {str(e): {str(u): int(n) for u, n in r.items()} for e, r in (b.get("reservas") or {}).items()}
    return {"mes": mes, "usadas": max(0, int(b.get("usadas") or 0)), "reservas": reservas}


def reservadas(c: dict) -> int:
    return sum(n for r in c["reservas"].values() for n in r.values())


def reservar(c: dict, execucao: str, ufs: list[str]) -> dict[str, int]:
    livre = max(0, teto_mes() - c["usadas"] - reservadas(c))
    total = min(livre, POR_EXECUCAO)
    partes = {uf: total // len(ufs) + (i < total % len(ufs)) for i, uf in enumerate(ufs)} if ufs else {}
    if total:
        c["reservas"][execucao] = {uf: n for uf, n in partes.items() if n}
    return partes


def acertar(c: dict, execucao: str, uf: str, usadas: int) -> None:
    reserva = c["reservas"].get(execucao, {})
    if uf in reserva:
        parte = reserva.pop(uf)
        # Nunca mais que o reservado: o teto do mês fica garantido mesmo com erro de contagem.
        c["usadas"] += max(0, min(int(usadas), parte))
        if not reserva:
            del c["reservas"][execucao]


def fechar(c: dict, execucao: str) -> int:
    perdidas = sum(c["reservas"].pop(execucao, {}).values())
    c["usadas"] += perdidas
    return perdidas
