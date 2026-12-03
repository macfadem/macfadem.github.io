/**
 * A radiografia da abertura em duas vistas, desenhadas em canvas a partir de um mapa de brilho:
 *
 * - Relevo: cada linha da imagem vira uma faixa 3D cuja altura é o brilho do pixel. Gira com o
 *   mouse (arrastar em qualquer direção), com o dedo (arrastar na horizontal; na vertical a página
 *   continua rolando) e com as setas do teclado. Faixas desenhadas de trás para a frente, cada uma
 *   cobrindo a anterior, para dar volume. Funciona em 360°: troca de linhas para colunas quando a
 *   vista fica de lado.
 * - Pixels: a imagem reduzida a 64 × 64, com eixos X e Y, escala de brilho de 0 a 255 e a leitura
 *   do pixel sob o mouse ou o dedo.
 *
 * Sem JavaScript, ou se algo falhar, ficam as imagens paradas que já estão na página.
 */

type Textos = { leitura: string; brilho: string; eixoX: string; eixoY: string };

const reduzMovimento = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function carregarBrilho(src: string): Promise<{ lado: number; v: Uint8ClampedArray }> {
  return new Promise((ok, erro) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const lado = img.naturalWidth;
      const c = document.createElement('canvas');
      c.width = lado;
      c.height = lado;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return erro(new Error('sem canvas'));
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, lado, lado).data;
      const v = new Uint8ClampedArray(lado * lado);
      for (let i = 0; i < v.length; i++) v[i] = rgba[i * 4]!;
      ok({ lado, v });
    };
    img.onerror = () => erro(new Error(`não carregou ${src}`));
    img.src = src;
  });
}

/** Ajusta o canvas ao tamanho na tela (nitidez em telas de alta densidade, até 2×). */
function ajustar(canvas: HTMLCanvasElement): { w: number; h: number; dpr: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  return { w, h, dpr };
}

const FUNDO = '#15151b';

