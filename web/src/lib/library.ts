// Acervo da tela Revisões: mapas mentais, mnemônicos e gatilhos de prova dos temas já estudados (função study-guide).
import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabase.ts';
import type { Ficha } from '../../../shared/ai/guide.ts';

export interface LibMnemonic { alvo: string; mnemonico: string; explicacao: string }
export interface LibTheme {
  taskId: string; title: string; subjectId: string | null; guideId: string | null; hasReview: boolean;
  esquema: { topico: string; itens: string[] }[]; mnemonicos: LibMnemonic[]; gatilhos: { pista: string; resposta: string }[];
  ficha?: Ficha | null; // revisão curta review-v4: ficha de uma página no lugar do mapa mental
  extra: LibMnemonic[] | null; // mnemônicos criados a mais; null = ainda não pedidos
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('study-guide', { body });
  if (error) {
    const msg = await (error as { context?: Response }).context?.json?.().then((j: { error?: string }) => j.error).catch(() => null);
    throw new Error(msg || 'Não foi possível carregar agora.');
  }
  return data as T;
}

// poll: enquanto há temas sem material sendo preparados, busca de novo de tempos em tempos.
export const useLibrary = (planId: string | undefined, poll: boolean) => useQuery({
  queryKey: ['library', planId],
  enabled: !!planId,
  staleTime: 5 * 60_000,
  refetchInterval: poll ? 20_000 : false,
  queryFn: async () => (await call<{ themes: LibTheme[] }>({ action: 'library', planId })).themes,
});

export const prepareLibrary = (taskIds: string[]) => call<{ ok: boolean }>({ action: 'library_prepare', taskIds }).catch(() => null);
export const createMnemonics = async (guideId: string) => (await call<{ items: LibMnemonic[] }>({ action: 'more_mnemonics', guideId })).items;
