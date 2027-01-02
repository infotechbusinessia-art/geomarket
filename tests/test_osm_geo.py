"""Testes do geocodificador offline próprio (CNEFE + OSM + IBGE)."""

from pathlib import Path
import duckdb
import pandas as pd
import pytest

from geomarket.enriquecimento import cnefe, osm_geo


def _criar_parquets_osm(tmp_path: Path) -> tuple[Path, Path]:
    end = pd.DataFrame([
        {"osm_id": 1, "osm_tipo": "node", "logradouro_norm": "BRASIL", "numero": 100, "cep": "69900001", "municipio_norm": "RIO BRANCO", "bairro_norm": "CENTRO", "lat": -9.9740, "lon": -67.8100},
        {"osm_id": 2, "osm_tipo": "node", "logradouro_norm": "BRASIL", "numero": 300, "cep": "69900001", "municipio_norm": "RIO BRANCO", "bairro_norm": "CENTRO", "lat": -9.9760, "lon": -67.8120},
        {"osm_id": 3, "osm_tipo": "node", "logradouro_norm": "EPAMINONDAS JACOME", "numero": 50, "cep": "69900002", "municipio_norm": "RIO BRANCO", "bairro_norm": "CENTRO", "lat": -9.9710, "lon": -67.8080},
    ])
    ruas = pd.DataFrame([
        {"osm_id": 10, "logradouro_norm": "GETULIO VARGAS", "cep": "", "municipio_norm": "RIO BRANCO", "lat": -9.9750, "lon": -67.8110, "abertura": 0.004},
    ])
    p_end = tmp_path / "osm_end.parquet"
    p_ruas = tmp_path / "osm_ruas.parquet"
    end.to_parquet(p_end, index=False)
    ruas.to_parquet(p_ruas, index=False)
    return p_end, p_ruas


def test_normalizacao_basica():
    assert osm_geo.normalizar_logradouro("Av. Brasil, s/n") == "BRASIL S N"
    assert osm_geo.normalizar_logradouro("Rua Epaminondas Jácome") == "EPAMINONDAS JACOME"
    assert osm_geo.normalizar_numero("123-A") == 123
    assert osm_geo.normalizar_numero("SN") is None
    assert osm_geo.normalizar_cep("69900-001") == "69900001"
    assert osm_geo.normalizar_cep("123") == ""


def test_cascata_osm_endereco_interpolacao_rua_e_cep(tmp_path: Path):
    p_end, p_ruas = _criar_parquets_osm(tmp_path)
    empresas = pd.DataFrame([
        # 1) Exato no OSM addr:housenumber -> nível 1
        {"cnpj": "11111111000101", "pn": False, "porte": "ME", "logradouro": "Av. Brasil", "numero": "100", "cep": "69900001", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 5},
        # 2) Interpolação entre nº 100 e nº 300 na Av. Brasil -> nível 2
        {"cnpj": "22222222000102", "pn": False, "porte": "ME", "logradouro": "Avenida Brasil", "numero": "200", "cep": "69900001", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 5},
        # 3) Centroide de rua OSM (sem número) -> nível 2
        {"cnpj": "33333333000103", "pn": False, "porte": "EPP", "logradouro": "Av Getulio Vargas", "numero": "SN", "cep": "69900999", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 5},
        # 4) Só CEP encontrado no OSM -> nível 3
        {"cnpj": "44444444000104", "pn": False, "porte": "ME", "logradouro": "Rua Inexistente", "numero": "10", "cep": "69900002", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 5},
    ])
    con = cnefe.conectar("1GB")
    out = osm_geo.geocodificar_cascata(con, empresas, osm_enderecos_parquet=p_end, osm_ruas_parquet=p_ruas)
    by_cnpj = out.set_index("cnpj")

    assert by_cnpj.loc["11111111000101", "nivel"] == 1
    assert by_cnpj.loc["11111111000101", "fonte"] == "osm_endereco"
    assert not by_cnpj.loc["11111111000101", "candidato_nominatim"]

    assert by_cnpj.loc["22222222000102", "nivel"] == 2
    assert by_cnpj.loc["22222222000102", "fonte"] == "osm_interpolacao"
    assert not by_cnpj.loc["22222222000102", "candidato_nominatim"]

    assert by_cnpj.loc["33333333000103", "nivel"] == 2
    assert by_cnpj.loc["33333333000103", "fonte"] == "osm_rua"

    assert by_cnpj.loc["44444444000104", "nivel"] == 3
    assert by_cnpj.loc["44444444000104", "fonte"] == "osm_cep"
    assert bool(by_cnpj.loc["44444444000104", "candidato_nominatim"]) is True


def test_regra_2135_teto_bairro_e_exclusao_mei(tmp_path: Path):
    p_end, p_ruas = _criar_parquets_osm(tmp_path)
    empresas = pd.DataFrame([
        # Natureza 2135 (pn=True) com endereço exato no OSM: NUNCA pode sair nível 1, 2 ou 3
        {"cnpj": "55555555000105", "pn": True, "porte": "ME", "logradouro": "Av. Brasil", "numero": "100", "cep": "69900001", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 4},
        # Natureza 2135 via coluna natureza="2135" com nivel base 1 (deve ser forçado a >= 4)
        {"cnpj": "66666666000106", "pn": False, "natureza": "2135", "porte": "ME", "logradouro": "Av. Brasil", "numero": "100", "cep": "69900001", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 1},
        # MEI: deve ser excluído da saída vendável
        {"cnpj": "77777777000107", "pn": False, "porte": "MEI", "mei": True, "logradouro": "Av. Brasil", "numero": "100", "cep": "69900001", "bairro": "CENTRO", "lat": -9.97, "lon": -67.81, "nivel": 5},
    ])
    con = cnefe.conectar("1GB")
    out = osm_geo.geocodificar_cascata(con, empresas, osm_enderecos_parquet=p_end, osm_ruas_parquet=p_ruas)

    assert "77777777000107" not in set(out["cnpj"])
    assert len(out) == 2
    assert (out["nivel"] >= 4).all()
    assert not out["candidato_nominatim"].any()


def test_creditos_e_urls_geofabrik():
    assert "IBGE" in osm_geo.CREDITOS_GEO
    assert "OpenStreetMap" in osm_geo.CREDITOS_GEO
    assert "ODbL" in osm_geo.CREDITOS_GEO
    assert osm_geo.url_geofabrik_uf("AC").endswith("/norte-latest.osm.pbf")
    assert osm_geo.url_geofabrik_uf("SP").endswith("/sudeste-latest.osm.pbf")
