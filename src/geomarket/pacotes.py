"""Transforma a base em arquivos que o site lê direto, sem banco de dados e sem gastar requisições do Worker.

Público (nada aqui identifica empresa ou pessoa; a pessoa natural só aparece por bairro e setor):
  cidades.json, cnae.json, categorias.json   nomes usados em qualquer tela
  br.json                     totais por UF, versão e margens
  uf/{UF}.json                municípios da UF: população, famílias por classe, compradores, concorrentes e MEI (contagem)
  m/{UF}-{g}.json             grupos de municípios: bairros, setores e onde estão as linhas de cada divisão
  s/{UF}/{divisão}.json       onde estão, no arquivo de linhas, as empresas de cada município nessa divisão CNAE
  l/{UF}/{n}.bin              linhas anônimas em colunas
  subtipos.json               subtipos do negócio: número, nome, grupo e atividades, sem as regras
  f/{UF}.bin                  dois bits por linha: tem os dados da ficha Completo e da Vertical
  t/{UF}/{n}.bin              etiqueta de 32 bits por linha, para reconhecer empresas que o cliente já tem

Reservado:
  privado/{UF}/{n}.bin        registros completos na mesma ordem das linhas, em blocos AES-256-GCM
  privado/admin.json          contagens por UF e setor para o painel do dono (sem dado de empresa)
"""

from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import time
import zlib
from collections import Counter
from pathlib import Path

import numpy as np
import pyarrow as pa

from . import fontes, geo, receita, subtipo
from .etiqueta import etiquetas

BLOCO = 256 * 1024
BLOCO_ETIQUETAS = 2 * 1024 * 1024  # lidas inteiras: menos arquivos
LINHAS_POR_BLOCO = 256
BYTES_POR_LINHA = 17  # o 17º é o subtipo; pacotes antigos têm 16 e não trazem este número no br.json
MIN_BAIRRO = 5
MIN_TERMO = 20
GRUPO_MAX = 60_000  # tamanho comprimido aproximado de cada arquivo de municípios

ACENTOS = dict(p.split(":") for p in (
    "Jose:José Antonio:Antônio Fatima:Fátima Lucia:Lúcia Goias:Goiás Brasilia:Brasília Agua:Água Aguas:Águas Area:Área Nucleo:Núcleo "
    "Condominio:Condomínio Chacara:Chácara Chacaras:Chácaras Sitio:Sítio Sitios:Sítios Colonia:Colônia Santissima:Santíssima Gloria:Glória "
    "Vitoria:Vitória America:América Ipe:Ipê Ipes:Ipês Inacio:Inácio Luis:Luís Sergio:Sérgio Candido:Cândido Felix:Félix Monica:Mônica Ines:Inês "
    "Butanta:Butantã Perimetro:Perímetro Italia:Itália Paraiso:Paraíso Niteroi:Niterói Tiete:Tietê Republica:República Vicosa:Viçosa Jau:Jaú "
    "Laercio:Laércio Helio:Hélio Julio:Júlio Julia:Júlia Celia:Célia Virginia:Virgínia Tres:Três Sumare:Sumaré Jacarei:Jacareí Itajai:Itajaí "
    "Amazonia:Amazônia Ceara:Ceará Parana:Paraná Piaui:Piauí Aurea:Áurea Olimpico:Olímpico Olimpica:Olímpica Politecnica:Politécnica "
    "Quilometro:Quilômetro Getulio:Getúlio Otavio:Otávio Nazare:Nazaré Esperanca:Esperança Bras:Brás Uniao:União Itaquere:Itaquerê Pantano:Pântano"
).split())  # fmt: skip
FINAIS = [("cao", "ção"), ("coes", "ções"), ("ao", "ão"), ("oes", "ões"), ("ancia", "ância"), ("encia", "ência"), ("ario", "ário"), ("orio", "ório"),
          ("opolis", "ópolis"), ("landia", "lândia")]  # fmt: skip


def _acentuar(p: str) -> str:
    if p in ACENTOS or p in ("Falcao", "Goes"):
        return ACENTOS.get(p, {"Falcao": "Falcão", "Goes": "Góes"}.get(p, p))
    return next((p[: -len(a)] + b for a, b in FINAIS if len(p) > len(a) and p.endswith(a)), "São" if p == "Sao" else p)


def nome_bairro(texto: str) -> str:
    """'JARDIM NOSSA SENHORA DA PAZ' -> 'Jardim Nossa Senhora da Paz', com os acentos das palavras comuns."""
    saida = []
    for i, p in enumerate(re.sub(r"\s+", " ", texto.replace(".", " ")).split()):
        p = p if any(c.isdigit() for c in p) or re.fullmatch("[IVX]{2,}", p) else p.capitalize()
        saida.append(p.lower() if i and p.upper() in ("DE", "DA", "DO", "DAS", "DOS", "E") else _acentuar(p))
    return " ".join(saida)


