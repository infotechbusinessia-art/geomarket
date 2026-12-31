"""Azulejos do mapa em PMTiles: setores e municípios (áreas) e empresas (pontos), por UF e juntos para o Brasil."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import duckdb

from . import fontes
from .pacotes import fatiar

TIPPECANOE = os.environ.get("TIPPECANOE", shutil.which("tippecanoe") or "/tmp/build/tippecanoe/tippecanoe")
JUNTAR = str(Path(TIPPECANOE).with_name("tile-join"))


def _rodar(*args: object) -> None:
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"{args[0]}: {r.stderr[-800:]}")


def malha(ibge: Path, indicadores: Path, saida: Path, ufs: list[str], memoria: str = "8GB") -> None:
    """GeoJSON por UF: setor com posição na lista do município, população, renda e famílias por classe; e município."""
    saida.mkdir(parents=True, exist_ok=True)
    faltam = [u for u in ufs if not (saida / f"setores-{u}.geojsonl").exists() or not (saida / f"municipios-{u}.geojsonl").exists()]
    if not faltam:
        return
    con = duckdb.connect()
    con.execute(f"INSTALL spatial; LOAD spatial; SET memory_limit='{memoria}'; SET preserve_insertion_order=false; SET temp_directory='{saida / 'tmp'}'")
    gpkg = ibge / "censo" / "BR_setores_CD2022.gpkg"
    # As classes vão num texto só: menos atributos por polígono.
    classes = " || ',' || ".join(f"round(f{k})::INT::VARCHAR" for k in range(7))
    for uf in faltam:
        con.execute(f"""
            CREATE OR REPLACE TEMP TABLE g AS SELECT CD_SETOR AS setor, geom FROM ST_Read('{gpkg}', open_options=['LIST_ALL_TABLES=NO'],
              layer='{camada(gpkg)}') WHERE CD_UF = '{fontes.UFS[uf]}';
            CREATE OR REPLACE TEMP TABLE s AS SELECT *, row_number() OVER (PARTITION BY mun ORDER BY setor) - 1 AS si
              FROM read_parquet('{indicadores}/setores.parquet') WHERE uf = '{uf}';
            COPY (SELECT '{{"type":"Feature","properties":{{"m":' || mun || ',"i":' || si || ',"p":' || round(pop)::INT || ',"r":' || coalesce(renda_pc, 0)::INT
                || ',"c":"' || {classes} || '"}},"geometry":' || ST_AsGeoJSON(geom) || '}}' FROM s JOIN g USING (setor) WHERE NOT ST_IsEmpty(geom))
              TO '{saida}/setores-{uf}.geojsonl' (FORMAT csv, HEADER false, QUOTE '', ESCAPE '', DELIMITER '\x01');
            COPY (SELECT '{{"type":"Feature","properties":{{"m":' || mun || ',"p":' || round(sum(pop))::INT || ',"r":' ||
                coalesce(sum(renda_pc * pop) / nullif(sum(pop), 0), 0)::INT || '}},"geometry":' ||
                ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Union_Agg(ST_Buffer(geom, 0.00001)), 0.0005)) || '}}'
                FROM s JOIN g USING (setor) GROUP BY mun)
              TO '{saida}/municipios-{uf}.geojsonl' (FORMAT csv, HEADER false, QUOTE '', ESCAPE '', DELIMITER '\x01');""")  # fmt: skip


def camada(gpkg: Path) -> str:
    con = duckdb.connect()
    con.execute("LOAD spatial")
    return con.execute(f"SELECT layers[1].name FROM ST_Read_Meta('{gpkg}')").fetchone()[0]


def areas_uf(uf: str, pasta: Path) -> Path:
    alvo = pasta / f"areas-{uf}.pmtiles"
    if not alvo.exists():
        s, m = pasta / f"tmp-s-{uf}.pmtiles", pasta / f"tmp-m-{uf}.pmtiles"
        comum = ["-q", "-f", "-P", "--no-feature-limit", "--no-tile-size-limit", "--no-tiny-polygon-reduction", "-ab", "-t", pasta]
        _rodar(TIPPECANOE, "-o", s, "-l", "setores", "-Z11", "-z12", "--simplification=6", *comum, pasta / f"setores-{uf}.geojsonl")
        _rodar(TIPPECANOE, "-o", m, "-l", "municipios", "-Z3", "-z10", "--simplification=4", *comum, pasta / f"municipios-{uf}.geojsonl")
        _rodar(JUNTAR, "-q", "-f", "-pk", "-o", alvo, s, m)
        s.unlink()
        m.unlink()
    return alvo


def pontos_uf(uf: str, pasta: Path) -> Path:
    alvo = pasta / f"pontos-{uf}.pmtiles"
    csv = pasta / f"pontos-{uf}.csv"
    if not alvo.exists() or alvo.stat().st_mtime < csv.stat().st_mtime:
        _rodar(TIPPECANOE, "-o", alvo, "-l", "e", "-Z15", "-z15", "-r1", "-q", "-f", "-P", "--no-feature-limit", "--no-tile-size-limit",
               "--use-attribute-for-id=l", "-t", pasta, csv)  # fmt: skip
    return alvo


def juntar(prefixo: str, pasta: Path, destino: Path) -> int:
    """Um arquivo só para o Brasil, já em blocos. Os arquivos por UF continuam em `pasta`."""
    br = pasta / f"{prefixo}-BR.pmtiles"
    partes = sorted(p for p in pasta.glob(f"{prefixo}-*.pmtiles") if p != br)
    if not br.exists() or any(p.stat().st_mtime > br.stat().st_mtime for p in partes):
        _rodar(JUNTAR, "-q", "-f", "-pk", "-o", br, *partes)
    return fatiar(br, destino / prefixo)
