"""O que cada frente já fez com cada empresa, inclusive o que não achou. É daqui que sai a fila da próxima execução."""

from __future__ import annotations

import time
from pathlib import Path

import pandas as pd

from geomarket import cnpj as _cnpj

ESTADOS = ("achou", "nao_achou", "pendente", "erro", "bloqueada")
COLUNAS = ["cnpj", "frente", "estado", "em", "tentativas", "motivo", "fonte"]
DIA = 86400

# Dias até olhar de novo. Pendente volta já na próxima execução: faltou cota, não resposta.
REVISITA = {"achou": 60, "nao_achou": 60, "pendente": 0, "erro": 3, "bloqueada": 3}
REVISITA_SEM_SITE = 120


def vazio() -> pd.DataFrame:
    return pd.DataFrame({c: pd.Series(dtype="int64" if c in ("em", "tentativas") else "object") for c in COLUNAS})


def marca(cnpj: object, frente: str, estado: str, motivo: str = "", fonte: str = "", em: int | None = None) -> dict:
    if estado not in ESTADOS:
        raise ValueError(f"estado desconhecido: {estado}")
    return {"cnpj": _cnpj.limpar(cnpj), "frente": frente, "estado": estado, "em": int(em if em is not None else time.time()),
            "tentativas": 1, "motivo": motivo[:120], "fonte": fonte[:60]}  # fmt: skip


def normalizar(df: pd.DataFrame | list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(df)
    if df.empty:
        return vazio()
    df = df.reindex(columns=COLUNAS)
    df["cnpj"] = _cnpj.coluna(df["cnpj"])
    for c in ("em", "tentativas"):
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0).astype("int64")
    for c in ("motivo", "fonte"):
        df[c] = df[c].fillna("").astype(str)
    return df[df["cnpj"].ne("") & df["estado"].isin(ESTADOS)].reset_index(drop=True)


def ler(arquivo: Path) -> pd.DataFrame:
    return normalizar(pd.read_parquet(arquivo)) if arquivo.exists() else vazio()


def juntar(base: pd.DataFrame, novo: pd.DataFrame) -> pd.DataFrame:
    """Vale a marca mais nova de cada empresa e frente. As tentativas sem resposta se somam."""
    base, novo = normalizar(base), normalizar(novo)
    if novo.empty:
        return base
    antes = base.set_index(["cnpj", "frente"])[["tentativas", "estado", "em"]]
    chave = pd.MultiIndex.from_frame(novo[["cnpj", "frente"]])
    a = antes[~antes.index.duplicated(keep="last")].reindex(chave)
    insistindo = novo["estado"].isin(("erro", "pendente", "bloqueada")).to_numpy() & a["estado"].isin(("erro", "pendente", "bloqueada")).to_numpy()
    repetida = (a["em"].to_numpy() == novo["em"].to_numpy())
    novo = novo.assign(tentativas=[
        int(t + (v if i and not r and v == v else 0)) for t, v, i, r in zip(novo["tentativas"], a["tentativas"], insistindo, repetida)
    ])  # fmt: skip
    tudo = pd.concat([base, novo], ignore_index=True).sort_values("em", kind="stable")
    return tudo.drop_duplicates(["cnpj", "frente"], keep="last").reset_index(drop=True)


def prioridade(segmento_demanda: float, idade_dias: float) -> float:
    """Demanda do segmento × idade do dado (mais velho = mais urgente)."""
    return max(0.0, segmento_demanda) * (1.0 + max(0.0, idade_dias) / 30.0)


def fila(
    candidatos: pd.DataFrame, estado: pd.DataFrame, frente: str, limite: int, *, agora: int | None = None, pedidos: frozenset[str] | set[str] = frozenset()
) -> pd.DataFrame:
    """As próximas `limite` empresas da frente: pedidos do admin, nunca vistas e depois as mais antigas.

    Quem foi visto há pouco fica de fora. Empate mantém a ordem dos candidatos.
    """
    if candidatos.empty or limite <= 0:
        return candidatos.head(0)
    agora = int(agora if agora is not None else time.time())
    visto = estado[estado["frente"] == frente].drop_duplicates("cnpj", keep="last").set_index("cnpj")
    v = visto.reindex(candidatos["cnpj"].to_numpy())
    dias = pd.Series((agora - v["em"].to_numpy()) / DIA, index=candidatos.index)
    prazo = pd.Series([
        REVISITA_SEM_SITE if frente == "B" and e == "nao_achou" else REVISITA.get(e, 0) for e in v["estado"]
    ], index=candidatos.index)  # fmt: skip
    pedido = candidatos["cnpj"].isin(pedidos)
    pode = dias.isna() | (dias >= prazo) | pedido
    peso = [prioridade(1000.0 if p else 1.0, 3650.0 if d != d else d) for p, d in zip(pedido, dias)]
    ordem = pd.Series(peso, index=candidatos.index)[pode].sort_values(ascending=False, kind="stable")
    return candidatos.loc[ordem.index[:limite]].reset_index(drop=True)


def repartir(
    candidatos: pd.DataFrame, estado: pd.DataFrame, frente: str, limite: int, grupos: pd.Series, principal: str, *, agora: int, pedidos: frozenset[str] | set[str] = frozenset()
) -> pd.DataFrame:
    """Metade da fila para o grupo `principal`; o resto em rodízio, uma empresa de cada grupo por vez.

    Quem começa o rodízio muda a cada 6 horas. Vaga que um grupo não usa passa para os outros.
    """
    if candidatos.empty or limite <= 0:
        return candidatos.head(0)
    k = {"agora": agora, "pedidos": pedidos}
    pedidas = fila(candidatos[candidatos["cnpj"].isin(pedidos)], estado, frente, limite, **k) if pedidos else candidatos.head(0)
    livres = candidatos[~candidatos["cnpj"].isin(pedidas["cnpj"])] if len(pedidas) else candidatos
    filas = {g: fila(d, estado, frente, limite, **k) for g, d in livres.groupby(grupos.reindex(livres.index), sort=True)}
    vagas = limite - len(pedidas)
    dele = filas.pop(principal, candidatos.head(0))
    nomes = sorted(filas)
    giro = agora // 21600 % len(nomes) if nomes else 0
    nomes = nomes[giro:] + nomes[:giro]
    outros = [(i, n) for i in range(max((len(f) for f in filas.values()), default=0)) for n in nomes if i < len(filas[n])]
    cota = max(vagas - vagas // 2, vagas - len(outros))
    escolha = [dele.head(cota)]
    outros = outros[: vagas - len(escolha[0])]
    linhas = [filas[n].iloc[[i]] for i, n in outros]
    # Intercala: se o tempo acabar no meio, os dois lados já andaram.
    pares = [x for a, b in zip([escolha[0].iloc[[i]] for i in range(len(escolha[0]))], linhas) for x in (a, b)] if limite <= 500 else []
    resto = [escolha[0], *linhas] if not pares else [*pares, escolha[0].iloc[len(linhas):], *linhas[len(escolha[0]):]]
    return pd.concat([pedidas, *resto]).reset_index(drop=True)
