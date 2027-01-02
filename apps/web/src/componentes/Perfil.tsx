import { A, E, compactar, LEVEL_CREDITS, nomeDoSetor, NENHUM, type Celula, type Nivel } from "@infotech/core";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAcompanhamento } from "../lib/acompanhamento";
import { api, type Previa } from "../lib/api";
import { acharLinha, contextoDe, mesDaBase, temVertical } from "../lib/busca";
import { useCompradas } from "../lib/compradas";
import { faixaDaNota, fatoresDaNota, frentesDe, NOME_DA_FAIXA, PORTE } from "../lib/ficha";
import { capitalizar, creditos, numero, reaisInteiros } from "../lib/formato";
import { carrinho, linhasDaMinhaBase, linhasNoCarrinho, minhaBase } from "../lib/guardado";
import { montarLote, NIVEIS } from "../lib/lote";
import { useRecurso } from "../lib/recurso";
import { sinaisDe } from "./CartaoEmpresa";
import { Icone } from "./Icone";
import { FRASE_DO_PRECO } from "./Levar";
import { SituacaoDoLead } from "./SituacaoDoLead";
import { avisar, Carregando, Dados, Estado, Estrelas, Etiqueta, Falha, Pontuacao, PrecisaoGeo, SituacaoFrente } from "./ui";
import { analisarEntorno, faixaCapital } from "../lib/entorno";
import "../estilo/perfil.css";

export type Quem = { uf: string; cidade: number; linha: number };
export const lerQuem = (t: string | null): Quem | null => {
  const m = /^([A-Z]{2})\.(\d{7})\.(\d{1,9})$/.exec(t ?? "");
  return m && { uf: m[1]!, cidade: Number(m[2]), linha: Number(m[3]) };
};
export const escreverQuem = (q: Quem) => `${q.uf}.${q.cidade}.${q.linha}`;

/** B de site no arquivo público. */
const SITE = 128;

