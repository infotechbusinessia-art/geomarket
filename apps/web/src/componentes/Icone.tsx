const TRACOS = {
  buscar: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4",
  lista: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  mapa: "M9 4 4 6v14l5-2 6 2 5-2V4l-5 2-6-2ZM9 4v14M15 6v14",
  base: "M7 3h7l4 4v14H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v5h4M9.5 14.5l2 2 3.5-4",
  carrinho: "M3 4h2l2.2 10.5a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L19.5 8H6M9 20h.01M17 20h.01",
  compras: "M12 4v10M8 10.5l4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2",
  consultor: "M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.6A7.5 7.5 0 1 1 20 12ZM9 11h6M9 14h4",
  fechar: "M6 6l12 12M18 6 6 18",
  seta: "M9 6l6 6-6 6",
  baixo: "M6 9l6 6 6-6",
  filtro: "M4 7h16M7 12h10M10 17h4",
  mais: "M12 5v14M5 12h14",
  menos: "M5 12h14",
  certo: "M5 12.5l4.5 4.5L19 7.5",
  telefone: "M6 3h3l1.5 4.5L8.5 9a12 12 0 0 0 6.5 6.5l1.5-2L21 15v3a2 2 0 0 1-2 2A15 15 0 0 1 4 5a2 2 0 0 1 2-2Z",
  email: "M4 6h16v12H4zM4 7l8 6 8-6",
  lixeira: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  enviar: "M4 12h15M13 6l6 6-6 6",
  arquivo: "M12 16V5M8 9l4-4 4 4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2",
  centro: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v3M12 18v3M3 12h3M18 12h3",
  alerta: "M12 4 3 19h18L12 4ZM12 10v4M12 16.5h.01",
  mercado: "M4 20h16M7 16v-5M12 16V6M17 16v-8",
  estrela: "M12 4l2.4 5 5.4.7-4 3.8 1 5.4-4.8-2.6-4.8 2.6 1-5.4-4-3.8 5.4-.7L12 4Z",
  pessoa: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0",
} as const;

export type NomeIcone = keyof typeof TRACOS;

export function Icone({ nome, tamanho = 20 }: { nome: NomeIcone; tamanho?: number }) {
  return (
    <svg
      className="icone"
      width={tamanho}
      height={tamanho}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={TRACOS[nome]} />
    </svg>
  );
}

export function Marca() {
  return (
    <svg className="marca-simbolo" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 3.5a10 10 0 0 0-10 10c0 7 10 16 10 16s10-9 10-16a10 10 0 0 0-10-10Z" fill="#1d4ed8" />
      <path
        d="M11.6 17.2v-4M16 17.2v-7.6M20.4 17.2v-2.6"
        stroke="#fff"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
