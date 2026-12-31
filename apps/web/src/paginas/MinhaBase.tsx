import { nomeDoSetor } from "@infotech/core";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { avisar, Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";
import { contagens } from "../lib/dados";
import { empresas, numero, plural } from "../lib/formato";
import { carrinho, minhaBase, type MinhaBase as Base } from "../lib/guardado";

const POR_ENVIO = 5000;
const MAX_CNPJS = 50_000;

export function MinhaBase() {
  const { dados } = contagens.usar();
  const base = minhaBase.usar();
  const itens = carrinho.usar();
  const [texto, setTexto] = useState("");
  const [lendo, setLendo] = useState(false);
  const [erro, setErro] = useState("");

  const comparar = async (nome: string, ler: () => Promise<string[]>) => {
    setErro("");
    setLendo(true);
    try {
      const cnpjs = await ler().catch(() => {
        throw new Error("arquivo");
      });
      if (!cnpjs.length) {
        setErro(
          "Não encontramos nenhum CNPJ válido. Confira se a planilha tem uma coluna de CNPJ com 14 dígitos.",
        );
        return;
      }
      if (cnpjs.length > MAX_CNPJS) {
        setErro(`A lista tem ${numero(cnpjs.length)} CNPJs. O limite é ${numero(MAX_CNPJS)} por vez.`);
        return;
      }
      const encontradas: Base["encontradas"] = [];
      for (let i = 0; i < cnpjs.length; i += POR_ENVIO) {
        const r = await api<{ encontradas: Base["encontradas"] }>("/v1/dedupe", {
          cnpjs: cnpjs.slice(i, i + POR_ENVIO),
        });
        encontradas.push(...r.encontradas);
      }
      minhaBase.salvar({ versao: dados?.versao ?? "", nome, lidos: cnpjs.length, encontradas });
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
    void comparar(arquivo.name, async () => (await import("../lib/cnpjs")).lerArquivo(arquivo));
  };

  const repetidas = base ? itens.filter((i) => base.encontradas.some((e) => e.id === i.id)) : [];

  return (
    <div className="pagina">
      <h1>Minha base</h1>
      <p className="secao-texto">
        Envie sua lista de clientes e não gaste créditos com empresas que você já conhece.
      </p>

      {base && (
        <section className="cartao resultado-base" aria-live="polite">
          <p className="apagado">{base.nome}</p>
          <dl className="numeros">
            <div>
              <dt>CNPJs válidos na sua lista</dt>
              <dd>{numero(base.lidos)}</dd>
            </div>
            <div>
              <dt>Também estão no portal</dt>
              <dd>{numero(base.encontradas.length)}</dd>
            </div>
          </dl>
          {base.encontradas.length ? (
            <>
              <p>
                {plural(base.encontradas.length, "empresa aparece", "empresas aparecem")} na busca com
                o aviso “Na sua base” e não {base.encontradas.length === 1 ? "entra" : "entram"} quando
                você adiciona todas.
              </p>
              {dados && <Onde base={base} dados={dados} />}
            </>
          ) : (
            <p>Nenhuma empresa da sua lista está à venda aqui: tudo o que você comprar será novo.</p>
          )}
          <div className="acoes">
            {repetidas.length > 0 && (
              <button
                type="button"
                className="botao"
                onClick={() => {
                  carrinho.remover(repetidas.map((i) => i.id));
                  avisar(`${empresas(repetidas.length)} fora do carrinho.`);
                }}
              >
                Tirar {empresas(repetidas.length)} do carrinho
              </button>
            )}
            <Link to="/buscar" className={repetidas.length ? "botao botao-claro" : "botao"}>
              Buscar empresas novas
            </Link>
            <button type="button" className="botao botao-texto" onClick={minhaBase.apagar}>
              Apagar minha base
            </button>
          </div>
        </section>
      )}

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
        <strong>{lendo ? "Lendo e comparando…" : base ? "Enviar outra planilha" : "Escolher planilha"}</strong>
        <span>Excel (.xlsx) ou CSV com uma coluna de CNPJ</span>
      </label>

      <form
        className="colar"
        onSubmit={(e) => {
          e.preventDefault();
          void comparar("Lista colada", async () => {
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
          Comparar lista
        </button>
      </form>

      <p className="nota">
        A planilha é aberta no seu aparelho. Só os números de CNPJ são enviados para a comparação e nada
        fica guardado no servidor. O resultado fica salvo neste navegador até você apagar.
      </p>
    </div>
  );
}

function Onde({ base, dados }: { base: Base; dados: import("@infotech/core").Contagens }) {
  const grupos = new Map<string, number>();
  for (const e of base.encontradas) {
    const chave = `${nomeDoSetor(dados, e.cnae.slice(0, 2))} · ${dados.cidades[e.municipio]?.[0]}`;
    grupos.set(chave, (grupos.get(chave) ?? 0) + 1);
  }
  const ordem = [...grupos].sort((a, b) => b[1] - a[1]);
  return (
    <ul className="lista-simples">
      {ordem.slice(0, 5).map(([nome, n]) => (
        <li key={nome}>
          {nome}: {n}
        </li>
      ))}
      {ordem.length > 5 && <li>e mais {ordem.length - 5} combinações de setor e cidade</li>}
    </ul>
  );
}
