"""Testes das frentes de enriquecimento (sem rede)."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from geomarket.enriquecimento import b_sites, c_ia, d_reputacao, esquema, orquestra


def test_mesclar_preserva_e_une_extra(tmp_path: Path):
    a = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11222333000181", "site": "https://a.com", "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": json.dumps({"horario": "9-18"})}]
        )
    )
    b = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11.222.333/0001-81", "site": None, "sancao": True, "divida": False, "nota_faixa": 5, "redes": True, "cardapio": False, "extra": json.dumps({"instagram": "https://instagram.com/x"})}]
        )
    )
    m = esquema.mesclar_linhas(a, b)
    assert len(m) == 1
    row = m.iloc[0]
    assert row["site"] == "https://a.com"
    assert bool(row["sancao"]) and bool(row["redes"])
    assert int(row["nota_faixa"]) == 5
    extra = json.loads(row["extra"])
    assert extra["horario"] == "9-18" and "instagram" in extra


def test_dominio_email_ignora_gratuito():
    assert b_sites.dominio_do_email("a@gmail.com") is None
    assert b_sites.dominio_do_email("vendas@padaria.com.br") == "padaria.com.br"


def test_schema_org_cardapio_e_redes():
    html = """
    <script type="application/ld+json">
    {"@type":"Restaurant","servesCuisine":"Italiana","hasMenu":"https://x.com/menu","sameAs":["https://instagram.com/loja"],"openingHours":"Mo-Fr 11:00-22:00"}
    </script>
    """
    d = b_sites.ler_schema(html)
    assert d["cozinha"] == "Italiana"
    assert "cardapio" in d and "instagram" in d and "horario" in d


def test_ia_heuristica_sem_chave(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    assert c_ia.provedor() is None
    d = c_ia.extrair_do_html("<html>Restaurante de comida italiana com cardápio digital</html>")
    assert "cozinha" in d or "cardapio" in d


def test_nota_faixa():
    assert d_reputacao.nota_faixa(None) == 0
    assert d_reputacao.nota_faixa(5) == 7
    assert d_reputacao.nota_faixa(2.5) == 4


def test_prioridade_e_mesclar_arquivo(tmp_path: Path):
    assert orquestra.prioridade(10, 30) > orquestra.prioridade(10, 0)
    p = tmp_path / "atual.parquet"
    df = esquema.normalizar(
        pd.DataFrame([{"cnpj": "00000000000191", "site": "https://z.com", "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None}])
    )
    out = orquestra.mesclar(p, df)
    assert p.exists() and len(out) == 1
