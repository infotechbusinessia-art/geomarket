"""Release `enriquecimento` do repositório PRIVADO de dados: por onde os robôs trocam arquivos, sempre cifrados.

  atual.parquet.aes            uma linha por empresa, lida pela carga mensal
  atual-anterior.parquet.aes   a versão de antes da última troca
  estado.parquet.aes           o que cada frente já fez
  parte-<execução>-<UF>.zip.aes   resultado de uma UF, apagado depois de juntado
  tavily_mes.json              contador de buscas (só números)
  cc_mes.json.aes              contador de domínios do Common Crawl (só números, cifrado)
  admin-fila.parquet.aes       empresas que ainda não foram mandadas ao admin (envio.py)

Só o job `juntar` grava `atual` e `estado`. As UFs, que rodam em paralelo, só criam a parte delas.
"""

from __future__ import annotations

import io
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path

import pandas as pd
import requests

from . import cardapio, cota_busca, cota_cc, envio, estado, ia
from .de_privado import chave_de_env, cifrar_bytes, decifrar_bytes
from .esquema import mesclar_linhas, normalizar, vazio

ETIQUETA = "enriquecimento"
ATUAL, NOVA, ANTERIOR = "atual.parquet.aes", "atual-nova.parquet.aes", "atual-anterior.parquet.aes"
ESTADO, TAVILY, FILA = "estado.parquet.aes", "tavily_mes.json", "admin-fila.parquet.aes"
CC = "cc_mes.json.aes"
_PARTE = re.compile(r"parte-([\w.]+)-([A-Z]{2})\.zip\.aes")


def execucao_atual() -> str:
    """Identifica a execução do Actions. Repetir um job que falhou usa outro número de tentativa."""
    return f"{os.environ.get('GITHUB_RUN_ID', 'local')}.{os.environ.get('GITHUB_RUN_ATTEMPT', '1')}"


def _parquet(df: pd.DataFrame) -> bytes:
    b = io.BytesIO()
    df.to_parquet(b, index=False)
    return b.getvalue()