class Arquivo:
    """Sequência de bytes gravada em pedaços de tamanho fixo. Funciona em qualquer hospedagem estática, sem Range."""

    def __init__(self, pasta: Path, bloco: int = BLOCO):
        shutil.rmtree(pasta, ignore_errors=True)
        pasta.mkdir(parents=True)
        self.pasta, self.bloco, self.tamanho, self._resto, self._n = pasta, bloco, 0, bytearray(), 0

    def gravar(self, dados: bytes) -> int:
        inicio = self.tamanho
        self._resto += dados
        self.tamanho += len(dados)
        while len(self._resto) >= self.bloco:
            (self.pasta / f"{self._n}.bin").write_bytes(self._resto[: self.bloco])
            del self._resto[: self.bloco]
            self._n += 1
        return inicio

    def fechar(self) -> int:
        if self._resto:
            (self.pasta / f"{self._n}.bin").write_bytes(self._resto)
            self._n += 1
        return self.tamanho


def fatiar(origem: Path, pasta: Path, bloco: int = BLOCO) -> int:
    a = Arquivo(pasta, bloco)
    with open(origem, "rb") as f:
        while pedaco := f.read(1 << 22):
            a.gravar(pedaco)
    return a.fechar()


def _json(caminho: Path, dados: object) -> int:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    corpo = json.dumps(dados, ensure_ascii=False, separators=(",", ":")).encode()
    caminho.write_bytes(corpo)
    return len(corpo)


def _planos(v: np.ndarray, tipo: str) -> bytes:
    """Inteiros de 2 bytes gravados em dois planos (baixos, altos): comprime bem melhor."""
    b = v.astype(tipo)
    return b.view(np.uint8).reshape(-1, b.itemsize).T.tobytes()


def _esparso(idx: np.ndarray, n: np.ndarray) -> list[int]:
    return np.stack([idx, n], axis=1).ravel().astype(int).tolist()


SCORE = """
  least(100, greatest(0,
    CASE WHEN coalesce(fone1, fone2) IS NULL THEN 0 WHEN fone_contador THEN 8 ELSE 25 END
    + CASE WHEN email IS NULL THEN 0 WHEN email_contador THEN 4 WHEN email_tipo = 'proprio' THEN 18 ELSE 10 END
    + CASE nivel WHEN 1 THEN 15 WHEN 2 THEN 12 WHEN 3 THEN 8 WHEN 4 THEN 4 ELSE 0 END
    + CASE WHEN anos >= 5 THEN 15 WHEN anos >= 2 THEN 10 WHEN anos >= 1 THEN 5 ELSE 0 END
    + CASE porte WHEN '05' THEN 12 WHEN '03' THEN 9 ELSE 5 END
    + CASE WHEN unidades > 1 THEN 5 ELSE 0 END
    + CASE WHEN site THEN 10 ELSE 0 END
    - CASE WHEN sancao THEN 30 ELSE 0 END - CASE WHEN divida THEN 5 ELSE 0 END))::UTINYINT"""


# Contagens por UF e divisão CNAE que o painel do dono mostra, nesta ordem.
CONTADORES = {
    "total": "true", "pessoa_natural": "pn", "telefone": "coalesce(fone1, fone2) IS NOT NULL", "telefone_contador": "fone_contador",
    "email": "email IS NOT NULL", "email_proprio": "email_tipo = 'proprio'", "local_rua": "nivel <= 3", "local_bairro": "nivel = 4",
    "site": "site", "redes": "redes", "cardapio": "cardapio", "nota": "nota_faixa > 0", "sancao": "sancao", "divida": "divida",
    "nova_no_mes": "datediff('month', dt, MES) = 0",
}  # fmt: skip


