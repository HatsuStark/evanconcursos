// Resposta da IA na aula falada (fora de lesson.ts para o app não carregar o zod).
import { z } from 'zod';

export const LessonSchema = z.object({ texto: z.string() });
export const lessonJsonSchema = { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'], additionalProperties: false };
