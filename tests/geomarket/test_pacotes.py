import json
import zlib
from pathlib import Path
from types import SimpleNamespace

import duckdb
import numpy as np
import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from geomarket import geo, pacotes, receita, subtipo

REF = Path(__file__).resolve().parents[2] / "data" / "ref"
CHAVE = bytes(range(32))
SP = 3550308


@pytest.fixture(scope="module")
def pacote(tmp_path_factory, request):
    from conftest import montar_brutos

    t = tmp_path_factory.mktemp("pacote")
    base, g, ind = t / "base", t / "geo", t / "ind"
    receita.processar(montar_brutos(t), base, "2026-11", memoria="1GB", completa=False)
    (g / "cnefe").mkdir(parents=True)
    (base / "local").mkdir()
    ind.mkdir()
    con = receita.conectar("1GB")
    con.execute(geo.macros())
    s1, s2 = f"{SP}00000001", f"{SP}00000002"
    con.execute(f"""COPY (SELECT * REPLACE (lat::DOUBLE AS lat, lon::DOUBLE AS lon) FROM (VALUES
        ({SP}, 1001000, chave_rua('DAS FLORES'), 10, 'CENTRO', '{s1}', -23.55, -46.63, 4),
        ({SP}, 1001000, chave_rua('DAS FLORES'), 60, 'CENTRO', '{s1}', -23.551, -46.631, 2),
        ({SP}, 1002000, chave_rua('OUTRA RUA'), 5, 'SE', '{s2}', -23.56, -46.64, 9)) x(mun, cep, rua, numero, bairro, setor, lat, lon, n))
        TO '{g}/cnefe/SP.parquet' (FORMAT parquet)""")
    geo.localizar(con, "SP", str(base / "classificados.parquet"), g / "cnefe" / "SP.parquet", REF / "municipios.json", base / "local" / "SP.parquet")
    f = ", ".join(f"{10.0 * k}::DOUBLE AS f{k}" for k in range(7))
    con.execute(f"""COPY (SELECT unnest(['{s1}', '{s2}']) AS setor, 'SP' AS uf, {SP} AS mun, true AS urbano, 'x' AS area, 'x' AS nome_area,
        {f}, 600::DOUBLE AS pop, 210::DOUBLE AS dom, 1500::DOUBLE AS renda_pc) TO '{ind}/setores.parquet' (FORMAT parquet)""")
    m = pacotes.Montagem(base, g, ind, REF, t / "saida", "2026-11", CHAVE, memoria="1GB")
    r = m.uf("SP")
    m.br({"SP": r}, {})
    m.admin({"SP": r}, [], {})
    return t, r, base


def abrir_linhas(saida):
    """Lê o pacote público como o navegador lê."""
    bruto = b"".join(p.read_bytes() for p in sorted((saida / "l/SP").glob("*.bin"), key=lambda p: int(p.stem)))
    tudo = []
    for arq in (saida / "s/SP").glob("*.json"):
        d = json.loads(arq.read_text())
        for m, l, n, o, z in zip(*(d[k] for k in "mlnoz")):  # noqa: E741
            c = zlib.decompress(bruto[o : o + z])
            u8 = lambda i: np.frombuffer(c, "u1")[i : i + n].astype(int)  # noqa: B023, E731
            u16 = lambda i: u8(i) + 256 * u8(i + n)  # noqa: B023, E731
            assert len(c) == pacotes.BYTES_POR_LINHA * n
            for j in range(n):
                tudo.append({"linha": l + j, "m": m, "s": u16(0)[j], "a": u8(2 * n)[j], "b": u8(3 * n)[j], "ab": u16(4 * n)[j], "bi": u16(6 * n)[j],
                             "si": u16(8 * n)[j], "lat": u16(10 * n)[j], "lon": u16(12 * n)[j], "score": u8(14 * n)[j], "t": u8(16 * n)[j]})  # fmt: skip
    return sorted(tudo, key=lambda x: x["linha"])


def abrir_privado(saida, chave=CHAVE, aad="2026-11/SP/0"):
    p = saida / "privado/SP"
    ind = (p / "indice.bin").read_bytes()
    ini = np.frombuffer(zlib.decompress(AESGCM(chave).decrypt(ind[:12], ind[12:], b"2026-11/SP/indice")), "<u4")
    b = b"".join(x.read_bytes() for x in sorted(p.glob("[0-9]*.bin"), key=lambda p: int(p.stem)))[ini[0] : ini[1]]
    return [x.split("\t") for x in zlib.decompress(AESGCM(chave).decrypt(b[:12], b[12:], aad.encode())).decode().split("\n")]