/** Tudo de uma empresa. Antes da compra, o que falta é descrito; o dado em si nem chega ao navegador. */
export function Perfil({ quem }: { quem: Quem }) {
  const { uf, cidade, linha } = quem;
  const { dados, erro, tentarDeNovo } = useRecurso(`perfil:${escreverQuem(quem)}`, async () => {
    const [ctx, achada] = await Promise.all([contextoDe(uf), acharLinha(uf, cidade, linha)]);
    return { ctx, achada };
  });
  const compradas = useCompradas(uf);
  if (erro) return <Falha mensagem="Não foi possível abrir esta empresa." aoTentar={tentarDeNovo} />;
  if (!dados) return <Carregando texto="Abrindo a empresa" linhas={4} />;
  if (!dados.achada) {
    return (
      <Estado icone="buscar" titulo="Empresa não encontrada">
        O endereço pode ser de um mês anterior: a base muda a cada carga da Receita Federal.
      </Estado>
    );
  }
  const { ctx, achada } = dados;
  const { grupo, i, m } = achada;
  const { seg, mun } = grupo;
  const pn = Boolean(seg.a[i]! & A.pessoaNatural);
  const tipo = ctx.subtipos.find((t) => t.id === seg.t[i]);
  const atividade = nomeDoSetor(ctx.cnae, ctx.cnae.subs[seg.s[i]!]![0]) ?? "Atividade não informada";
  const bi = seg.bi[i]!;
  const si = seg.si[i]!;
  const bairro = bi === NENHUM ? null : m.b.n[bi];
  const lugar = [bairro && capitalizar(bairro), `${ctx.estado.nome[mun]}, ${uf}`].filter(Boolean).join(" · ");
  const comum = { quem, titulo: tipo?.nome ?? atividade, atividade, lugar };

  if (pn) {
    return (
      <article className="perfil">
        <header className="perfil-topo">
          <div>
            <h2>Empresário individual</h2>
            <p>{atividade}</p>
            <p className="apagado">{lugar}</p>
          </div>
        </header>
        <p className="nota nota-atencao">
          <Icone nome="escudo" />
          <span>
            <strong>Sem contato, por lei e por regra nossa.</strong> Aqui a empresa e a pessoa são a mesma coisa. Por isso não mostramos nem
            vendemos nome, telefone, e-mail ou número do endereço, em nenhum nível.
          </span>
        </p>
        <Dados
          itens={[
            ["Atividade", atividade],
            ["Bairro", bairro && capitalizar(bairro)],
            ["Setor censitário", si === NENHUM ? null : `${cidade}${String(m.s.c[si]!).padStart(8, "0")}`],
          ]}
        />
      </article>
    );
  }

  const hoje = mesDaBase(ctx.br.versao);
  const nota = seg.score[i]!;
  const fatores = fatoresDaNota(seg, i, hoje);
  const comprada = compradas.has(linha);
  const caixa = ctx.estado.cx[mun]!;
  const entorno = analisarEntorno(seg, i, caixa, m);
  const nivelGeo = seg.a[i]! >> 5;
  const notaFaixa = seg.e[i]! & 7;

  return (
    <article className="perfil">
      {comprada ? <Comprada {...comum} nota={nota} /> : <Fechada {...comum} nota={nota} ab={seg.ab[i]!} porte={seg.a[i]! & A.porte} nivelGeo={nivelGeo} notaFaixa={notaFaixa} temSite={Boolean(seg.b[i]! & SITE)} temCardapio={Boolean(seg.e[i]! & E.cardapio)} />}

      <section aria-labelledby="perfil-nota">
        <h3 id="perfil-nota">
          Por que {nota} pontos: {NOME_DA_FAIXA[faixaDaNota(nota)].toLowerCase()}
        </h3>
        <ul className="fatores">
          {fatores.map((f) => (
            <li
              key={f.nome}
              title={
                f.nome === "Endereço no mapa"
                  ? "Endereço no mapa: número certo 15, Na rua (aproximado) 12, CEP 8, bairro 4. O +4 sobre o CEP vale só para “Na rua (aproximado)”."
                  : undefined
              }
            >
              <span>
                <strong>{f.nome}</strong> <span className="apagado">{f.detalhe}</span>
              </span>
              <b>{f.maximo > 0 ? `${f.pontos} de ${f.maximo}` : f.pontos}</b>
              <span className={f.pontos < 0 ? "barra barra-alerta" : "barra"} aria-hidden="true">
                <i style={{ width: `${f.maximo > 0 ? (100 * f.pontos) / f.maximo : 100}%` }} />
              </span>
            </li>
          ))}
        </ul>
        <p className="apagado">A pontuação vai de 0 a 100 e mede a chance de o contato funcionar. Não é nota de clientes.</p>
      </section>

      <section aria-labelledby="perfil-frentes">
        <h3 id="perfil-frentes">O que já foi verificado</h3>
        <ul className="frentes">
          {frentesDe(seg, i).map((f) => (
            <li key={f.frente}>
              <strong>{f.nome}</strong>
              <SituacaoFrente situacao={f.situacao} texto={f.texto} />
            </li>
          ))}
        </ul>
      </section>

      {!comprada && <Niveis quem={quem} titulo={comum.titulo} temSite={Boolean(seg.b[i]! & SITE)} temVertical={temVertical(seg, i)} sinais={sinaisDe(seg, i).map((s) => s.nome)} />}

      <section aria-labelledby="perfil-local">
        <h3 id="perfil-local">Entorno, concorrência e mercado (IBGE)</h3>
        <Dados
          itens={[
            ["Precisão da localização", <PrecisaoGeo nivel={entorno.precisao.nivel} />],
            ["Bairro", bairro ? capitalizar(bairro) : "Não informado"],
            ["Renda per capita (setor censitário)", entorno.setor?.rendaPerCapita ? `${reaisInteiros(entorno.setor.rendaPerCapita)}/mês` : null],
            ["População no setor censitário", entorno.setor?.populacao ? `${numero(entorno.setor.populacao)} moradores` : null],
            ["Famílias no setor censitário", entorno.setor?.familias ? `${numero(entorno.setor.familias)} domicílios` : null],
            ["Concorrentes em 500 m (mesma atividade)", entorno.temCoordenada ? (entorno.mesmaAtividade500m ? `${numero(entorno.mesmaAtividade500m)} empresas` : "Nenhuma") : null],
            ["Concorrentes em 1 km (mesma atividade)", entorno.temCoordenada ? (entorno.mesmaAtividade1km ? `${numero(entorno.mesmaAtividade1km)} empresas` : "Nenhuma") : null],
            ["Mesmo subtipo em 500 m / 1 km", entorno.temCoordenada && tipo ? `${numero(entorno.mesmoSubtipo500m)} em 500 m · ${numero(entorno.mesmoSubtipo1km)} em 1 km` : null],
            ["Mesma atividade no bairro", bi === NENHUM ? null : entorno.mesmaAtividadeBairro ? `Mais ${numero(entorno.mesmaAtividadeBairro)}` : "Nenhuma outra"],
          ]}
        />
      </section>
    </article>
  );
}

