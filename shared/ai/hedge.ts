// Pedido em dobro: se a primeira chamada não respondeu em `after` ms, manda uma segunda igual e fica com a que chegar
// primeiro. O Gemini às vezes demora 3 a 4 vezes o normal numa chamada isolada; a segunda costuma chegar antes. Falha só
// quando todas as cópias falham. A cópia que perde não é cancelada (o consumo dela conta).
export function hedged<T>(run: () => Promise<T>, after: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let done = false, live = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      live++;
      run().then((v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } }, (e) => { if (--live === 0 && !done) { done = true; clearTimeout(timer); reject(e); } });
    };
    go();
    timer = setTimeout(() => { if (!done) go(); }, after);
  });
}