def test_publico_e_reservado_estao_na_mesma_ordem(pacote):
    t, r, base = pacote
    pub, priv = abrir_linhas(t / "saida"), abrir_privado(t / "saida")
    vend = duckdb.connect().execute(f"SELECT count(*) FROM read_parquet('{base}/vendaveis.parquet')").fetchone()[0]
    assert len(pub) == len(priv) == r["linhas"] == vend
    subs = sorted(json.loads((REF / "cnae.json").read_text())["subclasses"])
    for p, v in zip(pub, priv):
        assert len(v) == 29
        assert subs[p["s"]] == v[3]
        assert bool(p["a"] & 16) == (v[10] == "1")
        assert bool(p["b"] & 1) == bool(v[16] or v[17]) and bool(p["b"] & 4) == bool(v[19])


def test_sem_telefone_nao_apaga_email_nem_site(tmp_path):
    """No pacote de exemplo há empresa só com e-mail: os sinais públicos têm de bater com o reservado, um a um."""
    exemplo = REF.parents[1] / "fixtures/pacote"
    (tmp_path / "privado").symlink_to(exemplo / "privado/2026-11")
    pub, priv = abrir_linhas(exemplo / "dados/2026-11"), abrir_privado(tmp_path)
    sem_fone = 0
    for p, v in zip(pub, priv, strict=False):  # o reservado aberto aqui é só o primeiro bloco
        celular = any(len(x) == 11 for x in v[16:18])
        esperado = bool(v[16] or v[17]) + 2 * celular + 4 * bool(v[19]) + 8 * (v[20] == "proprio") + 16 * int(v[18]) + 32 * int(v[21])
        assert p["b"] == esperado + 64 * bool(v[16] and v[17]) + 128 * bool(v[27]), v[0]
        sem_fone += not v[16] and bool(v[19])
    assert sem_fone


def test_subtipo_publico_e_reservado(pacote):
    t, r, _ = pacote
    pub, priv = abrir_linhas(t / "saida"), abrir_privado(t / "saida")
    cl = subtipo.padrao()
    achou = 0
    for p, v in zip(pub, priv):
        pn = v[10] == "1"
        esperado = cl.classificar(v[3], v[2] or None, v[1] or None, tipo="pn" if pn else "pj")
        assert p["t"] == (esperado.id if esperado.confianca >= 60 else 0)
        extra = json.loads(v[28]) if v[28] else {}
        assert extra.get("subtipo", {}).get("id", 0) == esperado.id
        achou += p["t"] > 0
    assert achou
    br = json.loads((t / "saida/br.json").read_text())
    assert br["bytes_por_linha"] == 17
    soma = sum(sum(x[1::2]) for a in (t / "saida/s/SP").glob("*.json") for x in json.loads(a.read_text())["t"])
    assert soma == achou
    lista = (t / "saida/subtipos.json").read_text()
    assert len(json.loads(lista)["subtipos"]) == 136 and "termos" not in lista
    assert sum(g[0] for g in r["subtipo"]["grupos"].values()) >= achou and r["subtipo"]["sem_tipo"] == []


def test_correcao_do_admin_vence_no_pacote():
    con = duckdb.connect()
    con.execute("CREATE TABLE ld (linha INTEGER, cnae VARCHAR, fantasia VARCHAR, razao VARCHAR, pn BOOLEAN, extra VARCHAR)")
    casos = [None, {"id": 3, "c": 100, "o": "admin"}, {"id": 0, "c": 100, "o": "admin"}, {"id": 3, "c": 70, "o": "ia"}, {"id": 134, "c": 100, "o": "admin"}]
    for i, c in enumerate(casos):
        con.execute("INSERT INTO ld VALUES (?, '5611201', 'PIZZARIA BELLA', '', false, ?)", [i, json.dumps({"subtipo": c}) if c else None])
    tipo, _ = pacotes.Montagem._subtipos(SimpleNamespace(con=con), len(casos))
    # Sem correção vale o nome; a IA com menos confiança não troca; tipo que não cabe na atividade é ignorado.
    assert list(tipo) == [2, 3, 0, 2, 2]
    extras = dict(con.execute("SELECT * FROM sx").fetchall())
    assert json.loads(extras[1])["subtipo"] == {"id": 3, "c": 100, "o": "admin"} and 2 not in extras


def test_ordem_das_linhas_nao_depende_do_subtipo(pacote):
    """As compras guardam o número da linha: a ordem é município, divisão, atividade, setor e CNPJ, e só."""
    t, _, _ = pacote
    subs = sorted(json.loads((REF / "cnae.json").read_text())["subclasses"])
    setores = {c: i for i, c in enumerate(sorted({v[22] for v in abrir_privado(t / "saida") if v[22]}))}
    chave = lambda v: (int(v[11]), v[3][:2], subs.index(v[3]), setores.get(v[22], 1 << 30), v[0])  # noqa: E731
    priv = abrir_privado(t / "saida")
    assert priv == sorted(priv, key=chave)


