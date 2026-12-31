"""Frente E: fila, merge e aviso de progresso ao Worker (/api/robos/progresso)."""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import pandas as pd
import requests

from . import a_lote, b_sites, c_ia, d_reputacao
from .esquema import mesclar_linhas, normalizar, vazio


@dataclass
class Frente:
    nome: str
    uf: str = ""
    estado: str = "rodando"
    fila: int = 0
    feitos: int = 0
    achados: int = 0
    erros: int = 0
    bloqueios: int = 0
    por_minuto: float = 0
    detalhe: str = ""


def avisar(frente: Frente, base: str | None = None, token: str | None = None) -> None:
    """POST opcional ao Worker. Sem ROBO_TOKEN, só imprime."""
    payload = {
        "frente": frente.nome,
        "uf": frente.uf,
        "estado": frente.estado,
        "fila": frente.fila,
        "feitos": frente.feitos,
        "achados": frente.achados,
        "erros": frente.erros,
        "bloqueios": frente.bloqueios,
        "por_minuto": frente.por_minuto,
        "detalhe": frente.detalhe[:200],
        "ultimo_sucesso": int(time.time()) if frente.estado == "ok" else None,
    }
    print(json.dumps({"progresso": payload}, ensure_ascii=False))
    url = (base or os.environ.get("GEOMARKET_API_URL", "")).rstrip("/")
    tok = token or os.environ.get("ROBO_TOKEN", "")
    if not url or not tok:
        return
    try:
        requests.post(f"{url}/api/robos/progresso", json=payload, headers={"Authorization": f"Bearer {tok}"}, timeout=20).raise_for_status()
    except requests.RequestException as e:
        print(f"aviso progresso falhou: {e}")


def prioridade(segmento_demanda: float, idade_dias: float) -> float:
    """Demanda do segmento × idade do dado (mais velho = mais urgente)."""
    return max(0.0, segmento_demanda) * (1.0 + max(0.0, idade_dias) / 30.0)


def mesclar(atual: Path, *partes: pd.DataFrame) -> pd.DataFrame:
    base = normalizar(pd.read_parquet(atual)) if atual.exists() else vazio()
    for p in partes:
        base = mesclar_linhas(base, p)
    atual.parent.mkdir(parents=True, exist_ok=True)
    base.to_parquet(atual, index=False)
    return base


def optouts() -> set[str]:
    """CNPJs que pediram remoção no Worker. Sem GEOMARKET_API_URL/ROBO_TOKEN, devolve vazio."""
    url = (os.environ.get("GEOMARKET_API_URL") or "").rstrip("/")
    tok = os.environ.get("ROBO_TOKEN") or ""
    if not url or not tok:
        return set()
    try:
        r = requests.get(f"{url}/api/robos/optout", headers={"Authorization": f"Bearer {tok}"}, timeout=30)
        r.raise_for_status()
        return {str(x) for x in r.json().get("cnpjs", [])}
    except requests.RequestException as e:
        print(f"aviso opt-out: {e}")
        return set()


def carregar_amostra(vendaveis: Path, uf: str, cnaes: Iterable[str], limite: int, municipios: Path | None = None) -> pd.DataFrame:
    import duckdb

    lista = ", ".join(f"'{c}'" for c in cnaes)
    # Preferir e-mail com domínio próprio: frente B acha site. `tom` = código IBGE do município.
    sql = f"""
        SELECT cnpj, razao, fantasia, email, email_tipo, tom AS municipio, cnae,
               NULL::VARCHAR AS site
        FROM read_parquet('{vendaveis}')
        WHERE uf = '{uf}' AND cnae IN ({lista}) AND NOT pn
        ORDER BY (email_tipo = 'proprio') DESC, (email IS NOT NULL) DESC
        LIMIT {int(limite)}
    """
    df = duckdb.execute(sql).df()
    ref = municipios or Path(__file__).resolve().parents[3] / "data" / "ref" / "municipios.json"
    if ref.exists() and not df.empty:
        import json

        bruto = json.loads(ref.read_text())
        # Pacote antigo usava `tom`; o privado cifra o código presente em `mun` (IBGE ou tom).
        por_tom = {int(x["tom"]): x["nome"] for x in bruto if x.get("tom") is not None}
        por_ibge = {int(x["ibge"]): x["nome"] for x in bruto if x.get("ibge") is not None}
        df["municipio_nome"] = df["municipio"].map(
            lambda x: (por_ibge.get(int(x)) or por_tom.get(int(x), "")) if pd.notna(x) else ""
        )
    return df


# Food service (CNAEs da lista de produção / categorias).
FOOD = ["5611201", "5611203", "5611204", "5611205", "5620101", "5620102", "5620104"]