function relevo(canvas: HTMLCanvasElement, lado: number, v: Uint8ClampedArray) {
  const ctx = canvas.getContext('2d')!;
  const N = lado;
  const ALTURA = 0.46;
  // O brilho vira altura, com um leve contraste.
  const alt = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) alt[i] = Math.pow(v[i]! / 255, 1.35) * ALTURA;

  // A linha também tem a cor do brilho, para a radiografia continuar legível de cima: pulmões
  // escuros, ossos claros. Cada trecho entre dois pontos cai numa de poucas cores, desenhadas em
  // lote. Calculado uma vez para as linhas (trecho para a direita) e para as colunas (para baixo).
  const CORES = ['#4a3cb0', '#6253d8', '#8577f0', '#a99cff', '#cbc2ff', '#efeaff'];
  const tom = (a: number, b: number) => Math.min(CORES.length - 1, Math.floor(((a + b) / 510) ** 1.1 * CORES.length));
  const tomLinha = new Uint8Array(N * N);
  const tomColuna = new Uint8Array(N * N);
  for (let r = 0; r < N; r++)
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      if (c < N - 1) tomLinha[i] = tom(v[i]!, v[i + 1]!);
      if (r < N - 1) tomColuna[i] = tom(v[i]!, v[i + N]!);
    }

  let yaw = -0.32;
  let pitch = 0.92;
  let velocidade = 0;
  let mexeu = false;
  let arrastando = false;
  let ativo = true;
  let visivel = true;
  let quadro = 0;
  const yaw0 = yaw;
  const inicio = performance.now();

  const px = new Float32Array(N * N);
  const py = new Float32Array(N * N);
  const bx = new Float32Array(N * N);
  const by = new Float32Array(N * N);
  const prof = new Float32Array(N * N);

  const D = 3.4, foco = 2.6;

  // Quanto o bloco ocupa na tela, no pior giro, para uma dada inclinação: assim ele cabe inteiro
  // em qualquer ângulo e não muda de tamanho enquanto gira para os lados.
  const encaixes = new Map<number, { w: number; h: number; meio: number }>();
  function encaixe(p: number) {
    const chave = Math.round(p * 100);
    const salvo = encaixes.get(chave);
    if (salvo) return salvo;
    const cp = Math.cos(p), sp = Math.sin(p);
    let w = 0, h = 0, meio = 0;
    for (let a = 0; a < 72; a++) {
      const ca = Math.cos((a / 72) * Math.PI * 2), sa = Math.sin((a / 72) * Math.PI * 2);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const x of [-1, 1])
        for (const z of [-1, 1])
          for (const yy of [0, ALTURA]) {
            const xr = x * ca - z * sa, zr = x * sa + z * ca;
            const s = foco / (D - (yy * sp + zr * cp));
            const X = xr * s, Y = -(yy * cp - zr * sp) * s;
            x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
          }
      w = Math.max(w, x1 - x0);
      if (y1 - y0 > h) {
        h = y1 - y0;
        meio = (y0 + y1) / 2;
      }
    }
    const e = { w, h, meio };
    encaixes.set(chave, e);
    return e;
  }

  function desenhar() {
    const { w, h, dpr } = ajustar(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const e = encaixe(pitch);
    const escala = Math.min((w * 0.94) / e.w, (h * 0.9) / e.h);
    const cx = w / 2, cyTela = h / 2 - e.meio * escala;
    for (let r = 0; r < N; r++) {
      const z = (r / (N - 1)) * 2 - 1;
      for (let c = 0; c < N; c++) {
        const x = (c / (N - 1)) * 2 - 1;
        const i = r * N + c;
        const xr = x * cy - z * sy;
        const zr = x * sy + z * cy;
        // ponto na altura do brilho
        const yy = alt[i]!;
        const y2 = yy * cp - zr * sp;
        const z2 = yy * sp + zr * cp;
        const s = foco / (D - z2);
        px[i] = cx + xr * s * escala;
        py[i] = cyTela - y2 * s * escala;
        prof[i] = z2;
        // o mesmo ponto no chão (base da faixa)
        const yb = -zr * sp;
        const sb = foco / (D - zr * cp);
        bx[i] = cx + xr * sb * escala;
        by[i] = cyTela - yb * sb * escala;
      }
    }
    // Faixas mais perpendiculares à direção do olhar: linhas ou colunas.
    const porLinha = Math.abs(cy) >= Math.abs(sy);
    const faixas: { k: number; d: number }[] = [];
    for (let k = 0; k < N; k++) {
      const meio = porLinha ? k * N + (N >> 1) : (N >> 1) * N + k;
      faixas.push({ k, d: prof[meio]! });
    }
    faixas.sort((a, b) => a.d - b.d);

    const tons = porLinha ? tomLinha : tomColuna;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    for (const { k } of faixas) {
      const idx = (j: number) => (porLinha ? k * N + j : j * N + k);
      ctx.beginPath();
      ctx.moveTo(px[idx(0)]!, py[idx(0)]!);
      for (let j = 1; j < N; j++) ctx.lineTo(px[idx(j)]!, py[idx(j)]!);
      for (let j = N - 1; j >= 0; j--) ctx.lineTo(bx[idx(j)]!, by[idx(j)]!);
      ctx.closePath();
      ctx.fillStyle = FUNDO;
      ctx.fill();
      for (let t = 0; t < CORES.length; t++) {
        ctx.beginPath();
        let aberto = false;
        for (let j = 0; j < N - 1; j++) {
          const i = idx(j);
          if (tons[i] !== t) {
            aberto = false;
            continue;
          }
          if (!aberto) ctx.moveTo(px[i]!, py[i]!);
          const i2 = idx(j + 1);
          ctx.lineTo(px[i2]!, py[i2]!);
          aberto = true;
        }
        ctx.strokeStyle = CORES[t]!;
        ctx.stroke();
      }
    }
  }

  function passo(agora: number) {
    quadro = 0;
    if (!ativo || !visivel) return;
    let continuar = false;
    if (!mexeu && !reduzMovimento) {
      yaw = yaw0 + 0.3 * Math.sin((agora - inicio) / 2600);
      continuar = true;
    } else if (!arrastando && Math.abs(velocidade) > 0.0004) {
      yaw += velocidade;
      velocidade *= 0.93;
      continuar = true;
    }
    desenhar();
    if (continuar) pedir();
  }
  const pedir = () => {
    if (!quadro) quadro = requestAnimationFrame(passo);
  };

  let ultX = 0, ultY = 0, tipo = 'mouse';
  canvas.addEventListener('pointerdown', (e) => {
    arrastando = true;
    mexeu = true;
    velocidade = 0;
    tipo = e.pointerType;
    ultX = e.clientX;
    ultY = e.clientY;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* sem captura, o arrasto ainda funciona dentro do canvas */
    }
    canvas.classList.add('girando');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!arrastando) return;
    const dx = e.clientX - ultX, dy = e.clientY - ultY;
    ultX = e.clientX;
    ultY = e.clientY;
    velocidade = dx * 0.006;
    yaw += velocidade;
    if (tipo !== 'touch') pitch = Math.min(1.25, Math.max(0.12, pitch + dy * 0.006));
    pedir();
  });
  const soltar = () => {
    arrastando = false;
    canvas.classList.remove('girando');
    pedir();
  };
  canvas.addEventListener('pointerup', soltar);
  canvas.addEventListener('pointercancel', soltar);
  canvas.addEventListener('keydown', (e) => {
    const mapa: Record<string, [number, number]> = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] };
    const m = mapa[e.key];
    if (!m) return;
    e.preventDefault();
    mexeu = true;
    velocidade = 0;
    yaw += m[0];
    pitch = Math.min(1.25, Math.max(0.12, pitch + m[1]));
    pedir();
  });

  new IntersectionObserver(([e]) => {
    visivel = !!e?.isIntersecting;
    if (visivel) pedir();
  }).observe(canvas);
  new ResizeObserver(() => pedir()).observe(canvas);

  return {
    ligar(sim: boolean) {
      ativo = sim;
      if (sim) pedir();
    },
  };
}

