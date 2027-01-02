"""Conversa dos robôs com o Worker: resultado por empresa para o admin, histórico das execuções e o que o admin pediu.

O D1 é só para consulta. A fonte completa continua sendo o arquivo cifrado da release, então falha aqui nunca derruba
um job: o que não foi enviado fica na fila para a próxima execução. Telefone, e-mail e WhatsApp não são enviados.
"""

from __future__ import annotations

import json
import os
from collections import Counter
from typing import Any

import pandas as pd
import requests

from geomarket import subtipo

from .esquema import _como_dict_extra, normalizar

POR_LOTE, MAX_BYTES = 50, 180_000  # a rota aceita 200 KB
MAX_POR_EXECUCAO = 400  # quatro execuções por dia ≈ 13% das gravações grátis do D1
COLUNAS = ["cnpj", "versao", "linha", "uf", "municipio", "cnae", "fantasia", "razao"]
_SEM_NADA = {"site": None, "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None}
_FAIXAS = {"$": 1, "$$": 2, "$$$": 3, "$$$$": 4}
_LISTAS = "https://portaldatransparencia.gov.br/sancoes/consulta"


def _worker() -> tuple[str, dict[str, str]] | None:
    url, tok = (os.environ.get("GEOMARKET_API_URL") or "").rstrip("/"), os.environ.get("ROBO_TOKEN") or ""
    return (url, {"Authorization": f"Bearer {tok}"}) if url and tok else None


def pendencias() -> dict[str, Any] | None:
    """Correções de subtipo e pedidos de reprocessamento. None quando não deu para saber, que é diferente de não haver."""
    if not (w := _worker()):
        return None
    try:
        r = requests.get(f"{w[0]}/api/robos/pendencias", headers=w[1], timeout=30)
        r.raise_for_status()
        d = r.json()
        return {"correcoes": {str(x["cnpj"]): int(x["subtipo"]) for x in d["correcoes"]}, "pedidos": {str(x["cnpj"]): str(x["uf"]) for x in d["pedidos"]}}
    except (requests.RequestException, ValueError, KeyError, TypeError) as e:
        print(f"aviso pendências: {type(e).__name__}")
        return None


def ufs_com_pedidos(rodizio: list[str], pend: dict[str, Any] | None) -> list[str]:
    """A UF com mais pedidos do admin entra no lugar da última do rodízio. Uma só, para as outras não pararem."""
    conta = Counter(u for u in (pend or {}).get("pedidos", {}).values() if u not in rodizio)
    return [*rodizio[:-1], conta.most_common(1)[0][0]] if conta and rodizio else rodizio


def execucao(id_: str, uf: str, situacao: str, inicio: int, resumo: dict[str, Any] | None = None) -> None:
    if not (w := _worker()):
        return
    corpo = {"id": id_, "uf": uf, "estado": situacao, "inicio": inicio, "resumo": resumo or {}}
    try:
        requests.post(f"{w[0]}/api/robos/execucao", json=json.loads(json.dumps(corpo, default=str)), headers=w[1], timeout=20).raise_for_status()
    except requests.RequestException as e:
        print(f"aviso execução: {type(e).__name__}")


def vistas(candidatos: pd.DataFrame, marcas: pd.DataFrame, versao: str, uf: str, pedidos: set[str]) -> pd.DataFrame:
    """Empresas que valem uma linha no admin: as que passaram por site, cardápio ou reputação, têm sanção ou foram pedidas.

    A frente A sozinha confere milhares por execução; mandar todas gastaria a cota diária do D1.
    """
    m = marcas[marcas["frente"].isin(("B", "C", "D")) | (marcas["estado"] == "achou") | marcas["cnpj"].isin(pedidos)]
    df = candidatos[candidatos["cnpj"].isin(m["cnpj"]) & (candidatos["linha"] >= 0)].assign(versao=versao, uf=uf)
    return df.assign(municipio=df["ibge"]).reindex(columns=COLUNAS).reset_index(drop=True)


def aplicar_correcoes(base: pd.DataFrame, pend: dict[str, Any] | None) -> tuple[pd.DataFrame, int]:
    """A correção do admin vence qualquer leitura; a que foi desfeita no admin também sai daqui."""
    if pend is None:
        return base, 0
    correcoes, mudou, extras = pend["correcoes"], 0, []
    # Quem só teve resposta vazia (site fora do ar, sem nota) ainda não tem linha.
    if novas := sorted(set(correcoes) - set(base["cnpj"])):
        base = normalizar(pd.concat([base, pd.DataFrame([{**_SEM_NADA, "cnpj": c} for c in novas])], ignore_index=True))
    for cnpj, bruto in zip(base["cnpj"], base["extra"]):
        d = _como_dict_extra(bruto) if cnpj in correcoes or (isinstance(bruto, str) and '"admin"' in bruto) else None
        if d is None:
            extras.append(bruto)
            continue
        antes = d.get("subtipo")
        if cnpj in correcoes:
            d["subtipo"] = {"id": correcoes[cnpj], "c": 100, "o": "admin"}
        elif isinstance(antes, dict) and antes.get("o") == "admin":
            del d["subtipo"]
        mudou += antes != d.get("subtipo")
        extras.append(json.dumps(d, ensure_ascii=False) if d else None)
    return (base.assign(extra=extras), mudou) if mudou else (base, 0)


def _so(d: dict[str, Any], *chaves: str) -> dict[str, Any]:
    return {k: d[k] for k in chaves if d.get(k) not in (None, "", [])}


def _tipo(e: Any, visto: Any) -> dict[str, Any] | None:
    r = subtipo.padrao().classificar(e.cnae, e.fantasia or None, e.razao or None)
    if isinstance(visto, dict) and visto.get("o") in ("site", "ia") and int(visto.get("c") or 0) > r.confianca:
        return {"id": visto["id"], "conf": visto["c"], "origem": visto["o"]}
    return {"id": r.id, "conf": r.confianca, "origem": r.origem} if r.id else None


def montar(empresas: pd.DataFrame, base: pd.DataFrame, est: pd.DataFrame) -> list[dict[str, Any]]:
    """Uma empresa por item, com tudo o que já se sabe dela, inclusive de execuções anteriores."""
    dados = base[base["cnpj"].isin(empresas["cnpj"])].set_index("cnpj")
    marcas: dict[str, dict[str, Any]] = {}
    for m in est[est["cnpj"].isin(empresas["cnpj"])].itertuples(index=False):
        marcas.setdefault(m.cnpj, {})[m.frente] = m
    saida = []
    for e in empresas.astype(object).where(empresas.notna(), None).itertuples(index=False):
        if not (minhas := marcas.get(e.cnpj)):
            continue
        d = dados.loc[e.cnpj] if e.cnpj in dados.index else {}
        x = _como_dict_extra(d.get("extra"))
        ficha = x.get("ficha") if isinstance(x.get("ficha"), dict) else {}
        cardapio, preco = ficha.get("cardapio") or {}, ficha.get("preco") or {}
        site = d.get("site") if isinstance(d.get("site"), str) else None  # coluna toda vazia volta do parquet como NaN
        a = minhas.get("A")
        lidas = a.fonte if a and a.estado in ("achou", "nao_achou") else ""
        # Falso só quando a lista foi mesmo lida; senão fica "não verificado".
        sancao = True if d.get("sancao") else False if "ceis" in lidas and "cnep" in lidas else None
        divida = True if d.get("divida") else False if "pgfn" in lidas else None
        por_frente = {
            "A": (_LISTAS, {k: v for k, v in (("sancao", sancao), ("divida", divida), ("listas", lidas)) if v not in (None, "")}),
            "B": (site, _so(x, "instagram", "facebook", "link_bio", "cardapio_link", "horario", "tecnologia")),
            "C": (cardapio.get("url") or site, {**_so(ficha, "resumo", "diferenciais", "cardapio", "preco", "origem"), **_so(x, "cozinha", "horario")}),
            "D": (x.get("nota_url"), _so(x, "nota", "avaliacoes", "nota_ra", "nota_fonte", "nota_data", "fechado_permanente", "cardapio_link")),
        }
        saida.append({
            "cnpj": e.cnpj, "linha": int(e.linha), "uf": e.uf, "municipio": int(e.municipio or 0), "cnae": e.cnae,
            "nome": e.fantasia or e.razao or "", "pn": False, "subtipo": _tipo(e, x.get("subtipo")),
            "site": site, "cardapio_url": cardapio.get("url") or x.get("cardapio_link"), "cardapio_itens": int(cardapio.get("qtd") or 0),
            "preco_faixa": _FAIXAS.get(preco.get("faixa", ""), 0), "nota": x.get("nota"), "avaliacoes": x.get("avaliacoes"),
            "sancao": sancao, "divida": divida,
            "frentes": [
                {"frente": f, "estado": m.estado, "fonte": m.fonte, "url": por_frente[f][0], "motivo": m.motivo, "em": int(m.em),
                 "dados": por_frente[f][1] if m.estado == "achou" or f == "A" or por_frente[f][1] else None}
                for f, m in sorted(minhas.items()) if f in por_frente
            ],
        })  # fmt: skip
    return saida


def lotes(itens: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    out: list[list[dict[str, Any]]] = []
    tamanho = 0
    for i in itens:
        n = len(json.dumps(i).encode())
        if not out or len(out[-1]) >= POR_LOTE or tamanho + n > MAX_BYTES:
            out.append([])
            tamanho = 0
        out[-1].append(i)
        tamanho += n
    return out


def enviar(empresas: pd.DataFrame, base: pd.DataFrame, est: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Manda ao Worker até MAX_POR_EXECUCAO empresas. Devolve as que ficaram para a próxima e um resumo."""
    r: dict[str, Any] = {"enviadas": 0, "recusadas": 0, "na_fila": 0}
    if not (w := _worker()):
        return empresas.head(0), {**r, "parou": "sem GEOMARKET_API_URL ou ROBO_TOKEN"}
    vez, feitas = empresas.head(MAX_POR_EXECUCAO), set()
    for versao, grupo in vez.groupby("versao"):
        itens = montar(grupo, base, est)
        feitas |= set(grupo["cnpj"]) - {i["cnpj"] for i in itens}  # sem nenhuma marca: não há o que mostrar
        for lote in lotes(itens):
            try:
                resp = requests.post(f"{w[0]}/api/robos/enriquecimento", json={"versao": versao, "empresas": lote}, headers=w[1], timeout=30)
                resp.raise_for_status()
                corpo = resp.json()
            except (requests.RequestException, ValueError) as e:
                codigo = getattr(getattr(e, "response", None), "status_code", None)
                r["parou"] = f"HTTP {codigo}" if codigo else type(e).__name__
                break
            feitas |= {i["cnpj"] for i in lote}
            r["enviadas"] += int(corpo.get("gravadas") or 0)
            r["recusadas"] += len(corpo.get("recusadas") or [])
        if "parou" in r:
            print(f"aviso envio ao admin: {r['parou']}; o resto vai na próxima execução")
            break
    resto = empresas[~empresas["cnpj"].isin(feitas)].reset_index(drop=True)
    return resto, {**r, "na_fila": len(resto)}


def vazio() -> pd.DataFrame:
    return pd.DataFrame({c: pd.Series(dtype="int64" if c in ("linha", "municipio") else "object") for c in COLUNAS})