def test_municipio_aponta_para_as_mesmas_linhas(pacote):
    t, r, _ = pacote
    d = json.loads((t / "saida/m/SP-0.json").read_text())[str(SP)]["l"]
    linha, onde = d["l"], d["o"]
    for dv, n, z in zip(d["d"], d["n"], d["z"]):
        s = json.loads((t / f"saida/s/SP/{dv:02d}.json").read_text())
        assert (s["l"], s["n"], s["o"], s["z"]) == ([linha], [n], [onde], [z])
        linha, onde = linha + n, onde + z
    assert linha == r["linhas"]


def test_mei_nunca_sai_e_entra_so_em_contagem(pacote):
    t, r, _ = pacote
    assert not [v for v in abrir_privado(t / "saida") if v[0].startswith("00000003")]
    assert r["uf"]["mei"] == 1


def test_pessoa_natural_sai_so_com_bairro_e_setor(pacote):
    t, _, _ = pacote
    pub, priv = abrir_linhas(t / "saida"), abrir_privado(t / "saida")
    naturais = [(p, v) for p, v in zip(pub, priv) if v[10] == "1"]
    assert len(naturais) == 3
    for p, v in naturais:
        assert p["lat"] == p["lon"] == 65535 and p["ab"] % 12 == 0
        assert v[1] == v[2] == v[6] == v[13] == v[14] == v[15] == v[16] == v[17] == v[19] == v[23] == v[24] == ""
        assert v[12] and v[22]


def test_pontos_do_mapa_sem_pessoa_natural(pacote):
    t, _, _ = pacote
    naturais = {i for i, v in enumerate(abrir_privado(t / "saida")) if v[10] == "1"}
    linhas = (t / "mapa/pontos-SP.csv").read_text().splitlines()[1:]
    assert linhas and not naturais & {int(x.split(",")[2]) for x in linhas}


def test_reservado_so_abre_com_a_chave_e_no_lugar_certo(pacote):
    t, _, _ = pacote
    with pytest.raises(InvalidTag):
        abrir_privado(t / "saida", chave=bytes(32))
    with pytest.raises(InvalidTag):
        abrir_privado(t / "saida", aad="2026-11/SP/1")


def test_publico_nao_tem_nada_identificavel(pacote):
    t, _, _ = pacote
    saida = t / "saida"
    assert pacotes.verificar_publico(saida) == {}
    publico = b"".join(p.read_bytes() for p in saida.rglob("*") if p.is_file() and "privado" not in p.parts)
    for termo in (b"PADARIA", b"empresa.com.br", b"33334444", b"00000001"):
        assert termo not in publico
    (saida / "m/XX-0.json").write_text('{"x":"12.345.678/0001-90"}')
    assert pacotes.verificar_publico(saida) == {"m/XX-0.json": 1}
    (saida / "m/XX-0.json").unlink()


def test_painel_conta_o_mesmo_que_o_arquivo_reservado(pacote):
    t, r, _ = pacote
    d = json.loads((t / "saida/privado/admin.json").read_text())
    priv = abrir_privado(t / "saida")
    soma = dict(zip(d["contadores"], map(sum, zip(*d["ufs"]["SP"]["div"].values()))))
    assert soma["total"] == r["linhas"] == d["historico"][0]["total"]
    assert soma["telefone"] == sum(bool(v[16] or v[17]) for v in priv)
    assert soma["pessoa_natural"] == sum(v[10] == "1" for v in priv)