function pixels(canvas: HTMLCanvasElement, lado: number, v: Uint8ClampedArray, t: Textos) {
  const ctx = canvas.getContext('2d')!;
  let foco: { x: number; y: number } | null = null;
  let geo = { x0: 0, y0: 0, tam: 0, cel: 0 };
  // do violeta-escuro ao lavanda, como a imagem de pixels original
  const rgb = (b: number): [number, number, number] => {
    const t2 = b / 255;
    return [Math.round(24 + (238 - 24) * t2), Math.round(20 + (234 - 20) * Math.pow(t2, 1.15)), Math.round(56 + (255 - 56) * Math.pow(t2, 0.8))];
  };
  const cor = (b: number) => `rgb(${rgb(b).join(',')})`;

  // A imagem 64 × 64 pintada uma vez, com a mesma paleta da escala.
  const imagem = document.createElement('canvas');
  imagem.width = lado;
  imagem.height = lado;
  const ictx = imagem.getContext('2d')!;
  const dados = ictx.createImageData(lado, lado);
  for (let i = 0; i < lado * lado; i++) {
    const [r, g, b] = rgb(v[i]!);
    dados.data.set([r, g, b, 255], i * 4);
  }
  ictx.putImageData(dados, 0, 0);

  function desenhar() {
    const { w, h, dpr } = ajustar(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const margemEsq = 34, margemBaixo = 30, margemCima = 18, legenda = Math.max(96, w * 0.2);
    // Cada quadrado com um número inteiro de pixels da tela, para a grade sair nítida.
    const espaco = Math.min(h - margemBaixo - margemCima, w - margemEsq - legenda - 12);
    const cel = Math.max(1, Math.floor((espaco * dpr) / lado)) / dpr;
    const tam = cel * lado;
    const x0 = Math.round((margemEsq + (w - margemEsq - legenda - tam) / 2) * dpr) / dpr;
    const y0 = Math.round((margemCima + (h - margemBaixo - margemCima - tam) / 2) * dpr) / dpr;
    geo = { x0, y0, tam, cel };

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(imagem, x0, y0, tam, tam);

    // Eixos X (para a direita) e Y (para baixo), em pixels da imagem reduzida.
    ctx.strokeStyle = '#6f6a7d';
    ctx.fillStyle = '#bbb7c5';
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const n of [0, 16, 32, 48, 63]) {
      const x = x0 + (n + 0.5) * cel;
      ctx.beginPath();
      ctx.moveTo(x, y0 + tam + 2);
      ctx.lineTo(x, y0 + tam + 7);
      ctx.stroke();
      ctx.fillText(String(n), x, y0 + tam + 9);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const n of [0, 16, 32, 48, 63]) {
      const y = y0 + (n + 0.5) * cel;
      ctx.beginPath();
      ctx.moveTo(x0 - 2, y);
      ctx.lineTo(x0 - 7, y);
      ctx.stroke();
      ctx.fillText(String(n), x0 - 10, y);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(t.eixoX, x0 + tam + 8, y0 + tam + 9);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(t.eixoY, x0 - 10, y0 - 4);

    // Escala de brilho: 255 no alto, 0 embaixo.
    const lx = x0 + tam + 28;
    const barra = { x: lx, y: y0 + 18, w: 12, h: Math.round(tam * 0.5) };
    const g = ctx.createLinearGradient(0, barra.y + barra.h, 0, barra.y);
    for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, cor((i / 8) * 255));
    ctx.fillStyle = g;
    ctx.fillRect(barra.x, barra.y, barra.w, barra.h);
    ctx.fillStyle = '#bbb7c5';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(t.brilho, barra.x, barra.y - 4);
    ctx.textBaseline = 'middle';
    ctx.fillText('255', barra.x + barra.w + 6, barra.y + 5);
    ctx.fillText('0', barra.x + barra.w + 6, barra.y + barra.h - 5);

    if (foco) {
      const b = v[foco.y * lado + foco.x]!;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + foco.x * cel - 0.5, y0 + foco.y * cel - 0.5, cel + 1, cel + 1);
      // marca na escala
      const my = barra.y + barra.h * (1 - b / 255);
      ctx.beginPath();
      ctx.moveTo(barra.x - 6, my);
      ctx.lineTo(barra.x + barra.w + 2, my);
      ctx.stroke();
      ctx.fillStyle = '#f4f3ef';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const linhas = t.leitura.replace('{x}', String(foco.x)).replace('{y}', String(foco.y)).replace('{b}', String(b)).split('|');
      linhas.forEach((l, i) => ctx.fillText(l, barra.x, barra.y + barra.h + 18 + i * 16));
    }
  }

  const apontar = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left - geo.x0) / geo.cel);
    const y = Math.floor((e.clientY - r.top - geo.y0) / geo.cel);
    const novo = x >= 0 && y >= 0 && x < lado && y < lado ? { x, y } : null;
    if (novo?.x !== foco?.x || novo?.y !== foco?.y) {
      foco = novo;
      desenhar();
    }
  };
  canvas.addEventListener('pointermove', apontar);
  canvas.addEventListener('pointerdown', apontar);
  new ResizeObserver(() => desenhar()).observe(canvas);
  return { desenhar };
}