class Montagem:
    def __init__(self, base: Path, geo_: Path, indicadores: Path, ref: Path, saida: Path, versao: str, chave: bytes,
                 enriquecimento: Path | None = None, memoria: str = "10GB", pontos: Path | None = None):  # fmt: skip
        if len(chave) != 32:
            raise ValueError("a chave dos dados precisa de 32 bytes")
        self.base, self.geo, self.ind, self.ref, self.saida, self.versao, self.chave = base, geo_, indicadores, ref, saida, versao, chave
        self.enriq, self.pontos = enriquecimento, pontos or saida.parent / "mapa"
        self.con = receita.conectar(memoria)
        self.con.execute(geo.macros())
        self.categorias = json.loads((ref / "categorias.json").read_text())
        self.subs = sorted(json.loads((ref / "cnae.json").read_text())["subclasses"])
        self.municipios = {int(m["ibge"]): m for m in json.loads((ref / "municipios.json").read_text())}
        c = self.con
        c.execute("CREATE TABLE sub (cnae VARCHAR, s USMALLINT)")
        c.executemany("INSERT INTO sub VALUES (?, ?)", [(s, i) for i, s in enumerate(self.subs)])
        c.execute("CREATE TABLE cat (c UTINYINT, papel VARCHAR, cnae VARCHAR)")
        c.executemany("INSERT INTO cat VALUES (?, ?, ?)", [
            (i, papel, s) for i, k in enumerate(self.categorias) for papel, ls in (("comp", k["compradores"]), ("conc", k["concorrentes"])) for s in ls
        ])  # fmt: skip

    def _tabelas_uf(self, uf: str) -> None:
        extra = f"SELECT * FROM read_parquet('{self.enriq}')" if self.enriq and self.enriq.exists() else (
            "SELECT NULL::VARCHAR AS cnpj, NULL::VARCHAR AS site, false AS sancao, false AS divida, 0 AS nota_faixa, false AS redes, "
            "false AS cardapio, NULL::VARCHAR AS extra WHERE false")  # fmt: skip
        self.con.execute(f"""
        CREATE OR REPLACE TEMP TABLE sb AS
          SELECT setor, any_value(mun) AS mun, arg_max(bairro, n) AS bairro FROM
            (SELECT setor, mun, bairro, sum(n) AS n FROM read_parquet('{self.geo}/cnefe/{uf}.parquet') WHERE bairro IS NOT NULL GROUP BY ALL)
          GROUP BY setor;
        CREATE OR REPLACE TEMP TABLE sc AS
          SELECT setor, median(lat) AS lat, median(lon) AS lon FROM read_parquet('{self.geo}/cnefe/{uf}.parquet') GROUP BY setor;
        CREATE OR REPLACE TEMP TABLE st AS
          SELECT s.*, (row_number() OVER (PARTITION BY s.mun ORDER BY s.setor) - 1)::INTEGER AS si, sb.bairro, sc.lat, sc.lon
          FROM read_parquet('{self.ind}/setores.parquet') s LEFT JOIN sb ON sb.setor = s.setor LEFT JOIN sc ON sc.setor = s.setor WHERE s.uf = '{uf}';
        -- Todos os ativos, inclusive MEI: serve só para contagem.
        CREATE OR REPLACE TEMP TABLE todos AS
          SELECT c.cnpj, c.tipo, c.cnae, l.mun, l.setor, l.nivel, l.lat, l.lon, coalesce(chave_bairro(c.bairro), '') AS br, c.bairro AS bruto, sb.bairro AS bs
          FROM read_parquet('{self.base}/classificados.parquet') c JOIN read_parquet('{self.base}/local/{uf}.parquet') l USING (cnpj)
          LEFT JOIN sb ON sb.setor = l.setor WHERE c.uf = '{uf}';
        CREATE OR REPLACE TEMP TABLE conhecidos AS
          SELECT mun, bairro FROM sb WHERE bairro <> '' UNION
          SELECT mun, br FROM todos WHERE br <> '' GROUP BY ALL HAVING count(*) >= {MIN_BAIRRO};
        CREATE OR REPLACE TEMP TABLE todos2 AS
          SELECT t.*, coalesce(k.bairro, t.bs, '') AS bairro FROM todos t LEFT JOIN conhecidos k ON k.mun = t.mun AND k.bairro = t.br;
        CREATE OR REPLACE TEMP TABLE bl AS
          SELECT mun, bairro, (row_number() OVER (PARTITION BY mun ORDER BY v DESC, bairro) - 1)::INTEGER AS bi, v, lat, lon FROM (
            SELECT mun, bairro, sum(v) AS v, median(lat) AS lat, median(lon) AS lon FROM (
              SELECT mun, bairro, 0 AS v, lat, lon FROM st WHERE bairro IS NOT NULL
              UNION ALL SELECT mun, bairro, (tipo <> 'mei')::INT, CASE WHEN nivel <= 3 THEN lat END, CASE WHEN nivel <= 3 THEN lon END FROM todos2
            ) GROUP BY ALL);
        -- Como o bairro mais aparece por extenso no cadastro; a chave só junta as grafias.
        CREATE OR REPLACE TEMP TABLE bn AS
          SELECT mun, br AS bairro, arg_max(bruto, n + CASE WHEN length(bruto) >= length(br) THEN 1e9 ELSE 0 END) AS nome
          FROM (SELECT mun, br, bruto, count(*) AS n FROM todos WHERE br <> '' GROUP BY ALL) GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE ld0 AS
          SELECT v.*, todos2.mun, todos2.setor AS setor, todos2.nivel, todos2.lat, todos2.lon, todos2.bairro AS bairro_n, bl.bi, st.si, sub.s,
            left(v.cnae, 2) AS divisao, x.site IS NOT NULL AS site, coalesce(x.sancao, false) AS sancao, coalesce(x.divida, false) AS divida,
            coalesce(x.nota_faixa, 0) AS nota_faixa, coalesce(x.redes, false) AS redes, coalesce(x.cardapio, false) AS cardapio,
            x.site AS site_url, x.extra,
            datediff('month', try_strptime(v.inicio, '%Y%m%d'), DATE '{self.versao[:7]}-28') / 12.0 AS anos,
            try_strptime(v.inicio, '%Y%m%d') AS dt
          FROM read_parquet('{self.base}/vendaveis.parquet') v JOIN todos2 USING (cnpj) JOIN sub ON sub.cnae = v.cnae
          LEFT JOIN bl ON bl.mun = todos2.mun AND bl.bairro = todos2.bairro LEFT JOIN st ON st.setor = todos2.setor
          LEFT JOIN ({extra}) x ON x.cnpj = v.cnpj AND NOT v.pn WHERE v.uf = '{uf}';
        CREATE OR REPLACE TEMP TABLE ld AS
          SELECT *, {SCORE} AS score, (row_number() OVER (ORDER BY mun, divisao, s, si NULLS LAST, cnpj) - 1)::INTEGER AS linha FROM ld0;
        """)  # fmt: skip

    def uf(self, uf: str) -> dict:
        t0 = time.time()
        con = self.con
        self._tabelas_uf(uf)
        a = con.execute("""SELECT mun, divisao::INTEGER AS dv, s, bi, coalesce(si, 65535) AS si,
            CASE WHEN pn OR nivel > 3 THEN NULL ELSE lat END AS lat, CASE WHEN pn OR nivel > 3 THEN NULL ELSE lon END AS lon, score,
            (CASE porte WHEN '01' THEN 1 WHEN '03' THEN 2 WHEN '05' THEN 3 ELSE 0 END + matriz::INT * 4 + simples::INT * 8 + pn::INT * 16
              + nivel::INT * 32)::UTINYINT AS a,
            ((coalesce(fone1, fone2) IS NOT NULL)::INT + (coalesce(length(fone1), 0) = 11 OR coalesce(length(fone2), 0) = 11)::INT * 2 + (email IS NOT NULL)::INT * 4
              + coalesce(email_tipo = 'proprio', false)::INT * 8 + fone_contador::INT * 16 + email_contador::INT * 32
              + (fone1 IS NOT NULL AND fone2 IS NOT NULL)::INT * 64 + site::INT * 128)::UTINYINT AS b,
            (nota_faixa + redes::INT * 8 + cardapio::INT * 16 + sancao::INT * 32 + divida::INT * 64)::UTINYINT AS e,
            -- Abertura em meses desde 1900. Da pessoa natural sai só o ano.
            coalesce(CASE WHEN pn THEN (year(dt) - 1900) * 12 ELSE (year(dt) - 1900) * 12 + month(dt) - 1 END, 0)
              .greatest(0)::USMALLINT AS ab
          FROM ld ORDER BY linha""").fetchnumpy()  # fmt: skip
        n = len(a["mun"])
        a = {k: (np.ma.filled(v, np.nan) if k in ("lat", "lon") else np.ma.filled(v, 0)) for k, v in a.items()}
        tipo, relatorio = self._subtipos(n)
        muns = sorted(m for m, x in self.municipios.items() if x["uf"] == uf)
        caixa = self._caixas(muns)
        linhas, pub = Arquivo(self.saida / "l" / uf), {}
        lat = np.full(n, 65535, np.uint16)
        lon = np.full(n, 65535, np.uint16)
        cortes = np.flatnonzero(np.r_[True, (a["mun"][1:] != a["mun"][:-1]) | (a["dv"][1:] != a["dv"][:-1])]) if n else np.array([], int)
        ordem = {m: i for i, m in enumerate(muns)}
        for i, j in zip(cortes, np.r_[cortes[1:], n]):
            m, dv = int(a["mun"][i]), int(a["dv"][i])
            y0, x0, y1, x1 = caixa[m]
            la, lo = a["lat"][i:j], a["lon"][i:j]
            ok = ~np.isnan(la) & (la >= y0) & (la <= y1) & (lo >= x0) & (lo <= x1)
            lat[i:j][ok] = np.round((la[ok] - y0) / (y1 - y0) * 65534)
            lon[i:j][ok] = np.round((lo[ok] - x0) / (x1 - x0) * 65534)
            corpo = b"".join((
                _planos(a["s"][i:j], "<u2"), a["a"][i:j].astype("u1").tobytes(), a["b"][i:j].astype("u1").tobytes(), _planos(a["ab"][i:j], "<u2"),
                _planos(a["bi"][i:j], "<u2"), _planos(a["si"][i:j], "<u2"), _planos(lat[i:j], "<u2"), _planos(lon[i:j], "<u2"),
                a["score"][i:j].astype("u1").tobytes(), a["e"][i:j].astype("u1").tobytes(), tipo[i:j].tobytes(),
            ))  # fmt: skip
            z = zlib.compress(corpo, 9)
            s, c = np.unique(a["s"][i:j], return_counts=True)
            d = pub.setdefault(dv, {"m": [], "l": [], "n": [], "o": [], "z": [], "c": [], "t": []})
            for k, v in zip("mlnoz", (ordem[m], int(i), int(j - i), linhas.gravar(z), len(z))):
                d[k].append(v)
            d["c"].append(_esparso(s, c))
            s, c = np.unique(tipo[i:j][tipo[i:j] > 0], return_counts=True)
            d["t"].append(_esparso(s, c))
        shutil.rmtree(self.saida / "s" / uf, ignore_errors=True)
        idx = sum(_json(self.saida / "s" / uf / f"{dv:02d}.json", d) for dv, d in pub.items())
        r = {"linhas": n, "subtipo": relatorio, "bytes_linhas": linhas.fechar(), "bytes_indice": idx}
        cnpjs = con.execute("SELECT cnpj FROM ld ORDER BY linha").fetchnumpy()["cnpj"]
        tg = Arquivo(self.saida / "t" / uf, BLOCO_ETIQUETAS)
        if n:
            tg.gravar(etiquetas(np.ma.filled(cnpjs, "").astype("S14"), self.chave[:16]).astype("<u4").tobytes())
        r["bytes_etiquetas"] = tg.fechar()
        # Um bit por linha: tem os dados da ficha Completo (site) e da Vertical (nota ou cardápio). O Worker cobra por aqui.
        completo, vertical = (a["b"] & 128) > 0, (a["e"] & 23) > 0
        (self.saida / "f").mkdir(exist_ok=True)
        (self.saida / "f" / f"{uf}.bin").write_bytes(np.packbits(completo).tobytes() + np.packbits(vertical).tobytes())
        r["bytes_privado"] = self._privado(uf, n)
        onde: dict[int, list] = {}
        for i, j, dv, o, z in zip(*(sum((pub[d][k] for d in pub), []) for k in "ln"), [d for d in pub for _ in pub[d]["m"]],
                                  *(sum((pub[d][k] for d in pub), []) for k in "oz")):  # fmt: skip
            onde.setdefault(int(a["mun"][i]), []).append((i, dv, j, z, o))
        r["uf"] = self._municipios(uf, muns, caixa, onde)
        self._pontos(uf)
        conta = ", ".join(f"count(*) FILTER ({q})" for q in CONTADORES.values()).replace("MES", f"DATE '{self.versao[:7]}-01'")
        r["admin"] = {d: list(v) for d, *v in con.execute(f"SELECT divisao, {conta} FROM ld GROUP BY divisao ORDER BY divisao").fetchall()}
        r["segundos"] = round(time.time() - t0)
        return r

    def _subtipos(self, n: int) -> tuple[np.ndarray, dict]:
        """Subtipo de cada linha e o `extra` que vai no registro cifrado (tabela `sx`). Não muda a ordem de nada.

        Vale o que o nome e o CNAE dizem; o que o robô leu no site entra se tiver mais confiança. Do empresário
        individual, só o CNAE. No arquivo público, confiança menor que 60 vira 0.
        """
        from .enriquecimento.cardapio import para_venda  # aqui dentro: o enriquecimento também lê este módulo

        con, cl = self.con, subtipo.padrao()
        atividades = [c for g in cl.grupos for c in g["cnaes"]]
        grupo = {i: s["grupo"] for i, s in cl.subtipos.items()}
        do_cnae = {c: g["chave"] for g in reversed(cl.grupos) for c in g["cnaes"]}
        tipo, linhas, extras, prontos = np.zeros(n, "u1"), [], [], {}
        contas: dict[str, list[int]] = {g["chave"]: [0, 0, 0, 0, 0] for g in cl.grupos}  # total, alta, média, baixa, não identificado
        sem: Counter[str] = Counter()
        con.execute("SELECT linha, cnae, fantasia, razao, pn, extra FROM ld WHERE extra IS NOT NULL OR list_contains(?, cnae)", [atividades])
        while lote := con.fetchmany(50_000):
            for linha, cnae, fantasia, razao, pn, extra in lote:
                r = cl.classificar(cnae, fantasia, razao, tipo="pn" if pn else "pj")
                d = json.loads(extra) if extra and not pn else {}
                visto = d.pop("subtipo", None)
                x = (r.id, r.confianca, r.origem)
                if isinstance(visto, dict) and visto.get("o") == "admin" and visto.get("id") == 0:
                    x = (0, 0, "")  # o admin disse que não é nenhum dos tipos
                elif isinstance(visto, dict) and visto.get("id") in {s["id"] for s in cl.permitidos(cnae)}:
                    if visto.get("o") == "admin" or (visto.get("o") in ("site", "ia") and int(visto.get("c") or 0) > r.confianca):
                        x = (visto["id"], int(visto["c"]), visto["o"])
                if cnae in do_cnae:
                    faixa = 1 if x[1] >= subtipo.ALTA else 2 if x[1] >= subtipo.MINIMO_FILTRO else 3 if x[0] else 4
                    for k in (0, faixa):
                        contas[grupo.get(x[0], do_cnae[cnae])][k] += 1
                    if not x[0] and not pn:
                        sem.update(set(cl.normalizar(fantasia or razao, cnae)))
                if x[1] >= subtipo.MINIMO_FILTRO:
                    tipo[linha] = x[0]
                if d or x[0]:
                    if x[0]:
                        d["subtipo"] = {"id": x[0], "c": x[1], "o": x[2]}
                    texto = json.dumps(limpar_avaliacoes(para_venda(d)), ensure_ascii=False, separators=(",", ":"))
                    linhas.append(linha)
                    extras.append(prontos.setdefault(texto, texto))
        con.register("sx_novo", pa.table({"linha": pa.array(linhas, pa.int32()), "extra": pa.array(extras, pa.string())}))
        con.execute("CREATE OR REPLACE TEMP TABLE sx AS SELECT * FROM sx_novo")
        con.unregister("sx_novo")
        # Só palavras que se repetem muito: sugerem termos novos para o dicionário e não apontam para ninguém.
        return tipo, {"versao": cl.versao, "grupos": contas, "sem_tipo": [[t, q] for t, q in sem.most_common(40) if q >= MIN_TERMO]}

    def _caixas(self, muns: list[int]) -> dict[int, tuple[float, float, float, float]]:
        q = self.con.execute("""SELECT mun, min(lat), min(lon), max(lat), max(lon) FROM (
            SELECT mun, lat, lon FROM st WHERE lat IS NOT NULL UNION ALL SELECT mun, lat, lon FROM ld WHERE lat IS NOT NULL AND nivel <= 4 AND NOT pn)
            GROUP BY mun""").fetchall()
        caixa = {m: (round(a - 0.002, 5), round(b - 0.002, 5), round(c + 0.002, 5), round(d + 0.002, 5)) for m, a, b, c, d in q}
        for m in muns:
            r = self.municipios[m]
            caixa.setdefault(m, (r["lat"] - 0.05, r["lon"] - 0.05, r["lat"] + 0.05, r["lon"] + 0.05))
        return caixa

    def _privado(self, uf: str, n: int) -> int:
        """Bloco: 12 bytes de nonce + AES-256-GCM(deflate(linhas)). O índice de blocos também é cifrado."""
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        aes = AESGCM(self.chave)
        cur = self.con.execute(f"""
            SELECT linha // {LINHAS_POR_BLOCO} AS b, string_agg(concat_ws(chr(9), cnpj, coalesce(razao, ''), coalesce(fantasia, ''), cnae, coalesce(inicio, ''),
                porte, CASE WHEN pn THEN '' ELSE coalesce(capital::BIGINT::VARCHAR, '') END, simples::INT, matriz::INT, unidades, pn::INT, mun,
                coalesce(bairro, bairro_n), CASE WHEN pn THEN '' ELSE coalesce(concat_ws(' ', tipo_log, logradouro), '') END,
                CASE WHEN pn THEN '' ELSE coalesce(numero, '') END, CASE WHEN pn THEN '' ELSE cep END, coalesce(fone1, ''), coalesce(fone2, ''),
                fone_contador::INT, coalesce(email, ''), coalesce(email_tipo, ''), email_contador::INT, coalesce(setor, ''),
                CASE WHEN pn OR nivel > 3 THEN '' ELSE lat::DECIMAL(9, 5)::VARCHAR END, CASE WHEN pn OR nivel > 3 THEN '' ELSE lon::DECIMAL(9, 5)::VARCHAR END,
                nivel, score, coalesce(site_url, ''), coalesce(sx.extra, '')), chr(10) ORDER BY linha) AS t
            FROM ld LEFT JOIN sx USING (linha) GROUP BY b ORDER BY b""")  # fmt: skip
        pasta = self.saida / "privado" / uf
        arq, inicio = Arquivo(pasta), []
        while lote := cur.fetchmany(2000):
            for b, texto in lote:
                nonce = os.urandom(12)
                inicio.append(arq.gravar(nonce + aes.encrypt(nonce, zlib.compress(texto.encode(), 6), f"{self.versao}/{uf}/{b}".encode())))
        total = arq.fechar()
        inicio.append(total)
        nonce = os.urandom(12)
        corpo = zlib.compress(np.array(inicio, "<u4").tobytes(), 9)
        (pasta / "indice.bin").write_bytes(nonce + aes.encrypt(nonce, corpo, f"{self.versao}/{uf}/indice".encode()))
        return total

    def _municipios(self, uf: str, muns: list[int], caixa: dict, onde: dict[int, list]) -> dict:
        con = self.con
        f7 = ", ".join(f"sum(f{k}) AS f{k}" for k in range(7))
        setores = {m: g for m, g in con.execute("SELECT * FROM st ORDER BY mun, si").df().groupby("mun")}
        bairros = {m: g for m, g in con.execute("SELECT bl.*, coalesce(bn.nome, bl.bairro) AS nome FROM bl LEFT JOIN bn USING (mun, bairro) ORDER BY mun, bi").df().groupby("mun")}
        bi_setor = dict(con.execute("SELECT st.setor, bl.bi FROM st JOIN bl USING (mun, bairro)").fetchall())
        cont = con.execute("""
            SELECT mun, papel, c, bi, count(*) FILTER (tipo <> 'mei') AS v, count(*) FILTER (tipo = 'mei') AS m
            FROM todos2 JOIN cat USING (cnae) LEFT JOIN bl USING (mun, bairro) GROUP BY ALL ORDER BY mun, papel, c, bi""").df()
        por_mun = {m: g for m, g in cont.groupby("mun")}
        tot = con.execute("SELECT mun, count(*) FILTER (tipo <> 'mei') AS v, count(*) FILTER (tipo = 'mei') AS mei FROM todos2 GROUP BY mun").df().set_index("mun")
        renda = con.execute(f"SELECT mun, sum(pop) AS pop, sum(dom) AS dom, sum(renda_pc * pop) / nullif(sum(pop), 0) AS r, {f7} FROM st GROUP BY mun").df().set_index("mun")
        ncat = len(self.categorias)
        u = {"uf": uf, "ib": muns, "nome": [self.municipios[m]["nome"] for m in muns], "slug": [self.municipios[m]["slug"] for m in muns],
             "lat": [self.municipios[m]["lat"] for m in muns], "lon": [self.municipios[m]["lon"] for m in muns], "cx": [caixa[m] for m in muns],
             "pop": [int(renda["pop"].get(m, 0)) for m in muns], "r": [int(renda.r.get(m, 0) or 0) for m in muns],
             "f": [[int(round(renda[f"f{k}"].get(m, 0))) for m in muns] for k in range(7)],
             "v": [int(tot.v.get(m, 0)) for m in muns], "mei": [int(tot.mei.get(m, 0)) for m in muns], "g": [],
             "comp": [[0] * len(muns) for _ in range(ncat)], "conc": [[0] * len(muns) for _ in range(ncat)], "cmei": [[0] * len(muns) for _ in range(ncat)]}  # fmt: skip
        grupo, grupos, peso = {}, [], 0
        vazio = {"c": [], "b": [], "p": [], "r": [], "f": [[] for _ in range(7)], "y": [], "x": []}
        for i, m in enumerate(muns):
            y0, x0, y1, x1 = caixa[m]
            d = {"ib": m, "s": dict(vazio), "b": {"n": [], "v": [], "y": [], "x": []}, "comp": {}, "conc": {}, "cmei": {}}
            if m in onde:  # as divisões de um município são vizinhas no arquivo: basta o começo e os tamanhos
                t = sorted(onde[m])
                d["l"] = {"l": t[0][0], "o": t[0][4], "d": [x[1] for x in t], "n": [x[2] for x in t], "z": [x[3] for x in t]}
            if m in setores:
                g = setores[m]
                esc = lambda v, a, b: [65535 if x != x else int(round((x - a) / (b - a) * 65534)) for x in v]  # noqa: E731
                d["s"] = {"c": [int(c[7:]) for c in g.setor], "b": [int(bi_setor.get(c, 65535)) for c in g.setor], "p": g["pop"].round().astype(int).tolist(),
                          "r": [0 if x != x else int(x) for x in g.renda_pc], "f": [g[f"f{k}"].round(1).tolist() for k in range(7)],
                          "y": esc(g.lat, y0, y1), "x": esc(g.lon, x0, x1)}  # fmt: skip
            if m in bairros:
                g = bairros[m]
                r5 = lambda v: [None if x != x else round(x, 5) for x in v]  # noqa: E731
                d["b"] = {"n": [nome_bairro(k) if k else "Bairro não informado" for k in g.nome], "v": g.v.astype(int).tolist(), "y": r5(g.lat), "x": r5(g.lon)}
            for (papel, c), g in por_mun[m].groupby(["papel", "c"]) if m in por_mun else []:
                v, e = g.v.to_numpy(), g.m.to_numpy()
                u[papel][c][i] = int(v.sum())
                if v.any():
                    d[papel][str(c)] = _esparso(g.bi.to_numpy()[v > 0], v[v > 0])
                if papel == "conc":
                    u["cmei"][c][i] = int(e.sum())
                    if e.any():
                        d["cmei"][str(c)] = _esparso(g.bi.to_numpy()[e > 0], e[e > 0])
            tam = len(gzip.compress(json.dumps(d, separators=(",", ":")).encode(), 1))
            if grupo and peso + tam > GRUPO_MAX:
                grupos.append(grupo)
                grupo, peso = {}, 0
            grupo[str(m)] = d
            peso += tam
            u["g"].append(len(grupos))
        grupos.append(grupo)
        (self.saida / "m").mkdir(parents=True, exist_ok=True)
        for velho in (self.saida / "m").glob(f"{uf}-*.json"):
            velho.unlink()
        for i, g in enumerate(grupos):
            _json(self.saida / "m" / f"{uf}-{i}.json", g)
        _json(self.saida / "uf" / f"{uf}.json", u)
        soma = lambda k: [sum(x) for x in u[k]]  # noqa: E731
        return {"v": sum(u["v"]), "mei": sum(u["mei"]), "pop": sum(u["pop"]), "f": soma("f"), "comp": soma("comp"), "conc": soma("conc"), "cmei": soma("cmei"),
                "r": int(sum(a * b for a, b in zip(u["r"], u["pop"])) / max(1, sum(u["pop"])))}  # fmt: skip

    def _pontos(self, uf: str) -> None:
        """CSV para o tippecanoe. Só pessoa jurídica com endereço achado na rua; pessoa natural nunca vira ponto."""
        p = self.pontos / f"pontos-{uf}.csv"
        p.parent.mkdir(parents=True, exist_ok=True)
        self.con.execute(f"""COPY (SELECT lat, lon, linha AS l, {int(fontes.UFS[uf])} AS u, s, bi AS b,
              CASE porte WHEN '01' THEN 1 WHEN '03' THEN 2 WHEN '05' THEN 3 ELSE 0 END AS p,
              (coalesce(fone1, fone2) IS NOT NULL)::INT + (email IS NOT NULL)::INT * 2 + site::INT * 4 + nota_faixa * 8 AS f,
              year(dt) AS a, nivel AS n, score AS q
            FROM ld WHERE NOT pn AND nivel <= 3) TO '{p}' (HEADER, DELIMITER ',')""")  # fmt: skip

    def br(self, ufs: dict[str, dict], extra: dict) -> dict:
        d = {"versao": self.versao, "bloco": BLOCO, "bloco_etiquetas": BLOCO_ETIQUETAS, "linhas_por_bloco": LINHAS_POR_BLOCO, "bytes_por_linha": BYTES_POR_LINHA, "ufs": {k: v["uf"] | {"n": v["linhas"]} for k, v in ufs.items()}, **extra}
        _json(self.saida / "br.json", d)
        self._listas(ufs)
        return d

    def admin(self, ufs: dict[str, dict], historico: list[dict], carga: dict) -> None:
        """Uma linha por mês em `historico`; repetir a carga do mês troca a linha dele."""
        soma = [sum(x) for x in zip(*(v for u in ufs.values() for v in u["admin"].values()))]
        mei = sum(u["uf"]["mei"] for u in ufs.values())
        agora = {"mes": self.versao, "gerado_em": int(time.time()), "mei": mei, "bytes_privado": sum(u["bytes_privado"] for u in ufs.values()),
                 **carga, **dict(zip(CONTADORES, soma))}  # fmt: skip
        historico[:] = sorted([h for h in historico if h["mes"] != self.versao] + [agora], key=lambda h: h["mes"])
        _json(self.saida / "privado" / "admin.json", {
            "versao": self.versao, "contadores": list(CONTADORES), "historico": historico,
            "ufs": {k: {"mei": u["uf"]["mei"], "segundos": u["segundos"], "div": u["admin"]} for k, u in ufs.items()},
            "subtipos": {k: u["subtipo"] for k, u in ufs.items() if "subtipo" in u},
        })  # fmt: skip

    def _listas(self, ufs: dict[str, dict]) -> None:
        """Nomes que o site precisa em qualquer tela: municípios, atividades e categorias de produto."""
        cid = {"uf": [], "ib": [], "nome": [], "v": []}
        for uf in ufs:
            u = json.loads((self.saida / "uf" / f"{uf}.json").read_text())
            cid["uf"].append([uf, len(u["ib"])])
            for k in ("ib", "nome", "v"):
                cid[k] += u[k]
        _json(self.saida / "cidades.json", cid)
        cnae = json.loads((self.ref / "cnae.json").read_text())
        _json(self.saida / "cnae.json", {"divisoes": cnae["divisoes"], "subs": [[s, cnae["subclasses"][s]] for s in self.subs]})
        _json(self.saida / "subtipos.json", subtipo.padrao().publico())
        _json(self.saida / "categorias.json", [{k: c[k] for k in ("id", "nome", "grupo", "palavras", "compradores", "concorrentes")} for c in self.categorias])


