import { api } from "./api";
import { useRecurso } from "./recurso";

export type Acesso = { login: "email" | "aparelho"; email: string | null; aberta: boolean; turnstile: string | null };

/** Como esta conta é aberta: por e-mail confirmado ou só neste aparelho. */
export const useAcesso = (vez = 0) => useRecurso(`acesso:${vez}`, () => api<Acesso>("/v1/conta"));