async function iniciar() {
  const figura = document.querySelector<HTMLElement>('.atlas[data-atlas]');
  if (!figura) return;
  const tela3d = figura.querySelector<HTMLCanvasElement>('[data-relevo]');
  const telaPx = figura.querySelector<HTMLCanvasElement>('[data-pixels]');
  if (!tela3d || !telaPx) return;
  const t: Textos = {
    leitura: figura.dataset.leitura ?? 'x {x}|y {y}|{b}',
    brilho: figura.dataset.brilho ?? '',
    eixoX: figura.dataset.eixoX ?? 'x',
    eixoY: figura.dataset.eixoY ?? 'y',
  };
  try {
    const [alto, baixo] = await Promise.all([
      carregarBrilho('/media/torax-brilho-128.png'),
      carregarBrilho('/media/torax-brilho-64.png'),
    ]);
    tela3d.hidden = false;
    telaPx.hidden = false;
    figura.classList.add('tem-canvas');
    const r = relevo(tela3d, alto.lado, alto.v);
    const p = pixels(telaPx, baixo.lado, baixo.v, t);
    const modo = () => figura.querySelector<HTMLInputElement>('input[name="atlas-mode"]:checked')?.value;
    const aplicar = () => {
      const px = modo() === 'pixels';
      r.ligar(!px);
      if (px) p.desenhar();
    };
    figura.querySelectorAll('input[name="atlas-mode"]').forEach((i) => i.addEventListener('change', aplicar));
    aplicar();
  } catch {
    // ficam as imagens paradas
  }
}

iniciar();
