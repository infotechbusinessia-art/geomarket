import { deBase64, LEVEL_CREDITS, paraBase64, UFS, type Nivel } from "@infotech/core";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FRASE_DO_PRECO } from "../componentes/Levar";
import { Icone } from "../componentes/Icone";
import { avisar, Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";
import { useCompradas } from "../lib/compradas";
import { acharNaUf, tamanhoDaUf } from "../lib/etiquetas";
import { creditos, empresas, numero } from "../lib/formato";
import { carrinho, linhasDaMinhaBase, linhasNoCarrinho, minhaBase } from "../lib/guardado";
import { montarLote } from "../lib/lote";
import { atual } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import "../estilo/conta.css";

const POR_ENVIO = 5000;
const MAX_CNPJS = 50_000;

export function MinhaBase() {
  const base = minhaBase.usar();
  const [params] = useSearchParams();
  const [texto, setTexto] = useState("");
  const [lendo, setLendo] = useState(false);
  const [erro, setErro] = useState("");

  const enviarCnpjs = async (nome: string, ler: () => Promise<string[]>) => {
    setErro("");
    setLendo(true);
    try {
      const cnpjs = await ler().catch(() => {
        throw new Error("arquivo");
      });
      if (!cnpjs.length) {
        setErro("Não encontramos nenhum CNPJ válido. Confira se a planilha tem uma coluna de CNPJ com 14 dígitos.");
        return;
      }
      if (cnpjs.length > MAX_CNPJS) {
        setErro(`A lista tem ${numero(cnpjs.length)} CNPJs. O limite é ${numero(MAX_CNPJS)} por vez.`);
        return;
      }
      const partes: Uint8Array[] = [];
      for (let i = 0; i < cnpjs.length; i += POR_ENVIO) {
        partes.push(deBase64((await api<{ etiquetas: string }>("/v1/dedupe", { cnpjs: cnpjs.slice(i, i + POR_ENVIO) })).etiquetas));
      }
      const etiquetas = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
      let onde = 0;
      for (const p of partes) {
        etiquetas.set(p, onde);
        onde += p.length;
      }
      minhaBase.salvar({ versao: (await atual()).versao, nome, validos: cnpjs.length, etiquetas: paraBase64(etiquetas), ufs: {} });
      setTexto("");
    } catch (e) {
      setErro(
        (e as Error).message === "arquivo"
          ? "Não foi possível ler este arquivo. Use Excel (.xlsx) ou CSV; se for .xls antigo, salve como .xlsx."
          : mensagemDe(e),
      );
    } finally {
      setLendo(false);
    }
  };

  const enviar = (arquivo: File | undefined) => {
    if (!arquivo) return;
    void enviarCnpjs(arquivo.name, async () => (await import("../lib/cnpjs")).lerArquivo(arquivo));
  };

  return (
    <div className="pagina">
      <h1>Minha base</h1>
      <p className="secao-texto">
        Envie sua lista de clientes para não pagar por quem você já conhece, ver onde eles estão no mapa e completar os dados deles.
      </p>

      {base && (
        <section className="cartao resultado-base" aria-live="polite">
          <p className="apagado">{base.nome}</p>
          <p>
            <strong>{numero(base.validos)} CNPJs válidos.</strong> Agora escolha em que estados procurar.
          </p>
          <Comparar inicial={params.get("uf") ?? "SP"} />
          <button type="button" className="botao botao-texto" onClick={minhaBase.apagar}>
            Apagar minha base
          </button>
        </section>
      )}
      {base && Object.values(base.ufs).length > 0 && <Caminhos ufs={Object.entries(base.ufs)} />}

      {erro && <Falha mensagem={erro} />}

      <label
        className={`soltar${lendo ? " soltar-lendo" : ""}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          enviar(e.dataTransfer.files[0]);
        }}
      >
        <input
          type="file"
          accept=".xlsx,.csv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={lendo}
          onChange={(e) => {
            enviar(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Icone nome="arquivo" tamanho={28} />
        <strong>{lendo ? "Lendo…" : base ? "Enviar outra planilha" : "Escolher planilha"}</strong>
        <span>Excel (.xlsx) ou CSV com uma coluna de CNPJ</span>
      </label>

      <form
        className="colar"
        onSubmit={(e) => {
          e.preventDefault();
          void enviarCnpjs("Lista colada", async () => {
            const { extrairCnpjs, linhasDeTexto } = await import("../lib/cnpjs");
            return extrairCnpjs(linhasDeTexto(texto));
          });
        }}
      >
        <label htmlFor="colar">Ou cole os CNPJs, um por linha</label>
        <textarea
          id="colar"
          className="campo"
          rows={4}
          placeholder="00.000.000/0001-00"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <button className="botao botao-claro" disabled={lendo || !texto.trim()}>
          Usar esta lista
        </button>
      </form>

      <p className="nota">
        A planilha é aberta no seu aparelho. Só os números de CNPJ vão ao servidor, que devolve um código para cada um e não guarda
        nada. A comparação acontece aqui, e o resultado fica neste navegador até você apagar.
      </p>
    </div>
  );
}

function Comparar({ inicial }: { inicial: string }) {
  const base = minhaBase.usar()!;
  const [uf, setUf] = useState(UFS[inicial] ? inicial : "SP");
  const [andamento, setAndamento] = useState<number | null>(null);
  const [erro, setErro] = useState(false);
  const { dados: bytes } = useRecurso(`etiquetas:${uf}`, () => tamanhoDaUf(uf));

  const comparar = async () => {
    setErro(false);
    setAndamento(0);
    try {
      const linhas = await acharNaUf(uf, base.etiquetas, setAndamento);
      minhaBase.guardarUf(uf, linhas);
    } catch (e) {
      console.error(e);
      setErro(true);
    } finally {
      setAndamento(null);
    }
  };

  return (
    <>
      <div className="comparar">
        <label className="grupo">
          Estado
          <select className="campo" value={uf} disabled={andamento !== null} onChange={(e) => setUf(e.target.value)}>
            {Object.entries(UFS)
              .sort(([, a], [, b]) => a.nome.localeCompare(b.nome, "pt-BR"))
              .map(([sigla, { nome }]) => (
                <option key={sigla} value={sigla}>
                  {nome}
                </option>
              ))}
          </select>
        </label>
        <button type="button" className="botao botao-claro" disabled={andamento !== null} onClick={comparar}>
          {andamento === null ? `Comparar${bytes ? ` (${Math.max(0.1, bytes / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB)` : ""}` : `Comparando ${Math.round(andamento * 100)}%`}
        </button>
      </div>
      {erro && <Falha mensagem="A comparação parou no meio. Confira a internet e tente de novo." />}
      <ul className="itens">
        {Object.entries(base.ufs).map(([sigla, { n }]) => (
          <li key={sigla}>
            <div>
              <strong>{UFS[sigla]!.nome}</strong>
              <span>{n ? `${empresas(n)} da sua lista ${n === 1 ? "está" : "estão"} no portal.` : "Nenhuma empresa da sua lista está à venda aqui."}</span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** O que dá para fazer com a base: achar quem falta ou só atualizar quem já é cliente. */
function Caminhos({ ufs }: { ufs: Array<[string, { n: number }]> }) {
  const comClientes = ufs.filter(([, { n }]) => n > 0);
  return (
    <div className="caminhos">
      <section className="cartao">
        <h2>Achar empresas novas</h2>
        <p>Quem já é seu cliente fica de fora das suas escolhas e aparece marcado na lista e no mapa.</p>
        <Link to={`/buscar?uf=${ufs[0]![0]}`} className="botao">
          Buscar empresas novas
        </Link>
      </section>
      <section className="cartao">
        <h2>Só enriquecer meus clientes</h2>
        <p>Receba telefone, e-mail, site, redes, cardápio e nota de quem já está na sua lista. Nenhuma empresa nova entra.</p>
        {comClientes.length ? (
          <ul className="itens">
            {comClientes.map(([uf, { n }]) => (
              <li key={uf}>
                <div>
                  <strong>
                    {UFS[uf]!.nome}: {empresas(n)}
                  </strong>
                  <Completar uf={uf} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="apagado">Nenhum cliente seu foi achado nos estados comparados.</p>
        )}
        <p className="apagado">{FRASE_DO_PRECO} O valor final sai no carrinho.</p>
      </section>
    </div>
  );
}

/** Vender só o que falta: os dados atuais de quem já é cliente. */
function Completar({ uf }: { uf: string }) {
  const base = minhaBase.usar();
  const lotes = carrinho.usar();
  const compradas = useCompradas(uf);
  const [nivel, setNivel] = useState<Nivel>("completo");
  const noCarrinho = linhasNoCarrinho(lotes, uf);
  const linhas = [...(linhasDaMinhaBase(base, uf) ?? [])].filter((l) => !compradas.has(l) && !noCarrinho.has(l));
  if (!linhas.length) return <span className="apagado">Os dados deles já são seus ou estão no carrinho.</span>;
  const teto = linhas.length * LEVEL_CREDITS[nivel];
  return (
    <span className="completar">
      <label>
        <span className="so-leitor">Nível dos dados em {UFS[uf]!.nome}</span>
        <select className="campo" value={nivel} onChange={(e) => setNivel(e.target.value as Nivel)}>
          <option value="essencial">Essencial</option>
          <option value="completo">Completo</option>
          <option value="vertical">Vertical</option>
        </select>
      </label>
      <button
        type="button"
        className="botao botao-claro"
        onClick={() => {
          const entrou = carrinho.adicionar(
            montarLote({ uf, nome: `Dados dos meus clientes · ${UFS[uf]!.nome}`, busca: "", nivel, creditos: teto }, linhas),
          );
          avisar(entrou ? "No carrinho. O preço final sai lá: empresa sem site ou nota paga menos." : "Passa do limite do carrinho. Compre o que já está nele e volte aqui.");
        }}
      >
        Completar os dados, até {creditos(teto)}
      </button>
    </span>
  );
}