# Da avaliação só ficam a nota, o número de avaliações, a fonte e a data. Texto de review, nome de quem avaliou e
# qualquer outro campo de avaliação saem do registro vendido.
_CHAVES_AVALIACAO = {"nota", "avaliacoes", "nota_ra", "nota_fonte", "nota_data", "nota_em"}
_TEXTO_DE_AVALIACAO = re.compile(r"review|avalia|coment|depoiment|autor|usuario|reviewer|opini", re.I)


def limpar_avaliacoes(extra: dict) -> dict:
    """Tira do `extra` texto de review, nome de quem avaliou e campos de avaliação fora da lista permitida."""
    if not isinstance(extra, dict):
        return extra
    saida = {}
    for k, v in extra.items():
        if _TEXTO_DE_AVALIACAO.search(str(k)) and k not in _CHAVES_AVALIACAO:
            continue
        if isinstance(v, dict):
            v = limpar_avaliacoes(v)
        elif isinstance(v, list):
            v = [limpar_avaliacoes(i) if isinstance(i, dict) else i for i in v]
        saida[k] = v
    return saida


def verificar_publico(saida: Path) -> dict[str, int]:
    """Procura nos arquivos públicos em texto qualquer coisa parecida com CNPJ, CPF, e-mail ou telefone."""
    ruim = re.compile(rb"\d{2}\.\d{3}\.\d{3}/|(?<!\d)\d{14}(?!\d)|(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}|[\w.]+@[\w.]+")
    achados = {}
    for p in list(saida.glob("*.json")) + list(saida.glob("uf/*.json")) + list(saida.glob("m/*.json")) + list(saida.glob("s/*/*.json")):
        if n := len(ruim.findall(p.read_bytes())):
            achados[str(p.relative_to(saida))] = n
    for nome, n in urls_no_publico(saida).items():
        achados[f"{nome} (URL)"] = n
    return achados