def garantir_vendaveis(dados: Path, uf: str, mes: str | None = None) -> tuple[Path, int]:
    """Usa parquet local ou decifra `privado-{UF}.bin` da release (só em disco local)."""
    from . import de_privado

    mes = mes or os.environ.get("GEOMARKET_MES", "2026-11")
    alvo = dados / "base" / mes / "vendaveis.parquet"
    if alvo.exists():
        import duckdb

        n = int(duckdb.execute(f"SELECT count(*) FROM read_parquet('{alvo}') WHERE uf = '{uf}'").fetchone()[0])
        return alvo, n
    binario = dados / "release" / f"privado-{uf}.bin"
    indice = dados / "release" / f"privado-{uf}.indice"
    if not binario.is_file() or not indice.is_file():
        raise SystemExit(
            f"Sem vendaveis.parquet e sem privado-{uf}.bin/.indice em {dados / 'release'}. "
            "Baixe os assets da release dados-AAAA-MM (nunca em claro)."
        )
    df = de_privado.ler_uf(binario, indice, versao=mes, uf=uf)
    de_privado.para_vendaveis(df, alvo)
    return alvo, len(df)


def rodar(
    dados: Path,
    *,
    uf: str = "SP",
    frentes: str = "A,B,C,D",
    limite_a: int = 5000,
    limite_b: int = 40,
    limite_c: int = 15,
    limite_d: int = 15,
    vendaveis: Path | None = None,
) -> dict:
    """Passada local. A usa listas públicas; B/C/D respeitam limite e pausa."""
    enriq = dados / "enriquecimento"
    atual = enriq / "atual.parquet"
    mes = os.environ.get("GEOMARKET_MES", "2026-11")
    if vendaveis is None:
        vendaveis, empresas = garantir_vendaveis(dados, uf, mes)
    else:
        empresas = -1
        if not vendaveis.exists():
            raise SystemExit(f"Falta {vendaveis}")
    pedidas = {f.strip().upper() for f in frentes.split(",") if f.strip()}
    resumo: dict = {"uf": uf, "frentes": sorted(pedidas), "linhas": 0, "empresas": empresas}
    partes: list[pd.DataFrame] = []

    amostra = carregar_amostra(vendaveis, uf, FOOD, max(limite_a, limite_b, limite_c, limite_d))
    resumo["amostra"] = len(amostra)
    if amostra.empty and empresas > 0:
        raise SystemExit(
            f"{uf}: {empresas} empresas no privado, mas amostra food-service vazia "
            f"(cnaes {FOOD}). Nada a enriquecer — confira o filtro ou a decifragem."
        )
    if amostra.empty and empresas == 0:
        raise SystemExit(f"{uf}: privado sem empresas (arquivo vazio ou UF inexistente).")
    fora = optouts()
    if fora and not amostra.empty:
        antes = len(amostra)
        amostra = amostra[~amostra["cnpj"].astype(str).isin(fora)].reset_index(drop=True)
        resumo["optout_filtrados"] = antes - len(amostra)

    if "A" in pedidas:
        f = Frente("A", uf, fila=len(amostra))
        avisar(f)
        t0 = time.time()
        try:
            # Sanções sobre a amostra (e, se existir, PGFN em disco).
            df = a_lote.sancao_e_divida(enriq / "cache", amostra["cnpj"] if not amostra.empty else pd.Series(dtype=str))
            partes.append(df)
            f.feitos, f.achados, f.estado = len(amostra), len(df), "ok"
            f.por_minuto = f.feitos / max(0.01, (time.time() - t0) / 60)
            f.detalhe = f"{len(df)} com sanção/dívida na amostra"
        except Exception as e:
            f.estado, f.erros, f.detalhe = "erro", 1, str(e)[:180]
        avisar(f)
        resumo["A"] = {"achados": f.achados, "estado": f.estado, "detalhe": f.detalhe}

    htmls: dict[str, str] = {}
    sites_b = pd.DataFrame()
    if "B" in pedidas and not amostra.empty:
        f = Frente("B", uf, fila=min(limite_b, len(amostra)))
        avisar(f)
        t0 = time.time()
        try:
            sites_b = b_sites.enriquecer_por_email(amostra.head(limite_b), limite=limite_b, htmls=htmls)
            partes.append(sites_b)
            f.feitos, f.achados, f.estado = f.fila, len(sites_b), "ok"
            f.por_minuto = f.feitos / max(0.01, (time.time() - t0) / 60)
            f.detalhe = f"{len(sites_b)} sites no ar; html={len(htmls)}"
        except Exception as e:
            f.estado, f.erros, f.detalhe = "erro", 1, str(e)[:180]
        avisar(f)
        resumo["B"] = {"achados": f.achados, "estado": f.estado, "detalhe": f.detalhe, "html": len(htmls)}

    if "C" in pedidas:
        f = Frente("C", uf, fila=limite_c)
        if not c_ia.provedor():
            f.estado, f.detalhe = "desligada", "sem GEMINI_API_KEY nem GROQ_API_KEY"
            avisar(f)
            resumo["C"] = {"achados": 0, "estado": f.estado, "detalhe": f.detalhe}
        elif not amostra.empty:
            avisar(f)
            # Reaproveita HTML/URL de B; C baixa se faltar.
            base_c = amostra.copy()
            if "site" not in base_c.columns:
                base_c["site"] = None
            if not sites_b.empty and "site" in sites_b.columns:
                mapa_site = {
                    str(c).zfill(14): s
                    for c, s in zip(sites_b["cnpj"].astype(str), sites_b["site"])
                    if s
                }
                base_c["site"] = [
                    (row.site if getattr(row, "site", None) else None)
                    or mapa_site.get(str(row.cnpj).zfill(14))
                    for row in base_c.itertuples(index=False)
                ]
            # Quem já tem html de B sobe na fila.
            if htmls:
                base_c = pd.concat(
                    [
                        base_c[base_c["cnpj"].astype(str).str.zfill(14).isin(htmls.keys())],
                        base_c[~base_c["cnpj"].astype(str).str.zfill(14).isin(htmls.keys())],
                    ],
                    ignore_index=True,
                )
            df, stats_c = c_ia.enriquecer_sites(base_c.head(limite_c), htmls, limite=limite_c)
            partes.append(df)
            f.feitos, f.achados, f.estado = stats_c.get("vistos", 0), len(df), "ok"
            f.detalhe = (
                f"{len(df)} extrações; ia={stats_c.get('provedor_usado') or stats_c.get('provedor')}"
                f" chamadas={stats_c.get('chamadas_ia', 0)} ok={stats_c.get('respostas_ok', 0)}"
                f" sem_html={stats_c.get('sem_html', 0)} html_reusado={stats_c.get('html_reusado', 0)}"
                f" html_baixado={stats_c.get('html_baixado', 0)}"
                f" gemini_http={stats_c.get('gemini_http')} groq_http={stats_c.get('groq_http')}"
            )
            avisar(f)
            resumo["C"] = {
                "achados": f.achados,
                "estado": f.estado,
                "detalhe": f.detalhe,
                **{
                    k: stats_c[k]
                    for k in (
                        "provedor",
                        "provedor_usado",
                        "chamadas_ia",
                        "respostas_ok",
                        "erros_ia",
                        "sem_html",
                        "html_baixado",
                        "com_extra",
                        "ultimo_erro_ia",
                        "gemini_http",
                        "gemini_modelo",
                        "groq_http",
                    )
                    if k in stats_c
                },
            }

    if "D" in pedidas:
        f = Frente("D", uf, fila=min(limite_d, d_reputacao.LIMITE_CONSULTAS_UF))
        ligadas = d_reputacao.fontes_ligadas()
        ativas = (
            ligadas.get("tavily")
            or ligadas.get("groq_compound")
            or ligadas.get("google_gemini")
            or ligadas["google_maps"]
            or ligadas["reclame_aqui"]
            or ligadas["instagram"]
        )
        if not ativas:
            f.estado, f.detalhe = "desligada", "sem TAVILY/GROQ/GEMINI e SCRAPE_* off"
            avisar(f)
            resumo["D"] = {"achados": 0, "estado": f.estado, "detalhe": f.detalhe}
        elif not amostra.empty:
            avisar(f)
            df, stats_d = d_reputacao.enriquecer(
                amostra.head(f.fila), limite=f.fila
            )
            usadas = stats_d.get("tavily_usadas_mes")
            tag_tav = f" tavily_usadas_mes={usadas}" if usadas is not None else ""
            if stats_d.get("estado") == "desligada":
                f.feitos, f.achados, f.estado = 0, 0, "desligada"
                f.detalhe = (str(stats_d.get("detalhe") or "fontes off") + tag_tav)[:180]
            elif stats_d.get("estado") == "quebrada":
                f.feitos, f.achados, f.estado = 0, 0, "quebrada"
                f.detalhe = f"autoteste sem nota; bloqueios={stats_d.get('bloqueios')}{tag_tav}"[:180]
                f.erros = 1
            else:
                partes.append(df)
                f.feitos, f.achados, f.estado = f.fila, len(df), "ok"
                f.detalhe = (
                    f"{len(df)} com nota; buscas={stats_d.get('buscas')} "
                    f"achados={stats_d.get('achados_por_fonte')} bloqueios={stats_d.get('bloqueios')}"
                    f" compound={stats_d.get('compound_modelo')}{tag_tav}"
                )[:180]
            avisar(f)
            resumo["D"] = {
                "achados": f.achados,
                "estado": f.estado,
                "detalhe": f.detalhe,
                "buscas": stats_d.get("buscas"),
                "achados_por_fonte": stats_d.get("achados_por_fonte"),
                "bloqueios": stats_d.get("bloqueios"),
                "autoteste_ok": stats_d.get("autoteste_ok"),
                "autoteste": stats_d.get("autoteste"),
                "compound_modelo": stats_d.get("compound_modelo"),
                "tavily_usadas_mes": usadas,
            }

    final = mesclar(atual, *partes)
    resumo["linhas"] = len(final)
    resumo["arquivo"] = str(atual)
    # Sem achados de A–D ainda é sucesso se a amostra rodou; falha só se não houve base.
    if resumo["amostra"] == 0 and (empresas or 0) > 0:
        raise SystemExit(f"{uf}: amostra 0 com {empresas} empresas — enriquecimento mascararia falha.")
    return resumo
