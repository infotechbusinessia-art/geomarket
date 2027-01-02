"""Frente E: fila, merge e aviso de progresso ao Worker (/api/robos/progresso)."""

from __future__ import annotations

import json
import os
import shutil
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pandas as pd
import requests

from geomarket import cnpj as _cnpj
from geomarket import subtipo

from . import a_lote, b_sites, c_ia, d_leitura, d_reputacao, envio, estado, fontes_externas
from .ia import IA
from .deposito import execucao_atual, limpar_sancoes
from .esquema import _como_dict_extra, mesclar_linhas, normalizar, vazio
from .estado import prioridade  # noqa: F401  (usada por quem importa daqui)
from .rede import Rede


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
        cab = {"Authorization": f"Bearer {tok}"}
        r = requests.post(f"{url}/api/robos/progresso", json=payload, headers=cab, timeout=20)
        if frente.estado == "parcial" and r.status_code == 400:
            # O Worker publicado ainda não aceita "parcial" no progresso; o resumo da execução guarda "parcial".
            reserva = {**payload, "estado": "bloqueada", "detalhe": ("parcial: " + frente.detalhe)[:200]}
            r = requests.post(f"{url}/api/robos/progresso", json=reserva, headers=cab, timeout=20)
        r.raise_for_status()
    except requests.RequestException as e:
        print(f"aviso progresso falhou: {e}")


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


