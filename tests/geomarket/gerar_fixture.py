"""Gera fixtures/pacote: um pacote de dados em miniatura, com empresas inventadas, lido pelos testes do Worker e do site.

  PYTHONPATH=src python3 tests/geomarket/gerar_fixture.py
"""

import json
import random
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from conftest import ESTAB, dv  # noqa: E402

from geomarket import geo, pacotes, receita  # noqa: E402

RAIZ = Path(__file__).resolve().parents[2]
REF, SAIDA, MES = RAIZ / "data" / "ref", RAIZ / "fixtures" / "pacote", "2026-11"
CHAVE = bytes(range(32))
CIDADES = [("SP", 3550308, "7107", -23.55, -46.63, 420), ("SP", 3509502, "6291", -22.9, -47.06, 130), ("RJ", 3304557, "6001", -22.9, -43.2, 240)]
BAIRROS = ["CENTRO", "VILA NOVA", "JARDIM AMERICA"]
CNAES = ["5611201"] * 5 + ["5611203"] * 3 + ["4721102"] * 2 + ["4711302", "4771701", "9602501", "6201501"]


def brutos(pasta: Path) -> Path:
    rnd = random.Random(7)
    estab, emp = [], []
    for k, (uf, _, tom, _, _, n) in enumerate(CIDADES):
        for i in range(n):
            b = f"{k + 1}{i:07d}"
            ei, mei = i % 9 == 4, i % 7 == 3
            fone = "" if i % 4 == 1 else f"{rnd.randrange(20000000, 59999999)}"
            estab.append(ESTAB.format(
                b=b, o="0001", dv=dv(b + "0001"), fantasia="" if i % 3 else f"CASA {i}", sit="02", ini=f"{rnd.randrange(1995, 2026)}{rnd.randrange(1, 13):02d}10",
                cnae=CNAES[i % len(CNAES)], rua="DAS FLORES", num=str(10 + i % 80), bairro=BAIRROS[i % 3], cep=f"{k + 1:02d}001000", uf=uf, tom=tom,
                d1="11" if fone else "", t1=fone, email="" if i % 5 == 2 else f"contato@empresa{k}x{i}.com.br"))  # fmt: skip
            emp.append(f'"{b}";"EMPRESA {k}{i:04d} LTDA";"{"2135" if ei or mei else "2062"}";"49";"5000,00";"0{(1, 3, 5)[i % 3]}";""')
    simples = [f'"{e[1:9]}";"S";"20180101";"";"S";"20180101";""' for i, e in enumerate(emp) if int(e[2:9]) % 7 == 3]
    pasta.mkdir()
    for nome, linhas in (("Estabelecimentos0", estab), ("Empresas0", emp), ("Simples", simples)):
        with zipfile.ZipFile(pasta / f"{nome}.zip", "w") as z:
            z.writestr(f"{nome}.CSV", ("\n".join(linhas) + "\n").encode("latin-1"))
    return pasta


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        base, g, ind = t / "base", t / "geo", t / "ind"
        receita.processar(brutos(t / "brutos"), base, MES, memoria="1GB", completa=False)
        (g / "cnefe").mkdir(parents=True)
        (base / "local").mkdir()
        ind.mkdir()
        con = receita.conectar("1GB")
        con.execute(geo.macros())
        setores = []
        for uf in ("SP", "RJ"):
            linhas = []
            for k, (u, mun, _, la, lo, _) in enumerate(CIDADES):
                if u != uf:
                    continue
                for j, b in enumerate(BAIRROS):
                    for s in range(4):
                        setor = f"{mun}{j + 1:04d}{s + 1:04d}"
                        y, x = la + j * 0.02 + s * 0.004, lo + j * 0.02 - s * 0.004
                        setores.append((setor, uf, mun, 500 + 90 * s + 40 * j, 900 + 700 * s))
                        linhas += [f"({mun}, {k + 1:02d}001000, chave_rua('DAS FLORES'), {10 + 20 * s + 3 * j}, '{b}', '{setor}', {y}, {x}, 4)"]
            con.execute(f"""COPY (SELECT * REPLACE (lat::DOUBLE AS lat, lon::DOUBLE AS lon) FROM (VALUES {", ".join(linhas)})
                x(mun, cep, rua, numero, bairro, setor, lat, lon, n)) TO '{g}/cnefe/{uf}.parquet' (FORMAT parquet)""")
            geo.localizar(con, uf, str(base / "classificados.parquet"), g / "cnefe" / f"{uf}.parquet", REF / "municipios.json", base / "local" / f"{uf}.parquet")
        f = ", ".join(f"(p / 3.0 * {(0.1, 0.15, 0.25, 0.2, 0.15, 0.1, 0.05)[k]})::DOUBLE AS f{k}" for k in range(7))
        con.execute(f"""COPY (SELECT s AS setor, u AS uf, m AS mun, true AS urbano, 'x' AS area, 'x' AS nome_area, {f},
            p::DOUBLE AS pop, (p / 3.0)::DOUBLE AS dom, r::DOUBLE AS renda_pc FROM (VALUES {", ".join(map(str, setores))}) x(s, u, m, p, r))
            TO '{ind}/setores.parquet' (FORMAT parquet)""")
        # Uma em cada seis empresas tem site e uma em cada doze tem cardápio e nota.
        completo = json.dumps({
            "instagram": "@casa", "cozinha": "Brasileira", "nota": 4.4, "cardapio": "3 itens", "subtipo": {"id": 2, "c": 80, "o": "site"},
            "ficha": {"v": 2, "cardapio": {"tem": True, "url": "https://empresa.com.br/cardapio", "tipo": "html", "qtd": 3,
                                           "itens": [{"n": "Pizza margherita", "p": 49.9}, {"n": "Pizza calabresa", "p": 45}, {"n": "Suco"}]}},
        })  # fmt: skip
        con.execute(f"""COPY (SELECT cnpj, 'https://empresa.com.br' AS site, false AS sancao, false AS divida, CASE WHEN n % 12 = 0 THEN 4 ELSE 0 END AS nota_faixa,
            true AS redes, n % 12 = 0 AS cardapio, CASE WHEN n % 12 = 0 THEN '{completo}'
            ELSE '{{"instagram":"@casa"}}' END AS extra FROM (SELECT cnpj, row_number() OVER (ORDER BY cnpj) AS n
            FROM read_parquet('{base}/vendaveis.parquet') WHERE NOT pn) WHERE n % 6 = 0) TO '{t}/enr.parquet' (FORMAT parquet)""")
        shutil.rmtree(SAIDA, ignore_errors=True)
        m = pacotes.Montagem(base, g, ind, REF, SAIDA / "dados" / MES, MES, CHAVE, t / "enr.parquet", "1GB", t / "mapa")
        ufs = {uf: m.uf(uf) for uf in ("SP", "RJ")}
        m.br(ufs, {"margem_renda": 0.12})
        m.admin(ufs, [], {"ativos": sum(c[5] for c in CIDADES), "segundos_base": 1})
        (SAIDA / "privado").mkdir(parents=True)
        shutil.move(SAIDA / "dados" / MES / "privado", SAIDA / "privado" / MES)
        # Recorte do consumo.json real, só com tabelas públicas da POF.
        shutil.copy(Path(__file__).with_name("consumo_sp_rj.json"), SAIDA / "dados" / MES / "consumo.json")
        (SAIDA / "dados" / "atual.json").write_text(json.dumps({"versao": MES, "dados": f"/dados/{MES}"}))
        print({uf: r["linhas"] for uf, r in ufs.items()}, sum(p.stat().st_size for p in SAIDA.rglob("*") if p.is_file()), "bytes")


if __name__ == "__main__":
    main()
