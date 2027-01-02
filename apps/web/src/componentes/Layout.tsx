import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useConta } from "../lib/conta";
import { creditos, curto, numero } from "../lib/formato";
import { carrinho, lateral, minhaBase, quantasNoCarrinho } from "../lib/guardado";
import { useMidia } from "../lib/midia";
import { atual } from "../lib/pacote";
import { tituloDe } from "../rotas";
import { Icone, Marca, type NomeIcone } from "./Icone";
import { avisar, Avisos, Dialogo } from "./ui";

type Item = [caminho: string, nome: string, icone: NomeIcone];
const BUSCAR: Item = ["/buscar", "Buscar", "buscar"];
const LISTAS: Item = ["/listas", "Listas", "lista"];
const CARRINHO: Item = ["/carrinho", "Carrinho", "carrinho"];
const COMPRAS: Item = ["/compras", "Compras", "compras"];
const BASE: Item = ["/minha-base", "Minha base", "base"];
const CONSULTOR: Item = ["/consultor", "Consultor", "consultor"];
const CREDITOS: Item = ["/creditos", "Créditos", "creditos"];
const CONTA: Item = ["/conta", "Conta", "pessoa"];
const AJUDA: Item = ["/ajuda", "Ajuda", "ajuda"];
/** Só aparece para quem o servidor disse que é admin. É um atalho: quem protege a área é a API. */
const ADMIN: Item = ["/admin", "Admin", "painel"];
const MAIS = [BASE, CONSULTOR, CREDITOS, CONTA, AJUDA];

/** Páginas de leitura, com menu no topo. As outras são de trabalho, com barra lateral no computador. */
const VITRINE = new Set(["/", "/ajuda", "/termos", "/privacidade"]);

/** Moldura das páginas. `estatica` é usada nas páginas de cidade, que não carregam JavaScript. */
export function Layout({ children, estatica = false }: { children: ReactNode; estatica?: boolean }) {
  const { pathname } = useLocation();
  const conteudo = useRef<HTMLElement>(null);
  const primeira = useRef(true);
  const vitrine = estatica || VITRINE.has(pathname);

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

  const principal = (
    <main id="conteudo" ref={conteudo} tabIndex={-1}>
      {children}
    </main>
  );
  return (
    <>
      <a className="pular" href="#conteudo">
        Ir para o conteúdo
      </a>
      <p className="faixa-teste">
        <strong>Versão de teste.</strong> Pix simulado, nada é cobrado.
      </p>
      {vitrine ? (
        <>
          <Topo estatica={estatica} menu />
          {principal}
          <Rodape />
        </>
      ) : (
        <Ferramenta>
          <Topo estatica={estatica} />
          {principal}
          <Rodape curto />
        </Ferramenta>
      )}
      <MenuDeBaixo estatica={estatica} atual={pathname} />
      <Avisos />
    </>
  );
}

const logotipo = (
  <Link to="/" className="marca" aria-label="Info Tech BI Geo Market, início">
    <Marca />
    <span>
      <small>Info Tech BI</small>{" "}
      Geo Market
    </span>
  </Link>
);

function Topo({ estatica, menu = false }: { estatica: boolean; menu?: boolean }) {
  const { saldo, admin } = useConta();
  return (
    <header className="topo">
      <div className="topo-dentro">
        {logotipo}
        {menu && (
          <nav className="menu-topo" aria-label="Principal">
            <Link to="/buscar">Buscar empresas</Link>
            <Link to="/minha-base">Minha base</Link>
            <Link to="/creditos">Preços</Link>
            <a href="/cidades">Cidades</a>
            <Link to="/ajuda">Ajuda</Link>
            {admin && <Link to="/admin">Admin</Link>}
          </nav>
        )}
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
  );
}

function NoCarrinho() {
  const itens = quantasNoCarrinho(carrinho.usar());
  if (!itens) return null;
  return (
    <b className="contador">
      {curto(itens)}
      <span className="so-leitor"> no carrinho</span>
    </b>
  );
}

