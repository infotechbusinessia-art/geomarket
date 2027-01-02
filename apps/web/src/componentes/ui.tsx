import { useEffect, useRef, useState, type ReactNode } from "react";
import { faixaDaNota, NOME_DA_FAIXA } from "../lib/ficha";
import { Icone, type NomeIcone } from "./Icone";

export function Carregando({ texto = "Carregando…", linhas = 3 }: { texto?: string; linhas?: number }) {
  return (
    <div className="carregando" role="status">
      <span className="so-leitor">{texto}</span>
      {Array.from({ length: linhas }, (_, i) => (
        <div key={i} className="osso" />
      ))}
    </div>
  );
}

export function Estado({
  icone,
  titulo,
  children,
  acao,
}: {
  icone: NomeIcone;
  titulo: string;
  children?: ReactNode;
  acao?: ReactNode;
}) {
  return (
    <div className="estado">
      <span className="estado-icone">
        <Icone nome={icone} tamanho={26} />
      </span>
      <h2>{titulo}</h2>
      {children && <p>{children}</p>}
      {acao}
    </div>
  );
}

export function Falha({ mensagem, aoTentar }: { mensagem: string; aoTentar?: () => void }) {
  return (
    <div className="nota nota-erro" role="alert">
      <Icone nome="alerta" />
      <div>
        <p>{mensagem}</p>
        {aoTentar && (
          <button type="button" className="botao botao-claro" onClick={aoTentar}>
            Tentar de novo
          </button>
        )}
      </div>
    </div>
  );
}