class Deposito:
    def __init__(self, release, chave: bytes | None = None):
        self.r = release
        self._chave = chave

    @property
    def chave(self) -> bytes:
        if self._chave is None:
            self._chave = chave_de_env()
        return self._chave

    # Leitura e gravação de um arquivo da release
    def _ler(self, nome: str) -> bytes:
        with tempfile.TemporaryDirectory() as t:
            self.r.trazer(nome, p := Path(t) / "x")
            return p.read_bytes()

    def _gravar(self, nome: str, corpo: bytes) -> None:
        with tempfile.TemporaryDirectory() as t:
            (p := Path(t) / "x").write_bytes(corpo)
            self.r.enviar(nome, p)

    def _abrir(self, nome: str, contexto: str) -> bytes:
        try:
            return decifrar_bytes(self._ler(nome), self.chave, contexto)
        except (SystemExit, requests.RequestException):
            raise
        except Exception as e:
            raise SystemExit(f"{nome} existe, mas não abriu ({type(e).__name__}). Nada foi substituído.") from None

    def atual(self) -> pd.DataFrame | None:
        """None só quando nunca houve enriquecimento. Arquivo que existe e não abre para tudo."""
        nome = next((n for n in (ATUAL, NOVA, ANTERIOR) if n in self.r.arquivos), None)
        if nome:
            return normalizar(pd.read_parquet(io.BytesIO(self._abrir(nome, "enriquecimento/atual.parquet"))))
        if ESTADO in self.r.arquivos:
            raise SystemExit("A release de enriquecimento tem o estado, mas perdeu o arquivo atual. Confira antes de seguir.")
        return None

    def estado(self) -> pd.DataFrame:
        if ESTADO not in self.r.arquivos:
            return estado.vazio()
        return estado.normalizar(pd.read_parquet(io.BytesIO(self._abrir(ESTADO, "enriquecimento/estado.parquet"))))

    def cota(self) -> dict:
        if TAVILY not in self.r.arquivos:
            return cota_busca.abrir(None)
        return cota_busca.abrir(json.loads(self._ler(TAVILY)))

    def cota_cc(self) -> dict:
        if CC not in self.r.arquivos:
            return cota_cc.abrir(None)
        return cota_cc.abrir(json.loads(self._abrir(CC, "enriquecimento/cc_mes.json")))

    def gravar_cota_cc(self, c: dict) -> None:
        self._gravar(CC, cifrar_bytes(json.dumps(c, ensure_ascii=False).encode(), self.chave, "enriquecimento/cc_mes.json"))

    def gravar_cota(self, c: dict) -> None:
        self._gravar(TAVILY, json.dumps(c, ensure_ascii=False).encode())

    def _trocar_atual(self, df: pd.DataFrame) -> None:
        """O arquivo novo sobe inteiro antes de o velho sair do lugar; o velho vira a cópia de segurança."""
        self._gravar(NOVA, cifrar_bytes(_parquet(df), self.chave, "enriquecimento/atual.parquet"))
        self.r.abrir(criar=False)
        if ATUAL in self.r.arquivos:
            if ANTERIOR in self.r.arquivos:
                self.r.apagar(ANTERIOR)
            self.r.renomear(ATUAL, ANTERIOR)
        self.r.renomear(NOVA, ATUAL)

    # Um job por UF
    def trazer(self, pasta: Path) -> None:
        """Deixa em `pasta` o que a UF precisa para saber o que já foi feito. Decifrado só no disco do runner."""
        pasta.mkdir(parents=True, exist_ok=True)
        for nome, df in (("atual.parquet", self.atual()), ("estado.parquet", self.estado())):
            if df is not None and not df.empty:
                df.to_parquet(pasta / nome, index=False)
        (pasta / TAVILY).write_text(json.dumps(self.cota()), encoding="utf-8")

    def enviar_parte(self, pasta: Path, execucao: str, uf: str) -> bool:
        """Sobe o que a UF conseguiu, mesmo incompleto. Sem nada para subir, não é erro."""
        arquivos = {n: pasta / "partes" / uf / n for n in ("dados.parquet", "estado.parquet", "empresas.parquet", "uso.json")}
        existentes = {n: p for n, p in arquivos.items() if p.is_file()}
        if not existentes:
            print(f"{uf}: nada para enviar")
            return False
        b = io.BytesIO()
        with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
            for n, p in existentes.items():
                z.writestr(n, p.read_bytes())
        nome = f"parte-{execucao}-{uf}.zip.aes"
        self._gravar(nome, cifrar_bytes(b.getvalue(), self.chave, f"enriquecimento/{nome}"))
        return True

    # Job único, depois de todas as UFs
    def juntar(self, execucao: str) -> dict:
        partes = sorted((m[1], m[2], n) for n in self.r.arquivos if (m := _PARTE.fullmatch(n)))
        cota = self.cota()
        try:
            cc = self.cota_cc()
        except (Exception, SystemExit) as e:  # noqa: BLE001
            print(f"AVISO: contador do Common Crawl indisponível ({type(e).__name__}).")
            cc = None
        base, est = self.atual(), self.estado()
        base = vazio() if base is None else base
        lidas, ruins = [], []
        novos, usos, empresas = [], {}, []
        for ex, uf, nome in partes:
            try:
                with zipfile.ZipFile(io.BytesIO(decifrar_bytes(self._ler(nome), self.chave, f"enriquecimento/{nome}"))) as z:
                    tem = set(z.namelist())
                    ler = lambda n, z=z, tem=tem: pd.read_parquet(io.BytesIO(z.read(n))) if n in tem else pd.DataFrame()  # noqa: E731
                    df, marcas = normalizar(ler("dados.parquet")), estado.normalizar(ler("estado.parquet"))
                    vistas = ler("empresas.parquet")
                    uso = json.loads(z.read("uso.json")) if "uso.json" in tem else {}
            except (SystemExit, requests.RequestException):
                raise
            except Exception as e:  # uma parte estragada não pode derrubar as outras
                print(f"AVISO: {nome} não abriu ({type(e).__name__}); fica na release para conferência.")
                ruins.append(nome)
                continue
            base = mesclar_linhas(limpar_sancoes(base, marcas), df)
            est = estado.juntar(est, marcas)
            novos.append(df)
            empresas.append(vistas)
            usos[f"{ex}-{uf}"] = uso
            cota_busca.acertar(cota, ex, uf, int(uso.get("tavily") or 0), esgotada=bool(uso.get("tavily_esgotada")), autoteste=bool(uso.get("autoteste")))
            if cc is not None:
                cota_cc.acertar(cc, ex, uf, int(uso.get("cc") or 0))
            lidas.append(nome)
        perdidas = cota_busca.fechar(cota, execucao)
        if cc is not None:
            cota_cc.fechar(cc, execucao)
        base, corrigidas = envio.aplicar_correcoes(base, envio.pendencias())
        if lidas or corrigidas:
            base["extra"] = _com_faixas(base["extra"])
            self._trocar_atual(base)
            self._gravar(ESTADO, cifrar_bytes(_parquet(est), self.chave, "enriquecimento/estado.parquet"))
        self.gravar_cota(cota)
        if cc is not None:
            try:
                self.gravar_cota_cc(cc)
            except (Exception, SystemExit) as e:  # noqa: BLE001
                print(f"AVISO: contador do Common Crawl não foi gravado ({type(e).__name__}).")
        for nome in lidas:
            self.r.apagar(nome)
        painel = self._mandar_ao_admin(empresas, base, est)
        situacoes = {k: str(u.get("estado_execucao") or "") for k, u in usos.items() if isinstance(u, dict)}
        return {"partes": len(lidas), "corrigidas": corrigidas, "admin": painel, "partes_ruins": ruins, "linhas": len(base), "estado": len(est), "novas": sum(map(len, novos)),
                "tavily_usadas_mes": cota["usadas"], "tavily_perdidas": perdidas, "usos": usos,
                "cc_usadas_mes": cc["usadas"] if cc is not None else None,
                "situacoes_ufs": situacoes,
                "alguma_parcial": any(v in ("parcial", "erro") for v in situacoes.values())}  # fmt: skip


    def _mandar_ao_admin(self, novas: list[pd.DataFrame], base: pd.DataFrame, est: pd.DataFrame) -> dict:
        """Depois de tudo gravado. Problema aqui vira aviso: o arquivo cifrado já está completo."""
        try:
            antes = pd.read_parquet(io.BytesIO(self._abrir(FILA, "enriquecimento/admin-fila.parquet"))) if FILA in self.r.arquivos else envio.vazio()
            partes = [df for df in (antes, *novas) if not df.empty]
            fila = pd.concat(partes, ignore_index=True).drop_duplicates("cnpj", keep="last") if partes else envio.vazio()
            resto, resumo = envio.enviar(fila, base, est)
            if len(resto):
                self._gravar(FILA, cifrar_bytes(_parquet(resto), self.chave, "enriquecimento/admin-fila.parquet"))
            elif FILA in self.r.arquivos:
                self.r.apagar(FILA)
            return resumo
        except (Exception, SystemExit) as e:  # noqa: BLE001
            print(f"AVISO: envio ao admin falhou ({type(e).__name__}).")
            return {"parou": type(e).__name__}


