import { nomeDoSetor, UFS, type Brasil, type Categoria, type Cnae, type Consumo, type Estado, type Municipio } from "@infotech/core";
import { arredondar, consumoMensal } from "@infotech/mercado";
import { capitalizar, curto, empresas, numero, plural, reaisInteiros } from "../lib/formato";
import { mesPorExtenso } from "../lib/mercado";

/** Páginas públicas de estado, cidade e segmento. Geradas no build em HTML puro: só links, sem JavaScript. */

export type Segmento = { slug: string; codigo: string; nome: string; um: string };
export const SEGMENTOS: Segmento[] = [
  { slug: "restaurantes", codigo: "5611201", nome: "Restaurantes", um: "restaurante" },
  { slug: "lanchonetes", codigo: "5611203", nome: "Lanchonetes", um: "lanchonete" },
  { slug: "bares", codigo: "5611204", nome: "Bares", um: "bar" },
  { slug: "padarias", codigo: "4721102", nome: "Padarias", um: "padaria" },
  { slug: "supermercados", codigo: "4711302", nome: "Supermercados", um: "supermercado" },
  { slug: "mercearias", codigo: "4712100", nome: "Mercearias e minimercados", um: "mercearia" },
  { slug: "acougues", codigo: "4722901", nome: "Açougues", um: "açougue" },
  { slug: "farmacias", codigo: "4771701", nome: "Farmácias", um: "farmácia" },
  { slug: "saloes-de-beleza", codigo: "9602501", nome: "Salões de beleza", um: "salão" },
  { slug: "academias", codigo: "9313100", nome: "Academias", um: "academia" },
  { slug: "oficinas-mecanicas", codigo: "4520001", nome: "Oficinas mecânicas", um: "oficina" },
  { slug: "lojas-de-roupas", codigo: "4781400", nome: "Lojas de roupas", um: "loja" },
  { slug: "material-de-construcao", codigo: "4744099", nome: "Lojas de material de construção", um: "loja" },
  { slug: "pet-shops", codigo: "4789004", nome: "Pet shops", um: "pet shop" },
  { slug: "hoteis", codigo: "5510801", nome: "Hotéis", um: "hotel" },
];

type Item = { nome: string; n: number; href: string };
const busca = (p: Record<string, string | number>) => `/buscar?${new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]))}`;

function Caminho({ partes }: { partes: Array<[nome: string, href?: string]> }) {
  return (
    <nav className="caminho" aria-label="Você está em">
      {partes.map(([nome, href], i) => (
        <span key={nome}>
          {i > 0 && <span aria-hidden="true"> / </span>}
          {href ? <a href={href}>{nome}</a> : nome}
        </span>
      ))}
    </nav>
  );
}

