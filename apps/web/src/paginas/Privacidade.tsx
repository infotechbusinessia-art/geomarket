import { useState } from "react";
import { Icone } from "../componentes/Icone";
import { Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";

export function Privacidade() {
  const [cnpj, setCnpj] = useState("");
  const [situacao, setSituacao] = useState<"" | "enviando" | "feito">("");
  const [erro, setErro] = useState("");

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro("");
    setSituacao("enviando");
    try {
      await api("/v1/optout", { cnpj });
      setSituacao("feito");
    } catch (falha) {
      setErro(mensagemDe(falha));
      setSituacao("");
    }
  };

  return (
    <div className="pagina texto">
      <h1>Privacidade e remoção</h1>

      <h2>De onde vêm os dados</h2>
      <p>
        Do cadastro público de CNPJ, publicado pela Receita Federal. Telefone e e-mail são os que a própria
        empresa informou nesse cadastro.
      </p>

      <h2>O que não vendemos</h2>
      <ul className="lista-simples">
        <li>MEI: entra apenas em contagens e nunca aparece em lista ou arquivo.</li>
        <li>Contato de empresário individual: vai sem telefone, sem e-mail e com o CNPJ parcial.</li>
        <li>Nome, CPF ou contato de sócios.</li>
      </ul>

      <h2>O que guardamos de quem usa o portal</h2>
      <p>
        Um código aleatório neste navegador, para ligar seu saldo e suas compras, e o que foi pesquisado
        (setor e cidade), sem nome nem e-mail. A planilha enviada em Minha base não é guardada. As perguntas
        ao consultor podem ser processadas pelo serviço de IA da Cloudflare e não são guardadas por nós.
      </p>

      <h2 id="remover">Tirar minha empresa da base</h2>
      {situacao === "feito" ? (
        <p className="nota nota-certo" role="status">
          <Icone nome="certo" />
          Pedido registrado. Se este CNPJ estava na base, já saiu da busca e dos arquivos.
        </p>
      ) : (
        <form className="remover" onSubmit={enviar}>
          <label htmlFor="cnpj">CNPJ da empresa</label>
          <input
            id="cnpj"
            className="campo"
            autoComplete="off"
            placeholder="00.000.000/0001-00"
            value={cnpj}
            onChange={(e) => setCnpj(e.target.value)}
          />
          {erro && <Falha mensagem={erro} />}
          <button className="botao" disabled={situacao === "enviando" || !cnpj.trim()}>
            {situacao === "enviando" ? "Enviando…" : "Remover da base"}
          </button>
          <p className="apagado">A remoção vale também para as próximas atualizações da base.</p>
        </form>
      )}
    </div>
  );
}
