import { useState } from "react";
import { Icone } from "../componentes/Icone";
import { Pessoa } from "../componentes/Pessoa";
import { Falha } from "../componentes/ui";
import { useAcesso } from "../lib/acesso";
import { api, mensagemDe } from "../lib/api";
import "../estilo/conta.css";

export function Privacidade() {
  const [cnpj, setCnpj] = useState("");
  const [situacao, setSituacao] = useState<"" | "enviando" | "feito">("");
  const [erro, setErro] = useState("");
  const [pessoa, setPessoa] = useState("");
  const { dados: acesso } = useAcesso();

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro("");
    setSituacao("enviando");
    try {
      await api("/v1/optout", { cnpj, pessoa });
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
        Do cadastro público de CNPJ, publicado pela Receita Federal. Telefone e e-mail são os que a própria empresa informou nesse
        cadastro. Moradores, renda e consumo vêm do IBGE. O mapa de fundo é do OpenStreetMap.
      </p>
      <p>
        Quando um dado sai de outro lugar público, como o site da empresa ou uma nota em mapas, guardamos só o que é da empresa e só em
        número: nota e quantidade de avaliações, nunca o texto nem o nome de quem avaliou.
      </p>

      <h2>O que não vendemos</h2>
      <ul className="lista-simples">
        <li>MEI: entra apenas em contagens e nunca aparece em lista, no mapa nem no arquivo.</li>
        <li>Contato de empresário individual: vai sem nome, telefone, e-mail e rua, e com o CNPJ parcial.</li>
        <li>Nome, CPF ou contato de sócios.</li>
      </ul>

      <h2>O que guardamos de quem usa o portal</h2>
      <ul className="lista-simples">
        <li>Um código aleatório neste navegador, para ligar seu saldo e suas compras. Se você entrar com e-mail, também o seu e-mail.</li>
        <li>O que foi pesquisado (setor e lugar), sem ligação com você.</li>
        <li>As compras e as buscas que você salvou.</li>
        <li>A planilha enviada em Minha base não é guardada: o resultado fica só no seu navegador.</li>
        <li>As perguntas ao consultor podem ser processadas pela IA da Cloudflare e não são guardadas por nós.</li>
      </ul>
      <p>O mapa é baixado do OpenFreeMap, que recebe o endereço de internet do seu aparelho e a região que você está vendo.</p>

      <h2 id="remover">Tirar minha empresa da base</h2>
      {situacao === "feito" ? (
        <p className="nota nota-certo" role="status">
          <Icone nome="certo" />
          Pedido registrado. Este CNPJ não é mais vendido e o nome não aparece no portal. Na próxima carga mensal ele sai também das
          contagens.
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
          <Pessoa chave={acesso?.turnstile} aoConfirmar={setPessoa} />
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
