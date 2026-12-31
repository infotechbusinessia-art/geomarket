import {
  atividadesPorCidade,
  cidadesPorSetor,
  setoresPorCidade,
  somar,
  type Contagens,
  type Posicao,
} from "@infotech/core";
import { SETOR_INICIAL } from "../componentes/escolhas";
import type { Bairros, Mapa } from "../lib/dados";
import { capitalizar, empresas, numero, plural } from "../lib/formato";

/** Página pública de uma cidade, gerada no build em HTML puro: só links, sem JavaScript. */
export function Cidade({
  codigo,
  contagens: c,
  bairros,
  mapa,
}: {
  codigo: string;
  contagens: Contagens;
  bairros: Bairros;
  mapa: Mapa;
}) {
  const nome = c.cidades[codigo]![0];
  const total = somar(c, codigo);
  const alimentacao = somar(c, codigo, SETOR_INICIAL);
  const setores = setoresPorCidade(c, codigo).filter((s) => s.pj > 0);
  const atividades = atividadesPorCidade(c, codigo, SETOR_INICIAL).filter((a) => a.pj > 0);
  const maiores = Object.entries(bairros[codigo] ?? {})
    .map(([bairro, porSetor]) => ({
      bairro,
      pj: Object.values(porSetor).reduce((s, [pj]) => s + pj, 0),
    }))
    .filter((b) => b.pj > 0)
    .sort((a, b) => b.pj - a.pj || a.bairro.localeCompare(b.bairro, "pt-BR"))
    .slice(0, 12);
  const busca = (extra: Record<string, string> = {}) =>
    `/buscar?${new URLSearchParams({ cidade: codigo, setor: "todos", ...extra })}`;

  return (
    <div className="pagina">
      <nav className="caminho" aria-label="Você está em">
        <a href="/cidades">Cidades</a> <span aria-hidden="true">/</span> {nome}
      </nav>
      <h1>Empresas em {nome} (SP)</h1>
      <p className="secao-texto">
        A amostra do portal tem {empresas(total.pj)} à venda em {nome}. {numero(total.telefone)} têm telefone
        e {numero(total.email)} têm e-mail informados à Receita Federal.
      </p>
      <p className="acoes">
        <a className="botao botao-grande" href={busca()}>
          Ver {empresas(total.pj)}
        </a>
        {alimentacao.pj > 0 && (
          <a className="botao botao-claro botao-grande" href={busca({ setor: SETOR_INICIAL })}>
            Só alimentação ({numero(alimentacao.pj)})
          </a>
        )}
      </p>
      <p className="nota nota-atencao">
        Estes números são de uma amostra e não medem o mercado de {nome}.
        {(total.ei > 0 || total.mei > 0) &&
          ` Fora do total estão ${[
            total.ei && plural(total.ei, "empresário individual", "empresários individuais"),
            total.mei && `${plural(total.mei, "MEI", "MEIs")}, que não vendemos`,
          ]
            .filter(Boolean)
            .join(" e ")}.`}
      </p>

      <Ranking titulo={`Setores em ${nome}`} itens={setores.slice(0, 15)} link={(s) => busca({ setor: s })} />
      {atividades.length > 1 && (
        <Ranking titulo="Alimentação em detalhe" itens={atividades} link={(a) => busca({ setor: a })} />
      )}

      {maiores.length > 1 && (
        <section>
          <h2>Bairros com mais empresas</h2>
          <ul className="cidades">
            {maiores.map((b) => (
              <li key={b.bairro}>
                <a href={busca({ bairro: b.bairro })}>
                  {capitalizar(b.bairro)}
                  <small>{numero(b.pj)}</small>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2>Cidades próximas</h2>
        <ul className="cidades">
          {proximas(codigo, c, mapa).map((v) => (
            <li key={v.codigo}>
              <a href={`/cidades/${c.cidades[v.codigo]![1]}`}>
                {v.nome}
                <small>{numero(v.pj)}</small>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Ranking({
  titulo,
  itens,
  link,
}: {
  titulo: string;
  itens: Posicao[];
  link: (codigo: string) => string;
}) {
  const maior = Math.max(1, ...itens.map((i) => i.pj));
  return (
    <section>
      <h2>{titulo}</h2>
      <ol className="ranking">
        {itens.map((i) => (
          <li key={i.codigo}>
            <a href={link(i.codigo)}>
              <span>{i.nome}</span>
              <strong>{numero(i.pj)}</strong>
              <i style={{ width: `${Math.round((100 * i.pj) / maior)}%` }} />
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

function proximas(codigo: string, c: Contagens, mapa: Mapa): Posicao[] {
  const posicoes = new Map(mapa.municipios.map(([m, , x, y]) => [String(m), [x, y] as const]));
  const [x, y] = posicoes.get(codigo)!;
  const distancia = (m: string) => {
    const [a, b] = posicoes.get(m)!;
    return Math.hypot(a - x, b - y);
  };
  return cidadesPorSetor(c)
    .filter((p) => p.pj > 0 && p.codigo !== codigo)
    .sort((a, b) => distancia(a.codigo) - distancia(b.codigo))
    .slice(0, 8);
}
