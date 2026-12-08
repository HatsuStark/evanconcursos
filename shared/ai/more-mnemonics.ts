// Mais mnemônicos para o Acervo da tela Revisões: a partir só do que a revisão curta (ou a apostila) do tema já diz, sem
// repetir os que ela tem. Uma vez por apostila, compartilhado entre estudantes (tabela guide_mnemonics).
import { z } from 'zod';

// mnemo-more-v1: primeira versão.
export const MNEMO_MORE_VERSION = 'mnemo-more-v1';
export const MNEMO_MORE_MAX = 4;
const MAX_TARGET = 160, MAX_MNEMONIC = 90, MAX_EXPLANATION = 420;

export const MoreMnemonics = z.object({
  mnemonicos: z.array(z.object({ alvo: z.string(), mnemonico: z.string(), explicacao: z.string() })),
});
export type MnemonicItem = z.infer<typeof MoreMnemonics>['mnemonicos'][number];
export const moreMnemonicsJsonSchema = () => z.toJSONSchema(MoreMnemonics, { target: 'draft-7' });

export interface MnemoSheet {
  memorizar?: string[]; pegadinhas?: string[]; resumo?: string[];
  esquema?: { topico: string; itens: string[] }[];
  gatilhos?: { pista: string; resposta: string }[];
  legislacao?: { ref: string; comentario: string }[];
  mnemonicos?: MnemonicItem[];
}

const list = (label: string, items: string[]) => (items.length ? `${label}:\n${items.map((t) => `- ${t}`).join('\n')}` : '');

export function moreMnemonicsPrompt(p: { subject: string; title: string; banca: string }, s: MnemoSheet) {
  const facts = [
    list('Para memorizar', s.memorizar ?? []),
    list('Mapa do tema', (s.esquema ?? []).map((b) => `${b.topico}: ${b.itens.join('; ')}`)),
    list('Gatilhos de prova', (s.gatilhos ?? []).map((g) => `${g.pista} → ${g.resposta}`)),
    list('Lei comentada', (s.legislacao ?? []).map((l) => `${l.ref}: ${l.comentario}`)),
    list('Pegadinhas', s.pegadinhas ?? []),
    list('Resumo', s.resumo ?? []),
  ].filter(Boolean).join('\n\n');
  const existing = (s.mnemonicos ?? []).map((m) => `${m.mnemonico} (${m.alvo})`);
  return `Você é professor especialista em concursos públicos brasileiros. Crie MNEMÔNICOS NOVOS para o candidato memorizar o tema "${p.title}" (${p.subject}${p.banca ? `, banca ${p.banca}` : ''}).
Use SOMENTE os fatos abaixo: não traga regra, prazo, número, artigo, item de lista ou exceção que não esteja neles.

Regras:
- De 0 a ${MNEMO_MORE_MAX} mnemônicos, só para o que pede memória: listas, requisitos, ordens, etapas, prazos, quóruns, competências.
- Formatos: sigla com as iniciais, frase em que cada palavra puxa um item, rima curta ou associação com uma imagem do dia a dia. Prefira os já usados por concurseiros quando existirem.
- "alvo": o que o mnemônico ajuda a lembrar, numa linha ("Princípios da administração pública, art. 37 da CF").
- "mnemonico": só a sigla ou a frase, curta.
- "explicacao": decifra cada letra ou palavra, na ordem, com o item exato dos fatos.
- Não repita nem refaça estes, que o aluno já tem: ${existing.length ? existing.join('; ') : 'nenhum'}.
- Nunca force: se não houver lista ou sequência boa para mnemônico, devolva a lista vazia.

Fatos do tema:
${facts || '(sem fatos)'}`;
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// Tira vazios, repetidos (entre si e com os que a revisão já tem) e o excesso; corta textos longos.
export function cleanMnemonics(items: MnemonicItem[], existing: MnemonicItem[] = []) {
  const seen = new Set(existing.flatMap((m) => [norm(m.mnemonico), norm(m.alvo)]));
  const out: MnemonicItem[] = [];
  for (const m of items) {
    const alvo = m.alvo.trim(), mnemonico = m.mnemonico.trim(), explicacao = m.explicacao.trim();
    if (!alvo || !mnemonico || !explicacao) continue;
    if (seen.has(norm(mnemonico)) || seen.has(norm(alvo))) continue;
    seen.add(norm(mnemonico)); seen.add(norm(alvo));
    out.push({ alvo: cut(alvo, MAX_TARGET), mnemonico: cut(mnemonico, MAX_MNEMONIC), explicacao: cut(explicacao, MAX_EXPLANATION) });
    if (out.length >= MNEMO_MORE_MAX) break;
  }
  return out;
}
