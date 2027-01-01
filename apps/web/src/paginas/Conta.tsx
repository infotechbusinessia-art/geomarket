import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { Pessoa } from "../componentes/Pessoa";
import { avisar, Carregando, Falha } from "../componentes/ui";
import { useAcesso, type Acesso } from "../lib/acesso";
import { api, mensagemDe } from "../lib/api";
import { useConta } from "../lib/conta";
import "../estilo/conta.css";

export function Conta() {
  const [params] = useSearchParams();
  const navegar = useNavigate();
  const { atualizar } = useConta();
  const [vez, setVez] = useState(0);
  const { dados, erro, tentarDeNovo } = useAcesso(vez);
  // Só caminhos do próprio site.
  const volta = /^\/[a-z-]*$/.test(params.get("volta") ?? "") ? params.get("volta") : null;

  const mudou = (texto: string) => {
    avisar(texto);
    atualizar();
    if (volta) navegar(volta);
    else setVez((v) => v + 1);
  };

  return (
    <div className="pagina texto">
      <h1>Conta</h1>
      {erro ? (
        <Falha mensagem="Não foi possível abrir sua conta." aoTentar={tentarDeNovo} />
      ) : !dados ? (
        <Carregando linhas={2} />
      ) : (
        <>
          {dados.email ? (
            <Dentro email={dados.email} aoMudar={mudou} />
          ) : dados.login === "email" ? (
            <PorEmail acesso={dados} aoMudar={mudou} />
          ) : (
            <p className="secao-texto">
              Nesta versão de teste você não precisa de cadastro: saldo, compras e buscas salvas ficam ligados a este navegador. Para usar
              em outro aparelho, gere um código pessoal aqui e digite lá.
            </p>
          )}
          {(dados.aberta || dados.login === "aparelho") && <GerarCodigo />}
          {!dados.email && <UsarCodigo acesso={dados} aoMudar={mudou} />}
        </>
      )}
      <p className="acoes">
        <Link to="/compras" className="botao botao-claro">
          Minhas compras
        </Link>
        <Link to="/listas" className="botao botao-claro">
          Buscas salvas
        </Link>
      </p>
    </div>
  );
}

function Dentro({ email, aoMudar }: { email: string; aoMudar: (texto: string) => void }) {
  return (
    <section className="cartao conta-email">
      <p>
        Você entrou com <strong>{email}</strong>.
      </p>
      <button
        type="button"
        className="botao botao-claro"
        onClick={() =>
          api("/v1/sair", {}).then(
            () => aoMudar("Você saiu da conta."),
            (e) => avisar(mensagemDe(e)),
          )
        }
      >
        Sair
      </button>
    </section>
  );
}

function PorEmail({ acesso, aoMudar }: { acesso: Acesso; aoMudar: (texto: string) => void }) {
  const [email, setEmail] = useState("");
  const [enviado, setEnviado] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [pessoa, setPessoa] = useState("");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro("");
    setOcupado(true);
    try {
      if (!enviado) {
        await api("/v1/entrar/codigo", { email, pessoa });
        setEnviado(true);
      } else {
        await api("/v1/entrar", { email, codigo });
        aoMudar("Você entrou.");
      }
    } catch (falha) {
      setErro(mensagemDe(falha));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="cartao formulario" onSubmit={enviar}>
      <h2>Entrar ou criar conta</h2>
      <p>Sem senha: enviamos um código de seis números para o seu e-mail. Conta nova ganha créditos para testar.</p>
      <label>
        E-mail
        <input
          className="campo"
          type="email"
          autoComplete="email"
          required
          readOnly={enviado}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      {enviado ? (
        <label>
          Código que chegou no e-mail
          <input
            className="campo"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*\d{6}\s*"
            required
            autoFocus
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
          />
        </label>
      ) : (
        <Pessoa chave={acesso.turnstile} aoConfirmar={setPessoa} />
      )}
      {erro && <Falha mensagem={erro} />}
      <button className="botao botao-grande" disabled={ocupado}>
        {ocupado ? "Aguarde…" : enviado ? "Entrar" : "Enviar código"}
      </button>
      {enviado && (
        <button type="button" className="botao botao-claro" onClick={() => setEnviado(false)}>
          Usar outro e-mail ou reenviar
        </button>
      )}
      <p className="apagado">
        Ao entrar, você aceita os <Link to="/termos">termos de uso</Link>.
      </p>
    </form>
  );
}

function GerarCodigo() {
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState("");
  return (
    <section className="cartao formulario">
      <h2>Usar em outro aparelho</h2>
      {codigo ? (
        <>
          <p className="codigo">{codigo}</p>
          <p className="nota nota-atencao">
            <Icone nome="alerta" />
            Quem tiver este código abre sua conta. Anote agora: ele não aparece de novo, e gerar outro cancela este.
          </p>
          <button
            type="button"
            className="botao botao-claro"
            onClick={() => navigator.clipboard.writeText(codigo).then(() => avisar("Código copiado."), () => avisar("Não foi possível copiar. Anote o código."))}
          >
            Copiar
          </button>
        </>
      ) : (
        <>
          <p>O código pessoal abre esta mesma conta, com saldo e compras, em outro celular ou computador.</p>
          {erro && <Falha mensagem={erro} />}
          <button
            type="button"
            className="botao botao-claro"
            onClick={() =>
              api<{ codigo: string }>("/v1/conta/codigo-pessoal", {}).then(
                (r) => setCodigo(r.codigo),
                (e) => setErro(mensagemDe(e)),
              )
            }
          >
            Gerar código pessoal
          </button>
        </>
      )}
    </section>
  );
}

function UsarCodigo({ acesso, aoMudar }: { acesso: Acesso; aoMudar: (texto: string) => void }) {
  const [codigo, setCodigo] = useState("");
  const [pessoa, setPessoa] = useState("");
  const [erro, setErro] = useState("");
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro("");
    try {
      await api("/v1/entrar/codigo-pessoal", { codigo, pessoa });
      aoMudar("Conta aberta neste aparelho.");
    } catch (falha) {
      setErro(mensagemDe(falha));
    }
  };
  return (
    <form className="cartao formulario" onSubmit={enviar}>
      <h2>Já tenho um código pessoal</h2>
      <label>
        Código de 20 letras e números
        <input
          className="campo"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
        />
      </label>
      <Pessoa chave={acesso.turnstile} aoConfirmar={setPessoa} />
      {erro && <Falha mensagem={erro} />}
      <button className="botao botao-claro" disabled={codigo.replace(/[^a-z0-9]/gi, "").length !== 20}>
        Abrir conta
      </button>
      {acesso.aberta && <p className="apagado">Este aparelho passa a usar a conta do código e deixa a atual.</p>}
    </form>
  );
}
