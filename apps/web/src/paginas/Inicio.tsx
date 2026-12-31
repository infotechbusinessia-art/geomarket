import { CREDIT_PACKAGES, CREDITOS_BONUS, somar } from "@infotech/core";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { opcoesCidade, opcoesSetor, SETOR_INICIAL, TODOS } from "../componentes/escolhas";
import { Icone } from "../componentes/Icone";
import { Mapa } from "../componentes/Mapa";
import { Seletor } from "../componentes/Seletor";
import { Falha } from "../componentes/ui";
import { contagens, mapaSp } from "../lib/dados";
import { empresas, numero, plural, reais } from "../lib/formato";

export function Inicio() {
  const { dados, erro, tentarDeNovo } = contagens.usar();
  const mapa = mapaSp.usar().dados;
  const navegar = useNavigate();
  const [setor, setSetor] = useState(SETOR_INICIAL);
  const [cidade, setCidade] = useState("");

  const filtroSetor = setor === TODOS ? null : setor;
  const total = dados && somar(dados, cidade || null, filtroSetor);
  const base = dados && somar(dados);
  const destino = (extra: Record<string, string> = {}) =>
    `/buscar?${new URLSearchParams({ setor, ...(cidade && { cidade }), ...extra })}`;

  return (
    <>
      <section className="abertura">
        <div className="abertura-dentro">
          <div className="abertura-texto">
            <h1>Descubra para quais empresas vender em São Paulo</h1>
            <p>
              Escolha um setor e uma cidade, veja quantas empresas existem e baixe a lista em Excel
              com telefone e e-mail quando a empresa informou.
            </p>
            {erro && (
              <Falha mensagem="Não foi possível carregar os dados." aoTentar={tentarDeNovo} />
            )}
            <div className="cartao busca-rapida">
              <Seletor
                rotulo="Setor"
                valor={setor}
                opcoes={dados ? opcoesSetor(dados, cidade || null) : []}
                dica="Ex.: restaurante, farmácia, oficina"
                aoEscolher={setSetor}
              />
              <Seletor
                rotulo="Cidade"
                valor={cidade}
                opcoes={dados ? opcoesCidade(dados, filtroSetor) : []}
                dica="Digite o nome da cidade"
                aoEscolher={setCidade}
              />
              <button
                type="button"
                className="botao botao-grande"
                disabled={!total}
                onClick={() =>
                  navegar(setor === TODOS && !cidade ? `/buscar?setor=${TODOS}` : destino())
                }
              >
                {total ? `Ver ${empresas(total.pj)}` : "Carregando…"}
              </button>
              <p className="apagado">
                Pesquisar é grátis. Cada empresa custa 1 crédito e você começa com {CREDITOS_BONUS}.
              </p>
            </div>
          </div>
          <div className="abertura-mapa">
            {mapa && dados ? (
              <Mapa
                mapa={mapa}
                contagens={dados}
                setor={filtroSetor}
                cidade={cidade || null}
                aoEscolher={(codigo) => setCidade(dados.cidades[codigo] ? codigo : "")}
              />
            ) : (
              <div className="mapa osso" />
            )}
            <p className="apagado">Toque em uma cidade para escolher. Os números são da amostra.</p>
          </div>
        </div>
      </section>

      <section className="secao">
        <h2>Como funciona</h2>
        <ol className="passos">
          <li>
            <h3>Pesquise de graça</h3>
            <p>
              Veja quantas empresas há por setor, cidade e bairro. Nome e CNPJ aparecem parcialmente
              até a compra.
            </p>
          </li>
          <li>
            <h3>Tire quem você já conhece</h3>
            <p>
              Envie sua planilha de clientes em <Link to="/minha-base">Minha base</Link>. A leitura é
              feita no seu aparelho e nada fica guardado.
            </p>
          </li>
          <li>
            <h3>Compre e baixe</h3>
            <p>Confirme o carrinho em créditos e baixe na hora, em Excel ou CSV.</p>
          </li>
        </ol>
      </section>

      <section className="secao duas-colunas">
        <div>
          <h2>O que vem no arquivo</h2>
          <ul className="lista-certa">
            {[
              "CNPJ, razão social e nome fantasia",
              "Telefone e e-mail informados à Receita, quando existem",
              "Atividade principal e porte",
              "Endereço, bairro, cidade e CEP",
              "Data de abertura",
            ].map((t) => (
              <li key={t}>
                <Icone nome="certo" />
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2>O que você precisa saber</h2>
          <ul className="lista-simples">
            <li>
              <strong>É uma amostra.</strong>{" "}
              {base
                ? `Há ${empresas(base.pj)} à venda, de um estado que tem muito mais.`
                : "O estado tem muito mais empresas do que as mostradas aqui."}{" "}
              Não use estes números como tamanho de mercado.
            </li>
            <li>
              <strong>Contatos não foram testados.</strong> São os que a empresa informou à Receita e
              podem estar antigos ou ser do contador.
            </li>
            <li>
              <strong>MEI não é vendido.</strong> Entra só na contagem
              {base && ` (${plural(base.mei, "MEI", "MEIs")} na amostra)`}. Empresário individual sai
              sem contato.
            </li>
            <li>
              <strong>O Pix é simulado.</strong> Nesta versão nada é cobrado.
            </li>
          </ul>
        </div>
      </section>

      <section className="secao">
        <h2>Preços</h2>
        <p className="secao-texto">1 crédito = 1 empresa. Os créditos comprados valem por um ano.</p>
        <ul className="pacotes">
          {Object.values(CREDIT_PACKAGES).map((p) => (
            <li key={p.id} className="cartao">
              <strong>{numero(p.credits)} créditos</strong>
              <span className="preco">{reais(p.priceReais)}</span>
              <small>{reais(p.priceReais / p.credits)} por empresa</small>
            </li>
          ))}
        </ul>
        <Link to={`/buscar?setor=${SETOR_INICIAL}`} className="botao botao-grande">
          Começar com {CREDITOS_BONUS} créditos grátis
        </Link>
      </section>
    </>
  );
}