def carregar_amostra(vendaveis: Path, uf: str, cnaes: Iterable[str], limite: int | None = None, municipios: Path | None = None) -> pd.DataFrame:
    """Empresas da UF nas atividades pedidas, sem pessoa natural. Domínio próprio de e-mail primeiro: é por ele que se acha o site."""
    import duckdb

    con = duckdb.connect()
    tem = {c[0] for c in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{vendaveis}')").fetchall()}
    lista = ", ".join(f"'{c}'" for c in cnaes)
    # `tom` = código do município como veio no pacote (IBGE ou Receita). `linha` só existe quando a base veio do privado.
    df = con.execute(f"""
        SELECT cnpj, razao, fantasia, email, email_tipo, pn,
               {"natureza" if "natureza" in tem else "NULL::VARCHAR"} AS natureza, tom AS municipio, cnae, {"site" if "site" in tem else "NULL::VARCHAR"} AS site,
               {"linha" if "linha" in tem else "-1"} AS linha, {"coalesce(email_contador, false)" if "email_contador" in tem else "false"} AS email_contador
        FROM read_parquet('{vendaveis}')
        WHERE uf = '{uf}' AND cnae IN ({lista}) AND NOT pn
        ORDER BY (email_tipo = 'proprio') DESC NULLS LAST, (email IS NOT NULL) DESC, cnpj
        {f"LIMIT {int(limite)}" if limite else ""}""").df()  # fmt: skip
    df["cnpj"] = _cnpj.coluna(df["cnpj"])
    ref = municipios or Path(__file__).resolve().parents[3] / "data" / "ref" / "municipios.json"
    if ref.exists() and not df.empty:
        bruto = json.loads(ref.read_text())
        por_tom = {int(x["tom"]): x["nome"] for x in bruto if x.get("tom") is not None}
        por_ibge = {int(x["ibge"]): x["nome"] for x in bruto if x.get("ibge") is not None}
        df["municipio_nome"] = df["municipio"].map(
            lambda x: (por_ibge.get(int(x)) or por_tom.get(int(x), "")) if pd.notna(x) else ""
        )
        ibge = {int(x["tom"]): int(x["ibge"]) for x in bruto if x.get("tom") is not None and x.get("ibge") is not None}
        df["ibge"] = df["municipio"].map(lambda x: 0 if pd.isna(x) else int(x) if int(x) in por_ibge else ibge.get(int(x), 0))
    return df


PRINCIPAL = "alimentacao"  # fica com metade de cada fila; os outros grupos dividem o resto


def atividades() -> dict[str, str]:
    """CNAE → grupo do classificador. Atividade que está em dois grupos conta no primeiro."""
    out: dict[str, str] = {}
    for g in subtipo.padrao().grupos:
        for c in g["cnaes"]:
            out.setdefault(c, g["chave"])
    return out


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


class Parte:
    """Resultado de uma UF. É gravado a cada frente: se o job morrer depois, o que já foi achado está em disco."""

    def __init__(self, enriq: Path, uf: str):
        self.pasta = enriq / "partes" / uf
        shutil.rmtree(self.pasta, ignore_errors=True)
        self.pasta.mkdir(parents=True)
        self.dados, self.marcas, self.uso, self.empresas = vazio(), estado.vazio(), {}, envio.vazio()

    def somar(self, df: pd.DataFrame, marcas: list[dict]) -> None:
        self.dados = mesclar_linhas(self.dados, df)
        self.marcas = estado.juntar(self.marcas, estado.normalizar(marcas))
        self.gravar()

    def gravar(self) -> None:
        for nome, df in (("dados", self.dados), ("estado", self.marcas), ("empresas", self.empresas)):
            tmp = self.pasta / f"{nome}.tmp"
            df.to_parquet(tmp, index=False)
            tmp.replace(self.pasta / f"{nome}.parquet")
        (self.pasta / "uso.json").write_text(json.dumps(self.uso, ensure_ascii=False), encoding="utf-8")


@dataclass
class Contexto:
    uf: str
    enriq: Path
    candidatos: pd.DataFrame
    limites: dict[str, int]
    estado: pd.DataFrame
    agora: int
    pedidos: set[str] = field(default_factory=set)
    htmls: dict[str, str] = field(default_factory=dict)
    marcas: list[dict] = field(default_factory=list)
    rede: Rede = field(default_factory=lambda: Rede())  # uma só: o robots.txt lido em B serve a C
    partes: int = 1  # UFs que dividem o orçamento de IA neste processo

    def fila(self, frente: str, de: pd.DataFrame | None = None) -> pd.DataFrame:
        de = self.candidatos if de is None else de
        return estado.repartir(de, self.estado, frente, self.limites[frente], de["cnae"].map(atividades()), PRINCIPAL, agora=self.agora, pedidos=self.pedidos)


class Desligada(Exception):
    """A frente não tem como rodar (falta chave ou fonte). Não é erro."""


def _frente_a(c: Contexto, f: Frente) -> tuple[pd.DataFrame, dict]:
    fila = c.fila("A")
    f.fila = len(fila)
    avisar(f)
    fontes: dict[str, bool] = {}
    df = a_lote.sancao_e_divida(c.enriq / "cache", fila["cnpj"], fontes=fontes)
    lidas = "+".join(k for k, ok in fontes.items() if ok)
    achados = set(df["cnpj"])
    completa = fontes.get("ceis") and fontes.get("cnep")
    for cnpj in fila["cnpj"]:
        if cnpj in achados:
            c.marcas.append(estado.marca(cnpj, "A", "achou", "", lidas, c.agora))
        elif completa:
            c.marcas.append(estado.marca(cnpj, "A", "nao_achou", "", lidas, c.agora))
        else:
            c.marcas.append(estado.marca(cnpj, "A", "erro", "lista de sanções fora do ar", lidas, c.agora))
    f.feitos, f.achados = len(fila) if completa else 0, len(df)
    if not completa:
        f.estado, f.erros = "erro", 1
    f.detalhe = f"{len(df)} com sanção/dívida; listas lidas: {lidas or 'nenhuma'}"
    return df, {}


def _frente_b(c: Contexto, f: Frente) -> tuple[pd.DataFrame, dict]:
    cand = c.candidatos
    # E-mail do escritório de contabilidade levaria ao site do contador.
    proprio = cand["email"].map(lambda e: b_sites.dominio_do_email(e) is not None) & ~cand["email_contador"].astype(bool)
    fila = c.fila("B", cand[proprio | cand["site"].notna()])
    f.fila = len(fila)
    avisar(f)
    df = b_sites.enriquecer_por_email(fila, limite=len(fila), rede=c.rede, htmls=c.htmls, marcas=c.marcas, plano_b=fontes_externas.sessao())
    f.feitos, f.achados = len(fila), len(df)
    f.detalhe = f"{len(df)} sites no ar; html={len(c.htmls)}"
    sites = dict(zip(df["cnpj"], df["site"]))
    c.candidatos = cand.assign(site=[sites.get(k) or s for k, s in zip(cand["cnpj"], cand["site"])])
    return df, {"html": len(c.htmls)}


def _frente_c(c: Contexto, f: Frente) -> tuple[pd.DataFrame, dict]:
    cand = c.candidatos[c.candidatos["site"].notna() | c.candidatos["cnpj"].isin(c.htmls)]
    # Quem já tem a página baixada pela frente B vai primeiro.
    fila = c.fila("C", cand.assign(_t=~cand["cnpj"].isin(c.htmls)).sort_values("_t", kind="stable").drop(columns="_t"))
    f.fila = len(fila)
    avisar(f)
    df, st = c_ia.enriquecer_sites(fila, c.htmls, limite=len(fila), marcas=c.marcas, ia=c_ia.nova_ia(partes=c.partes), rede=c.rede, plano_b=fontes_externas.sessao())
    f.feitos, f.achados, f.erros = st.get("vistos", 0), len(df), st.get("erros_ia", 0)
    f.detalhe = (
        f"{st.get('com_cardapio', 0)} cardápios em {len(df)} sites; ia={st.get('provedor_usado') or st.get('provedor')} chamadas={st.get('chamadas_ia', 0)}"
        f" ok={st.get('respostas_ok', 0)} sem_html={st.get('sem_html', 0)} html_reusado={st.get('html_reusado', 0)}"
        f" html_baixado={st.get('html_baixado', 0)} gemini_http={st.get('gemini_http')} groq_http={st.get('groq_http')}"
    )
    guardar = ("provedor", "provedor_usado", "chamadas_ia", "respostas_ok", "erros_ia", "sem_html", "html_baixado", "com_extra", "com_cardapio",
               "ultimo_erro_ia", "gemini_http", "gemini_modelo", "groq_http", "disjuntor")  # fmt: skip
    return df, {k: st[k] for k in guardar if k in st}


def d_leitura_ia(partes: int = 1):
    """IA só da leitura de páginas: Gemini Flash Lite com 60 s por chamada. Mesmos tetos de chamadas e de tempo."""
    return IA(
        {
            "gemini": lambda chave: c_ia.modelos_gemini_leitura(chave),
            "groq": lambda chave: list(dict.fromkeys([c_ia.modelo_groq(chave), *c_ia.GROQ_PREFERIDOS])),
        },
        partes=partes,
        gemini_leitura_s=60.0,
    )


def _frente_d(c: Contexto, f: Frente) -> tuple[pd.DataFrame, dict]:
    lig = d_reputacao.fontes_ligadas()
    if not any(lig.get(k) for k in ("tavily", "groq_compound", "google_gemini", "google_maps", "reclame_aqui", "instagram")):
        raise Desligada("sem TAVILY/GROQ/GEMINI e SCRAPE_* off")
    fila = c.fila("D")
    f.fila = len(fila)
    avisar(f)
    pular = os.environ.get("D_AUTOTESTE", "").strip().lower() == "false"
    df, st = d_reputacao.enriquecer(
        fila, limite=len(fila), pular_autoteste=pular, marcas=c.marcas,
        rede=c.rede, plano_b=fontes_externas.sessao(), ia=d_leitura_ia(c.partes),
    )
    usadas = st.get("tavily_usadas_mes")
    tav = f" tavily_usadas_mes={usadas}" if usadas is not None else ""
    if st.get("estado") == "desligada":
        f.estado, f.detalhe = "desligada", (str(st.get("detalhe") or "fontes off") + tav)[:180]
    elif st.get("estado") == "quebrada":
        f.estado, f.erros, f.detalhe = "quebrada", 1, f"autoteste sem nota; bloqueios={st.get('bloqueios')}{tav}"[:180]
    elif st.get("estado") == "erro":
        f.estado, f.erros = "erro", 1
        f.detalhe = (str(st.get("detalhe") or "sem fonte de nota disponível") + tav)[:180]
    else:
        # "com nota" conta só empresas com nota de fato: df também traz links e sinais de atividade sem nota.
        com_nota = int(sum(1 for x in df.get("extra", []) if _como_dict_extra(x).get("nota") not in (None, ""))) if len(df) else 0
        f.feitos, f.achados = len(fila), com_nota
        if st.get("estado") == "parcial":
            f.estado = "parcial"
        f.detalhe = (
            f"{com_nota} com nota; buscas={st.get('buscas')} achados={st.get('achados_por_fonte')} bloqueios={st.get('bloqueios')}"
            f" compound={st.get('compound_modelo')}{tav}"
        )[:180]
    guardar = ("buscas", "achados_por_fonte", "bloqueios", "autoteste_ok", "autoteste", "compound_modelo")
    leitura = d_leitura.resumo_leitura(st)
    leitura["notas_total"] = sum(int(v or 0) for v in (st.get("achados_por_fonte") or {}).values())
    print(json.dumps({"leitura_d": leitura, "notas_por_fonte": st.get("achados_por_fonte") or {}}, ensure_ascii=False), flush=True)
    return df, {**{k: st.get(k) for k in guardar}, "tavily_usadas_mes": usadas, "leitura": leitura,
                "fontes_429": st.get("fontes_429") or []}


FRENTES: dict[str, Callable[[Contexto, Frente], tuple[pd.DataFrame, dict]]] = {
    "A": _frente_a, "B": _frente_b, "C": _frente_c, "D": _frente_d,
}  # fmt: skip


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
    agora: int | None = None,
    partes: int = 1,
) -> dict:
    """Uma passada na UF. Cada frente é isolada: a falha de uma vira aviso e não apaga o que as outras acharam.

    Só para com erro se não der para ler a base ou gravar o resultado.
    """
    enriq = dados / "enriquecimento"
    atual, arq_estado = enriq / "atual.parquet", enriq / "estado.parquet"
    mes = os.environ.get("GEOMARKET_MES", "2026-11")
    if vendaveis is None:
        vendaveis, empresas = garantir_vendaveis(dados, uf, mes)
    else:
        empresas = -1
        if not vendaveis.exists():
            raise SystemExit(f"Falta {vendaveis}")
    pedidas = [x for x in FRENTES if x in {f.strip().upper() for f in frentes.split(",")}]
    resumo: dict[str, Any] = {"uf": uf, "frentes": pedidas, "linhas": 0, "empresas": empresas}

    candidatos = carregar_amostra(vendaveis, uf, atividades())
    resumo["amostra"] = len(candidatos)
    if candidatos.empty and empresas == 0:
        raise SystemExit(f"{uf}: privado sem empresas (arquivo vazio ou UF inexistente).")
    if candidatos.empty and empresas > 0:
        raise SystemExit(f"{uf}: {empresas} empresas no privado e nenhuma nas {len(atividades())} atividades do classificador. Confira o filtro ou a decifragem.")
    if fora := optouts():
        antes = len(candidatos)
        candidatos = candidatos[~candidatos["cnpj"].isin(fora)].reset_index(drop=True)
        resumo["optout_filtrados"] = antes - len(candidatos)
    base = normalizar(pd.read_parquet(atual)) if atual.exists() else vazio()
    sites = dict(zip(base["cnpj"], base["site"]))
    candidatos["site"] = [s if isinstance(s, str) and s else (b if isinstance(b, str) and b else None)
                          for s, b in zip(candidatos["site"], (sites.get(k) for k in candidatos["cnpj"]), strict=True)]

    parte, inicio, exec_id = Parte(enriq, uf), int(time.time()), execucao_atual()
    pedidos = set((envio.pendencias() or {}).get("pedidos", ()))
    envio.execucao(exec_id, uf, "rodando", inicio)
    c = Contexto(uf, enriq, candidatos, {"A": limite_a, "B": limite_b, "C": limite_c, "D": min(limite_d, d_reputacao.LIMITE_CONSULTAS_UF)},
                 estado.ler(arq_estado), int(agora if agora is not None else time.time()), pedidos=pedidos, partes=partes)  # fmt: skip
    tavily_antes = d_reputacao.tavily_sessao()["tavily"]
    for nome in pedidas:
        f, c.marcas, t0 = Frente(nome, uf), [], time.time()
        df, extra = pd.DataFrame(), {}
        try:
            df, extra = FRENTES[nome](c, f)
            if f.estado == "rodando":
                f.estado = "ok"
        except Desligada as e:
            f.estado, f.detalhe = "desligada", str(e)
        except Exception as e:  # noqa: BLE001  (site, busca ou IA fora do ar não derruba o job)
            f.estado, f.erros, f.detalhe = "erro", f.erros + 1, f"{type(e).__name__}: {e}"[:180]
            # O resultado se perdeu com a falha: sem isto a empresa ficaria dada como pronta.
            c.marcas = [m for m in c.marcas if m["estado"] != "achou"]
        f.por_minuto = f.feitos / max(0.01, (time.time() - t0) / 60)
        uso = d_reputacao.tavily_sessao()
        parte.uso = {**parte.uso, "tavily": uso["tavily"] - tavily_antes, "tavily_esgotada": uso["tavily_esgotada"],
                     "autoteste": bool(parte.uso.get("autoteste") or extra.get("autoteste"))}  # fmt: skip
        parte.somar(df, c.marcas)
        if "ibge" in candidatos:
            parte.empresas = envio.vistas(candidatos, parte.marcas, mes, uf, pedidos)
            parte.gravar()
        avisar(f)
        resumo[nome] = {"achados": f.achados, "estado": f.estado, "detalhe": f.detalhe, "fila": f.fila, **extra}

    final = mesclar_linhas(limpar_sancoes(base, parte.marcas), parte.dados)
    atual.parent.mkdir(parents=True, exist_ok=True)
    final.to_parquet(atual, index=False)
    estado.juntar(c.estado, parte.marcas).to_parquet(arq_estado, index=False)
    ruim = any(resumo[n]["estado"] in ("erro", "quebrada", "parcial") for n in pedidas)
    # O passo que junta as UFs lê isto para não marcar a execução mesclada como ok se alguma UF ficou parcial.
    parte.uso = {**parte.uso, "estado_execucao": "parcial" if ruim else "ok",
                 "estados_frentes": {n: resumo[n]["estado"] for n in pedidas}}
    parte.gravar()
    if {"B", "C", "D"} & set(pedidas):
        cc = fontes_externas.contadores()
        parte.uso = {**parte.uso, "cc": cc["cc_tentativas"]}
        parte.gravar()
        print(fontes_externas.linha_contadores(), flush=True)
        resumo["cc"] = cc
    envio.execucao(exec_id, uf, "parcial" if ruim else "ok", inicio, {"uso": parte.uso, **{n: {k: v for k, v in resumo[n].items() if k != "autoteste"} for n in pedidas}})
    resumo.update(linhas=len(final), arquivo=str(atual), parte=str(parte.pasta), uso=parte.uso)
    return resumo