export function Dialogo({
  aberto,
  titulo,
  aoFechar,
  gaveta = false,
  children,
}: {
  aberto: boolean;
  titulo: string;
  aoFechar: () => void;
  /** No computador, abre encostado à direita e deixa a lista à vista. */
  gaveta?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (aberto && !d.open) d.showModal();
    if (!aberto && d.open) d.close();
  }, [aberto]);

  return (
    <dialog
      ref={ref}
      className={gaveta ? "dialogo gaveta" : "dialogo"}
      aria-label={titulo}
      onClose={aoFechar}
      onClick={(e) => e.target === ref.current && ref.current.close()}
    >
      {aberto && (
        <div className="dialogo-corpo">
          <header className="dialogo-topo">
            <h2>{titulo}</h2>
            <button type="button" className="botao-icone" aria-label="Fechar" onClick={aoFechar}>
              <Icone nome="fechar" />
            </button>
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}

export type Tom = "neutro" | "certo" | "atencao" | "erro" | "azul";

/** Marca curta. O texto sempre vai junto do ícone: cor sozinha não informa. */
export function Etiqueta({ tom = "neutro", icone, children, titulo }: { tom?: Tom; icone?: NomeIcone; children: ReactNode; titulo?: string }) {
  return (
    <span className={`etiqueta etiqueta-${tom}`} title={titulo}>
      {icone && <Icone nome={icone} tamanho={14} />}
      {children}
    </span>
  );
}

/** Filtro ligado, que sai com um toque. */
export function FiltroAtivo({ nome, aoTirar }: { nome: string; aoTirar: () => void }) {
  return (
    <button type="button" className="ficha-filtro" onClick={aoTirar} aria-label={`Tirar filtro: ${nome}`}>
      {nome}
      <Icone nome="fechar" tamanho={14} />
    </button>
  );
}

export function Pontuacao({ n }: { n: number }) {
  const faixa = faixaDaNota(n);
  return (
    <span className={`pontuacao pontuacao-${faixa}`}>
      <span className="so-leitor">Pontuação </span>
      <b>{n}</b>
      {NOME_DA_FAIXA[faixa]}
    </span>
  );
}

const SITUACOES = {
  achou: ["certo", "Encontrado"],
  nao_achou: ["tracinho", "Não encontrado"],
  atencao: ["alerta", "Atenção"],
  pendente: ["relogio", "Na fila"],
  nao_verificada: ["relogio", "Ainda não verificada"],
  erro: ["alerta", "Erro"],
  bloqueada: ["alerta", "Fonte bloqueou"],
} as const satisfies Record<string, readonly [NomeIcone, string]>;
export type NomeSituacao = keyof typeof SITUACOES;

export function SituacaoFrente({ situacao, texto }: { situacao: string; texto?: string }) {
  const [icone, nome] = SITUACOES[situacao as NomeSituacao] ?? (["tracinho", situacao] as const);
  const cor = situacao === "bloqueada" ? "erro" : situacao === "nao_verificada" ? "nao_achou" : situacao;
  return (
    <span className={`situacao situacao-${cor}`}>
      <Icone nome={icone} tamanho={16} />
      {texto ?? nome}
    </span>
  );
}

/** Painel de números. */
export function Numeros({ itens }: { itens: ReadonlyArray<readonly [nome: string, valor: ReactNode, nota?: ReactNode]> }) {
  return (
    <dl className="numeros">
      {itens.map(([nome, valor, nota]) => (
        <div key={nome}>
          <dt>{nome}</dt>
          <dd>{valor}</dd>
          {nota && <dd className="numero-nota">{nota}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Pares de nome e valor; o que está vazio não aparece. */
export function Dados({ itens }: { itens: ReadonlyArray<readonly [nome: string, valor: ReactNode]> }) {
  return (
    <dl className="dados">
      {itens
        .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false)
        .map(([nome, valor]) => (
          <div key={nome}>
            <dt>{nome}</dt>
            <dd>{valor}</dd>
          </div>
        ))}
    </dl>
  );
}

let mostrar: (texto: string) => void = () => {};
/** Confirmação curta no rodapé da tela. */
export const avisar = (texto: string) => mostrar(texto);

export function Avisos() {
  const [aviso, setAviso] = useState<{ texto: string; n: number } | null>(null);
  useEffect(() => {
    mostrar = (texto) => setAviso((a) => ({ texto, n: (a?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 5000);
    return () => clearTimeout(t);
  }, [aviso]);
  return (
    <div className="avisos" role="status">
      {aviso && (
        <p key={aviso.n} className="aviso">
          {aviso.texto}
        </p>
      )}
    </div>
  );
}

const NOME_FONTE_REP: Record<string, string> = {
  google_maps: "Google Maps",
  reclame_aqui: "Reclame Aqui",
  tripadvisor: "TripAdvisor",
  ifood: "iFood",
  facebook: "Facebook",
  yelp: "Yelp",
  tavily: "Busca pública",
  publica: "Avaliação pública",
};

/** Estrelas visuais + nota numérica + quantidade de avaliações + fonte. */
export function Estrelas({
  nota,
  avaliacoes,
  fonte,
  url,
  compacto = false,
}: {
  nota: number;
  avaliacoes?: number | null;
  fonte?: string | null;
  url?: string | null;
  compacto?: boolean;
}) {
  const n = Math.max(0, Math.min(5, nota));
  const cheias = Math.floor(n);
  const meia = n - cheias >= 0.4;
  const rotuloFonte = fonte ? (NOME_FONTE_REP[fonte] ?? fonte) : null;
  return (
    <span className={compacto ? "estrelas estrelas-compacto" : "estrelas"} aria-label={`Nota ${n.toFixed(1).replace(".", ",")} de 5`}>
      <span className="estrelas-icones" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((idx) => (
          <svg key={idx} viewBox="0 0 20 20" width={compacto ? 13 : 16} height={compacto ? 13 : 16}>
            <path
              d="M10 1.6l2.55 5.17 5.7.83-4.12 4.02.97 5.68L10 14.6l-5.1 2.7.97-5.68-4.12-4.02 5.7-.83z"
              fill={idx < cheias ? "#d97706" : idx === cheias && meia ? "#f59e0b" : "#e2e8f0"}
              stroke={idx < cheias || (idx === cheias && meia) ? "#b45309" : "#cbd5e1"}
              strokeWidth="0.9"
            />
          </svg>
        ))}
      </span>
      <strong className="estrelas-nota">{n.toFixed(1).replace(".", ",")}</strong>
      {avaliacoes != null && avaliacoes > 0 && (
        <span className="apagado">({avaliacoes.toLocaleString("pt-BR")}{compacto ? "" : avaliacoes === 1 ? " avaliação" : " avaliações"})</span>
      )}
      {!compacto && rotuloFonte && (
        url ? (
          <a className="etiqueta etiqueta-neutro" href={url} target="_blank" rel="noreferrer noopener">
            {rotuloFonte}
          </a>
        ) : (
          <span className="etiqueta etiqueta-neutro">{rotuloFonte}</span>
        )
      )}
    </span>
  );
}

const ROTULO_GEO: Record<number, [string, "certo" | "azul" | "neutro" | "atencao"]> = {
  1: ["Endereço exato", "certo"],
  2: ["Na rua (aproximado)", "certo"],
  3: ["Aproximado pelo CEP", "azul"],
  4: ["Aproximado pelo bairro", "neutro"],
  5: ["Só o município", "atencao"],
};

export function CreditoOsm() {
  return (
    <a
      className="osm-credito"
      href="https://opendatacommons.org/licenses/odbl/"
      target="_blank"
      rel="noreferrer noopener"
      title="Dados geográficos OpenStreetMap sob licença ODbL"
    >
      © OpenStreetMap contributors (ODbL)
    </a>
  );
}

/** Crédito do CNEFE do IBGE, usado para localizar os endereços da base. */
export function CreditoCnefe() {
  return (
    <span className="cnefe-credito" title="Endereços localizados com o Cadastro Nacional de Endereços para Fins Estatísticos do IBGE">
      Fonte: IBGE, CNEFE, Censo 2022
    </span>
  );
}

/** `semCredito`: numa lista, o crédito das fontes aparece uma vez, por inteiro, no alto dela. */
export function PrecisaoGeo({ nivel, pn = false, fonte, semCredito = false }: { nivel: number; pn?: boolean; fonte?: string | null; semCredito?: boolean }) {
  const credito = !semCredito && (
    <>
      {" "}
      <CreditoOsm /> <CreditoCnefe />
    </>
  );
  if (pn) {
    return (
      <span className="precisao-geo-bloco">
        <span className="etiqueta etiqueta-neutro precisao-geo" title="Empresário individual (natureza 2135): localização limitada ao bairro ou setor censitário">
          <Icone nome="mapa" tamanho={13} /> Bairro / setor censitário (EI)
        </span>
        {credito}
      </span>
    );
  }
  const [texto, tom] = ROTULO_GEO[nivel] ?? ["Localização não confirmada", "neutro"];
  const sufixo = fonte === "nominatim" ? " · Nominatim" : "";
  return (
    <span className="precisao-geo-bloco">
      <span className={`etiqueta etiqueta-${tom} precisao-geo`}>
        <Icone nome="mapa" tamanho={13} /> {texto}{sufixo}
      </span>
      {credito}
    </span>
  );
}
