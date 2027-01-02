from pathlib import Path

from geomarket.enriquecimento import cc_cdx, coletor_piloto as cp, roteador_llm


def test_limite_rigido_um_shard_e_concorrencia_etapa1():
    assert cp.SHARDS_MAX == 1
    assert cp.CONCORRENCIA_ETAPA == 20
    yml = Path(".github/workflows/coletor-piloto.yml").read_text()
    assert "--shards 1" in yml and "matrix" not in yml
    assert "timeout-minutes: 12" in yml and "cancel-in-progress: false" in yml


def test_user_agent_aponta_para_pagina_de_contato():
    assert "https://geomarket-api.infotech-business-ia.workers.dev/robo" in cp.UA_PROJETO


def test_lista_optout(tmp_path):
    p = tmp_path / "o.txt"
    p.write_text("# c\nhttps://www.Loja.com.br/x\n outra.com.br \n\n")
    assert cp.ler_lista_dominios(p) == {"loja.com.br", "outra.com.br"}
    assert cp.ler_lista_dominios(tmp_path / "nao-existe.txt") == set()


def test_avaliacao_etapa1_so_sinaliza_no_fim():
    inicio = 1_000_000
    ex = [{"em": inicio + 10, "dominios": 100, "captcha": 2, "login": 1, "erro": 3, "tempo_medio_dominio_s": 2}]
    a = cp.avaliar_etapa1(ex, inicio=inicio, agora=inicio + 86400)
    assert a["criterios_ok"] and not a["etapa2_liberada_para_revisao"]
    b = cp.avaliar_etapa1(ex, inicio=inicio, agora=inicio + 3 * 86400 + 1)
    assert b["etapa2_liberada_para_revisao"]
    ruim = [{"em": inicio + 10, "dominios": 100, "captcha": 6, "login": 0, "erro": 3}]
    assert not cp.avaliar_etapa1(ruim, inicio=inicio, agora=inicio + 4 * 86400)["etapa2_liberada_para_revisao"]
    assert not cp.avaliar_etapa1(ex, inicio=inicio, agora=inicio + 4 * 86400, reclamacoes=1)["etapa2_liberada_para_revisao"]
    assert cp.CONCORRENCIA_ETAPA == 20


def test_dns_inexistente(monkeypatch):
    import socket

    def falso(host, porta, type=None):
        raise socket.gaierror(socket.EAI_NONAME, "x")

    monkeypatch.setattr(cp.socket, "getaddrinfo", falso)
    assert cp.escolher_hospedeiro("naoexiste.com.br") == (None, "dns_inexistente")


def test_www_quando_apex_nao_resolve(monkeypatch):
    import socket

    def falso(host, porta, type=None):
        if host.startswith("www."):
            return [(None, None, None, None, ("1.1.1.1", 443))]
        raise socket.gaierror(socket.EAI_NONAME, "x")

    monkeypatch.setattr(cp.socket, "getaddrinfo", falso)
    assert cp.escolher_hospedeiro("funasa.gov.br") == ("www.funasa.gov.br", None)


def test_cc_descarta_cpf_e_confirma():
    assert cc_cdx.cnpjs_da_pagina("CPF 123.456.789-09 CNPJ 11.222.333/0001-81") == ["11222333000181"]
    assert cc_cdx.confirmar("padariax.com.br", "PADARIA X LTDA", None, None, None) == "nome"
    assert cc_cdx.confirmar("qualquer.com.br", "OUTRA", None, None, None) is None
    assert cc_cdx.blocos_br("br,com,a)/x 1\tcdx-1.gz\t0\t10\t1\ncom,a)/x 1\tcdx-2.gz\t0\t10\t2\n") == [("cdx-1.gz", 0, 10)]


def test_workers_ai_ligado_com_token_e_teto(monkeypatch, tmp_path):
    for v in ("GEMINI_API_KEY", "GROQ_API_KEY", "WORKERS_AI_API_TOKEN", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv("GEOMARKET_CLOUDFLARE_API_TOKEN", "x")
    monkeypatch.delenv("WORKERS_AI_LIGADO", raising=False)
    assert roteador_llm.provedores_disponiveis() == ["workers_ai"]
    monkeypatch.setenv("WORKERS_AI_LIGADO", "0")
    assert roteador_llm.provedores_disponiveis() == []
    c = roteador_llm.ContadorNeuronios(tmp_path / "c.json", teto=30)
    assert c.permite()
    c.somar(25)
    assert not c.permite()
    assert roteador_llm.ContadorNeuronios(tmp_path / "c.json", teto=30).usados() == 25
    assert roteador_llm._neuronios({"usage": {"neurons": 1.5}}) == 1.5
    assert roteador_llm.WORKERS_AI_TETO_NEURONIOS_DIA == 3000
