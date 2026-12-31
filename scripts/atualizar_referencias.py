#!/usr/bin/env python3
"""Baixa e compacta as referências públicas usadas pelo portal (rodar só quando mudarem).

Saídas versionadas em data/ref/:
  municipios_sp.json   código da Receita (TOM/SIAFI) -> código IBGE, nome e slug
  malha_sp.json        contorno dos 645 municípios, já projetado para SVG
  cnae.json            descrição oficial de divisões e subclasses CNAE

Fontes: API de malhas e de CNAE do IBGE; correspondência SIAFI/IBGE do projeto
kelvins/Municipios-Brasileiros. O código de município dos arquivos da Receita é o
TOM/SIAFI, não o do IBGE (ex.: São Paulo é 7107 na Receita e 3550308 no IBGE).
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import math
import re
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "ref"

URL_MALHA = (
    "https://servicodados.ibge.gov.br/api/v3/malhas/estados/35"
    "?formato=application/vnd.geo%2Bjson&qualidade=minima&intrarregiao=municipio"
)
URL_MUNICIPIOS = (
    "https://raw.githubusercontent.com/kelvins/Municipios-Brasileiros/main/csv/municipios.csv"
)
URL_CNAE_SUB = "https://servicodados.ibge.gov.br/api/v2/cnae/subclasses"
URL_CNAE_DIV = "https://servicodados.ibge.gov.br/api/v2/cnae/divisoes"

LARGURA = 1000


def baixar(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url), timeout=60) as r:
        corpo = r.read()
        return gzip.decompress(corpo) if r.headers.get("Content-Encoding") == "gzip" else corpo


def slug(nome: str) -> str:
    base = unicodedata.normalize("NFKD", nome).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", base).strip("-")


def frase(descricao: str) -> str:
    texto = re.sub(r"\s+", " ", descricao).strip().lower()
    return texto[:1].upper() + texto[1:]


def projetar_malha(geo: dict) -> dict:
    lat0 = math.radians(-22.5)
    aneis: dict[str, list[list[tuple[float, float]]]] = {}
    for f in geo["features"]:
        cod = str(f["properties"]["codarea"])
        g = f["geometry"]
        poligonos = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for pol in poligonos:
            aneis.setdefault(cod, []).append([(x * math.cos(lat0), -y) for x, y in pol[0]])

    xs = [x for ans in aneis.values() for an in ans for x, _ in an]
    ys = [y for ans in aneis.values() for an in ans for _, y in an]
    escala = LARGURA / (max(xs) - min(xs))
    altura = math.ceil((max(ys) - min(ys)) * escala)

    municipios = {}
    for cod, ans in aneis.items():
        partes, maior, area_maior = [], None, -1.0
        for an in ans:
            pts = [(round((x - min(xs)) * escala), round((y - min(ys)) * escala)) for x, y in an]
            limpos = [p for i, p in enumerate(pts) if i == 0 or p != pts[i - 1]]
            if len(limpos) > 1 and limpos[0] == limpos[-1]:
                limpos.pop()
            if len(limpos) < 3:
                continue
            d = f"M{limpos[0][0]} {limpos[0][1]}l"
            d += " ".join(
                f"{b[0] - a[0]} {b[1] - a[1]}" for a, b in zip(limpos, limpos[1:])
            )
            partes.append(d + "z")
            area = abs(
                sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(limpos, limpos[1:] + limpos[:1]))
            )
            if area > area_maior:
                area_maior, maior = area, limpos
        if not maior:
            raise SystemExit(f"Município {cod} sumiu na simplificação")
        municipios[cod] = {
            "d": "".join(partes),
            "x": round(sum(p[0] for p in maior) / len(maior)),
            "y": round(sum(p[1] for p in maior) / len(maior)),
        }
    return {"largura": LARGURA, "altura": altura, "municipios": municipios}


def salvar(nome: str, dados: object) -> None:
    alvo = OUT / nome
    alvo.write_text(
        json.dumps(dados, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"{alvo.relative_to(ROOT)}: {alvo.stat().st_size} bytes")


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)

    linhas = csv.DictReader(io.StringIO(baixar(URL_MUNICIPIOS).decode("utf-8-sig")))
    municipios = {
        str(int(m["siafi_id"])): {
            "ibge": m["codigo_ibge"],
            "nome": m["nome"],
            "slug": slug(m["nome"]),
        }
        for m in linhas
        if m["codigo_uf"] == "35"
    }
    malha = projetar_malha(json.loads(baixar(URL_MALHA)))

    sem_malha = [m["nome"] for m in municipios.values() if m["ibge"] not in malha["municipios"]]
    if len(municipios) != 645 or sem_malha:
        raise SystemExit(f"Referência incompleta: {len(municipios)} municípios, sem malha: {sem_malha}")
    if len({m["slug"] for m in municipios.values()}) != 645:
        raise SystemExit("Slugs de município repetidos")

    cnae = {
        "divisoes": {d["id"]: frase(d["descricao"]) for d in json.loads(baixar(URL_CNAE_DIV))},
        "subclasses": {s["id"]: frase(s["descricao"]) for s in json.loads(baixar(URL_CNAE_SUB))},
    }
    salvar("municipios_sp.json", municipios)
    salvar("malha_sp.json", malha)
    salvar("cnae.json", cnae)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
