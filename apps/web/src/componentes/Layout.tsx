import { useEffect, useRef, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useConta } from "../lib/conta";
import { creditos, curto } from "../lib/formato";
import { carrinho, minhaBase, quantasNoCarrinho } from "../lib/guardado";
import { atual } from "../lib/pacote";
import { tituloDe } from "../rotas";
import { Icone, Marca, type NomeIcone } from "./Icone";
import { avisar, Avisos } from "./ui";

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
  const itens = quantasNoCarrinho(carrinho.usar());
  const { saldo } = useConta();
  const conteudo = useRef<HTMLElement>(null);
  const primeira = useRef(true);

  useEffect(() => {
    if (estatica) return;
    atual().then(
      ({ versao }) => {
        minhaBase.conferirVersao(versao);
        if (!carrinho.conferirVersao(versao)) avisar("A base foi atualizada e o carrinho foi esvaziado. Refaça a busca.");
      },
      () => {},
    );
  }, [estatica]);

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
              {curto(itens)}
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
            Dados públicos da Receita Federal e do IBGE.
          </p>
          <nav aria-label="Rodapé">
            <Link to="/creditos">Preços</Link>
            <Link to="/listas">Buscas salvas</Link>
            <Link to="/conta">Conta</Link>
            <a href="/cidades">Cidades</a>
            <Link to="/ajuda">Ajuda</Link>
            <Link to="/termos">Termos</Link>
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
