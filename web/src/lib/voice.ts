// Leitor por voz da apostila: voz Cadu (Piper, gerada no aparelho) ou voz do navegador. Ambas sem custo por uso.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { PAUSE, PAUSE_MS, speechParts, type SpeechSection } from '../../../shared/ai/speech.ts';
import { clearLocalAudio, localPartUrl, localVoiceSupported } from './piper.ts';

export const voiceSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
export const CADU = 'cadu', BROWSER_DEFAULT = 'navegador';

// Preferências por aparelho; o leitor funciona igual se o armazenamento estiver bloqueado.
const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* sem armazenamento */ } };

// Áudio mudo (WAV de 0,05 s) para liberar o <audio> num toque. Gerado aqui: a política do site só aceita mídia blob:.
let silent: string | null = null;
function silentUrl() {
  if (silent) return silent;
  const n = 1200, b = new DataView(new ArrayBuffer(44 + n * 2));
  const tag = (at: number, s: string) => { for (let i = 0; i < s.length; i++) b.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 24000, true); b.setUint32(28, 48000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); tag(36, 'data'); b.setUint32(40, n * 2, true);
  return (silent = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' })));
}

// Sem escolha salva (ou com uma voz antiga: Faber ou de IA), usa a Cadu quando o aparelho aceita.
const isCadu = (choice: string) => localVoiceSupported() && (!choice || choice === CADU || choice === 'faber' || choice.startsWith('ai:'));

const VOICE_START = 'app-voice-start';

// loader (aula falada): devolve os trechos que substituem os de uma seção, ou null para ficar com os dela. A seção só
// começa depois da resposta; a seguinte é pedida enquanto esta toca.
export function useGuideVoice(sections: SpeechSection[], loader?: (index: number) => Promise<string[] | null>) {
  const id = useId();
  const [status, setStatus] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [loading, setLoading] = useState(false);
  const [download, setDownload] = useState<number | null>(null);
  const [section, setSection] = useState(0);
  const [rate, setRateState] = useState(() => { const r = Number(stored('voice-rate')); return RATES.includes(r) ? r : 1; });
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  // Voz escolhida: CADU, BROWSER_DEFAULT ou o identificador de uma voz do navegador.
  const [choice, setChoice] = useState(() => stored('voice-uri') ?? '');
  const [error, setError] = useState('');
  const cadu = isCadu(choice);
  const browserVoice = voices.find((v) => v.voiceURI === choice) ?? voices.find((v) => /^pt[-_]BR/i.test(v.lang)) ?? voices[0];
  const parts = useMemo(() => sections.map(speechParts), [sections]);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  // Trechos trazidos pelo loader e seções já resolvidas (com ou sem troca); zerados quando a apostila muda.
  const swapped = useRef(new Map<number, { chunks: string[]; parts: string[] }>());
  const settled = useRef(new Map<number, Promise<void>>());
  const resolved = useRef(new Set<number>());
  const forSections = useRef(sections);
  if (forSections.current !== sections) { forSections.current = sections; swapped.current = new Map(); settled.current = new Map(); resolved.current = new Set(); }
  const chunksOf = (i: number) => swapped.current.get(i)?.chunks ?? sections[i]!.chunks;
  const partsOf = (i: number) => swapped.current.get(i)?.parts ?? parts[i]!;
  const waiting = (i: number) => !!loaderRef.current && i < sections.length && !resolved.current.has(i);
  const ensure = useCallback((i: number): Promise<void> => {
    const load = loaderRef.current;
    if (!load || i < 0 || i >= sections.length) return Promise.resolve();
    let p = settled.current.get(i);
    if (!p) {
      const swaps = swapped.current, done = resolved.current;
      p = load(i).then((chunks) => { if (chunks?.length) swaps.set(i, { chunks, parts: speechParts({ key: '', title: '', chunks }) }); })
        .catch(() => { /* fica a leitura da própria seção */ })
        .finally(() => { done.add(i); });
      settled.current.set(i, p);
    }
    return p;
  }, [sections]);
  const pos = useRef({ section: 0, chunk: 0 });
  // Cada início ganha um número: eventos de uma fala cancelada são ignorados.
  const run = useRef(0);
  // O Chrome descarta falas sem referência e para de ler.
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const loaded = useRef('');   // trecho carregado no <audio>: continuar da pausa sem gerar de novo
  const statusRef = useRef(status);
  statusRef.current = status;
  const prefs = useRef({ rate, cadu, browserVoice });
  prefs.current = { rate, cadu, browserVoice };

  useEffect(() => {
    if (!voiceSupported()) return;
    const load = () => setVoices(window.speechSynthesis.getVoices().filter((v) => /^pt/i.test(v.lang)));
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);

  const halt = useCallback(() => {
    run.current++;
    if (voiceSupported()) window.speechSynthesis.cancel();
    audio.current?.pause();
  }, []);

  const unload = useCallback(() => {
    loaded.current = '';
    if (audio.current) { audio.current.removeAttribute('src'); audio.current.load(); }
  }, []);

  const stop = useCallback(() => {
    halt(); unload(); clearLocalAudio();
    pos.current = { section: 0, chunk: 0 };
    setSection(0); setStatus('idle'); setLoading(false); setDownload(null);
  }, [halt, unload]);

  const fail = useCallback((message: string) => { halt(); setLoading(false); setDownload(null); setStatus('paused'); setError(message); }, [halt]);

  // Avança de seção quando os trechos acabam; devolve false no fim da apostila.
  const nextSection = useCallback((count: (i: number) => number) => {
    while (pos.current.section < sections.length && pos.current.chunk >= count(pos.current.section)) {
      pos.current = { section: pos.current.section + 1, chunk: 0 };
    }
    setSection(Math.min(pos.current.section, sections.length - 1));
    return pos.current.section < sections.length;
  }, [sections.length]);

  const playBrowser = useCallback((mine: number) => {
    const next = () => {
      if (mine !== run.current) return;
      if (!nextSection((i) => (waiting(i) ? Math.max(1, chunksOf(i).length) : chunksOf(i).length))) { stop(); return; }
      const sec = pos.current.section;
      if (waiting(sec)) { setLoading(true); void ensure(sec).then(() => { if (mine === run.current) { setLoading(false); next(); } }); return; }
      void ensure(sec + 1);
      const text = chunksOf(sec)[pos.current.chunk]!;
      // Pausa para o aluno pensar antes da resposta.
      if (text === PAUSE) { setTimeout(() => { if (mine === run.current) { pos.current.chunk++; next(); } }, PAUSE_MS); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR'; u.rate = prefs.current.rate;
      if (prefs.current.browserVoice) u.voice = prefs.current.browserVoice;
      u.onend = () => { if (mine === run.current) { pos.current.chunk++; next(); } };
      u.onerror = (e) => {
        if (mine !== run.current || e.error === 'canceled' || e.error === 'interrupted') return;
        fail('A voz deste aparelho parou de responder. Tente de novo ou escolha outra voz.');
      };
      current.current = u;
      window.speechSynthesis.speak(u);
    };
    // Falar logo depois de cancelar faz alguns navegadores ignorarem a fala.
    setTimeout(next, 60);
  }, [sections, nextSection, stop, fail, ensure]); // eslint-disable-line react-hooks/exhaustive-deps

  const playCadu = useCallback(async (mine: number) => {
    const el = (audio.current ??= new Audio());
    const urlOf = (s: number, p: number) => localPartUrl(partsOf(s)[p]!, (f) => setDownload(f < 1 ? f : null));
    // Próximo trecho falado depois de (s, p), pulando as pausas; seção ainda sem a aula não é adiantada.
    const prefetch = (s: number, p: number) => {
      for (let i = s, j = p + 1; i < sections.length; i++, j = 0) {
        if (i > s && waiting(i)) return;
        for (; j < partsOf(i).length; j++) if (partsOf(i)[j] !== PAUSE) { urlOf(i, j).catch(() => {}); return; }
      }
    };
    while (mine === run.current) {
      if (!nextSection((i) => (waiting(i) ? Math.max(1, partsOf(i).length) : partsOf(i).length))) { stop(); return; }
      const { section: s, chunk: p } = pos.current;
      if (waiting(s)) {
        setLoading(true);
        await ensure(s);
        if (mine !== run.current) return;
        continue;
      }
      void ensure(s + 1);
      // Pausa para o aluno pensar antes da resposta; o trecho seguinte já vai sendo gerado.
      if (partsOf(s)[p] === PAUSE) {
        setLoading(false);
        prefetch(s, p);
        await new Promise((r) => setTimeout(r, PAUSE_MS));
        if (mine !== run.current) return;
        pos.current.chunk++;
        continue;
      }
      const here = `${s}|${p}`;
      if (loaded.current !== here) {
        setLoading(true);
        let url: string;
        try { url = await urlOf(s, p); }
        catch (e) { if (mine === run.current) fail(`Não foi possível gerar a voz: ${(e as Error).message}. Tente de novo ou use a voz do navegador.`); return; }
        if (mine !== run.current) return;
        el.src = url;
        loaded.current = here;
      }
      el.playbackRate = prefs.current.rate;
      try { await el.play(); }
      catch { if (mine === run.current) fail('O navegador bloqueou o áudio. Toque em Continuar.'); return; }
      if (mine !== run.current) return;
      setLoading(false); setDownload(null);
      // Adianta o próximo trecho para não haver pausa entre eles; a falha aparece só se ele for mesmo tocado.
      prefetch(s, p);
      const finished = await new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => { el.onended = null; el.onerror = null; el.onpause = null; resolve(ok); };
        el.onended = () => done(true);
        el.onerror = () => done(false);
        // Pausar encerra esta espera; o próximo "Continuar" retoma do mesmo ponto.
        el.onpause = () => { if (mine !== run.current) done(true); };
      });
      if (mine !== run.current) return;
      if (!finished) { unload(); fail('Não foi possível tocar este trecho. Toque em Continuar para tentar de novo.'); return; }
      loaded.current = '';
      pos.current.chunk++;
    }
  }, [sections.length, parts, nextSection, stop, fail, unload, ensure]); // eslint-disable-line react-hooks/exhaustive-deps

  const play = useCallback(() => {
    halt();
    // Um leitor por vez no app: os outros (outra lei, a apostila) param ao ouvir este aviso.
    window.dispatchEvent(new CustomEvent(VOICE_START, { detail: id }));
    const mine = run.current;
    setError(''); setStatus('playing');
    // Aula falada: a seção atual e a seguinte são pedidas juntas, para a segunda já estar pronta quando a primeira acabar.
    void ensure(pos.current.section); void ensure(pos.current.section + 1);
    if (prefs.current.cadu) {
      // Libera o <audio> no próprio toque (Safari do iPhone): o primeiro trecho da Cadu só fica pronto segundos depois,
      // e um play() fora do toque seria bloqueado.
      const el = (audio.current ??= new Audio());
      if (!el.getAttribute('src')) { el.src = silentUrl(); el.play().catch(() => {}); }
      void playCadu(mine);
    }
    else if (voiceSupported()) playBrowser(mine);
    else fail('Este navegador não tem voz disponível.');
  }, [halt, playCadu, playBrowser, fail, ensure]);

  // Na voz do navegador, pausar é cancelar e lembrar o trecho: pause() nativo falha no Android e trava em pausas longas.
  const pause = useCallback(() => { halt(); setLoading(false); setStatus('paused'); }, [halt]);

  const jump = useCallback((delta: number) => {
    const to = Math.max(0, Math.min(sections.length - 1, pos.current.section + delta));
    halt(); unload();
    pos.current = { section: to, chunk: 0 };
    setSection(to); setLoading(false);
    if (status === 'playing') play();
  }, [sections.length, status, play, halt, unload]);

  // Começa (ou pula para) uma seção específica: "ouvir daqui" num artigo.
  const playFrom = useCallback((index: number) => {
    const to = Math.max(0, Math.min(sections.length - 1, index));
    halt(); unload();
    pos.current = { section: to, chunk: 0 };
    setSection(to);
    play();
  }, [sections.length, play, halt, unload]);

  // Mudar a velocidade: no áudio vale na hora; na voz do navegador, recomeça a frase atual.
  const setRate = useCallback((r: number) => {
    setRateState(r); store('voice-rate', String(r)); prefs.current.rate = r;
    if (audio.current) audio.current.playbackRate = r;
    if (status === 'playing' && !prefs.current.cadu) play();
  }, [status, play]);

  // Trocar de voz recomeça a seção atual: cada tipo divide o texto em trechos de tamanhos diferentes.
  const setVoice = useCallback((value: string) => {
    setChoice(value); store('voice-uri', value);
    prefs.current.cadu = isCadu(value);
    prefs.current.browserVoice = voices.find((v) => v.voiceURI === value) ?? voices.find((v) => /^pt[-_]BR/i.test(v.lang)) ?? voices[0];
    halt(); unload();
    pos.current.chunk = 0;
    if (status === 'playing') play();
  }, [voices, status, play, halt, unload]);

  // Outra apostila ou saída da tela: para de falar (a fala continuaria mesmo com a página trocada).
  useEffect(() => stop, [sections, stop]);
  useEffect(() => {
    window.addEventListener('pagehide', halt);
    return () => window.removeEventListener('pagehide', halt);
  }, [halt]);
  useEffect(() => {
    const other = (e: Event) => {
      if ((e as CustomEvent).detail === id || statusRef.current !== 'playing') return;
      halt(); setLoading(false); setStatus('paused');
    };
    window.addEventListener(VOICE_START, other);
    return () => window.removeEventListener(VOICE_START, other);
  }, [id, halt]);

  return {
    status, loading, download, section, rate, voices, error, play, playFrom, pause, stop, jump, setRate, setVoice,
    value: cadu ? CADU : browserVoice?.voiceURI ?? BROWSER_DEFAULT,
    isCadu: cadu,
    activeKey: status === 'idle' ? null : sections[section]?.key ?? null,
  };
}