function Ranking({ titulo, itens }: { titulo: string; itens: Item[] }) {
  const maior = Math.max(1, ...itens.map((i) => i.n));
  return (
    <section>
      <h2>{titulo}</h2>
      <ol className="ranking">
        {itens.map((i) => (
          <li key={i.href}>
            <a href={i.href}>
              <span>{i.nome}</span>
              <strong>{numero(i.n)}</strong>
              <i style={{ width: `${Math.round((100 * i.n) / maior)}%` }} />
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Grade({ titulo, itens }: { titulo: string; itens: Item[] }) {
  if (!itens.length) return null;
  return (
    <section>
      <h2>{titulo}</h2>
      <ul className="cidades">
        {itens.map((i) => (
          <li key={i.href}>
            <a href={i.href} aria-label={`${i.nome}: ${empresas(i.n)}`}>
              {i.nome}
              <small>{numero(i.n)}</small>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Estados({ br }: { br: Brasil }) {
  const total = Object.values(br.ufs).reduce((s, u) => s + u.v, 0);
  return (
    <div className="pagina">
      <h1>Empresas por estado e cidade</h1>
      <p className="secao-texto">
        {empresas(total)} ativas à venda no Brasil, na base da Receita Federal de {mesPorExtenso(br.versao)}. Escolha um estado para ver as
        cidades.
      </p>
      <Grade
        titulo="Estados"
        itens={Object.entries(br.ufs)
          .map(([uf, u]) => ({ nome: UFS[uf]!.nome, n: u.v, href: `/cidades/${uf.toLowerCase()}` }))
          .sort((a, b) => b.n - a.n)}
      />
    </div>
  );
}

export function PaginaDoEstado({ e, br }: { e: Estado; br: Brasil }) {
  const { nome } = UFS[e.uf]!;
  const u = br.ufs[e.uf]!;
  const itens = e.ib.map((_, i) => ({ nome: e.nome[i]!, n: e.v[i]!, href: `/cidades/${e.uf.toLowerCase()}/${e.slug[i]}` }));
  return (
    <div className="pagina">
      <Caminho partes={[["Cidades", "/cidades"], [nome]]} />
      <h1>Empresas em {nome}</h1>
      <p className="secao-texto">
        {empresas(u.v)} à venda em {plural(e.ib.length, "cidade", "cidades")}, na base de {mesPorExtenso(br.versao)}. Outros {numero(u.mei)}{" "}
        MEI entram só em contagem. O estado tem {numero(u.pop)} moradores.
      </p>
      <p className="acoes">
        <a className="botao botao-grande" href={busca({ uf: e.uf, ver: "mapa" })}>
          Ver no mapa
        </a>
      </p>
      <Ranking titulo="Cidades com mais empresas" itens={[...itens].sort((a, b) => b.n - a.n).slice(0, 10)} />
      <Grade titulo="Todas as cidades" itens={itens.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))} />
    </div>
  );
}

export type DadosDaCidade = { e: Estado; i: number; m: Municipio; br: Brasil; cnae: Cnae; categorias: Categoria[]; consumo: Consumo };

export function proximas(e: Estado, i: number, quantas = 8): number[] {
  const d = (j: number) => Math.hypot(e.lat[j]! - e.lat[i]!, e.lon[j]! - e.lon[i]!);
  return e.ib
    .map((_, j) => j)
    .filter((j) => j !== i)
    .sort((a, b) => d(a) - d(b))
    .slice(0, quantas);
}

export function PaginaDaCidade({ e, i, m, br, cnae, categorias, consumo, segmentos }: DadosDaCidade & { segmentos: Array<Segmento & { n: number }> }) {
  const nome = e.nome[i]!;
  const base = { uf: e.uf, cidade: e.ib[i]! };
  const raiz = `/cidades/${e.uf.toLowerCase()}`;
  const setores = (m.l?.d ?? [])
    .map((dv, j) => {
      const codigo = String(dv).padStart(2, "0");
      return { nome: nomeDoSetor(cnae, codigo) ?? codigo, n: m.l!.n[j]!, href: busca({ ...base, setor: codigo }) };
    })
    .sort((a, b) => b.n - a.n)
    .slice(0, 12);
  const bairros = m.b.n
    .map((b, bi) => ({ nome: capitalizar(b), n: m.b.v[bi]!, href: busca({ ...base, bairros: bi }) }))
    .filter((b) => b.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 12);
  const familias = e.f.map((classe) => classe[i]!);
  const gastos = categorias
    .map((k, j) => ({ k, faixa: consumoMensal(consumo, e.uf, j, familias, br.margem_renda), rivais: e.conc[j]![i]! + e.cmei[j]![i]! }))
    .filter((x) => x.faixa.meio > 0 && x.k.compradores.length)
    .sort((a, b) => b.faixa.meio - a.faixa.meio)
    .slice(0, 8);

  return (
    <div className="pagina">
      <Caminho partes={[["Cidades", "/cidades"], [UFS[e.uf]!.nome, raiz], [nome]]} />
      <h1>
        Empresas em {nome} ({e.uf})
      </h1>
      <p className="secao-texto">
        {nome} tem {empresas(e.v[i]!)} à venda e {plural(e.mei[i]!, "MEI, que entra", "MEI, que entram")} só em contagem. A cidade tem{" "}
        {numero(e.pop[i]!)} moradores{e.r[i] ? ` e renda média de ${reaisInteiros(arredondar(e.r[i]!))} por pessoa ao mês (Censo 2022)` : ""}.
        Base da Receita Federal de {mesPorExtenso(br.versao)}.
      </p>
      <p className="acoes">
        <a className="botao botao-grande" href={busca({ ...base, ver: "mapa" })}>
          Ver no mapa
        </a>
        <a className="botao botao-claro botao-grande" href="/">
          Dizer o que eu vendo
        </a>
      </p>

      {setores.length > 0 && <Ranking titulo={`Setores em ${nome}`} itens={setores} />}

      {gastos.length > 0 && (
        <section>
          <h2>Quanto as famílias de {nome} gastam por mês</h2>
          <p className="apagado">Estimativa com a pesquisa de orçamentos do IBGE e a renda das famílias da cidade.</p>
          <ul className="itens">
            {gastos.map(({ k, faixa, rivais }) => (
              <li key={k.id}>
                <div>
                  <a href={busca({ ...base, vendo: k.id, ver: "mercado" })}>{k.nome}</a>
                  <span className="apagado">{plural(rivais, "concorrente", "concorrentes")}, com MEI</span>
                </div>
                <strong>
                  R$ {curto(arredondar(faixa.baixo))} a {curto(arredondar(faixa.alto))}
                </strong>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Grade
        titulo="Por segmento"
        itens={segmentos.map((s) => ({ nome: s.nome, n: s.n, href: `${raiz}/${e.slug[i]}/${s.slug}` }))}
      />
      {bairros.length > 1 && <Grade titulo="Bairros com mais empresas" itens={bairros} />}
      <Grade titulo="Cidades próximas" itens={proximas(e, i).map((j) => ({ nome: e.nome[j]!, n: e.v[j]!, href: `${raiz}/${e.slug[j]}` }))} />
    </div>
  );
}

export type NumerosDoSegmento = {
  total: number;
  telefone: number;
  email: number;
  novas: number;
  posicao: number;
  noEstado: number;
  bairros: Array<{ bi: number; n: number }>;
};

export function PaginaDoSegmento({
  e,
  i,
  m,
  br,
  s,
  n,
  outros,
  vizinhas,
}: {
  e: Estado;
  i: number;
  m: Municipio;
  br: Brasil;
  s: Segmento;
  n: NumerosDoSegmento;
  outros: Array<Segmento & { n: number }>;
  vizinhas: Array<{ i: number; n: number }>;
}) {
  const nome = e.nome[i]!;
  const raiz = `/cidades/${e.uf.toLowerCase()}`;
  const base = { uf: e.uf, cidade: e.ib[i]!, setor: s.codigo };
  const porDezMil = (qtd: number, pop: number) => ((qtd / pop) * 1e4).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  return (
    <div className="pagina">
      <Caminho partes={[["Cidades", "/cidades"], [UFS[e.uf]!.nome, raiz], [nome, `${raiz}/${e.slug[i]}`], [s.nome]]} />
      <h1>
        {s.nome} em {nome} ({e.uf})
      </h1>
      <p className="secao-texto">
        São {empresas(n.total)} com essa atividade principal em {nome}: {numero(n.telefone)} têm telefone e {numero(n.email)} têm e-mail
        informados à Receita Federal. Base de {mesPorExtenso(br.versao)}, sem MEI e sem empresário individual.
      </p>
      <p className="acoes">
        <a className="botao botao-grande" href={busca(base)}>
          Ver a lista
        </a>
        <a className="botao botao-claro botao-grande" href={busca({ ...base, ver: "mapa" })}>
          Ver no mapa
        </a>
      </p>
      <dl className="numeros">
        <div>
          <dt>Abertas no último ano</dt>
          <dd>{numero(n.novas)}</dd>
        </div>
        <div>
          <dt>Posição no estado</dt>
          <dd>{n.posicao}ª</dd>
        </div>
        <div>
          <dt>Para cada 10 mil moradores</dt>
          <dd>{porDezMil(n.total, e.pop[i]!)}</dd>
        </div>
        <div>
          <dt>Média do estado</dt>
          <dd>{porDezMil(n.noEstado, br.ufs[e.uf]!.pop)}</dd>
        </div>
      </dl>
      {n.bairros.length > 1 && (
        <Ranking
          titulo="Bairros com mais"
          itens={n.bairros.map((b) => ({ nome: capitalizar(m.b.n[b.bi]!), n: b.n, href: busca({ ...base, bairros: b.bi }) }))}
        />
      )}
      <Grade
        titulo={`Outros segmentos em ${nome}`}
        itens={outros.map((o) => ({ nome: o.nome, n: o.n, href: `${raiz}/${e.slug[i]}/${o.slug}` }))}
      />
      <Grade
        titulo={`${s.nome} em cidades próximas`}
        itens={vizinhas.map((v) => ({ nome: e.nome[v.i]!, n: v.n, href: busca({ uf: e.uf, cidade: e.ib[v.i]!, setor: s.codigo }) }))}
      />
    </div>
  );
}