function Ferramenta({ children }: { children: ReactNode }) {
  const { saldo, admin } = useConta();
  const larga = useMidia("(min-width: 1440px)");
  const escolha = lateral.usar();
  const recolhida = escolha ? escolha === "recolhida" : !larga;
  const item = ([caminho, nome, icone]: Item, extra?: ReactNode) => (
    <NavLink key={caminho} to={caminho} title={recolhida ? nome : undefined}>
      <Icone nome={icone} tamanho={22} />
      <span>{nome}</span>
      {extra}
    </NavLink>
  );
  return (
    <div className="app" data-lateral={recolhida ? "recolhida" : "aberta"}>
      <aside className="lateral">
        {logotipo}
        <nav aria-label="Principal">
          {[BUSCAR, LISTAS].map((x) => item(x))}
          {item(CARRINHO, <NoCarrinho />)}
          {[COMPRAS, BASE, CONSULTOR].map((x) => item(x))}
          {admin && item(ADMIN)}
        </nav>
        <div className="lateral-fim">
          <nav aria-label="Conta e ajuda">
            {item(CREDITOS, <span className="valor">{saldo === null ? "…" : numero(saldo)}</span>)}
            {item(CONTA)}
            {item(AJUDA)}
          </nav>
          <button type="button" className="recolher" aria-expanded={!recolhida} onClick={() => lateral.salvar(recolhida ? "aberta" : "recolhida")}>
            <Icone nome="recolher" tamanho={22} />
            <span>{recolhida ? "Abrir menu" : "Recolher menu"}</span>
          </button>
        </div>
      </aside>
      <div className="app-corpo">{children}</div>
    </div>
  );
}

function MenuDeBaixo({ estatica, atual: aqui }: { estatica: boolean; atual: string }) {
  const [aberto, setAberto] = useState(false);
  const { saldo, admin } = useConta();
  const mais = admin ? [...MAIS, ADMIN] : MAIS;
  useEffect(() => setAberto(false), [aqui]);
  return (
    <>
      <nav className="menu-base" aria-label="Menu do celular">
        {[BUSCAR, LISTAS, CARRINHO, COMPRAS].map(([caminho, nome, icone]) => (
          <NavLink key={caminho} to={caminho}>
            <Icone nome={icone} tamanho={22} />
            <span>{nome}</span>
            {caminho === "/carrinho" && <NoCarrinho />}
          </NavLink>
        ))}
        {estatica ? (
          <Link to="/ajuda">
            <Icone nome="ajuda" tamanho={22} />
            <span>Ajuda</span>
          </Link>
        ) : (
          <button type="button" aria-haspopup="dialog" data-ativo={mais.some(([c]) => c === aqui)} onClick={() => setAberto(true)}>
            <Icone nome="outros" tamanho={22} />
            <span>Mais</span>
          </button>
        )}
      </nav>
      {!estatica && (
        <Dialogo aberto={aberto} titulo="Mais" aoFechar={() => setAberto(false)}>
          <nav className="mais-links" aria-label="Mais telas">
            {mais.map(([caminho, nome, icone]) => (
              <Link key={caminho} to={caminho} onClick={() => setAberto(false)}>
                <Icone nome={icone} tamanho={22} />
                {nome}
                {caminho === "/creditos" && saldo !== null && <small>{creditos(saldo)}</small>}
              </Link>
            ))}
          </nav>
        </Dialogo>
      )}
    </>
  );
}

function Rodape({ curto: soLinks = false }: { curto?: boolean }) {
  const { admin } = useConta();
  return (
    <footer className="rodape">
      <div className="rodape-dentro">
        {!soLinks && (
          <p>
            <strong>Info Tech BI Geo Market</strong>
            <br />
            Dados públicos da Receita Federal e do IBGE.
          </p>
        )}
        <nav aria-label="Rodapé">
          {!soLinks && (
            <>
              <Link to="/creditos">Preços</Link>
              <Link to="/listas">Buscas salvas</Link>
              <Link to="/conta">Conta</Link>
            </>
          )}
          <a href="/cidades">Cidades</a>
          {!soLinks && <Link to="/ajuda">Ajuda</Link>}
          <Link to="/termos">Termos</Link>
          <Link to="/privacidade">Privacidade</Link>
          {admin && <Link to="/admin">Admin</Link>}
        </nav>
      </div>
    </footer>
  );
}
