import { CREDIT_PACKAGES, CREDITOS_BONUS, LEVEL_CREDITS } from "@infotech/core";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { lerBairro, opcoesCategoria, opcoesDeBairro, opcoesLugar } from "../componentes/escolhas";
import { Icone } from "../componentes/Icone";
import { Seletor } from "../componentes/Seletor";
import { descobrirCategoria } from "../lib/categoria";
import { useExemplo } from "../lib/exemplo";
import { empresas, numero, plural, reais } from "../lib/formato";
import { mesPorExtenso } from "../lib/mercado";
import { NIVEIS } from "../lib/lote";
import { brasil, categorias, cidades, estado, municipio } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";

export function Inicio() {
  const { dados } = useRecurso("inicio", async () => {
    const [br, lugares, ks] = await Promise.all([brasil(), cidades(), categorias()]);
    return { cidades: lugares, lugares: opcoesLugar(br, lugares), vendas: opcoesCategoria(ks) };
  });
  const exemplo = useExemplo();
  const navegar = useNavigate();
  const [vendo, setVendo] = useState("");
  const [lugar, setLugar] = useState("3550308");
  // Bairros da cidade escolhida (São Paulo no começo), para achar um bairro pelo nome no "Onde".
  const cidadeEscolhida = useMemo(() => {
    const b = lerBairro(lugar);
    const i = dados?.cidades.ib.indexOf(b ? b.cidade : Number(lugar)) ?? -1;
    if (!dados || i < 0) return null;
    let fim = 0;
    const uf = dados.cidades.uf.find(([, n]) => i < (fim += n))![0];
    return { uf, cidade: b ? b.cidade : Number(lugar), nome: dados.cidades.nome[i]! };
  }, [dados, lugar]);
  const { dados: bairrosDaCidade } = useRecurso(cidadeEscolhida ? "bairros:" + cidadeEscolhida.cidade : null, async () => {
    const e = await estado(cidadeEscolhida!.uf);
    const i = e.ib.indexOf(cidadeEscolhida!.cidade);
    return i < 0 ? [] : (await municipio(e, i)).b.n;
  });
  const lugaresComBairros = useMemo(
    () =>
      cidadeEscolhida && bairrosDaCidade
        ? [...(dados?.lugares ?? []), ...opcoesDeBairro(cidadeEscolhida.uf, cidadeEscolhida.cidade, cidadeEscolhida.nome, bairrosDaCidade)]
        : (dados?.lugares ?? [{ valor: "3550308", nome: "São Paulo, SP" }]),
    [dados, cidadeEscolhida, bairrosDaCidade],
  );

  const ir = () => {
    const p = new URLSearchParams();
    const bairro = lerBairro(lugar);
    if (bairro) {
      p.set("uf", bairro.uf);
      p.set("cidade", String(bairro.cidade));
      p.set("bairros", String(bairro.bi));
      if (vendo) p.set("vendo", vendo);
      return navegar("/buscar?" + p);
    }
    const i = dados?.cidades.ib.indexOf(Number(lugar)) ?? -1;
    if (i >= 0) {
      let fim = 0;
      p.set("uf", dados!.cidades.uf.find(([, n]) => i < (fim += n))![0]);
      p.set("cidade", lugar);
    } else p.set("uf", /^\d/.test(lugar) ? "SP" : lugar);
    if (vendo) p.set("vendo", vendo);
    navegar(`/buscar?${p}`);
  };

  return (
    <>
      <section className="abertura">
        <div className="abertura-dentro">
          <div className="abertura-texto">
            <h1>Ache quem compra o que você vende, em qualquer cidade do Brasil</h1>
            <p>
              Diga o seu produto e o lugar. Você vê no mapa as empresas que costumam comprar, quanto se consome ali e quantos já
              vendem. Depois baixa a lista em Excel.
            </p>
            <div className="cartao busca-rapida">
              <Seletor
                rotulo="O que você vende"
                valor={vendo}
                opcoes={dados?.vendas ?? [{ valor: "", nome: "Escolha o produto" }]}
                dica="Ex.: queijo, ração, cimento"
                aoEscolher={setVendo}
                descobrir={descobrirCategoria}
              />
              <Seletor
                rotulo="Onde"
                valor={lugar}
                opcoes={lugaresComBairros}
                dica="Digite a cidade, o estado ou o bairro"
                aoEscolher={setLugar}
              />
              <button type="button" className="botao botao-grande" onClick={ir}>
                {vendo ? "Ver quem compra" : "Ver empresas"}
              </button>
              <p className="apagado">Pesquisar é grátis. Você começa com {CREDITOS_BONUS} créditos, o bastante para {CREDITOS_BONUS} empresas.</p>
            </div>
          </div>
          {exemplo && (
            <article className="cartao exemplo" aria-label="Exemplo real">
              <p className="apagado">Exemplo com os dados de {mesPorExtenso(exemplo.versao)}</p>
              <h2>
                Quem vende {exemplo.produto} em {exemplo.lugar}
              </h2>
              <dl className="mercado-numeros">
                <div>
                  <dt>Possíveis compradores</dt>
                  <dd>{empresas(exemplo.compradores)}</dd>
                  <dd className="apagado">
                    {numero(exemplo.telefone)} com telefone, {numero(exemplo.email)} com e-mail
                  </dd>
                </div>
                {exemplo.mercado.slice(2).map((d) => (
                  <div key={d.rotulo}>
                    <dt>{d.rotulo}</dt>
                    <dd>{d.valor}</dd>
                  </div>
                ))}
              </dl>
              <Link to={exemplo.busca} className="botao botao-claro">
                Abrir este exemplo
              </Link>
            </article>
          )}
        </div>
      </section>

      <section className="secao">
        <h2>Como funciona</h2>
        <ol className="passos">
          <li>
            <h3>Pesquise de graça</h3>
            <p>
              {exemplo ? `São ${empresas(exemplo.total)} ativas, dos 26 estados e do Distrito Federal.` : "São todas as empresas ativas do Brasil."}{" "}
              Escolha por produto, setor, bairro, raio ou desenhando no mapa.
            </p>
          </li>
          <li>
            <h3>Tire quem você já atende</h3>
            <p>
              Envie sua planilha de clientes em <Link to="/minha-base">Minha base</Link>. Você só paga por empresa nova.
            </p>
          </li>
          <li>
            <h3>Compre e baixe</h3>
            <p>Confirme o carrinho em créditos e baixe na hora, em Excel ou CSV.</p>
          </li>
        </ol>
      </section>

      <section className="secao">
        <h2>O que vem de cada empresa</h2>
        <ul className="pacotes pacotes-niveis">
          {NIVEIS.map((n) => (
            <li key={n.id} className="cartao">
              <strong>{n.nome}</strong>
              <span className="preco">{plural(LEVEL_CREDITS[n.id], "crédito", "créditos")}</span>
              <p>{n.resumo}.</p>
              {n.id !== "essencial" && <small>Só para empresas em que esses dados foram encontrados. As outras saem pelo nível que tiverem.</small>}
            </li>
          ))}
        </ul>
      </section>

      <section className="secao">
        <h2>Preços</h2>
        <p className="secao-texto">Os créditos comprados valem por um ano. Nesta versão de teste o Pix é simulado e nada é cobrado.</p>
        <ul className="pacotes">
          {Object.values(CREDIT_PACKAGES).map((p) => (
            <li key={p.id} className="cartao">
              <strong>{numero(p.credits)} créditos</strong>
              <span className="preco">{reais(p.priceReais)}</span>
              <small>{reais(p.priceReais / p.credits)} por crédito</small>
            </li>
          ))}
        </ul>
      </section>

      <section className="secao">
        <h2>Antes de comprar, saiba</h2>
        <ul className="lista-certa">
          {[
            ["Contatos não foram testados.", "São os que a empresa informou à Receita Federal. Alguns estão antigos ou são do contador, e o arquivo avisa quando há sinal disso."],
            ["MEI não é vendido.", `Entra só em contagem${exemplo ? `: são ${numero(exemplo.mei)} no país` : ""}. Empresário individual sai sem nome e sem contato.`],
            ["Consumo é estimativa.", "Vem em faixa, calculada com as pesquisas do IBGE. Não é venda medida."],
          ].map(([forte, resto]) => (
            <li key={forte}>
              <Icone nome="certo" />
              <span>
                <strong>{forte}</strong> {resto}
              </span>
            </li>
          ))}
        </ul>
        <p className="acoes">
          <Link to="/ajuda" className="botao botao-claro">
            Perguntas frequentes
          </Link>
          <a href="/cidades" className="botao botao-claro">
            Empresas por cidade
          </a>
        </p>
      </section>
    </>
  );
}
