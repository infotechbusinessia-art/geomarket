"""Plano de importação no D1 só do que mudou na geocodificação (nível ou coordenada), com travas.

A carga mensal NÃO grava no D1: a localização das empresas fica nos arquivos do pacote privado, e o D1 só recebe
o resultado do robô Nominatim (geo_enriquecimento). Este módulo existe para o caso de alguém levar ao D1 as mudanças
de nível/coordenada da base: ele monta o diff, divide em lotes e gera o SQL, mas nunca executa nada no D1.

Travas (condições do revisor técnico):
  - só entram linhas cujo nível ou coordenada mudou entre a base anterior e a nova;
  - só depois das 21h no horário de Brasília (America/Sao_Paulo);
  - no máximo 10.000 linhas por execução (10% das 100.000 gravações diárias do plano grátis);
  - a execução não pode passar de 60% da cota diária somando o que já foi gravado no dia;
  - SP nunca entra inteiro numa execução: cada execução leva no máximo metade do diff de SP (e no máximo 10.000);
  - natureza 2135 (pn) nunca entra com nível 1 a 3;
  - cada execução registra a contagem de linhas em admin_auditoria.
"""

from __future__ import annotations

import argparse
import json
import math
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

FUSO = ZoneInfo("America/Sao_Paulo")
HORA_MINIMA = 21
COTA_ESCRITA_DIA = 100_000
MAX_POR_EXECUCAO = COTA_ESCRITA_DIA // 10  # 10.000
TETO_CONTA = 0.60
LOTE_SQL = 200
PRECISAO = {1: "endereco", 2: "rua", 3: "cep", 4: "bairro", 5: "municipio"}


class ImportacaoRecusada(RuntimeError):
    pass


def diff_geo(antes: pd.DataFrame, depois: pd.DataFrame) -> pd.DataFrame:
    """Linhas de `depois` cujo nível ou coordenada mudou em relação a `antes` (inclui CNPJ novo com coordenada)."""
    cols = ["cnpj", "nivel", "lat", "lon"] + (["pn"] if "pn" in depois.columns else [])
    novo = depois[cols].copy()
    novo["cnpj"] = novo["cnpj"].astype(str)
    velho = antes[["cnpj", "nivel", "lat", "lon"]].copy()
    velho["cnpj"] = velho["cnpj"].astype(str)
    m = novo.merge(velho, on="cnpj", how="left", suffixes=("", "_antes"))

    def igual(a: pd.Series, b: pd.Series) -> pd.Series:
        return (a.isna() & b.isna()) | ((a - b).abs() < 1e-6)

    nivel_igual = m["nivel_antes"].notna() & (m["nivel"].astype(float) == m["nivel_antes"].astype(float))
    igual_tudo = nivel_igual & igual(m["lat"].astype(float), m["lat_antes"].astype(float)) & igual(
        m["lon"].astype(float), m["lon_antes"].astype(float)
    )
    saida = m[~igual_tudo].copy()
    # Sem coordenada nova e sem coordenada antes: nada a gravar.
    saida = saida[~(saida["lat"].isna() & saida["lat_antes"].isna())]
    return saida[cols].reset_index(drop=True)


def limite_da_execucao(uf: str, total_diff: int) -> int:
    lim = MAX_POR_EXECUCAO
    if uf.upper() == "SP" and total_diff > 1:
        lim = min(lim, math.ceil(total_diff / 2))
    return lim


def conferir_execucao(
    uf: str,
    linhas: int,
    total_diff: int,
    *,
    agora: datetime | None = None,
    escritas_hoje: int = 0,
) -> None:
    agora = (agora or datetime.now(FUSO)).astimezone(FUSO)
    if agora.hour < HORA_MINIMA:
        raise ImportacaoRecusada(f"Importação no D1 só depois das {HORA_MINIMA}h BRT (agora {agora:%H:%M} BRT).")
    if linhas > MAX_POR_EXECUCAO:
        raise ImportacaoRecusada(f"{linhas} linhas numa execução; o máximo é {MAX_POR_EXECUCAO} (10% da cota diária).")
    if linhas > limite_da_execucao(uf, total_diff):
        raise ImportacaoRecusada(f"SP não entra inteiro numa execução: {linhas} de {total_diff} linhas do diff.")
    if escritas_hoje + linhas > TETO_CONTA * COTA_ESCRITA_DIA:
        raise ImportacaoRecusada(
            f"Passaria do teto de {int(TETO_CONTA * 100)}% da cota diária: {escritas_hoje} já gravadas + {linhas}."
        )


def _num(v: object) -> str:
    return "NULL" if v is None or pd.isna(v) else repr(round(float(v), 6))