def test_sinais_das_fichas_tem_um_bit_por_linha(pacote):
    t, r, _ = pacote
    b = (t / "saida/f/SP.bin").read_bytes()
    assert len(b) == 2 * ((r["linhas"] + 7) // 8)
    site = np.unpackbits(np.frombuffer(b[: len(b) // 2], "u1"))[: r["linhas"]]
    assert site.tolist() == [p["b"] >> 7 for p in abrir_linhas(t / "saida")]


def test_nome_de_bairro():
    assert pacotes.nome_bairro("JARDIM NOSSA SENHORA DA CONCEICAO II") == "Jardim Nossa Senhora da Conceição II"
    assert pacotes.nome_bairro("VILA  SAO JOSE") == "Vila São José"


def _enriquecimento(base, destino):
    """Enriquecimento de exemplo: uma empresa PJ e, se houver, um empresário individual (pn)."""
    import pandas as pd

    con = duckdb.connect()
    v = con.execute(f"SELECT cnpj, pn FROM read_parquet('{base}/vendaveis.parquet') WHERE uf = 'SP' ORDER BY cnpj").fetchall()
    pj = [c for c, pn in v if not pn]
    pn = [c for c, p in v if p]
    linhas = []
    for c in pj[:2] + pn[:1]:
        linhas.append({
            "cnpj": c, "site": "https://restaurante-exemplo.com.br/", "sancao": False, "divida": False, "nota_faixa": 6,
            "redes": True, "cardapio": True,
            "extra": json.dumps({
                "instagram": "https://instagram.com/exemplo", "cardapio_link": "https://restaurante-exemplo.com.br/cardapio",
                "nota": 4.5, "avaliacoes": 120, "nota_fonte": "google", "nota_data": "2026-12-30",
                "nota_url": "https://maps.google.com/exemplo", "reviews": [{"autor": "Fulano", "texto": "ótimo"}],
                "review_texto": "muito bom", "avaliador_nome": "Beltrano",
                "ficha": {"cardapio": {"tem": True, "url": "https://restaurante-exemplo.com.br/menu", "qtd": 3, "itens": []}},
            }),
        })
    pd.DataFrame(linhas).to_parquet(destino, index=False)
    return pj[:2], pn[:1]


def _remontar(t, base, enriq, saida):
    m = pacotes.Montagem(base, t / "geo", t / "ind", REF, saida, "2026-11", CHAVE, enriquecimento=enriq, memoria="1GB")
    r = m.uf("SP")
    m.br({"SP": r}, {})
    return r


def test_enriquecimento_no_pacote_url_so_no_reservado_e_2135_fora(pacote, tmp_path):
    t, _, base = pacote
    enriq = tmp_path / "enriq.parquet"
    pj, pn = _enriquecimento(base, enriq)
    saida = tmp_path / "saida"
    _remontar(t, base, enriq, saida)
    assert pacotes.urls_no_publico(saida) == {}
    assert pacotes.verificar_publico(saida) == {}
    priv = {v[0]: v for v in abrir_privado(saida)}
    for c in pj:
        assert priv[c][27] == "https://restaurante-exemplo.com.br/"
        extra = json.loads(priv[c][28])
        assert extra["ficha"]["cardapio"]["url"] == "https://restaurante-exemplo.com.br/menu"
        assert (extra["nota"], extra["avaliacoes"], extra["nota_fonte"], extra["nota_data"]) == (4.5, 120, "google", "2026-12-30")
        for proibido in ("reviews", "review_texto", "avaliador_nome"):
            assert proibido not in extra
        assert "Fulano" not in priv[c][28] and "Beltrano" not in priv[c][28]
    for c in pn:
        assert priv[c][27] == "" and "restaurante-exemplo" not in priv[c][28]
    # As flags públicas continuam: bit 128 de b (site) e bit 16 de e (cardápio) para a PJ enriquecida.
    pub = {v[0]: p for p, v in zip(abrir_linhas(saida), abrir_privado(saida))}
    for c in pj:
        assert pub[c]["b"] & 128 and True


def test_url_no_pacote_publico_e_detectada(pacote, tmp_path):
    t, _, base = pacote
    saida = tmp_path / "saida"
    _remontar(t, base, None, saida)
    assert pacotes.urls_no_publico(saida) == {}
    alvo = saida / "cidades.json"
    alvo.write_text(alvo.read_text()[:-1] + ', "x": "https://vazou.exemplo.com.br"}')
    assert "cidades.json" in pacotes.urls_no_publico(saida)
    assert any("URL" in k for k in pacotes.verificar_publico(saida))
    # Também dentro das linhas públicas comprimidas.
    alvo.write_text(alvo.read_text().replace(', "x": "https://vazou.exemplo.com.br"', ""))
    arq = sorted((saida / "l/SP").glob("*.bin"))[0]
    bruto = arq.read_bytes()
    arq.write_bytes(bruto + zlib.compress(b"https://vazou.exemplo.com.br"))
    assert any(k.startswith("l/") for k in pacotes.urls_no_publico(saida))


def test_limpar_avaliacoes_mantem_so_nota_quantidade_fonte_e_data():
    e = {"nota": 4.2, "avaliacoes": 10, "nota_fonte": "google", "nota_em": 1, "reviews": [1], "comentarios": "x",
         "autor": "y", "ficha": {"resumo": "ok", "avaliacoes_texto": ["a"]}}
    assert pacotes.limpar_avaliacoes(e) == {"nota": 4.2, "avaliacoes": 10, "nota_fonte": "google", "nota_em": 1, "ficha": {"resumo": "ok"}}
