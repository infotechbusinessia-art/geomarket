import { REPORT_CREDITS } from "@infotech/core";
import { useState } from "react";
import type { Achados } from "../lib/busca";
import { analisar, BuscaGrande, noEstadoInteiro } from "../lib/busca";
import { escreverConsulta, type Consulta } from "../lib/consulta";
import { creditos, empresas, numero } from "../lib/formato";
import { descreverMercado } from "../lib/mercado";
import { useRecurso } from "../lib/recurso";
import { Icone } from "./Icone";
import { Seletor, type Opcao } from "./Seletor";
import { avisar, Carregando, Falha } from "./ui";

/** Quanto se consome na área, quantos já vendem ali e que parte caberia a uma empresa nova. */
export function PainelDeMercado({
  c,
  titulo,
  lugar,
  achados,
  vendas,
  aoEscolherProduto,
}: {
  c: Consulta;
  titulo: string;
  lugar: string;
  achados: Achados | null;
  vendas: Opcao[];
  aoEscolherProduto: (id: string | null) => void;
}) {
  const chave = escreverConsulta({ ...c, setores: [], todos: false, sub: [], contato: "", porte: [], idade: "", site: false, reputacao: false, semSancao: false, ei: false });
  const { dados, erro, tentarDeNovo } = useRecurso(`mercado:${chave}`, () =>
    analisar(c).catch((e) => {
      if (e instanceof BuscaGrande) return "grande" as const;
      throw e;
    }),
  );
  const [gerando, setGerando] = useState(false);

  if (erro) return <Falha mensagem="Não foi possível calcular o mercado." aoTentar={tentarDeNovo} />;
  if (!dados) return <Carregando texto="Calculando o mercado" linhas={2} />;
  if (dados === "grande") {
    return <p className="nota">A área é grande demais para contar os concorrentes. Escolha uma área menor ou a cidade inteira.</p>;
  }

  const baixar = async () => {
    setGerando(true);
    try {
      const { gerarRelatorio } = await import("../lib/relatorio");
      await gerarRelatorio({ c, titulo, lugar, mercado: dados, achados });
    } catch (e) {
      console.error(e);
      avisar("Não foi possível gerar o PDF. Tente de novo.");
    } finally {
      setGerando(false);
    }
  };

  return (
    <div className="cartao mercado">
      <h2>Mercado {noEstadoInteiro(c) || c.area.tipo === "tudo" ? `em ${lugar}` : "na área escolhida"}</h2>
      {!dados.categoria && (
        <Seletor
          rotulo="O que você vende"
          valor=""
          opcoes={vendas}
          dica="Ex.: queijo, ração, cimento"
          aoEscolher={(v) => aoEscolherProduto(v || null)}
        />
      )}
      <dl className="mercado-numeros">
        {achados && (
          <div>
            <dt>{c.vendo && !c.setores.length && !c.todos ? "Possíveis compradores" : "Empresas na busca"}</dt>
            <dd>{numero(achados.total)}</dd>
          </div>
        )}
        {descreverMercado(dados).map((d) => (
          <div key={d.rotulo}>
            <dt>{d.rotulo}</dt>
            <dd>{d.valor}</dd>
            {d.nota && <dd className="apagado">{d.nota}</dd>}
          </div>
        ))}
      </dl>
      {dados.categoria ? (
        <>
          <button type="button" className="botao botao-claro" disabled={gerando} onClick={baixar}>
            <Icone nome="arquivo" /> {gerando ? "Montando o PDF…" : "Baixar relatório em PDF"}
          </button>
          <p className="apagado">
            Grátis na versão de teste. Preço de tabela: {creditos(REPORT_CREDITS)}.
            {achados && ` Inclui ${empresas(achados.total)} em contagem, sem nomes.`}
          </p>
        </>
      ) : (
        <p className="apagado">Escolha um produto para ver o consumo e os concorrentes.</p>
      )}
    </div>
  );
}