_URL = re.compile(rb"https?://|www\.[a-z0-9-]+\.[a-z]", re.I)


def _zlib_seguidos(bruto: bytes) -> bytes:
    """Descomprime uma sequência de blocos zlib (formato dos arquivos de linhas públicas)."""
    saida, pos = [], 0
    while pos < len(bruto):
        d = zlib.decompressobj()
        saida.append(d.decompress(bruto[pos:]))
        usado = len(bruto) - pos - len(d.unused_data)
        if usado <= 0:
            break
        pos += usado
    return b"".join(saida)


def _pmtiles_abertos(bruto: bytes) -> list[bytes]:
    """Diretórios e tiles de um PMTiles v3, descomprimidos quando estão em gzip."""
    import struct

    if len(bruto) < 127 or bruto[:7] != b"PMTiles":
        return []
    saida = []
    for off_pos, len_pos, comp_pos in ((8, 16, 97), (24, 32, 97), (40, 48, 98), (56, 64, 98)):
        off, tam = struct.unpack_from("<Q", bruto, off_pos)[0], struct.unpack_from("<Q", bruto, len_pos)[0]
        parte = bruto[off : off + tam]
        if bruto[comp_pos] == 2:
            try:
                parte = gzip.decompress(parte)
            except (OSError, EOFError, zlib.error):
                continue
        saida.append(parte)
    return saida


def urls_no_publico(saida: Path) -> dict[str, int]:
    """URL de site, cardápio ou rede social nunca pode estar num arquivo público: só nos registros cifrados (privado/).

    Olha todo arquivo fora de `privado/`, descomprimindo zlib, gzip e os tiles do mapa (pmtiles).
    """
    achados: dict[str, int] = {}
    for p in sorted(saida.rglob("*")):
        if not p.is_file() or "privado" in p.relative_to(saida).parts:
            continue
        bruto = p.read_bytes()
        versoes = [bruto]
        if bruto[:2] == b"\x1f\x8b":
            try:
                versoes.append(gzip.decompress(bruto))
            except (OSError, EOFError, zlib.error):
                pass
        elif p.suffix == ".bin" and p.parent.parent.name == "l":
            try:
                versoes.append(_zlib_seguidos(bruto))
            except zlib.error:
                pass
        if p.suffix == ".pmtiles":
            versoes += _pmtiles_abertos(bruto)
        n = sum(len(_URL.findall(v)) for v in versoes)
        if n:
            achados[str(p.relative_to(saida))] = n
    return achados