type Comum = { quem: Quem; titulo: string; atividade: string; lugar: string; nota: number };

function Fechada({ quem: { uf, linha }, titulo, atividade, lugar, nota, ab, porte, nivelGeo, notaFaixa, temSite, temCardapio }: Comum & { ab: number; porte: number; nivelGeo: number; notaFaixa: number; temSite: boolean; temCardapio: boolean }) {
  const caminho = `/api/previa?${new URLSearchParams({ uf, l: compactar([linha]) })}`;
  const { dados, erro } = useRecurso(caminho, () => api<{ empresas: Previa[] }>(caminho));
  const previa = dados?.empresas[0];
  const cliente = linhasDaMinhaBase(minhaBase.usar(), uf)?.has(linha);
  return (
    <header className="perfil-topo">
      <div>
        <h2>{previa?.nome ?? titulo}</h2>
        {previa?.aberto && previa.razao && previa.razao !== previa.nome && <p className="apagado">Razão social: {previa.razao}</p>}
        <p>{previa && titulo !== atividade ? `${titulo} · ${atividade}` : atividade}</p>
        <p className="apagado">
          {lugar} · {ab ? `desde ${1900 + Math.floor(ab / 12)}` : "abertura não informada"} · {PORTE[porte]}
        </p>
        <div className="perfil-badges">
          <PrecisaoGeo nivel={previa?.geo?.nivel ?? nivelGeo} fonte={previa?.geo?.fonte} />
          {previa?.reputacao ? (
            <Estrelas
              nota={previa.reputacao.nota}
              avaliacoes={previa.reputacao.avaliacoes}
              fonte={previa.reputacao.fonte}
              url={previa.reputacao.url}
            />
          ) : notaFaixa > 0 ? (
            <Etiqueta tom="certo">Avaliação pública: {["", "≤ 2,5", "2,5–3,4", "3,5–3,9", "4,0–4,4", "4,5+"][notaFaixa]} ★</Etiqueta>
          ) : null}
          {previa?.atividade && (
            <Etiqueta tom={previa.atividade.situacao === "ativa" ? "certo" : previa.atividade.situacao === "incerta" ? "neutro" : "atencao"}>
              {
                {
                  ativa: "Em atividade",
                  incerta: "Em atividade: incerto",
                  possivelmente_fechada: "Possivelmente fechado",
                  fechada: "Permanentemente fechado",
                }[previa.atividade.situacao]
              }
              {previa.atividade.ultima_avaliacao
                ? ` · última avaliação em ${previa.atividade.ultima_avaliacao.split("-").reverse().join("/")}`
                : ""}
            </Etiqueta>
          )}
          {previa?.simples && <Etiqueta tom="neutro">Simples Nacional</Etiqueta>}
          {previa?.unidades && previa.unidades > 1 && <Etiqueta tom="azul">{previa.unidades} unidades</Etiqueta>}
          {faixaCapital(previa?.capital) && <Etiqueta tom="neutro">Capital: {faixaCapital(previa?.capital)}</Etiqueta>}
          {(temSite || previa?.site) && <Etiqueta tom="certo">Site no ar</Etiqueta>}
          {(temCardapio || previa?.cardapio) && <Etiqueta tom="certo">Cardápio</Etiqueta>}
          {previa?.sinais?.whatsapp && <Etiqueta tom="certo">WhatsApp no site</Etiqueta>}
          {previa?.sinais?.delivery?.map((d) => <Etiqueta key={d} tom="azul">Delivery: {d}</Etiqueta>)}
          {previa?.sinais?.tech?.slice(0, 3).map((t) => <Etiqueta key={t} tom="neutro">{t}</Etiqueta>)}
          {cliente && <Etiqueta tom="azul">Já é seu cliente</Etiqueta>}
        </div>
        {previa?.sinais?.horario && <p className="apagado">Horário no site: {previa.sinais.horario}</p>}
        {dados && !previa && <p className="nota nota-atencao">Esta empresa pediu para sair da base e não é mais vendida.</p>}
        {erro && <p className="apagado">O nome parcial não pôde ser mostrado agora.</p>}
      </div>
      <Pontuacao n={nota} />
    </header>
  );
}

const PROMESSA: Record<Nivel, string> = {
  essencial: "Nome e CNPJ completos, endereço, porte, abertura e os contatos informados à Receita",
  completo: "Endereço do site, redes, WhatsApp e horário publicados pela empresa",
  vertical: "Cardápio ou produtos com preços, nota e avaliações",
};