def _com_faixas(extras: pd.Series) -> pd.Series:
    """Os cifrões comparam empresas do mesmo subtipo, então só dá para calcular com todas as UFs juntas."""
    com = extras[extras.map(lambda v: isinstance(v, str) and '"mediana"' in v)]
    novas = cardapio.faixas_de_preco(com.map(json.loads))
    out = extras.copy()
    out.loc[com.index] = novas.map(lambda d: json.dumps(d, ensure_ascii=False))
    return out


def limpar_sancoes(base: pd.DataFrame, marcas: pd.DataFrame) -> pd.DataFrame:
    """Quem foi conferido agora e saiu das listas perde a marca antiga; a mesclagem sozinha só acrescenta."""
    if base.empty or marcas.empty:
        return base
    a = marcas[(marcas["frente"] == "A") & marcas["estado"].isin(("achou", "nao_achou"))]
    base = base.copy()
    base.loc[base["cnpj"].isin(a["cnpj"]), "sancao"] = False
    base.loc[base["cnpj"].isin(a[a["fonte"].str.contains("pgfn")]["cnpj"]), "divida"] = False
    return base


def abrir_deposito(repo: str, token: str, *, criar: bool = False) -> Deposito | None:
    from geomarket.publicar import Release

    r = Release(repo, token, ETIQUETA)
    r.exigir_privado()
    return Deposito(r) if r.abrir(criar=criar) else None


def trazer_para_carga(deposito: Deposito | None, destino: Path) -> int:
    """Para a carga mensal. Sem release, segue sem enriquecimento; com release ilegível, para."""
    df = deposito.atual() if deposito else None
    if df is None:
        print("Sem enriquecimento ainda.")
        return 0
    destino.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(destino, index=False)
    print(f"Enriquecimento: {len(df)} empresas.")
    return len(df)


def planejar(deposito: Deposito, execucao: str, ufs: list[str]) -> list[dict]:
    """Uma entrada por UF para a matriz do Actions, com a parte de cada uma nas cotas de busca e de IA."""
    try:
        cota = deposito.cota()
        buscas = cota_busca.reservar(cota, execucao, ufs)
        testar = next((u for u in ufs if buscas.get(u)), None) if cota["autoteste_dia"] != cota["dia"] else None
        deposito.gravar_cota(cota)
    except (Exception, SystemExit) as e:  # sem saber o gasto, ninguém busca
        print(f"AVISO: cota de busca indisponível ({type(e).__name__}); execução sem Tavily.")
        buscas, testar = {}, None
    try:
        cc = deposito.cota_cc()
        dominios = cota_cc.reservar(cc, execucao, ufs)
        deposito.gravar_cota_cc(cc)
    except (Exception, SystemExit) as e:  # sem saber o gasto, ninguém consulta o Common Crawl
        print(f"AVISO: cota do Common Crawl indisponível ({type(e).__name__}); execução sem plano B.")
        dominios = {}
    partes = ia.repartir(len(ufs))
    com_cc = [u for u in ufs if dominios.get(u, 0)]
    slots = {u: f"{i}/{len(com_cc)}" for i, u in enumerate(com_cc)}
    return [{"uf": u, "tavily": buscas.get(u, 0), "cc": dominios.get(u, 0), "cc_slot": slots.get(u, ""),
             "autoteste": u == testar, **partes[i]} for i, u in enumerate(ufs)]
