import { useEffect, useRef, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useConta } from "../lib/conta";
import { contagens } from "../lib/dados";
import { creditos, numero } from "../lib/formato";
import { carrinho, minhaBase } from "../lib/guardado";
import { tituloDe } from "../rotas";
import { Icone, Marca, type NomeIcone } from "./Icone";
import { Avisos } from "./ui";

const MENU: Array<[caminho: string, nome: string, icone: NomeIcone]> = [
  ["/buscar", "Buscar", "buscar"],
  ["/minha-base", "Minha base", "base"],
  ["/carrinho", "Carrinho", "carrinho"],
  ["/compras", "Compras", "compras"],
  ["/consultor", "Consultor", "consultor"],
];

/** Moldura das páginas. `estatica` é usada nas páginas de cidade, que não carregam JavaScript. */
export function Layout({ children, estatica = false }: { children: ReactNode; estatica?: boolean }) {
  const { pathname } = useLocation();
  const itens = carrinho.usar().length;
  const { saldo } = useConta();
  const { dados } = contagens.usar(!estatica);
  const conteudo = useRef<HTMLElement>(null);
  const primeira = useRef(true);

  useEffect(() => {
    if (!dados) return;
    carrinho.conferirVersao(dados.versao);
    minhaBase.conferirVersao(dados.versao);
  }, [dados]);

  useEffect(() => {
    document.title = tituloDe(pathname);
    if (primeira.current) {
      primeira.current = false;
      return;
    }
    window.scrollTo(0, 0);
    conteudo.current?.focus({ preventScroll: true });
  }, [pathname]);

  const menu = (classe: string) => (
    <nav className={classe} aria-label="Principal">
      {MENU.map(([caminho, nome, icone]) => (
        <NavLink key={caminho} to={caminho}>
          <Icone nome={icone} tamanho={22} />
          <span>{nome}</span>
          {caminho === "/carrinho" && itens > 0 && (
            <b className="contador">
              {numero(itens)}
              <span className="so-leitor"> no carrinho</span>
            </b>
          )}
        </NavLink>
      ))}
    </nav>
  );

  return (
    <>
      <a className="pular" href="#conteudo">
        Ir para o conteúdo
      </a>
      <p className="faixa-teste">
        <strong>Versão de teste.</strong> Pix simulado, nada é cobrado.
      </p>
      <header className="topo">
        <div className="topo-dentro">
          <Link to="/" className="marca" aria-label="Info Tech BI Geo Market, início">
            <Marca />
            <span>
              <small>Info Tech BI</small>
              Geo Market
            </span>
          </Link>
          {menu("menu-topo")}
          {estatica ? (
            <Link to="/buscar" className="botao botao-claro">
              Buscar
            </Link>
          ) : (
            <Link to="/creditos" className="saldo">
              <small>Seu saldo</small>
              {saldo === null ? "…" : creditos(saldo)}
            </Link>
          )}
        </div>
      </header>
      <main id="conteudo" ref={conteudo} tabIndex={-1}>
        {children}
      </main>
      <footer className="rodape">
        <div className="rodape-dentro">
          <p>
            <strong>Info Tech BI Geo Market</strong>
            <br />
            Dados do cadastro público de CNPJ da Receita Federal. Amostra de São Paulo.
          </p>
          <nav aria-label="Rodapé">
            <Link to="/creditos">Preços</Link>
            <Link to="/cidades">Cidades</Link>
            <Link to="/privacidade">Privacidade</Link>
            <Link to="/admin">Administração</Link>
          </nav>
        </div>
      </footer>
      {menu("menu-base")}
      <Avisos />
    </>
  );
}
