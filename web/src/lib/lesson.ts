// Aula falada da apostila: pede à função guide-lesson o roteiro de uma parte. null: a parte fica na leitura por regras
// (sem acesso à IA, falha ou parte recusada na conferência).
import { lessonChunks } from '../../../shared/ai/lesson.ts';
import { supabase } from './supabase.ts';

export async function lessonPart(guideId: string, part: string): Promise<string[] | null> {
  const { data, error } = await supabase.functions.invoke('guide-lesson', { body: { guideId, part } });
  if (error || typeof data?.text !== 'string' || !data.text.trim()) return null;
  return lessonChunks(data.text);
}