/** O que cada nível traz para esta empresa e quanto custa. Nível sem dado não é oferecido. */
function Niveis({ quem: { uf, linha }, titulo, temSite, temVertical, sinais }: { quem: Quem; titulo: string; temSite: boolean; temVertical: boolean; sinais: string[] }) {
  const lotes = carrinho.usar();
  const no = linhasNoCarrinho(lotes, uf).has(linha);
  // Site e cardápio achados pelos robôs depois da montagem da base chegam pela prévia (D1).
  const caminho = `/api/previa?${new URLSearchParams({ uf, l: compactar([linha]) })}`;
  const { dados: previaNiveis } = useRecurso(caminho, () => api<{ empresas: Previa[] }>(caminho));
  const doRobo = previaNiveis?.empresas[0];
  temSite = temSite || Boolean(doRobo?.site);
  temVertical = temVertical || Boolean(doRobo?.cardapio);
  const tem: Record<Nivel, boolean> = { essencial: true, completo: temSite, vertical: temVertical };
  const contatos = sinais.filter((s) => /Telefone|Celular|E-mail/.test(s));
  return (
    <section aria-labelledby="perfil-niveis">
      <h3 id="perfil-niveis">O que vem na compra</h3>
      <ul className="perfil-niveis">
        {NIVEIS.map((n) => (
          <li key={n.id} data-tem={tem[n.id]}>
            <div>
              <strong>{n.nome}</strong>
              <p>
                {tem[n.id] ? `${PROMESSA[n.id]}.` : "Ainda não encontramos estes dados. Se comprar neste nível, paga o que existir."}
                {n.id === "essencial" && ` ${contatos.length ? `Tem: ${contatos.join(", ").toLowerCase()}.` : "Esta não informou telefone nem e-mail."}`}
              </p>
            </div>
            {tem[n.id] && (
              <button
                type="button"
                className={n.id === "essencial" ? "botao" : "botao botao-claro"}
                disabled={no}
                aria-label={`Adicionar no nível ${n.nome} por ${creditos(LEVEL_CREDITS[n.id])}`}
                onClick={() => {
                  const preco = LEVEL_CREDITS[n.id];
                  const entrou = carrinho.adicionar(montarLote({ uf, nome: `${titulo}, 1 empresa`, busca: "", nivel: n.id, creditos: preco }, [linha]));
                  avisar(entrou ? `1 empresa no carrinho por ${creditos(preco)}.` : "O carrinho está cheio.");
                }}
              >
                {no ? "No carrinho" : creditos(LEVEL_CREDITS[n.id])}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="nota nota-certo">
        <strong>{FRASE_DO_PRECO}</strong>
      </p>
    </section>
  );
}

type Aberta = { nivel: number; colunas: string[]; empresa: Celula[]; etiqueta: number };
const SECOES: Array<[titulo: string, campos: string[]]> = [
  ["Cadastro", ["CNPJ", "Razão social", "Atividade", "Tipo de negócio", "CNAE", "Porte", "Abertura", "Capital social", "Unidades", "Matriz ou filial", "Simples Nacional", "Alerta"]],
  ["Endereço", ["Endereço", "Bairro", "Cidade", "UF", "CEP", "Precisão do local", "Setor censitário"]],
  ["Site e redes", ["Site", "Instagram", "Facebook", "Horário", "Faixa de preço", "Tecnologia do site"]],
  ["O que vende", ["Tipo de cozinha", "Cardápio", "Link do cardápio", "Preços do cardápio", "Itens do cardápio", "Produtos citados", "Insumos prováveis"]],
  ["Reputação", ["Nota no mapa", "Avaliações no mapa", "Nota em reclamações"]],
];

function Comprada({ quem, titulo, nota }: Comum) {
  const caminho = `/v1/compras/empresa?${new URLSearchParams({ uf: quem.uf, l: String(quem.linha) })}`;
  const { dados, erro, tentarDeNovo } = useRecurso(caminho, () => api<Aberta>(caminho));
  const lead = useAcompanhamento();
  if (erro) return <Falha mensagem="Não foi possível abrir os dados comprados." aoTentar={tentarDeNovo} />;
  if (!dados) return <Carregando texto="Abrindo os dados comprados" linhas={2} />;
  return <DadosComprados {...dados} titulo={titulo} nota={nota} lead={lead} />;
}

type Lead = ReturnType<typeof useAcompanhamento>;

export function DadosComprados({ colunas, empresa, etiqueta, titulo, nota, lead }: Aberta & { titulo: string; nota?: number; lead: Lead }) {
  const [aberto, setAberto] = useState(false);
  const v = (nome: string) => {
    const x = empresa[colunas.indexOf(nome)];
    return x == null ? "" : typeof x === "number" ? numero(x) : String(x);
  };
  const nome = v("Nome fantasia") || v("Razão social") || titulo;
  const itens = v("Itens do cardápio").split("; ").filter(Boolean);
  const mostrar = (campo: string) => {
    const x = v(campo);
    if (campo === "Bairro" || campo === "Endereço") return capitalizar(x);
    if (/^https:\/\/\S+$/.test(x)) return <Externo url={x} />;
    if (campo === "Itens do cardápio" && itens.length > 6 && !aberto) {
      return (
        <>
          {itens.slice(0, 6).join("; ")}{" "}
          <button type="button" className="ligacao" onClick={() => setAberto(true)}>
            Ver os {numero(itens.length)}
          </button>
        </>
      );
    }
    return x;
  };
  return (
    <>
      <header className="perfil-topo">
        <div>
          <h2>{nome}</h2>
          <p>{v("Tipo de negócio") || v("Atividade")}</p>
          <p className="apagado">{[capitalizar(v("Bairro")), v("Cidade"), v("UF")].filter(Boolean).join(", ")}</p>
        </div>
        {nota !== undefined && <Pontuacao n={nota} />}
      </header>
      {lead.pronto && <SituacaoDoLead visivel nome={nome} estado={lead.de(etiqueta)} aoMudar={(e) => lead.marcar([etiqueta], e)} />}
      <Contatos v={v} />
      {SECOES.map(([secao, campos]) => {
        const itensDaSecao = campos.filter((c) => v(c)).map((c) => [c, mostrar(c)] as const);
        return (
          itensDaSecao.length > 0 && (
            <section key={secao}>
              <h3>{secao}</h3>
              <Dados itens={itensDaSecao} />
            </section>
          )
        );
      })}
    </>
  );
}

const Externo = ({ url }: { url: string }) => (
  <a href={url} target="_blank" rel="noreferrer noopener">
    {url.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "")}
  </a>
);

const digitos = (t: string) => t.replace(/\D/g, "");
/** Celular no Brasil: DDD e nove dígitos começando por 9. */
const ehCelular = (t: string) => /^\d{2}9\d{8}$/.test(digitos(t));

export function Contatos({ v }: { v: (coluna: string) => string }) {
  const fones = [v("Telefone"), v("Telefone 2")].filter(Boolean);
  const email = v("E-mail");
  const zap = digitos(v("WhatsApp no site"));
  const copiar = (texto: string) =>
    navigator.clipboard.writeText(texto).then(
      () => avisar("Copiado."),
      () => avisar("O navegador não deixou copiar."),
    );
  if (!fones.length && !email && !zap) return <p className="apagado">Sem contato informado à Receita Federal.</p>;
  return (
    <div>
      <ul className="contatos-lista">
        {fones.map((f) => (
          <li key={f}>
            <a href={`tel:+55${digitos(f)}`}>
              <Icone nome="telefone" tamanho={18} /> {f}
            </a>
            {ehCelular(f) && (
              <a href={`https://wa.me/55${digitos(f)}`} target="_blank" rel="noreferrer noopener" aria-label={`WhatsApp de ${f}`}>
                WhatsApp
              </a>
            )}
            <button type="button" className="botao-icone" aria-label={`Copiar ${f}`} onClick={() => copiar(f)}>
              <Icone nome="copiar" tamanho={18} />
            </button>
          </li>
        ))}
        {email && (
          <li>
            <a href={`mailto:${email}`}>
              <Icone nome="email" tamanho={18} /> {email}
            </a>
            <button type="button" className="botao-icone" aria-label={`Copiar ${email}`} onClick={() => copiar(email)}>
              <Icone nome="copiar" tamanho={18} />
            </button>
          </li>
        )}
        {zap.length >= 10 && (
          <li>
            <a href={`https://wa.me/${zap.length <= 11 ? "55" : ""}${zap}`} target="_blank" rel="noreferrer noopener">
              <Icone nome="celular" tamanho={18} /> WhatsApp publicado no site
            </a>
          </li>
        )}
      </ul>
      {v("Contato pode ser do contador") && (
        <p className="nota nota-atencao">
          <Icone nome="alerta" /> O contato pode ser do contador: ele se repete em muitas empresas.
        </p>
      )}
    </div>
  );
}

export const PaginaCheia = ({ quem }: { quem: Quem }) => (
  <Link to={`/empresa?q=${escreverQuem(quem)}`} className="botao botao-claro">
    <Icone nome="externo" /> Abrir em página inteira
  </Link>
);