def sql_do_lote(uf: str, lote: pd.DataFrame, *, total_diff: int, parte: int, partes: int) -> str:
    uf = uf.upper()
    linhas = [
        "-- Plano gerado por geomarket.importar_geo_diff. Não executar sem revisão.",
        f"-- UF {uf}, parte {parte}/{partes}, {len(lote)} linhas alteradas de {total_diff} no diff.",
    ]
    for r in lote.itertuples(index=False):
        cnpj = "".join(ch for ch in str(r.cnpj) if ch.isdigit())
        if len(cnpj) != 14:
            continue
        pn = bool(getattr(r, "pn", False)) if not pd.isna(getattr(r, "pn", False)) else False
        nivel = int(r.nivel)
        if pn:
            nivel = max(4, nivel)
        prec = PRECISAO.get(nivel, "nao_localizado")
        if pd.isna(r.lat) or pd.isna(r.lon) or nivel > 4:
            continue  # sem ponto para gravar
        linhas.append(
            "INSERT INTO geo_enriquecimento (cnpj, uf, lat, lon, nivel, precisao, fonte, atualizado_em) "
            f"VALUES ('{cnpj}', '{uf}', {_num(r.lat)}, {_num(r.lon)}, {nivel}, '{prec}', 'cnefe', unixepoch()) "
            "ON CONFLICT (cnpj) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, nivel = excluded.nivel, "
            "precisao = excluded.precisao, fonte = excluded.fonte, atualizado_em = excluded.atualizado_em;"
        )
    detalhe = json.dumps({"uf": uf, "parte": parte, "partes": partes, "linhas": len(lote), "diff": total_diff})
    linhas.append(
        "INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES "
        f"(unixepoch(), 'carga-mensal', 'import_geo_diff', '{uf}', '{detalhe}');"
    )
    return "\n".join(linhas) + "\n"


def planejar(
    antes: pd.DataFrame,
    depois: pd.DataFrame,
    uf: str,
    saida: Path,
    *,
    agora: datetime | None = None,
    escritas_hoje: int = 0,
    max_linhas: int | None = None,
) -> dict:
    """Monta o diff e grava os lotes SQL de UMA execução. Levanta ImportacaoRecusada se alguma trava falhar."""
    d = diff_geo(antes, depois)
    if "pn" in d.columns and len(d):
        ruim = d[d["pn"].fillna(False).astype(bool) & d["nivel"].between(1, 3)]
        if len(ruim):
            raise ImportacaoRecusada(f"{len(ruim)} linhas de natureza 2135 com nível 1 a 3 no diff.")
    total = len(d)
    lim = limite_da_execucao(uf, total)
    if max_linhas is not None:
        lim = min(lim, max(0, int(max_linhas)))
    vez = d.head(lim)
    conferir_execucao(uf, len(vez), total, agora=agora, escritas_hoje=escritas_hoje)
    saida = Path(saida)
    tmp = saida.with_name(saida.name + ".tmp")
    tmp.mkdir(parents=True, exist_ok=True)
    partes = math.ceil(len(vez) / LOTE_SQL) if len(vez) else 0
    for i in range(partes):
        lote = vez.iloc[i * LOTE_SQL : (i + 1) * LOTE_SQL]
        (tmp / f"geo-diff-{uf.upper()}-{i + 1:04d}.sql").write_text(
            sql_do_lote(uf, lote, total_diff=total, parte=i + 1, partes=partes)
        )
    resumo = {"uf": uf.upper(), "diff": total, "nesta_execucao": len(vez), "restam": total - len(vez), "lotes_sql": partes}
    (tmp / f"geo-diff-{uf.upper()}-resumo.json").write_text(json.dumps(resumo, indent=1))
    if saida.exists():
        import shutil

        shutil.rmtree(saida)
    tmp.replace(saida)
    return resumo


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--antes", type=Path, required=True)
    ap.add_argument("--depois", type=Path, required=True)
    ap.add_argument("--uf", required=True)
    ap.add_argument("--saida", type=Path, required=True)
    ap.add_argument("--escritas-hoje", type=int, default=0, help="gravações D1 já feitas hoje na conta")
    ap.add_argument("--max-linhas", type=int, default=None)
    a = ap.parse_args(argv)
    try:
        r = planejar(pd.read_parquet(a.antes), pd.read_parquet(a.depois), a.uf, a.saida,
                     escritas_hoje=a.escritas_hoje, max_linhas=a.max_linhas)
    except ImportacaoRecusada as e:
        print(json.dumps({"recusado": str(e)}, ensure_ascii=False))
        return 2
    print(json.dumps(r))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
