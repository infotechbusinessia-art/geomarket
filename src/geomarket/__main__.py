"""Carga completa, passo a passo. Cada passo pronto é reaproveitado; repetir o comando continua de onde parou.

  python -m geomarket tudo                     baixa, processa e monta os pacotes do Brasil
  python -m geomarket baixar | base | consumo | local | malha | pacotes | mapa | conferir
  python -m geomarket pacotes mapa --ufs SP,RJ
  python -m geomarket publicar | trazer        release do repositório privado de dados (ver publicar.py)
  python -m geomarket montar-release --para DIR   grava assets cifrados sem subir
  python -m geomarket publicar --de DIR           sobe assets já montados/cifrados
  python -m geomarket trazer-enriquecimento    decifra o resultado dos robôs para a carga do mês; para se existir e não abrir
  python -m geomarket robo-planejar | robo-trazer | robo-enviar | robo-juntar   passos do workflow de enriquecimento
  python -m geomarket mes                      mês mais novo da Receita que ainda não foi publicado, ou nada
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import time
from pathlib import Path

from . import cempre, fontes, geo, mapa, pacotes, pof, publicar, receita, setores
from .baixar import baixar_varios
from .enriquecimento import deposito, envio
from .enriquecimento import orquestra as enriq
from .enriquecimento.d_reputacao import ufs_rodizio

REF = Path(__file__).resolve().parents[2] / "data" / "ref"
ROBO = ["robo-planejar", "robo-trazer", "robo-enviar", "robo-juntar"]
SOLTOS = ["publicar", "trazer", "mes", "enriquecer", "montar-release", "trazer-enriquecimento", *ROBO]
PASSOS = ["baixar", "base", "consumo", "local", "malha", "pacotes", "mapa", "conferir"]


def chave_dos_dados(pasta: Path) -> bytes:
    """32 bytes da variável GEOMARKET_DATA_KEY (hex). Sem ela, cria uma chave local fora do repositório."""
    if texto := os.environ.get("GEOMARKET_DATA_KEY", "").strip():
        return bytes.fromhex(texto)
    alvo = pasta / "chave-dos-dados.txt"
    if not alvo.exists():
        alvo.write_text(secrets.token_hex(32))
        alvo.chmod(0o600)
    return bytes.fromhex(alvo.read_text().strip())


class Carga:
    def __init__(self, dados: Path, mes: str, ufs: list[str], memoria: str, economizar_disco: bool):
        self.d, self.mes, self.ufs, self.memoria, self.economizar = dados, mes, ufs, memoria, economizar_disco
        self.base, self.geo, self.ind = dados / "base" / mes, dados / "geo", dados / "indicadores"
        self.mapa, self.saida = dados / "mapa", dados / "pacotes" / mes
        self.categorias = json.loads((REF / "categorias.json").read_text())

    def _falta_ibge(self) -> bool:
        """O que sai do IBGE não muda de um mês para o outro; pronto uma vez, os brutos (5,5 GB) não voltam a ser baixados."""
        prontos = [self.ind / "pof.json", self.ind / "setores.parquet", self.ind / "setores.json"]
        prontos += [self.geo / "cnefe" / f"{u}.parquet" for u in self.ufs] + [self.mapa / f"areas-{u}.pmtiles" for u in self.ufs]
        return not all(p.exists() for p in prontos)

    def baixar(self) -> None:
        if self._falta_ibge():
            baixar_varios(fontes.ibge(), arquivos=3)
        if not (self.base / "vendaveis.parquet").exists():
            baixar_varios(fontes.receita(self.mes), arquivos=3)

    def base_(self) -> None:
        self.geo.mkdir(parents=True, exist_ok=True)
        r = receita.processar(self.d / "receita" / self.mes, self.base, self.mes, self.memoria, manter_zips=not self.economizar)
        p = receita.portas(receita.conectar(self.memoria), str(self.base / "vendaveis.parquet"), str(self.base / "classificados.parquet"))
        if any(p.values()):
            raise SystemExit(f"Regras de dados violadas, nada será publicado: {p}")
        print(json.dumps(r["brasil"]))

    def consumo(self) -> None:
        self.ind.mkdir(parents=True, exist_ok=True)
        if not (self.ind / "pof.json").exists():
            pof.gerar(self.d / "ibge", self.categorias, self.d / "tmp", self.ind / "pof.json")
        pof.corrigir(self.ind / "pof.json", self.categorias, self.mes)
        if not (self.ind / "setores.parquet").exists():
            setores.processar(self.d / "ibge", self.d / "tmp", self.ind / "pof.json", self.ind)
        cempre.comparar(self.categorias, self.base / "vendaveis.parquet", self.ind / "cempre.json")

    def local(self) -> None:
        geo.processar(self.base, self.d / "ibge", self.geo, REF / "municipios.json", self.memoria, self.ufs)

    def malha(self) -> None:
        faltam = [u for u in self.ufs if not (self.mapa / f"areas-{u}.pmtiles").exists()]
        mapa.malha(self.d / "ibge", self.ind, self.mapa, faltam, self.memoria)
        for uf in faltam:
            mapa.areas_uf(uf, self.mapa)

    def pacotes(self) -> None:
        m = pacotes.Montagem(self.base, self.geo, self.ind, REF, self.saida, self.mes, chave_dos_dados(self.d),
                             self.d / "enriquecimento" / "atual.parquet", self.memoria, self.mapa)  # fmt: skip
        estado = self.saida / "ufs.json"
        feitas = json.loads(estado.read_text()) if estado.exists() else {}
        for uf in self.ufs:
            feitas[uf] = m.uf(uf)
            estado.write_text(json.dumps(feitas))
            print(uf, {k: v for k, v in feitas[uf].items() if k not in ("uf", "admin")}, flush=True)
        coef = json.loads((self.ind / "pof.json").read_text())
        prova = json.loads((self.ind / "setores.json").read_text())["validacao"]
        feitas = {u: feitas[u] for u in fontes.UFS if u in feitas}
        m.br(feitas, {"margem_renda": prova["erro_80pct_das_areas"]})
        resumo = json.loads((self.base / "resumo.json").read_text())
        arq = self.saida.parent / "historico.json"
        historico = json.loads(arq.read_text()) if arq.exists() else []
        m.admin(feitas, historico, {"ativos": resumo["brasil"]["ativos"], "segundos_base": round(sum(resumo["tempos_s"].values()))})
        arq.write_text(json.dumps(historico))
        pacotes._json(self.saida / "consumo.json", {
            "precos_de": coef["precos_de"], "corrigido_ate": coef["corrigido_ate"], "limites": coef["limites"], "classes": coef["classes"],
            "ipca": coef["ipca"], "kg": coef["kg"], "ufs": {u: {k: v[k] for k in ("coef", "cv", "moradores")} for u, v in coef["ufs"].items()},
            "atividade": json.loads((self.ind / "cempre.json").read_text()),
        })  # fmt: skip

    def mapa_(self) -> None:
        for uf in self.ufs:
            mapa.pontos_uf(uf, self.mapa)
        tam = {"pontos": mapa.juntar("pontos", self.mapa, self.saida), "areas": mapa.juntar("areas", self.mapa, self.saida)}
        print(tam)

    def conferir(self) -> None:
        fora = {p.name for p in (self.saida / "l").iterdir()} ^ {p.name for p in (self.saida / "privado").iterdir() if p.is_dir()}
        if fora:
            raise SystemExit(f"UF com linhas públicas e sem os contatos, ou o contrário: {fora}")
        achados = pacotes.verificar_publico(self.saida)
        if achados:
            raise SystemExit(f"Arquivo público com cara de dado identificável: {achados}")
        tam = {p.name: sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) for p in sorted(self.saida.iterdir()) if p.is_dir()}
        n = {p.name: sum(1 for f in p.rglob("*") if f.is_file()) for p in sorted(self.saida.iterdir()) if p.is_dir()}
        r = {"bytes": tam, "arquivos": n, "total_mb": round(sum(tam.values()) / 1e6), "total_arquivos": sum(n.values())}
        maior = max(f.stat().st_size for f in self.saida.rglob("*") if f.is_file())
        r["maior_arquivo"] = maior
        if maior > 25 * 2**20 or r["total_arquivos"] > 18_000:
            print("AVISO: passa do que o Workers grátis serve (20 mil arquivos de 25 MiB); use a release do GitHub.")
        (self.saida.parent / f"tamanhos-{self.mes}.json").write_text(json.dumps(r, indent=1))
        print(json.dumps(r, indent=1))


def robo(passo: str, mes: str, ufs: list[str], acesso: tuple[str, str]) -> None:
    """Passos do workflow de enriquecimento. As UFs rodam em paralelo; só `robo-juntar` grava o resultado comum."""
    d = deposito.abrir_deposito(*acesso, criar=True)
    assert d
    pasta, execucao = fontes.DADOS / "enriquecimento", deposito.execucao_atual()
    if passo == "robo-planejar":
        matriz = json.dumps(deposito.planejar(d, execucao, ufs))
        print(matriz)
        if saida := os.environ.get("GITHUB_OUTPUT"):
            with open(saida, "a", encoding="utf-8") as f:
                f.write(f"matriz={matriz}\n")
    elif passo == "robo-trazer":
        d.trazer(pasta)
        r = publicar.Release(*acesso, f"dados-{mes}")
        if not r.abrir(criar=False):
            raise SystemExit(f"A release dados-{mes} não existe.")
        (fontes.DADOS / "release").mkdir(parents=True, exist_ok=True)
        for uf in ufs:
            for nome in (f"privado-{uf}.bin", f"privado-{uf}.indice"):
                if nome not in r.arquivos:
                    raise SystemExit(f"Falta {nome} na release dados-{mes}.")
                r.trazer(nome, fontes.DADOS / "release" / nome)
    elif passo == "robo-enviar":
        for uf in ufs:
            d.enviar_parte(pasta, execucao, uf)
    else:
        inicio = int(time.time())
        r = d.juntar(execucao)
        print(json.dumps(r, ensure_ascii=False))
        envio.execucao(execucao, "", "parcial" if r["partes_ruins"] or r["admin"].get("parou") or r.get("alguma_parcial") else "ok", inicio, r)


def main() -> None:
    a = argparse.ArgumentParser(prog="geomarket", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("passos", nargs="+", choices=["tudo", *PASSOS, *SOLTOS])
    a.add_argument("--mes", default=fontes.MES)
    a.add_argument("--ufs", default="", help="siglas separadas por vírgula; vazio são todas (em robo-planejar, o rodízio)")
    a.add_argument("--memoria", default="10GB")
    a.add_argument("--economizar-disco", action="store_true", help="apaga cada ZIP da Receita depois de usar")
    a.add_argument("--frentes", default="A,B,C,D", help="enriquecer: frentes A–D")
    a.add_argument("--limite-b", type=int, default=40)
    a.add_argument("--limite-d", type=int, default=15)
    a.add_argument("--para", type=Path, help="montar-release: pasta de saída dos assets")
    a.add_argument("--de", type=Path, dest="de_pasta", help="publicar: pasta com assets já cifrados/montados")
    x = a.parse_args()
    if not re.fullmatch(r"\d{4}-\d{2}", x.mes):
        a.error("--mes no formato AAAA-MM")
    x.ufs_pedidas = [u.strip() for u in x.ufs.upper().split(",") if u.strip()]
    ufs = x.ufs_pedidas or list(fontes.UFS)
    if set(ufs) - set(fontes.UFS):
        a.error(f"UF desconhecida: {set(ufs) - set(fontes.UFS)}")
    acesso = os.environ.get("GEOMARKET_REPO_DADOS", ""), os.environ.get("GITHUB_DATA_TOKEN", "")
    if x.passos == ["mes"]:
        meses = fontes.meses_da_receita()
        if meses and not publicar.existe(meses[-1], *acesso):
            print(meses[-1])
        return
    if len(x.passos) == 1 and x.passos[0] in ROBO:
        if x.passos == ["robo-planejar"] and not x.ufs_pedidas:
            ufs = envio.ufs_com_pedidos(ufs_rodizio(3), envio.pendencias())
        return robo(x.passos[0], x.mes, ufs, acesso)
    if x.passos == ["trazer-enriquecimento"]:
        deposito.trazer_para_carga(deposito.abrir_deposito(*acesso), fontes.DADOS / "enriquecimento" / "atual.parquet")
        return
    if x.passos == ["montar-release"]:
        if not x.para:
            a.error("montar-release exige --para DIR")
        publicar.montar(fontes.DADOS / "pacotes" / x.mes, x.para)
        return
    if "publicar" in x.passos and x.de_pasta:
        publicar.publicar_pronto(x.de_pasta, *acesso)
        if set(x.passos) <= {"publicar"}:
            return
    if "enriquecer" in x.passos:
        resumos: list[dict] = []
        for uf in ufs:
            # Sem caminho fixo: usa parquet local ou decifra privado-UF.bin da pasta release/.
            r = enriq.rodar(
                fontes.DADOS,
                uf=uf,
                frentes=x.frentes,
                limite_b=x.limite_b,
                limite_d=x.limite_d,
                vendaveis=None,
                partes=len(ufs),
            )
            resumos.append(r)
            print(json.dumps(r, ensure_ascii=False, indent=1), flush=True)
            if int(r.get("amostra") or 0) == 0 and int(r.get("empresas") or 0) > 0:
                raise SystemExit(f"{uf}: amostra vazia com empresas na base — falha explícita.")
        # Arquivo estável para o Actions (evita parse da saída pretty-printed).
        if caminho := os.environ.get("GEOMARKET_RESUMO_JSON", "").strip():
            alvo = Path(caminho)
            alvo.parent.mkdir(parents=True, exist_ok=True)
            alvo.write_text(json.dumps(resumos[0] if len(resumos) == 1 else resumos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            print(f"resumo em {alvo}", flush=True)
        if set(x.passos) <= {"enriquecer"}:
            return
    carga = Carga(fontes.DADOS, x.mes, ufs, x.memoria, x.economizar_disco)
    for passo in PASSOS if "tudo" in x.passos else [p for p in PASSOS if p in x.passos]:
        t = time.time()
        getattr(carga, {"base": "base_", "mapa": "mapa_"}.get(passo, passo))()
        print(f"== {passo}: {time.time() - t:.0f}s", flush=True)
    if "publicar" in x.passos:
        publicar.publicar(carga.saida, *acesso)
    if "trazer" in x.passos:
        publicar.trazer(carga.saida, *acesso)


if __name__ == "__main__":
    main()
