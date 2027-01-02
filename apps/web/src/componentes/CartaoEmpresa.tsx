import { A, B, E, type Segmento } from "@infotech/core";
import { memo } from "react";
import { Icone, type NomeIcone } from "./Icone";
import { Pontuacao, PrecisaoGeo } from "./ui";

/** O que o arquivo público, anônimo, diz de uma empresa. Também aparece no perfil. */
export function sinaisDe(
  s: Segmento,
  i: number,
  robo?: { site?: boolean; cardapio?: boolean } | null,
): Array<{ icone: NomeIcone; nome: string; tom: "certo" | "atencao" }> {
  const b = s.b[i]!;
  const e = s.e[i]!;
  const sinais: Array<{ icone: NomeIcone; nome: string; tom: "certo" | "atencao" }> = [];
  const por = (vale: number, icone: NomeIcone, nome: string, tom: "certo" | "atencao" = "certo") => vale && sinais.push({ icone, nome, tom });
  const contador = b & B.telefoneContador ? "atencao" : "certo";
  if (b & B.celular) por(1, "celular", contador === "certo" ? "Celular" : "Celular pode ser do contador", contador);
  else por(b & B.telefone, "telefone", contador === "certo" ? "Telefone" : "Telefone pode ser do contador", contador);
  por(b & B.email, "email", b & B.emailContador ? "E-mail pode ser do contador" : "E-mail", b & B.emailContador ? "atencao" : "certo");
  // O pacote publicado só recebe o enriquecimento na carga mensal; até lá vale o que o robô mandou ao D1 (prévia).
  por((b & B.site) || (robo?.site ? 1 : 0), "site", "Site no ar");
  por((e & E.cardapio) || (robo?.cardapio ? 1 : 0), "cardapio", "Cardápio");
  const faixaNota = e & E.nota;
  const ROTULO_NOTA = ["", "Nota ≤ 2,5", "Nota 2,5–3,4", "Nota 3,5–3,9", "Nota 4,0–4,4", "Nota 4,5+"];
  por(faixaNota, "estrela", ROTULO_NOTA[faixaNota] ?? "Nota de clientes");
  por(e & (E.sancao | E.divida), "alerta", e & E.sancao ? "Sanção pública" : "Dívida ativa", "atencao");
  return sinais;
}

export type Marca = "comprada" | "carrinho" | "cliente" | null;
const MARCAS = { comprada: "Já comprada", carrinho: "No carrinho", cliente: "Já é seu cliente" };

export const CartaoEmpresa = memo(function CartaoEmpresa({
  k,
  seg,
  i,
  titulo,
  detalhe,
  lugar,
  marca,
  escolhida,
  topo,
  altura,
  de,
  aoEscolher,
  aoAbrir,
  aoApontar,
  previa,
}: {
  k: number;
  seg: Segmento;
  i: number;
  titulo: string;
  detalhe: string;
  lugar: string;
  marca: Marca;
  escolhida: boolean;
  topo: number;
  altura: number;
  de: number;
  aoEscolher: (linha: number) => void;
  aoAbrir: (linha: number, mun: Segmento) => void;
  aoApontar: (k: number | null) => void;
  previa?: { site?: boolean; cardapio?: boolean } | null;
}) {
  const linha = seg.linha + i;
  const sinais = sinaisDe(seg, i, previa);
  const pn = Boolean(seg.a[i]! & A.pessoaNatural);
  return (
    <li
      style={{ top: topo, height: altura }}
      aria-setsize={de}
      aria-posinset={k + 1}
      data-k={k}
      onMouseEnter={() => aoApontar(k)}
      onMouseLeave={() => aoApontar(null)}
    >
      <article className="empresa" data-escolhida={escolhida}>
        <label className="empresa-marca">
          <input
            type="checkbox"
            checked={escolhida}
            disabled={marca === "comprada" || marca === "carrinho"}
            aria-label={`Escolher ${titulo}, ${lugar}`}
            onChange={() => aoEscolher(linha)}
          />
        </label>
        <div className="empresa-texto">
          <h3>
            <button type="button" data-foco onClick={() => aoAbrir(linha, seg)}>
              {titulo}
            </button>
          </h3>
          <p>{detalhe}</p>
          <p className="apagado empresa-lugar">{lugar} · <PrecisaoGeo nivel={seg.a[i]! >> 5} pn={pn} semCredito /></p>
        </div>
        <Pontuacao n={seg.score[i]!} />
        <ul className={sinais.length + (marca ? 1 : 0) > 4 ? "sinais sinais-muitos" : "sinais"}>
          {marca && <li className="etiqueta etiqueta-azul">{MARCAS[marca]}</li>}
          {sinais.map((s) => (
            <li key={s.icone} className={`etiqueta etiqueta-${s.tom}`} title={s.nome}>
              <Icone nome={s.icone} tamanho={14} />
              <span>{s.nome}</span>
            </li>
          ))}
          {!sinais.length && <li className="etiqueta">{pn ? "Empresário individual, sem contato" : "Sem contato informado"}</li>}
        </ul>
      </article>
    </li>
  );
});
